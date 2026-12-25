<img src="assets/banner.webp" alt="dsh-shadow：给 agent 记「为什么」的多维投影记忆">

# dsh-shadow

给 DSH agent 记「为什么」的多维投影记忆：完整背景落**只追加证据源**，默认先读 Observer 取景的**「面」+ 盲区**，跨工作区只读召回、零配置可用。

[![npm](https://img.shields.io/npm/v/dsh-shadow?color=6366f1&label=npm)](https://www.npmjs.com/package/dsh-shadow)
[![node](https://img.shields.io/badge/node-%E2%89%A524.22.3-339933)](https://nodejs.org)
[![DSH](https://img.shields.io/badge/DSH-%5E0.4.0--alpha.1-6366f1)](https://github.com/mozhuanzuojing/dsh-shadow)
[![license](https://img.shields.io/badge/license-MIT-blue)](https://github.com/mozhuanzuojing/dsh-shadow/blob/v2/LICENSE)

当前 **v3.3.5** · Node ≥ 24.22.3 · DSH **`^0.4.0-alpha.1`**（`engines.dsh` 强校验）· v1 冻结于 `legacy/v1`（`legacy-v1`）。

## 30 秒上手

1. **装**（三选一，装后重启 DSH）：
   - **Plugin Manager（推荐）**：Plugins → Add plugin 填 `dsh-shadow`。
   - **profile 依赖**：`dependencies` 加 `"dsh-shadow": "^3.3.5"`，`dsh.profile.bundles` 加 `"dsh-shadow"`。
   - **本地 link**：仓内 `npm install && npm run build` 后，依赖写 `"dsh-shadow": "link:D:/path/to/dsh-shadow"` 并加进 bundles。
2. **用**：无功能开关（`shadow_lab` 常驻）；数据只写当前工作区 `.shadow/`（不上传）。
   - 接上次的活：`recall_shadow("上次在做什么")` 或开局 `shadow_brief("当前任务")`
   - 看前因后果：`read_shadow({ topic: "鉴权方案" })`（先面后点，`raw:true` 只给检索原文）
   - 查别仓经验 / 纠错：`shadow_query({ query: "Jira 访问" })` / `shadow_adjudicate({ action: "correct", target, note })`

## 四层投影：点 → 线 → 面 → 观察意识

<img src="assets/projection.webp" width="1200" alt="点、线、面、观察意识四层投影模型与 dim 口径">

默认 `capture.unit: "line"`：点追加进 `.shadow/lines/`（线为一等源，atom 兼容，读 = `atoms ∪ lines`）。矢量源：[projection.svg](./assets/projection.svg) · [ADR-0036](./docs/adr/0036-dimension-wording.md) · [CONTRACT](./docs/v2/CONTRACT.md)。

## 读写与跨工作区

<img src="assets/architecture.webp" width="1200" alt="读写分离、源与派生及跨工作区召回数据流">

矢量源：[architecture.svg](./assets/architecture.svg) · [ARCHITECTURE](./docs/v2/ARCHITECTURE.md)。跨根只读，句柄带 `<label>::<atomRel>` 来源。`cordis.patch.yml` 配置：

```yaml
- id: dsh-shadow
  config:
    discovery: { auto: true, maxRoots: 50, staleDays: 30, exclude: [] } # 自动发现（默认开）
    memoryRoots: [{ root: D:/project/other-repo, label: other }]         # 显式根：优先且不占额度
```

自动发现顺序：宿主 `workspaceRegistry` → `~/.dsh-shadow/registry.json` → 会话记录扫描（1 天一次），见 [ADR-0040](./docs/adr/0040-auto-discovery-registry.md)。

## 11 个工具

| 工具 | 做什么 |
|---|---|
| `read_shadow` | 主读口：10 核心 mode + `project`/`background`/`direction` 等透镜 + `dim` 维读；无参读物化派生索引 |
| `recall_shadow` | 任务恢复包（= `read_shadow({ mode: "recovery" })`） |
| `shadow_query` | 跨记忆/决策/文档等类型查 ShadowNode（带 evidence） |
| `recall_similar` | 相似过往任务卡（请求/决策/结果/教训） |
| `shadow_brief` | 开局一次取全：接力 + 相似段 + 代码定位 + 缺口 |
| `shadow_adjudicate` | 裁决 `correct`/`withdraw`/`restore`/`pin`/`unpin`/`retain`（只追加） |
| `shadow_promote` | 写 L0 跨工作区恒真记忆（需 `verify`、200 条有界） |
| `shadow_review` | L0 打分 + 必填评语（2 高分锁定、防自评） |
| `search_code` | 代码只读检索：BM25 + tree-sitter 符号 + 本地 e5-small 向量（缺件回落哈希并注明） |
| `shadow_toolset` | CLI 能力台账只读探测；`install` 需宿主审批 |
| `shadow_lab` | 51 个研究 mode；写型须 `write:true` 且只写 `.shadow/<store>/`（[LAB.md](./docs/v2/LAB.md)） |

10 个核心 mode：`recovery` `query` `episode` `decision` `task` `context` `knowledge` `query-log` `shadow-report` `shadow-manifest`。

## 已知边界与代价

- **体积与离线**：含 `onnxruntime-*` / tree-sitter，装后约 **0.5 GB**（包本身 ~0.5 MB）；首次向量检索从 HuggingFace 拉 `multilingual-e5-small`（缓存于 `~/.cache/huggingface`），离线回落哈希向量并注明。
- **召回近似**：零命中走 CJK 2-gram / BM25 兜底并标「非语义」，同义改写仍可能漏（[ADR-0014](./docs/adr/0014-cjk-bigram-fuzzy-recall.md)）；事实只抽「带路径」句式（[ADR-0015](./docs/adr/0015-project-facts-evidence.md)）。
- **遗忘 ≠ 删除**：`forget.auto` **默认开**（冷线超 `staleDays=14` 移入 `.shadow/.trash/lines-forgotten-*` 可回退）；`maxActive=2000` 只移出活跃集；`minHits=0` 默认关。宿主无 `unlink` 时归档留 `HOST_LIMITED` 信号，清理跑 `node tools/archive-maintenance.ts --ws=路径 [--apply]`（dry-run 默认，`--apply` 只移入 `.trash`）。
- **未验证项**：派生索引可重建；UNC/WSL 跳过派生 SQLite 并留信号。`shadow_toolset` 的 `install` 真机未验证（「未检出」≠未安装）；断电注入未全覆盖，见 [STATUS](./docs/v2/STATUS.md)。
- **明确不做**：不引向量库 · 不跑常驻服务 · 不改写源证据 · 不把记忆当指令。

## 开发与文档

```powershell
npm run build          # 构建 dist/
npm run verify         # typecheck + 全量测试 + 分层/时钟/fs/文档门
npm run verify:release # verify + 发版门 + check:pack（tarball 隔离真加载）
```

文档：[CONTRACT](./docs/v2/CONTRACT.md) · [CONVENTIONS](./docs/v2/CONVENTIONS.md) · [MIGRATION](./docs/v2/MIGRATION.md) · [PARITY](./docs/v2/PARITY.md) · [CHANGELOG](./CHANGELOG.md) · [ADR-0012 发版策略](./docs/adr/0012-release-and-versioning.md)（npm staged publishing 需网页 2FA 批准） · [v1 归档](./docs/v1/)。

## License

MIT © 磨砖做镜 (mozhuanzuojing)
