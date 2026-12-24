# dsh-shadow v2 · 实施状态

> 更新：2026-10-28 · 分支 `v2` · 基线 `legacy/v1`（e755b32）
> 这是**当前实现**的状态，不是目标态；目标见 `ARCHITECTURE.md` / `PARITY.md` / `../adr/`。

## 已完成

### Phase B（ADR-0024 路 B）· 投影核 slice 1（2026-11-17）
- 新增 `src/engine/project/`（`types` / `lens` / `distortion` / `project`）：点（`ParsedAtom`）→ Observer lens 取景（取景键 = **入口 entry**）→ 组装「面」（Episode 视图）→ 显式盲区 / 整全边界声明。纯函数、无 I/O、无时钟、无随机。
- **未接线**：默认读路径 `engine/read/route.ts` 一字未改，行为与 v2.12.4 一致；本刀只立核。
- 单测 `test/unit/project.test.ts`（默认全看 / lens 取景 / 视野外披露 / 零命中盲区 / 整全边界）。
- 验证：`npm run verify` → 61/61 测试 · audit-layers 211 files · docs-check ok。
- **slice 2**：`project()` 的「面」从单一 Episode 扩成多侧面（Episode / Task / Decision / 材料）；新增 `test/unit/project-c7.test.ts`，把 C7（纳入 / 排除 / 盲区披露、零命中不编造、证据句柄齐全）落成**可重放验收夹具**。
- **slice 3**：新增 `engine/project/run.ts`（`runProject`）——接线前的完整 seam：读 `soul.json` → lens（缺件 / 坏件**可见降级**为默认视角，绝不静默当作有灵魂）→ 投影；单测 `test/unit/project-run.test.ts` 覆盖「无 soul / 好 soul / 坏 soul」三态。接线时 `route` 只需调用它。
- **slice 4（已接线）**：`project` 透镜回核心（ADR-0024 accepted）：`read_shadow({project:true, topic})` → `runProject` → 面 + 盲区；`schema.test` 参数 13→14、`read.test` 加 `project` 端到端；README / PARITY（B5 等）/ MIGRATION 口径同步。
- **slice 5（Phase C · 坐标落地）**：写侧 `axes.soul` 不再恒 `default`——`capture` 从 `soul.json` 的 `identity` 填实（按 ws 缓存）；缺件回落 `default`（不算降级、不留信号），坏件/读失败回落 `default` 且留可见 `capture.soul` 信号（不静默吞错）。单测 `test/unit/capture-axes.test.ts` 覆盖三态。`role` 轴仍 `default`（暂无稳定来源，保留位）。
- **slice 6（ADR-0025 落地）**：`read_shadow` 无参 / 主题读**默认首段给「面」+「下钻：检索点」**；`raw:true` 为纯检索逃生口；面为 ≤800 字附加概览、不侵蚀检索预算。`read.test` 覆盖默认给面与 raw 逃生口；`parity(topic)` 0.883 不漂移。
- **slice 7（ADR-0026 维读出口）**：`read_shadow({dim})` 按维读——`line`(1维) / `face`(2维·会话轴) / `consciousness`（**全局单层聚合·含盲区；n维多视角待落地**，见 ADR-0036）；升维视图 `domain/dimensions.ts` 接上读出口；参数 14→15、schema/read 测试同步。线容器 `engine/lines.ts` 把 `.shadow/lines/` 物化接入无参读（点回到线，A 锚 atoms 保留）。
- **slice 8（任务面）**：`deriveFaces(atoms,"task")` 对线做**确定性词法聚类**成「按这件事」的面（无 LLM）；`read_shadow({dim:"task"})` 可读任务面。真实语料：57 线 → **13 任务面**（vs 会话 16 / 日 6），多点面 12/13、守恒 ✅。写 `.shadow/soul/soul.json`（身份/价值观/边界/Observer lens），capture 的 `soul` 坐标与 `dim:consciousness` 视角随之上线。
- **slice 9（写侧按线落盘）**：新增 `capture.unit`（默认 **line**）——同一 `session + 入口 + 连续段`把每回合的点**追加到一条线文件**（`.shadow/lines/`），**不再一回合一个 atom**；atom 仍可用 `capture.unit:"atom"` 兼容（e2e/failure 的 atom 机制用例显式设之）。单测 `capture-line`（两回合→1 线装 2 点、不写 atom、可从线重建）。读 = atoms ∪ lines。**需重启宿主后，新对话才真正按线落盘。**
- **slice 10（线源收口）**：①**跨重启续线**——`parseLineHeader` + capture 在磁盘 `.shadow/lines` 找同 `session|entry` 且末点距 now ≤ gap 的最近线续写（重启不再把一段对话切成多条线，单测覆盖）；②**索引/文案转线源**——无参索引说明改为「点落在线」，近期列表改列 `a.rel` 句柄（atom 与 line#seq 统一）；③`unionByRel` 按正文去重（旧 materialize 派生线点不与 atom 双计）；④`materializeLines` 仅 `unit=atom` 跑；⑤line 点重建从正文 `when()` 补回 date/time。
- **slice 11（线级归档/遗忘/保留 + 提速）**：①**归档（冷但仍可读）** `archiveColdLines` + `tools/archive-lines.ts`；`loadLines` 读 hot `.shadow/lines` + `.shadow/archive/lines`；②**遗忘** `forgetColdLines` + `tools/forget-lines.ts`（冷线移出读路径入 `.trash`，可回退）；③**自动遗忘默认关**：`forget.auto`（默认 false）+ 写路径 afterFlush 按 `forget.staleDays` 执行；④**线解析缓存** `loadAtomsFromLinesCached`（按文件集 size 签名复用，index 读路径用它，避免全量重解析）。单测 `lines-archive` / `lines-forget` / `lines-cache`。**需重启后 ②③ 的自动/缓存才在插件内生效。**
- **slice 12（review 加固）**：①读路径不再物化线（去 `indexView` 的 `materializeLines`，守 C1/C3）；②`unionByRel` 恢复「**仅 body 与某 atom 相同的派生线点才去重**」→ 修 atom/回滚模式双计；③日归档前**过滤线点**（不入 atom 冷区、不产生 `#seq` 死链 rename）；④归档线**重写句柄**为 `.shadow/archive/lines/…#seq`（守 C2）；⑤`lineLastAt`/capture 续接用**末点正文 `when()` 真实日期**（跨午夜不偏）；⑥`nextSeq`/续接 seq 用**最大点号+1**（抗坏行/缺号，不复用）；⑦ `lineSignature` 用 stat `version`，**stat 缺失强制缓存 miss**（不"新点看不到"）。单测 `lines-edge` 等；verify 绿。

