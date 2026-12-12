# ADR-0046: 写线降级与残骸收尸——`atomicRename` 必须有消费方

- 状态：**accepted**（2026-12-12，事故当天修复；实现 `capture.writeLine` / `HostFs.rename` / `sweepLineTmp` / flush 可见性）
- 决定日期：2026-12-12
- 关联：**ADR-0049**（缺失必须响亮）· **ADR-0042**（同一判据不许两个来源——本条是它的「能力位」版本）·
  **ADR-0038**（DSH 兼容口径）· **ADR-0039/0040**（线记忆与跨工作区读面）
- 定位：回答「宿主 fs 没有原子 rename 时，写线该怎么办」以及「失败留下的垃圾由谁清」。

## 1. Context（2026-12-12 事故，全部为实测）

- **07:33** DSH 升级到 **0.3.0-alpha.1**：宿主 `fs` 契约从 `rename` 改为 `moveFile(source, destination, {expectedSource, expectedDestination})`。
- **08:09** 之后 `.shadow/lines/*.md` **一条都没再生成**；同一目录里 `.tmp-*` 以每分钟数个的速度增长。
- **19:21 统计（清理前）**：dsh1 21,431 个 `.tmp-*`（246 MB）、u8-20260630 12,496（80 MB）、
  server-console 7,694（110 MB）、wslc1 4,510（37 MB）、local-workbench 79 → **共 46,210 个 / ~475 MB**。
- 外部表现只有「对话极其缓慢」：每回合 flush 都要写一个 4KB 临时文件（失败）、再列一次两万条目的目录；
  记忆本体**一条都没落盘**，而没有任何错误提示。

### 根因链

```
host fs: 只有 moveFile，没有 rename
   ↓
HostFs.rename(): moveFile 报错 → 直接 return（没有 copy→verify→unlink 回退）
   ↓
capture.writeLine(): writeText(tmp) → rename 失败 → return err，**不清理 tmp**
   ↓
openLines 不更新 → 下一回合仍走「新建线」→ 再写一个 tmp
   ↓
turn-stopping 丢弃 flush 的错误 → 连续 11 小时无人知道
```

**为什么之前没被发现**：`FsPort.atomicRename` 这个能力位早就定义了（`store/fs.ts`），
但 `capture.writeLine` **从来没读过它**，直接调 `fs.rename`。契约里有、没有消费方 ⇒ 等于没有。

## 2. Decision

### §2.1 写线按能力位降级（`capture.writeLine`）

| `fs.atomicRename` | 写法 | 校验 |
|---|---|---|
| `true` | 写 `.<rel>.tmp-*` → `rename` → 目标 | rename 成功后 tmp 自然消失 |
| `false`（0.3.x） | **直接写目标**（不造 tmp） | 写完 `readText` 回读，**逐字相等**才算成功；不等则 `IO` 错误 |
| 任一，且失败 | **必须收尸**：`unlink(tmp)` 后再报错 | 清理也失败时，错误里带 `cleanupFailed`，不假装成功 |

### §2.2 宿主 moveFile 失败时回退（`HostFs.rename`）

`moveFile` 报错/抛错 ⇒ 落到已有的 **copy → 回读校验 → unlink 源** 路径（原来只在「宿主没有 moveFile」时才走）。
语义不变：不声称原子（`atomicRename` 仍为 false），但保证「目标写成功且回读一致」后才删源。

### §2.3 残骸清扫（`sweepLineTmp`）

- 插件自注册时（每工作区 10 分钟节流）顺带清扫 `.shadow/lines/*.tmp-*`；
- **只删 mtime 超过 1 小时**的（避免误删正在写的那一个）；
- 删了发 `signals.note("lines","TMP_SWEPT",…)`；目录条目 >2000 时发 `DIR_BLOAT`。

### §2.4 失败必须可见（`turn-stopping`）

`capture.flush` 的错误**不再被丢弃**：`signals.note("capture.flush", code, message, effect)` + debug 一行。
今天的「慢」能被解释成事故，是因为这条信息缺失了 11 小时。

## 3. 反向断言（能抓住错误实现）

`test/unit/capture-write-line.test.ts`：

1. `atomicRename: true` + 正常：生成 `.md`，目录里 **0 个 `.tmp`**；
2. `atomicRename: false`（0.3.x 场景）：**直写成功**，生成 `.md`，0 个 `.tmp`（回归：之前这条必失败）；
3. `rename` 恒失败：flush **返回错误**（不伪成功），且**残留 0 个 `.tmp`**（回归：之前必残留）；
4. `sweepLineTmp`：只删够旧的 tmp，**`.md` 永不删**、新 tmp 不误删。

