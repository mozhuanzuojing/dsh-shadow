# ADR-0048: 宿主 fs 调用的 `sandboxPolicy` 必须按契约位置转发（并给账本残骸加自清）

- 状态：**accepted**（2026-12-15，实测驱动；实现 `src/store/host-fs.ts` + `src/store/registry.ts`）
- 决定日期：2026-12-15
- 关联：**ADR-0046**（写线降级与残骸收尸）· **ADR-0047**（插件自检）· **ADR-0040**（用户级账本）
- 定位：回答「为什么'能写不能删'会稳定复现，以及怎样让同类不对称在下次立刻可判」。

## 1. Context

宿主升级到 DSH **0.3.0-rc.2** 后，`read_shadow(shadow-manifest)` 报出三条能力降级，其中两条指向删除：

```
⚠ lines   .shadow/lines 条目 5490 个
⚠ registry 工作区自注册失败：宿主 fs rename 已复制但删除源失败：
           C:/Users/l/.dsh-shadow/roots/.eff6c7473a02fcea.tmp（无权访问）
⚠ selfcheck fail · lines md=636 tmp=1 · atoms=0 · rename=yes unlink=yes ·
           临时文件回收失败 7 次（宿主 unlink/deleteFile 未生效？残骸会积累）
```

磁盘取证（2026-12-15 10:35）：

- `C:\Users\l\.dsh-shadow\roots\` 有 **6 个 `.tmp`**，每个都与同名 `.json` **内容一致、mtime 相同** ⇒
  "目标写成功、源没删掉"；对应的 11 条账本条目**功能正常**（只留垃圾 + 自检判 fail）。
- 用 PowerShell 直接删这些 `.tmp` **成功** ⇒ 不是文件锁、不是 OS 权限。
- 用宿主 fs 在本会话写/删 `C:\Users\l\.dsh-shadow\roots\` 下的探针文件 **都成功** ⇒ 不是路径围栏本身。

## 2. Root cause

rc.2 的 `FileSystem` 契约（`docs/subsystems/filesystem.md`）：

```
abstract deleteFile( target, expected?, signal?, sandboxPolicy? )        // policy 是第 4 参
abstract moveFile( source, destination, options, signal?, sandboxPolicy? ) // policy 是第 5 参
```

而 `HostFs` 的实际调用：

| 方法 | 调用写法 | policy |
|---|---|---|
| `writeText` / `appendText` | `raw.writeText(t, text, undefined, undefined, this.policy)` | ✅ 传了 |
| `deleteFile` | `raw.deleteFile(t)` | ❌ **漏** |
| `moveFile` | `raw.moveFile(a, b, {})` | ❌ **漏**（第三个 `{}` 是 options，不是 policy） |

于是出现了**不对称**：写走带 policy 的路径（允许）⇒ 目标写成功；删/移源没带 policy ⇒ 宿主按**自己的默认策略**
（工作区围栏）裁决工作区外的账本目录 ⇒ `EACCES` ⇒ `mapHostError` 翻成"无权访问"。
`writeTextAtomic` 的 `moveFile` 失败回退里有"回退直写"分支，所以条目内容是对的——**只有垃圾留下**。

这解释了"7 次失败全部落在 `~/.dsh-shadow`（工作区外），而工作区内的 `.trash` 归档一直正常"。

## 3. Decision

1. **按契约位置转发 policy**（`src/store/host-fs.ts`）：
   - `deleteFile(t, undefined, undefined, this.policy)`
   - `moveFile(a, b, {}, undefined, this.policy)`
   - 读侧（`readText`/`stat`/`listDir`）契约里**没有** policy 参数，保持原样（不改签名、不臆造第 5 参）。
   - 老宿主分支（`raw.rename` / `raw.unlink`）无 policy 概念，保持原样。
2. **账本残骸自清**（`src/store/registry.ts` 的 `pruneRegistryTmp`）：每次注册成功后就 `listDir` 一遍
   `~/.dsh-shadow/roots`，只删 **`*.tmp` 且 mtime 早于 1h** 的；新鲜的、`.json` 一律不碰；删不掉计入
   `errors` 不抛。理由：根因修完也可能因宿主策略/契约再变而复发，而残骸只会单调增长。
3. **断言**（`test/unit/host-fs.test.ts`、`test/unit/registry-prune.test.ts`）：把"policy 在第 4/5 参"
   和"只删过期 .tmp"写成可执行断言——这正是这次能少花时间的地方，下次泄漏一行就红。

## 4. Consequences

- 正向：工作区外（用户级账本、全局记忆根）的删除/移动恢复；自注册的 `.tmp` 不再增长；自检 `orphans` 归零后
  `verdict` 从 fail 回到 ok。
- 代价：每次注册多一次 `listDir`（本机 11 条，毫秒级）；`.tmp` 需要 1h 才被清（宁可慢，不可误删别人正在写的）。
- 未覆盖：**读取**工作区外路径在本会话能成，不代表所有 session 的 policy 都允许——那是宿主策略面，不是插件能改的。
- 误判风险：若宿主以后把 policy 挪位置，`host-fs.test.ts` 里那两条"第 4/5 参"断言会红——这是**想要的**红。

## 5. 怎么验

```powershell
cd D:\project\dsh1\dsh-shadow
npm run build
node test/unit/host-fs.test.ts          # sandboxPolicy 第 4/5 参
node test/unit/registry-prune.test.ts   # 只删过期 .tmp
npm run verify                          # 103 测试 + 4 个审计 + docs-check
```

真机复核（下次宿主加载插件后）：`~/.dsh-shadow/roots` 里**不应再出现新的 `.tmp`**；
`read_shadow(shadow-manifest)` 的 registry / selfcheck 两条降级应消失。