### Phase 0 — 冻结与规格
- `legacy/v1` 分支 + tag `legacy-v1` 冻在 e755b32；v1 文档/ADR 归档到 `docs/v1/`。
- v1 oracle：`fixtures/oracle-v1/`（52 合成语料 + 20 查询 × 10 mode = 200 输出，可重放；v1 pin/sha 记录在 manifest）。
- v1 评审报告：`_reports/dsh-shadow-v1-review.html`；计划：`_reports/dsh-shadow-v2-plan.md`。

### Phase 1 — core 骨架
- `src/contract`（outcome/modes/config/paths/time/schema/types）
- `src/domain`（parse/rank/text/collect/views）
- `src/store`（fs port + memory fs、atoms、SQLite index、index cache）
- `src/engine/read`（10 core mode、budget/envelope、signals）
- `src/engine/write`（事件采集、事务化 flush、audit/consent）
- `src/surface`（4 工具 + schema 生成、workspace 解析）
- `src/index.ts` 薄 Cordis adapter（事件接线 + 工具注册 + systemPrompt）

### Phase 2 — 正确性/性能（部分）
- **宿主 fs**：生产走 `ctx.get("fs")`（HostFs），写入带会话 `sandboxPolicy`；缺 fs 服务显式不挂载，不回退 node:fs。只读会话不打开 SQLite。
- 原子唯一命名（`--uid6`）；同秒两会话不覆盖（测试）。
- flush 失败 pending 保留 + 重试 + Signal；同一 agent 串行、快照按 seq 消费（测试）。
- 写侧工作区：session id ≠ agent id 时按 agent cwd 解析；解析不出工作区拒绝落盘并留 Signal（测试）。
- 读 Outcome：目录/单文件读失败可见；空 ≠ 失败（测试）；修好后 sticky 信号清除（测试）。
- 未知 mode 显式错误 + 最近邻；lab mode 显式重定向（测试）。
- Signal 成功清除；query-log/hits 真实记录（e2e）；telemetry 写失败可见、hits 批量单事务。
- 无参读物化 `indexes/_index.md`（内容变化才写；e2e 断言）；截断段有「未返回」披露；材料卡/纪要/Episode/abstracts 尚未物化。
- 采集质量：goal 落 `> 目标：`；工具名不进材料；摘要确定性兜底（测试）。
- recovery 只核验被选中任务的 memoryRefs；context 有 200 atom 核验上限并披露（测试）。
- DB-first 读路径：SQLite 存 parsed JSON；1k warm 7ms/query 26ms；8k warm 67ms/query 106ms（`tools/corpus-bench.ts`）。
- 新鲜度：默认 token（文件名集合）；`index.verify:"full"` 比 size/mtime（测试）。
- 读路径不导入 v1 `_meta.json`（旧 hits/status 不迁移；v2 从空开始）。
- 真实 v1 语料 dry-run：168 atoms / 0 parse failure / 754 旧日期树文件（`tools/migrate-v1.ts`）。
- topic parity：19 查询平均 Jaccard 0.890（阈值 0.85；偏差登记在 PARITY §4.3）。