## 4. 后果

- **正**：0.3.x 上写线恢复；失败不再静默；目录不会再无限膨胀。
- **负 / 风险**：
  1. `atomicRename:false` 时直接写目标，**崩溃可能留半条线**（原来靠 tmp+rename 避免）——用回读校验把「半写」变成显式错误，但崩溃瞬间仍可能半行；
  2. 清扫只删「看起来是 tmp」的旧文件：若某天有人把真实线命名成 `*.tmp-*`，会被当残骸（当前命名规则不会）；
  3. `moveFile` 的**具体错误码仍未取到**（插件此前无日志），回退是按「失败即可回退」设计的，不依赖具体码。
- **不变**：线文件格式、点结构、读路径。

## 5. 数据恢复

46,210 个 tmp 已移入各工作区 `.shadow/.trash/lines-tmp-20261212/`（**未删**）。
其中 12-12 08:09 之后的 tmp 里就是没落盘的那段记忆，可按文件名还原成 `.md`（先 dry-run 报条数，再决定）。

## 6. 未核 / 已知边界

- **未核**：0.3.x 下 `moveFile` 与 `deleteFile` 的权限策略（是否允许插件在 `.shadow/` 内移动/删除）。
- **未做**：把「凡使用 `fs.rename` 必须检查 `fs.atomicRename`」做成静态门（本轮靠调用点自觉 + 测试；值得补一条 audit）。
- **不做**：把线文件改成单文件追加（那会改变读路径与遗忘语义，属另一条设计）。

## 补记（2026-12-12，同一轮追加）

- 把「写一份文件」收成唯一入口 `store/fs.ts` 的 `writeTextAtomic(fs, dest, text)`：`atomicRename=false` 直写 + 回读校验，
  否则 tmp → rename（失败即删 tmp）。已迁移 `capture.writeLine`、`global-memory` 三处、`archive` manifest。
- 新增静态门 `npm run audit:fs`（进 `verify`）：除 `store/fs.ts` / `store/host-fs.ts` 两个实现层文件外，任何 `.rename(`
  调用点必须满足其一——文件里出现 `atomicRename`/`writeTextAtomic`，或该行标 `// fs-rename-ok: <纯搬运，无临时文件>`。
  当前读数：扫描 234 文件 · 走统一入口 5 处 · 显式搬运 2 处 · 0 处未交代。
- 这就是「能力位必须有消费方」的可执行形态：下次再有人绕开 `writeTextAtomic` 直接 tmp+rename，`verify` 会红。
## 补记二（2026-12-12，把门扩到 `canUnlink`）

- `audit:fs` 现在同时管两个能力位：`.rename(`（必须走 `writeTextAtomic` 或标 `fs-rename-ok`）与
  `.unlink(`（必须判断 `fs.canUnlink`，或文件里说明 `fs-unlink-ok: <为什么失败可接受>`）。
- 现状：扫描 234 文件 · rename 统一入口 5 / 显式搬运 2 · unlink 已交付 12 · 0 处未交代。
  其中 5 个文件是**尽力而为**的删除（清自己的 tmp / 淘汰超限条目 / 摘死根），删不掉会重试，已在文件头写明理由。
- 为什么不给 `canUnlink` 也做 `writeBytes` 那类统一入口：删除没有「替代写法」，正确的处理只有
  「先判断、失败可见」两种；门只要求人交代过这件事。
## 补记三（2026-12-12，真机残留 tmp 的证据）

- 真机在 19:57 仍留下过一个 `selfcheck.json.tmp-*`（目标文件同时存在）：说明**宿主 `moveFile` 会偶发失败**，
  而「失败只报错」会让内容丢失（或只留 tmp）。已有两处改为**收尸 + 回退直写 + 回读校验**：
  `store/fs.ts` 的 `writeTextAtomic`、`capture.writeLine`。语义从「rename 失败就报错」改为
  「rename 失败 → 删 tmp → 直写 → 回读一致 ⇒ 成功；仅在直写也失败时才报错」。
- 取舍：回退直写**放弃这一次的原子性**（理论上崩溃可能半行），换取「不丢这一回合的记忆」。
  事故里丢的是 11 小时的记忆，半行的代价明显更小。