### Phase 3 — lab（51 mode）
- `src/lab/vendor/` 移植 v1 lab 依赖闭包（142 文件 / 6.4k 行），`src/lab/run.ts` 适配 v2 `FsPort`/Outcome。
- `shadow_lab` 3 参数：`mode` / `input` / `write`；**无开关，始终注册**（ADR-0023）。
- 51 mode 全部可执行；31 写型必须 `write:true`；只读带 write / 未知 mode / 未知字段均显式拒绝。
- `npm run lab:modes` 输出 51 / 31 / 9 分组；写型落 `.shadow/<store>/` 并可读回（测试）。
- 输出结构 `{ok, mode, wrote, data:{text}, notes, loss}`；正文统一“数据非指令”前缀。

### Phase 4/5 — 部分
- v2 当前态 7 份文档 + 12 ADR；`docs-check`/`audit-layers`/`verify` 自包含。
- `tools/migrate-v1.ts`：dry-run/copy(--apply)/in-place（备份 indexes + `_meta.json`，不删任何旧数据）。
- 22/22 测试通过；核心 schema 2,538 字符；`read_shadow` 12 参数。

### 真机验收（2026-10-28，DSH 0.2.1-rc.3）
- 临时 profile `v2test`（`@deepseek-ai/dsh-base` + `dsh-headless` + `dsh-shadow` link `D:/project/dsh-shadow`）；`--dump-config` 显示插件 entry。
- 临时工作区 `D:\project\local-workbench\_work\v2-e2e-ws`；新开 headless 会话（`session-8cbfca7f-…`）：
  - `read_shadow()` 被真实调用，返回索引；
  - 采集落 `.shadow/atoms/`（用户消息 + 助手消息两条）、`.shadow/audit/2026-10-28.jsonl`、`indexes/_index.md`、`indexes/index.sqlite`；
  - 第二轮同 session 调 `recall_shadow("DONE")` 返回恢复包（任务/触发/入口），跨轮召回成立。
- 修复的真机问题：Cordis 0.2 未 inject 时读 `ctx.config` 会抛（已 try/catch）；`ctx.get("fs")` 在 apply 时未就绪（HostFs 惰性）；宿主 `stat` 对缺失返回 `undefined`（必须当 NOT_FOUND，否则同秒碰撞 8 次、整批 pending）。
- lab 真机验收：`v2test` profile 的 `lab.enabled:true` 后，新会话真实调用 `shadow_lab({mode:"federation",input:{obsClaim:"alpha 可回滚"}})`，返回 `ok:true` / Federation Packet / `writeModes:31`；同时采集仍落 atoms。

### 真机 Web profile 验收（2026-10-28，隔离 DSH_HOME）
- profile `v2web` = `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` + `dsh-shadow`（`link:D:/project/dsh-shadow`），patch 开 `lab.enabled:true`；`--dump-config` 1293 行含 `- id: dsh-shadow`。
- `dsh web --no-open --port 64560` 起真实 Web host（隔离 home `C:\Users\l\.dsh-v2web`），Chrome 经 CDP 打开 token URL；真实模型（magpie `auto/deepseek-v4.1-flash`）四轮：
  - `read_shadow()` 返回索引；5 个 shadow 工具可见（含条件注册的 `shadow_lab`）；
  - `shadow_lab(federation)` → `ok:true`；`shadow_toolset` → 显式 unavailable；
  - `recall_shadow` 返回恢复包、`shadow_query` 命中 2 条；`_index.md` 在读取时刷新；
  - `shadow_lab(observer-config, write:true)` → `wrote:true`，落 `.shadow/lab/observer/observer/config.json`，**不写 atoms**。
- 采集/审计/索引与 headless 一致：10 atoms + `audit/2026-10-28.jsonl`（3 条 action）+ `_index.md` + `index.sqlite`。
- 回滚演练：移除 dependency/bundle/patch → dump-config 无条目 → Web 正常启动、新会话「没有任何 shadow_ 工具」、无新 atom（9.3K tok vs 22.6K）→ 恢复后工具回归（10.9K tok）。
- 证据：`D:\project\local-workbench\_work\v2web\evidence\`（3 截图 + 10 atoms + index/audit + dump-config + README）；报告 `_reports/dsh-shadow-v2-web-acceptance/`。
- 边界：隔离 home 验证，真实 `~/.dsh` 下插件活跃未验；会话工作区落在 DSH 默认工作区（`~/Documents/deepseek-harness/default-workspace`）而非启动目录；`lab.enabled:false` 真机路径未验；WSL 远端与日常 `desktop` profile 未动。
- 坑：bundle 已列而 `node_modules` 缺链接时 `dsh plugin --profile v2web install` 报 `cannot resolve profile bundle "dsh-shadow"`；需先重建链接（见证据 README §5）。

### Phase 5 — 发版 v2.0.0（2026-10-28）
- 版本三处一致：`package.json` `2.0.0` · README 状态行 · `CHANGELOG.md` 首条；`npm run verify:release` 从占位改成真门（verify + 版本 + 构建产物 + `npm pack` 内容 + tag 指向 + 工作树干净）。
- `npm pack`：375 文件 / 259 KB（unpacked 762 KB）；含 dist（其中 lab vendor 284 文件）、docs/v2 6 份、ADR 14；不含 src/test/tools/fixtures。
- 轻量 tag `v2.0.0` 指向发布提交；`legacy-v1` 保留；npm registry 未发布（ADR-0012 另议）。

### Phase 6 — 工程缺口收口（2026-10-28，v2.1.0）
- **shadow_toolset 真实台账**：新增 `src/engine/toolset/`（目录 107 条 = provider 2 + reference 105 · 17 分类；默认只探 provider，`survey:"all"` 全探；`need` 预检只读）。install fail-closed：无审批通道/无 agent/非 `allowed-once` 一律不装并给可复制命令；装后重探再报（新增 `no-recipe`/`unverified` 状态，避免「未执行/未验证」被塞进 failed）。`toolset.enabled:false` 不注册。
- **forget / retention / compact 接线**：新增 `src/domain/lifecycle.ts`；读时统一裁决（状态类 archived/superseded/compacted + 陈旧类 + maxActive），移出活跃集并在输出披露「条数 / 原因 / 未删除」；`shadow-manifest`/`shadow-report` 披露活跃 vs 已遗忘。默认配置不启用陈旧类遗忘（升级不改变召回面）；meta 缺失不做陈旧类遗忘（hits 未知 ≠ 0）。
- **派生件物化**：新增 `src/engine/derived.ts`；无参读物化 `indexes/{materials,affaires,episodes,abstracts}`（确定性、内容不变不写、预算截断披露、写失败留 Signal 不阻塞读、atoms 零新增）。
- **lab per-mode JSON Schema**：新增 `src/lab/schema.ts`，51/51 覆盖（200 字段条目 / 134 唯一字段 / 30 必填条目 / 8 枚举 / 4 permissive）；未知字段列出该 mode 允许集，类型/枚举/必填显式拒绝。
- **lab 写边界加固**：lab fs 门面对 `.shadow/atoms` 写入一律 `WRITE_DENIED`；`workspace-record.kind` 锁形态（禁 `../`、分隔符、保留目录）。
- 验证：`npm run verify` 34/34 测试 · audit-layers 184 文件 · docs-check 绿；v2.1.0 发版（见 CHANGELOG）。
- **未做**：拆 `dsh-shadow-lab` 独立包（core 移除 lab 属 breaking；设计与迁移步骤见 ADR-0013，未执行）。

### 真机复测（2026-10-30，当前 v2.1.0 构建 `d37e9d2`）
- 隔离 Web host（`.dsh-v2web` / profile `v2web` / DSH `0.2.1-rc.5` / magpie）真实模型 2 轮：
  `shadow_toolset({need:[...]})` 能力预检三项均「未检出」，与本机 PATH 实际缺失一致（**非误报**）；
  `shadow_toolset()` 无参只探 2 个 provider，并标注「台账 = v1 快照、非本机实测」；
  无参 `read_shadow()` 派生件物化成功（材料卡 0 · 纪要 1 · Episode 1 · Abstract 3），只写 `indexes/` 不写 atoms；atoms/audit/index.sqlite 均落盘。
- 证据：`D:\project\local-workbench\_work\v2web\evidence\v2.1.0-retest-20261030\`（截图 + atoms/indexes/audit + README）。
- desktop profile：已写入 dependency/bundle + node_modules junction，**待重启 Electron 生效**；CLI 对 desktop 报「managed exclusively by the Electron application」，故组合性改用等价 `v2web` profile 在 CLI `0.2.1-rc.5` 上验证（dump-config exit 0、含 `- id: dsh-shadow`）。

### 行为增强（2026-10-30）— 中文宽松兜底召回
- 根因：`tokenize` 不分中文、`scoreMemory` 用字面子串 ⇒ 「后端入口在哪」对原文「后端工程入口是…」严格 `score=0`、返回未找到。
- 修法（`adr/0014`）：CJK **2-gram / BM25 兜底**，**只在严格匹配整体零结果时启用**；输出显式标注「宽松匹配（字形近似，非语义）」；严格命中路径与排序一字不改，parity 19 条 avg Jaccard 仍 **0.890**。
- 实测（`_work/shadow-fuzzy-demo.ts` 驱动编译产物）：`后端工程入口`=严格命中；`后端入口在哪` / `后端服务入口` / `找一下后端服务的入口`=宽松命中；`完全不存在主题zzz`=未找到。
- 测试：新增 `test/unit/fuzzy-recall.test.ts`；`npm run verify` 35/35。
- 仍不解决：跨工作区（`cwd` 决定 `.shadow`）——**已由 `adr/0039` / `adr/0040` 处理**（显式根 + 自注册账本 + DSH 会话扫描，见 §跨工作区记忆）；以及 agent 不主动调用工具、无字面 2-gram 重叠的同义/翻译。

### 跨工作区记忆（2026-12-10 · `adr/0039` / `adr/0040`）
- 起因（实测）：`session-5a594341` 被要求「找 jira」，而 `.shadow` 按会话工作区隔离——该工作区 1972 个点里只有 1 个提到 jira，
  答案在 `local-workbench` 的 218 个点里，**读不到，不是没查**。
- 机制：`memoryRoots`（人钉的显式根，永远优先）+ 用户级账本 `~/.dsh-shadow/registry.json`（自注册，10 min 节流）
  + **首选**宿主 `ctx.workspaceRegistry.list()`（契约级；给出 ≥1 个可用根就不再扫私有存储）
  + **兜底** DSH 会话记录扫描（`session_projcache/*.json` 的 `record.identity.cwd`，1 天一次）+ 读时按新鲜度发现
  （`maxRoots=50` / `staleDays=30` / `exclude`）。
- 边界：只读、每根最近 400 个 atom + 最近 16 个线文件（UNC 200 atom）、每根 1 条、2400 字符、命中带 `label::atomRel` 句柄；**词面召回增强**：`expandQueryTerms` 展开中文连续段（含混合 token）；`wantsDeepCrossScan` 对含中文、强 ASCII 标识符或路径意图词的查询加深到 2000 atom + 64 线，其他查询用普通窗口；所有查询都最多 50 根，跨根按 IDF 加权的 `aLayerScore`（`locator` 优先，其次命中词 IDF 权重、命中词数、最长词/整句、源分）排序。根不可用点名 + `cross` Signal；
  **不并入自动召回卡片**；账本写入**只做进程内串行化**（跨进程 best-effort，无文件锁）；OS 临时目录不登记、死根读时摘除。
- 实测（本机零配置）：发现 255 ms（8 个工作区补登，命中缓存后 6 ms）；`read_shadow("jira 怎么访问")` 328 ms 命中
  `local-workbench` 与 `深深地凝望` 两个根（后者的点记着「唯一可程序控制的 Chrome = 9222 + `.chrome-jira-debug`」）。
- 测试：`test/unit/cross-recall.test.ts` · `test/unit/discovery.test.ts`。

- 工具在 WSL 执行宿主下也可用：注册声明 `host:"independent"`；`shadow_brief` 只查当前工作区，跨工作区用 `recall_shadow` / `read_shadow(topic)` / `shadow_query`。
- 词面召回增强（当前）：`expandQueryTerms` 对中文连续段（含混合 token，如 `Webapps-11.0前端代码路径`）展开 CJK 2-gram；任何含中文、强 ASCII 标识符或路径意图词的查询都深扫（2000 atom + 64 线），其他查询仍用普通窗口；`wantsDeepCrossScan` 覆盖短中文主体词。全局按 IDF 排序，`locator` 按主体词 + 原文具体路径 + 已登记根定位并置顶。
- n-best 契约（当前）：`crossWorkspaceRecall` 返回 `candidates`（每根至多 5 条含 locator、全局最多 40 条）及可审计 `features`；`hits` 展示仍每根默认 1 条；`aLayerScore` 排序（locator > 命中词 IDF 权重 → 命中词数 → 最长词/整句 → 源分）。
- memory embedding rerank 仅保留为 bench 研究路径（`cross-rerank.ts` + `tools/bench-cross.ts`），未接入默认 surface 召回；无持久 memory 向量索引；其 RRF/5s 超时/top1 守卫/哈希拒绝由单测覆盖。
- 已知边界：WSL UNC 捕获写入仍可能触发 `GetFileSecurityW EIO` 并累积 pending（写侧独立问题）；`staleDays=30`，更久未写入的根不会自动展开。

### 跨工作区读面修正（2026-12-12 · `adr/0039` §8）
- 故障（实测）：跨根问 u8-20260630 的「10.164.46.249 9001 白屏」，答案在 `.shadow/lines/2026-12-11--202101--…md#23`
  （三个词全中），却零召回；单独搜 IP 时**所有根**零命中。
- 根因（两条判据，各自都能挡）：`cross.ts` 只在「atoms 整体零命中」**且**「atoms < 200」时才读线——
  ① 被一条只中「白屏」的旧 atom（0.5 分）挡住；② 该根 356 个 atom > 200，线永远不读。
  同类的第二个洞：`discover.ts` 的 `hasAtoms` 只看 `.shadow/atoms` ⇒ **只写线的根**（U8GRM/2026年终）被判死根并**从账本摘除**。
- 修法：跨根读面 = 本工作区读面（`atoms ∪ lines`）；线只读**最近 16 个线文件**（`LINES_TAIL_FILES`），atoms 窗口不裁
  （并线不挤掉老 atom）；发现判据改 `hasMemory`（atoms 或 lines）。
- 实测（同一台机）：query「10.164.46.249 9001 白屏」→ u8 命中 `#23`（8 分·三词全中）+ server-console `#28`（9 分）；
  只搜 IP → 2 条命中；代价：线尾读取 +19–25 ms/根（本机）、+87 ms 首读（WSL/9P），命中缓存后 3–6 ms。
- 测试：新增 `cross-recall.test.ts`「atoms 多 + 泛词命中时线点仍胜出」、`discovery.test.ts`「只写线的根不被摘除」（两条都做过反向验证）。

### 读面收口（2026-12-12 · `adr/0046`）
- 问题：`atoms ∪ lines` 这条口径在代码里有三处各自实现（`index.ts` 手并 / `cross.ts` 自算 / `route.ts` 兜底只读 atoms），
  于是每新增一条读路径就重犯一次——跨根那次故障、以及「测试/CLI 入口看不到线」，是同一个病的两个症状。
- 改法：新增 `src/engine/read/face.ts`——`withLines`（唯一并线实现）+ `loadMemoryFace`（整张读面）；
  预算（`atomCap`/`lineTailFiles`）与线错误映射（`lineLoadError`）也归它；存在性口径收口到 `MEMORY_DIRS`（atoms 或 lines）。
  三处接线全部改走构件：`index.ts` `loadAtoms`、`route.ts` 兜底（`faceOfFallback`，`degraded` 原样透传）、`cross.ts` `loadRootAtoms`。
- 测试：`test/unit/read-face.test.ts`（并集/同正文不双计/两种预算/兜底入口看得见线），后者做过反向验证（改回 `base` 即红）。
- 未做：`audit:layers` 的「读路径不得直接 `listAtomFiles`」反向断言（ADR-0046 §5 已留口）。

### 项目事实（facts，2026-10-30 · `adr/0015`）
- 从用户原话抽「X 是/=/：<路径>」→ **派生事实**（不写 atoms、可重建）；`read_shadow()` 索引末尾列出，`read_shadow(topic,{facts:true})` 精确查并逐条经 Evidence Gate 核验（`✓ verified / ✗ not_found / ? unavailable`）。
- `read_shadow` 参数 **12 → 13**（新增 `facts` 透镜）；core mode 仍 10 · core schema 2898 字符（<6000）。
- 测试：`test/unit/facts.test.ts`；`npm run verify` 37/37。
- 边界：只抽**带路径**的事实（精度取舍）；启发式非 LLM，复杂句式会漏；核验只判路径存在性。

### 相似过往任务召回（2026-10-30 · `adr/0016`）
- 新增派生「任务卡」（请求/决策/结果/教训/来源）+ 核心工具 `recall_similar(query, limit)`；按 `relevance(BM25 中文2gram) + recency + importance` 召回相似任务。
- 纯派生、不改 atoms；core 工具 **4 → 5**，core mode 仍 10；不改变 atom 级严格排序（parity 0.890）。
- 测试：`test/unit/similar.test.ts`；`npm run verify` **38/38**。
- 边界：`lessons` 是启发式（非 LLM）；相似=BM25/2-gram，语义近义/翻译仍可能不中；仍需 agent 主动调用（自动召回待真机 spike）。

### 任务卡 → 可审 SKILL.md（2026-10-30 · `adr/0017`）
- 每张任务卡确定性生成 `SKILL.md`（frontmatter name/description + 何时用/步骤/结果/教训/证据/来源），物化到 `.shadow/indexes/skills/<slug>/SKILL.md`（幂等、有界 24、失败留 Signal 不阻塞读）。
- 无参索引列「技能」段；`recall_similar` 每张卡带「技能：indexes/skills/…/SKILL.md」指针；可复制到项目 `.agents/skills/` 复用。
- 测试：`test/unit/skills.test.ts`；`npm run verify` 39/39。
- 边界：启发式提炼（非 LLM）、不含可执行脚本、不进召回/不当指令。

### 代码检索（search_code，2026-10-30 · `adr/0019` 阶段 1）
- 新增 core 工具 `search_code(query, limit)`：遍历工作区代码（跳过点目录/`node_modules`/`dist` 等），按 40 行分块做 **BM25**（标识符+路径+中文 2-gram），返回 `文件:行号` + 片段。
- 只读、不写；预算 1500 文件 / 单文件 200KB / 总 8MB，超限**显式披露**；代码片段声明「数据非指令」。
- 测试：`test/unit/code-search.test.ts`；`npm run verify` **41/41**。
- 未做：tree-sitter 符号图（阶段 2）、embedding 语义（阶段 3）、`.gitignore` 完整解析（当前按常见目录跳过）。

## 未完成（按优先级）

1. **拆 `dsh-shadow-lab` 独立包**：ADR-0013 已给边界与迁移方案；未执行——core 移除 lab 是 breaking，需先定版本（建议 3.0.0）。
2. **perf 门**：`corpus-bench` 目前是手动工具，未进 `verify`；需 1k/8k 预算断言（派生件物化让无参读多了 ≤68 次 I/O，未做基准）。
3. **真实 DSH E2E**：headless / 隔离 `v2web` 已跑通（含 lab、含卸载/恢复回滚）；v2.1.0 的 **toolset 只读探测 + 派生件已真机复测**（2026-10-30，见上）；**仍未真机验**：`shadow_toolset` install 真执行、forget 陈旧类、WSL 远端；日常 `desktop` profile 已写入但**需重启 Electron** 生效。
4. ~~**npm publish**~~：**已发布到 npm**（首个版本 `3.0.13`，2026-11-25；当前 `latest` 用 `npm view dsh-shadow version` 查，本文不手写）。注意账号侧的发布路径是 **staged publishing**：`npm stage publish` → 在 npmjs.com 批准（2FA proof-of-presence）→ 版本才上线；本机 token 只能暂存，`npm approve` 走不了无人的路。包名首次发布时 registry 会留一个 `0.0.0-stage` 占位版本（正常现象）。
5. **v1→v2 配置映射**：MIGRATION 写了映射表，`contract/config.ts` 尚未实现 v1 键兼容 warn。
6. **自动召回 auto-recall**（`adr/0018`/`adr/0023`）：**已实现 + 真机已验证 + 无开关常开**（`autoRecall.limit` 仍限 1..5）；文件探针显示 `text()` 每步被调用、turn-stopping 后 `cache-refreshed cards=1`、下一轮 `text() injected … hintChars=140`。远端工作区（WSL 9P/SMB）的任务卡刷新不阻塞 `turn-stopping`：按工作区后台单飞重建 + 5 分钟 TTL 复用（`e2e/remote-cards.test.ts` 守）；写线找旧线时先按 `--<lineSlug(session)>--<lineSlug(entry)>.md` 文件名筛选，不逐个读取无关会话的线。
7. **代码检索**（`adr/0019`/`0020`/`0021`/`0022`/`0023`）：**阶段 1** `search_code`、**阶段 2** tree-sitter 符号、**阶段 3** 向量检索均已接入且**无开关**；**Cursor 式索引**（语法块 + 增量刷新 + trigram 候选 + BM25）与**本地神经向量**（`Xenova/multilingual-e5-small`，q8；失败回落哈希）已实现。HTTP embedding 仍不可用（网关 500）。

### 注入点消耗读数（2026-12-11 · `adr/0041`）
- 起因：上一轮量出「一个会话被自动召回注入 828 次、去重仅 12 种标题，`recall_shadow` 全程只调 1 次」——
  注入物退化成常量横幅，而此前**没有任何读数**能发现这件事。
- 机制：`InjectionTracker` 在内存里按会话累加（注入面 / 次数 / 字符 / 主题读次数 / 消费前字符），
  `session/flush` 与 dispose 时**每会话一行**写 `<ws>/.shadow/telemetry/injections-<date>.jsonl`。
- 读数：`node tools/injection-stats.ts <ws> [--json] [--days N]`；判据是**单会话 100+ 次注入 / 0 次主题读**（横幅化）。
- 边界：只在 flush 落盘（崩溃丢本轮，可接受）；消费率低 ≠ 注入有害；`cross-section` 暂不计入。

### 冷启动简报 + `shadow_brief`（2026-12-17）
- 新工具 `shadow_brief(query, limit?, max_tokens?)`：一次返回当前会话接力、相似过往段、代码定位（只读已有索引；未建时明确“未就绪”）、证据与缺口。
- 冷启动简报：新会话（`agent/created` source=startup、非 side/rewind/fork、无前文）首轮或 `compaction/end`（无 error）后的下一个 enter step，经 `agent/pre-step` 注入一次 user-role 消息；resume/side/fork/子代理默认不注入；新会话首轮旧 auto-recall 整轮让位。配置 `brief.maxChars/maxSimilar/prepareWaitMs/scope`，无 enabled 开关。
- 污染防护（已并入 v3.3.1）：采集 `extractMessage` 只收 `source.kind` 为空或 `user` 的 user/message；`brief` 按旧数据信封 `Agent … sent a message:` 排除子代理卡；`parse`/`brief` 过滤「此处保留前 N 字）」截断残片；工具/卡匹配默认 `minMatched=2`、代码快照要求 ≥2 term 或强 ASCII 标识符；`settledAtoms` 排除刚采集的用户点，接力不自回声；`loadLines`/`lineSignature` 有界并发 8 用于 brief 预载，默认 500ms 在 657 行真实语料 headless 探针已能注入（752 字，7.5s 完成）。
- 独立 brief 遥测（不并入 ADR-0041 `InjectionSurface`）：`BriefTracker` 记冷启动/压缩的 attempted/injected/skipped（原因）/chars 与 `shadow_brief` 调用的 ok/failed/chars；落 `<ws>/.shadow/telemetry/brief-<date>.jsonl`，turn-stopping / session/flush / dispose 时汇总。**写入使用会话 `sandboxPolicy` 的 fs**（无 policy 的 `baseFs` 在真实桌面宿主被拒写；e2e 用 policy-enforcing fake fs 做反向断言）。
- 读数：`node tools/brief-eval.ts --sessions-dir <...> [--first-turn] [--ws <ws>] [--json]`（单语料观察）；配对 A/B 用 `--control-dir <旧版日志目录> --treatment-dir <新版日志目录>`（按规范化 user prompt 哈希配对，输出 steps 差的 bootstrap 95% CI 与符号检验）。`steps`=assistant/message 次数，只统计带 `source.kind='user'` 的回合；不使用模型评审。
- 真实 A/B pilot（2026-12-17，DSH 0.3.0-rc.3 headless，同一 magpie `workbuddy/deepseek-v4.1-flash`；control=git HEAD v3.2.3，treatment=当前工作树；4 个单轮记忆问答、每 arm 4 个新 session、657 行/9.5MB `.shadow/lines` 真实语料）：steps 均值 9.75 → 2.5（-74.4%，配对均值差 -7.25、中位 -6.5，bootstrap 95% CI [-11.25, -4]，4/4 fewer，符号检验 p=0.125）；tools/turn 13.75 → 2.75。**护栏未过**：人工检查 treatment 3/4 正确 vs control 3/4；treatment T4 输出是 9006 字 `<analysis>` 上下文总结而非最终回答。**默认配置前置发现**：`brief.prepareWaitMs=500` 在该 657 行真实语料上 `not_ready` 跳过；treatment 改用文档允许的 2000ms 后 4/4 注入。结论只能写“pilot 步数信号值得继续，样本 n=4、质量未过、不可宣称有效/减半”。报告：`D:\project\dsh1\_reports\brief-ab-2026-12-17.md`（JSON 同目录）。
- 真实 A/B **复测**（污染修复后，同日，同 4 条 prompt、control=`v3.2.3` worktree、treatment=当前工作树；两端默认 `prepareWaitMs=500`；语料 658 行/10MB；独立 DSH_HOME、新 workspace）：steps 均值 **4.5 → 5.5（+22.2%）**，配对均值差 +1.0、中位 +1.5，bootstrap 95% CI **[-1.75, 3.25]**，1/0/3（更少/平/更多），符号检验 p=0.625；tools/turn 5.0 → 5.0；完成率均 4/4。treatment 冷启动简报 **4/4 注入**（738/752/1099/923 字，默认 500ms），无截断残片/子代理卡；但 `shadow_brief` 调用 **0/4**（control 0/4）。人工检查 treatment 4/4 正确 vs control 3/4（control T1 检索失败）。**上次 -74.4% 未复现**，本次无可辨别的步数收益；样本 n=4，不能宣称减半。报告：`D:\project\dsh1\_reports\brief-ab-rerun-2026-12-17.md`（JSON/8 份回答同目录）。
- Review 修复（已并入 v3.3.2；`npm run verify` **110/110**，docs/README 预算恢复 12KB）：① brief 工具改为**分节降级**：记忆载入失败只标第 1/2 节，仍返回代码/证据，四节固定输出；② 冷启动/工具渲染逐条装箱并自报“已按预算/上限省略 N 项”；③ 预载在本地有索引时用**只读连接**读取 meta（不建库/不迁移/不写），与 runRead 的 archived/compacted/stale/pin 过滤同口径；索引存在但 meta 不可读 → 预载显式失败、不注入；④ `metaOf` 异常不再吞成空（工具返回 err），`lineErrors`/warnings 进输出；⑤ 遥测 flush 抽成 `flushBriefTracker`，写失败返回给组合根记 `brief.telemetry` Signal 与 debugLog，不空 catch；⑥ 弱匹配谓词抽到 `domain/bm25.ts` 共用；常见英文词不再享受单命中通过，连字符/下划线/驼峰/含数字标识符仍强匹配；⑦ `code-snapshot` 单测移到 `test/e2e/`；提案文档源码引用改符号名、同步已发布状态与 capture 范围。
- 真实语料单口径基线（2026-12-15..16 的 dsh1 历史日志，排除进行中会话）：36 个用户回合/3 sessions，steps 均值 28.19、中位 20、p90 64，tools/turn 29.39，auto-recall hint 回合 30，completion 88.9%；无 brief 注入（说明线上尚未加载新版或未重建）。这只是基线，不是 A/B 的 control。
## 关键数字（可重放）

```powershell
npm run verify                 # typecheck + 全量测试 + layers + docs（数字以输出为准）
node tools/corpus-bench.ts 1000
node tools/corpus-bench.ts 8000
node tools/migrate-v1.ts --from fixtures\oracle-v1\corpus --dry-run
node test/parity/topic.test.ts
```

- 核心 schema：`read_shadow` 的 input 契约在 `src/surface/tools.ts`；lab 51 mode 的 input 契约在 `src/lab/schema.ts`（参数/计数以源码为准，不手写）。
- 测试：unit + failure + parity + e2e，文件数与通过数以 `npm run verify` 输出为准。
- 派生件：无参读最多 68 个派生文件（材料卡 24 · 纪要 8 · Episode 12 · abstract 24），内容不变不写。
- 工具集台账：107 条（provider 2 + reference 105）· 17 分类。
- 真实语料：168 atoms、0 解析失败（只读 dry-run；未 in-place）。
- 8k 合成：query 106ms（目标 ≤300ms）。

## 已知边界

- DB-first 默认按**文件名集合**判断新鲜度；原地改已有 atom 内容用 `index.verify:"full"`（size/mtime）或删 SQLite 重建。
- 读路径会写 telemetry（query-log/hits，默认开；`telemetry.*` 可关）；atoms 与 curated source 不改。
- 合成 oracle 的 topic 排序有 3 条已知偏差（q02/q07/q10），见 PARITY §4.3。
