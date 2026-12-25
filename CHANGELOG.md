# CHANGELOG

本文件覆盖每个发版；历史在 git tag（ADR-0012）。迁移步骤见 [docs/v2/MIGRATION.md](./docs/v2/MIGRATION.md)，当前实现状态见 [docs/v2/STATUS.md](./docs/v2/STATUS.md)。

## [3.3.5] — 2026-12-25

**README 精简与配图**
- `README.md` 由 139 行 / 11,994 字节压到 85 行 / 6,123 字节（−48.9%）：保留 30 秒上手、四层投影、读写与跨工作区、11 个工具速查表、已知边界与文档索引，细节下沉 `docs/v2/`。
- 新增 `assets/`：深色横幅 `banner`、四层投影图 `projection`、读写与跨工作区数据流图 `architecture`；各带 WebP（README 引用）与 SVG 矢量源，`package.json#files` 加入 `"assets"` 使随包发布。
- 文档门 `tools/docs-check.ts` 的 README 预算由 12,000 收紧到 6,500 字节，防止再膨胀。
- 顺手校准旧 README 的过时表述：事实抽取/宽松召回/`forget.auto` 默认值按 `src/contract/config.ts` 对齐；"11 个工具"与 `makeCoreTools`（10）+ `makeLabTools`（1）核对一致。无运行时行为变更。

## [3.3.4] — 2026-12-24

**运行时 Node 下限对齐 DSH Desktop 宿主**
- `engines.node` 由 `>=26` 放宽为 `>=24.22.3`：DSH Desktop 0.4.0-alpha.1 的 Electron Node 为 24.22.3；实测 `import dist/index.js` 成功、`node:sqlite` 的 `DatabaseSync` 可用、插件 active。开发/验证基线仍保持 Node ≥ 26。

**远端工作区任务卡刷新不阻塞回合收尾**
- 自动召回任务卡刷新：本地工作区仍在 `turn-stopping` 内同步完成；远端工作区（WSL 9P/SMB）改为按工作区后台单飞重建 + 5 分钟 TTL 复用，完成后回填所有等待会话；失败保留旧缓存并写调试日志。新增 `test/e2e/remote-cards.test.ts`。
- 写线找旧线时先按 `--<lineSlug(session)>--<lineSlug(entry)>.md` 文件名后缀筛选，避免在 WSL/9P 上逐个读取无关会话的线文件。

**兼容下限抬升：DSH `^0.4.0-alpha.1`**
- `engines.dsh` 由 `>=0.3.0-rc.2` 改为 `^0.4.0-alpha.1`（下限 = 本机运行版本，实机验证：插件 active、写线/自检/召回正常）。
- 依据：0.4.0-alpha.1 升级指南逐条对读（`agent-carrier`、`cordis-event-options`、`cordis-associate-colon`、`job-registry-detach`、`workspace-environment` 等），本插件只使用两参数 `ctx.on`、未引用被移除的导出，无断裂面；README / DETAIL / AGENTS 兼容口径同步。

## [3.3.3] — 2026-12-18

**修复：WSL 执行宿主下 shadow 工具不可用 + 跨工作区路径召回（2026-12-18）**
- 工具宿主：所有 dsh-shadow 工具注册时声明 DSH `host: "independent"`（读的是会话 cwd 对应的本地 `.shadow`；shell 被路由到 WSL 不等于影子记忆在 WSL）。修复 `session-6be01bcc`（WSL 执行宿主 `wsl-debian-u8-1`）里 `shadow_brief` 两次 `HOST_UNSUPPORTED`、以及同类工具在 WSL 会话全部不可用的问题。
- 提示与文案：`shadow_brief` 明确“只查当前工作区，不查跨工作区根”，跨仓库/其它工作区用 `recall_shadow` / `read_shadow({topic})`；空“相似过往段”文案同步提示。系统提示把“当前工作区”说清楚。
- 跨工作区 recall：`MAX_ROOTS` 8→50、`MAX_CHARS` 1600→2400；含中文、强 ASCII 标识符或路径意图词的查询（`wantsDeepCrossScan`）深扫 2000 atoms / 最近 64 条线文件（其他查询仍 400/200 + 16）；跨根按 IDF 加权的 `aLayerScore`（locator 优先，其次命中词 IDF 权重 → 命中词数 → 最长词/整句 → 源分）全局排序，避免后面的根被前面泛词命中挤出 2400 字预算。真实 18 根复现：`u8-workspace-dev Webapps-11.0 前端 仓库` 命中 OpenAPI-Gateway 的前端路径；`shadow_brief` 仍保持只读当前工作区。
- 路径线索（`frontend code path` / “前端代码路径”）：路径类查询额外按“查询主体词（前端等）+ 原文具体路径 + 已登记工作区根（优先跨根引用、代码文件而非 HTML 报告）”定位一份 `locator` 命中，排在最前并用「路径线索」标签展示。实测从 `D:\U8\2026任务待办\1217 db` 查 `前端代码路径`（不切词、去掉当前 dsh1 根避免自污染）：第一条即 `OpenAPI-Gateway` 的 2026-12-11 记录，给出 `D:/U8/u8-workspace-dev/Webapps-11.0/src/components/bus-units/file-preview/file-preview.vue`；同页还给出 `local-workbench` 的 `Webapps-11.0` 根路径。
- 泛化（不只为“前端代码路径”）：新增 `expandQueryTerms`，中文连续段（≥3 字展开 CJK 2-gram、2 字保留，混合 token 如 `Webapps-11.0前端代码路径` 也处理；不再依赖空格分词），用于跨工作区召回；本地 `topic/query` 仍走既有词面 + BM25 兜底（不破 parity）。`wantsDeepCrossScan` 对任何含中文的泛化问句（含“字体”这类 2 字主体词）也做深扫，不再只限路径/标识符。测试加入不切词的非路径问题“拖拽最后怎么处理”，要求主体词命中优先于只命中“最后/处理”的无关记忆。词面同义改写、多个根里泛词竞争的极限仍受限于词面打分。
- IDF 主体词优先：跨根候选先收集，按查询词在全部已读候选中的全局文档频率算 IDF，再按 `aLayerScore`（命中词 IDF 权重 → 命中词数 → 最长词/整句 → 源分）排序；罕见主体词（如“拖拽”）不再被多个根都出现的“最后/决定/保留/删除/处理/情况”等泛词压过。单测加入 60 条泛词噪声 + 1 条主体词记录，验证罕见词胜出。
- A 层 + n-best 契约（两步走第一步）：`crossWorkspaceRecall` 每根保留 `CROSS_NBEST_PER_ROOT=5` 条候选，返回 `candidates`（全局最多 40 条），每条带可审计 `features`（`idfWeight / matchedCount / longestHit / locator / phraseHit / sourceScore / aScore`）；`aLayerScore` 明确定为便宜的纯词面重排。展示 `hits` 仍按每根 `perRoot`（默认 1）从 A 层结果里取，旧契约不变；新增 `test/unit/cross-recall.test.ts` n-best/A 层断言。
- memory embedding 第二路重排（第二步，目前仅 bench 研究路径）：新增 `src/engine/read/cross-rerank.ts`，在 n-best 前 24 条上做语义重排，按 RRF 与 A 层融合；只接受 `neural:`/`http:` 真语义 embedder，`local:hash` 及未知实现拒绝；locator/路径线索保持最前，`semantic` 分数和 `rerank` 账本写进结果，成功与回退输出都注明“原文、句柄未改”。任何 embedding 失败回退 A 层顺序并在输出披露，不静默。该路径未接入默认 surface 召回（见下）；真机 `e5-small` 实测（17 个历史根，查 `前端代码路径`）：24 条 n-best 重排，首条仍是 `OpenAPI-Gateway` 的 `D:/U8/u8-workspace-dev/Webapps-11.0/src/components/bus-units/file-preview/file-preview.vue`，冷启动约 12.4s；新增 `test/unit/cross-rerank.test.ts` 覆盖语义重排/失败回退/哈希拒绝。`npm run verify` 111/111。
- embedding 超时守卫：第二路默认总预算 `DEFAULT_RERANK_TIMEOUT_MS=5000`（`crossWorkspaceRecall({rerankTimeoutMs})` 可调）；超时立即返回 A 层顺序并在输出披露，后台推理继续、结果留给后续查询的进程内缓存；`rerank.timedOut` 可审计。单测覆盖慢模型 30ms 预算立即回退。
- 下限守卫 + 真实对比：语义重排保留 A 层 top1（`rerank.guard="top1"`），不允许把已有 top1 挤下去。新增 `tools/bench-cross.ts` 与 29 条外置真实探针（3 条手工核验 + 26 条来自真实 goal/用户消息，18 个根，排除 dsh1）做 A-only vs A+embedding 对照：未加守卫时 top1 89.7%→79.3%（3 条被语义挤掉）；加 top1 守卫后 top1 保持 89.7%，recall@nbest 同为 93.1%，错根 top1 同为 2/29，零命中同为 0，但 p50 473→2142ms、p95 953→3089ms，29 条中语义实际使用 28 条、无超时。**该探针集上未测到下限提升，只测到延迟成本**，因此语义重排仅保留在 bench 研究路径，未接入默认 surface 召回（不提供功能开关，ADR-0023）；n-best/A 层继续作为默认召回。
- 自动发现上限修复（2026-12-18）：`discovery.maxRoots` 默认 5 → 24 → **50**、上限 50（用户要求）；`cross.ts` 的 `MAX_ROOTS` 同步 24 → 50，避免自动发现放开了、跨区召回仍截到 24。旧默认只展开 5 个新鲜根，实际把 OpenAPI-Gateway 等历史根挡在跨区召回之外。重新用默认零配置（`1217 db` 工作区、自动发现）复测：发现 17 个根、OpenAPI-Gateway 在列，`前端代码路径` 的跨区段直接给出 OpenAPI-Gateway 的 Webapps 文件路径（同时仍有 dsh1 当前讨论线的路径线索，属于新鲜的元讨论，不是替代证据）。`staleDays=30` 不变（本次跳过 1 个 >30 天未写根）；新增 discovery 单测锁默认 50 且 6 根全展开。
- 测试：`test/unit/cross-recall.test.ts` 增加 10 根 + 500 近期噪声 atom + 旧目标 atom 的深扫/全根/全局排序断言；`test/e2e/brief.test.ts` 断言 core/lab 工具注册均带 `host:"independent"`。

## [3.3.2] — 2026-12-17

**修复：v3.3.1 双轴 review 发现（2026-12-17）**
- 规范门：README 恢复 ≤12KB（`docs-check` 预算 12500→12000，README 压回 11,997 字节）；`code-snapshot` 单测移到 `test/e2e/`（unit 层不再用 fs）。
- 失败可见：`flushBriefTracker` 抽出并返回写失败项，组合根记 `brief.telemetry` Signal / debugLog；预载在本地有索引时用只读连接读 meta（不建库/不迁移/不写），与 runRead 的 archived/compacted/stale/pin 过滤同口径；索引存在但 meta 不可读时显式失败、不注入；`metaOf` 异常不再吞空；`lineErrors`/warnings 进入冷启动和工具输出。
- `shadow_brief`：记忆载入失败时按节降级（仍返回代码/证据，四节固定）；冷启动/工具渲染逐条装箱，超预算自报“已按预算/上限省略 N 项”；常见英文词不再当强标识符，连字符/下划线/驼峰/含数字标识符保留；弱匹配谓词抽到 `domain/bm25.ts` 共用。
- 文档与测试：提案源码引用改符号名、同步发布状态与 capture 范围；`test/failure/brief.test.ts` 增加按节降级、meta 不可读、遥测失败可见断言；`test/unit/brief.test.ts` 增加强弱标识符、固定四节、告警可见、预算省略断言。`npm run verify` **110/110**。

## [3.3.1] — 2026-12-17

**修复：brief 污染防护（2026-12-17）**
- 来源：采集层 `extractMessage` 只接受 `source.kind` 为空或 `user` 的 `user/message`（runtime-context / agent-message / compact-checkpoint 等不再进「用户」面）；读侧 `domain/brief.ts` 仍按文本识别旧数据里的 `Agent … sent a message:` 信封，只有子代理消息的卡不再生成/排序/当接力。
- 截断残片：`domain/text.ts` 新增 `isTruncationFragment` / `stripTruncationTail`；`parse.ts` 的 `addDecision` 与 `brief.ts` 的决策/摘要/结果/教训统一过滤「此处保留前 N 字）」等采集截断标记。
- 相关度：`rankSegmentBriefs` 默认 `minMatched=2`（强 ASCII 标识符可单命中）；`shadow_brief` 工具不再用 1 个弱词命中；`searchCodeSnapshot` 要求 ≥2 个 term 或一个强 ASCII 标识符，无关查询不再返回代码噪声。
- 预载：`loadLines` / `lineSignature` 支持有界并发（默认 1 不变）；`brief/snapshot.ts` 传 `lineConcurrency: 8`。真实 657 行 / 9.5MB 语料在默认 `prepareWaitMs=500` 下隔离 headless 实测注入成功（752 字，7.5s 完成；此前 500ms 为 `not_ready`），默认值不改。
- 接力自回声：`settledAtoms` 只保留有助手输出/动作的点；`shadow_brief` 的「当前会话接力」与 compaction 注入都只用 settled 原子，`mostRecentSegment` 要求 card 有 assistant record 且有人类 prompt；当前刚发的用户点不再回显为历史。
- 测试：`test/unit/brief.test.ts` 增加子代理信封/截断残片/当前轮自回声/extractMessage source 过滤断言；`test/unit/code-snapshot.test.ts` 增加弱匹配过滤但强标识符仍命中的断言。`npm run verify` 110/110 全绿。
- 复测（同日、同 4 条 prompt、control=`v3.2.3`、treatment=修复后工作树、两端默认 500ms）：steps 4.5 → 5.5（+22.2%，bootstrap 95% CI [-1.75, 3.25]，p=0.625），tools/turn 5.0 → 5.0；treatment brief 4/4 注入、无残片/子代理卡，但 `shadow_brief` 调用 0/4；人工检查 treatment 4/4 正确 vs control 3/4。**上次 -74.4% 未复现，本次无可辨别的步数收益**。报告：`D:\project\dsh1\_reports\brief-ab-rerun-2026-12-17.md`。

## [3.3.0] — 2026-12-17

**新增：`shadow_brief` 一次取全 + 冷启动简报（proposal v2 落地）**
- 新工具 `shadow_brief(query, limit?, max_tokens?)`：一次返回本会话接力、相似过往段、代码定位（只读已有索引；未建索引显式“未就绪”，不 walk/不写索引/不跑 embedding）、路径证据缺口；不抢占旧 `read_shadow` 的 mode。
- 新配置 `brief`（`maxChars` / `maxSimilar` / `prepareWaitMs` / `scope`，无 enabled 开关）：真正无前文的新会话首轮或 `compaction/end`（无 error）后的下一个 enter step，经 `agent/pre-step` 注入一次 user-role 冷启动简报；resume / side / fork / 子代理默认不注入。
- 预载走轻量只读 `atoms ∪ lines`（不经 `depsFactory`、不开 SQLite、不写注册表/selfcheck），后台执行，`agent/created` 不被 I/O 阻塞。
- `lastUserBySession` 只接收 `source.kind==='user'`，防 runtime-context / latest-reminder / 自身简报污染旧 auto-recall；新会话首轮旧 auto-recall 整轮让位到 `turn/end`。
- 简报按 `SegmentBrief`（线 / 连续段）切分，不再用 `goal || entry` 形成工作区大卡；复用 `computeForgetting`、`cleanRetrievalAtoms`、`supersededBy` 读面过滤。`shadow_brief` 不写 atoms、不调 LLM；路径 `✓` 只表示存在，决定/结果标“记录/模型自述”。
- 测试：`test/unit/brief.test.ts`、`test/unit/code-snapshot.test.ts`、`test/e2e/brief.test.ts`、`test/failure/brief.test.ts`；schema/工具计数门更新（core 10 / 总 11，core schema 预算 7800）。

**P2：独立 brief 遥测 + `brief-eval` + 真实 A/B**
- 独立 `BriefTracker`（`src/engine/telemetry/brief.ts`）：与 ADR-0041 的 `InjectionSurface`/`consume` 完全分离；记录冷启动/压缩的 attempted / injected / skipped（原因）/ chars 与 `shadow_brief` 的 calls / ok / failed / chars；不记录 query 原文。落 `<ws>/.shadow/telemetry/brief-<date>.jsonl`，在 turn-stopping / session/flush / dispose 时汇总；写入使用会话 `sandboxPolicy` 的 fs（无 policy 的 `baseFs` 在真实桌面宿主会被拒写，e2e 增加行为级反向断言）。
- `tools/brief-eval.ts` + 纯函数 `src/engine/brief/eval.ts`：解析真实 `session.v4.jsonl.zstd`，按带 `source.kind='user'` 的全用户回合重算 steps（assistant/message 次数）、toolCalls（tool/call，缺失回退内容块）、reasoningBlocks、`shadow_brief` 调用、brief 注入、旧 auto-recall 提示；单语料按是否注入分组并强制声明“观察性”；配对 A/B 按规范化 prompt 哈希配对，输出配对差、确定性 bootstrap 95% CI、符号检验；支持 `--first-turn` / `--cwd` / `--since` / `--until` / `--ws`（遥测合并）/ `--json`，不调用模型。
- 测试：`test/unit/brief-telemetry.test.ts`、`test/unit/brief-eval.test.ts`、`test/e2e/brief-eval-cli.test.ts`；e2e brief 增加真实注入/跳过/工具调用的遥测落盘断言；不使用真实个人语料做夹具。

## [3.2.3] — 2026-12-15

**兼容下限抬升：DSH ≥ 0.3.0-rc.2**
- `engines.dsh` 从 `>=0.3.0-rc.1` 抬到 `>=0.3.0-rc.2`（本机宿主已是 0.3.0-rc.2，实机验证：写线/自检/召回正常）。
- 依据：0.3.0-rc.1、rc.2 两份升级指南只动 Computer use（`cua-bundle-retired`：`@deepseek-ai/dsh-cua-bundle` 及其导出配置移除；`cua-native-cleanup`：CUA 包目录迁移导致 `make clean` 中止），与本插件零接触（本仓 `cua` 字样仅在文档/索引里）。
- 同批：`dsh-remote-wsl` 0.12.7 与 `dsh-kit` 6.2.4（profile 里 link 的 `D:/project/github-repo/git/dsh-kit`）也抬到 `>=0.3.0-rc.2`；`dsh-kit` 上一版 6.2.3 漏改了仓根 package.json 与根 README 版本行，版本一致性门实测报错，本次一并修到 6.2.4。

**修：宿主 fs 调用的 `sandboxPolicy` 漏传（"能写不能删"，ADR-0048）**
- 症状（rc.2 实测）：`read_shadow(shadow-manifest)` 报 `registry 自注册失败：已复制但删除源失败（无权访问）` + `selfcheck fail · 临时文件回收失败 7 次`；`~/.dsh-shadow/roots` 里 6 个 `.tmp` 与同名 `.json` 内容/mtime 一致。
- 根因：契约里 `deleteFile(target, expected?, signal?, sandboxPolicy?)` 是**第 4 参**、`moveFile(source, destination, options, signal?, sandboxPolicy?)` 是**第 5 参**；`HostFs` 这两处都没传（而 `writeText`/`appendText` 一直传）⇒ 写被允许、删/移按宿主默认策略（工作区围栏）拒绝 ⇒ 工作区外的用户级账本删不掉。
- 修法：`src/store/host-fs.ts` 两处按契约位置补 `this.policy`；读侧（`readText`/`stat`/`listDir`）契约无 policy 参数，保持原样。
- 兜底：新增 `pruneRegistryTmp()`——每次注册成功后清账本目录里 **超过 1h 的 `*.tmp`**（新鲜的不动、`.json` 不动、删不掉计数不抛）。
- 断言：`test/unit/host-fs.test.ts` 钉住 policy 的第 4/5 参位置；`test/unit/registry-prune.test.ts` 钉住"只删过期 .tmp"。
- 现场清理：已删除历史 6 个 `.tmp` 与 lines 的 1 个写线残骸（清理前 `.tmp=6` → 后 `0`，账本 11 条完好）。

**修：`DIR_BLOAT` 误报（total 用了清扫前的快照数）**
- 症状：`read_shadow` 报 `.shadow/lines 条目 5490 个`；实际目录只有 637 个文件（636 md + 1 tmp）。
- 根因：`sweepLineTmp` 的 `total` 用 `listDir` 快照（清扫前）算 ⇒ 刚删掉 4853 个旧 tmp 后仍然把 5490 当"当前规模"报出来（637 + 4853 = 5490，正好对上）。同时把"条目"改成可复算的量纲"顶层文件数"。
- 修法：`total = 快照文件数 - removed`（清扫后的真实文件数）；抽出通用 `sweepTmpFiles(fs, dir)`；注册时顺带清 `.shadow/indexes/*.tmp-*`（12-15 现场有 9 个 selfcheck.json.tmp-* 残骸，同一根因遗留）。
- 断言：`capture-write-line.test.ts` 增加 `swept.total === 2`（3 个文件删 1 个后）。


## [3.2.2] — 2026-12-12

**兼容下限抬升：DSH ≥ 0.3.0-rc.1**
- `engines.dsh` 从 `>=0.3.0-alpha.1` 抬到 `>=0.3.0-rc.1`（本机在 0.3.0-rc.1 上实机验证：写线/自检/跨根召回均正常）。
- 同批：`dsh-remote-wsl`、`dsh-kit` 同步抬到 `>=0.3.0-rc.1`（本地三插件保持同一兼容基线）。

**写线止血（ADR-0046）**
- `capture.writeLine` 读 `fs.atomicRename`：无原子 rename 时直写 + 回读校验；rename 失败时**删 tmp → 回退直写 → 回读**，不再丢这一回合的记忆。
- `HostFs.rename` 在 `moveFile` 失败时回退 copy→verify→unlink；新增 `sweepLineTmp`（清扫 >1h 的 `.tmp-*`）与 `.shadow/lines` 目录规模告警。
- `turn-stopping` 的 flush 失败改为 `signals.note` + debug（此前被丢弃，事故静默 11 小时）。
- 写文件收成 `store/fs.ts` 的 `writeTextAtomic`；新增静态门 `npm run audit:fs`（`.rename(` 必须消费 `atomicRename`/标 `fs-rename-ok`；`.unlink(` 必须判断 `canUnlink`/标 `fs-unlink-ok`）。

**可观测性补强（2026-12-12 晚，压测后）**
- 索引打开计时：首次读记忆时同步打开 SQLite，>800ms 发 `signals.note("index","SLOW_OPEN")`（local-workbench 的 index.sqlite 已 11.6MB）。
- 临时文件回收失败计数：`store/fs.ts` 记 `orphanTmpWrites`，自检上报 `orphans`，>0 记 warn —— 用于判断宿主 `unlink/deleteFile` 是否真的生效。
- `sweepLineTmp` 阈值 1h → **10min**：残骸是「刚写失败」的证据，留太久只会让目录膨胀。
**插件自检（ADR-0047）**
- 每工作区 10 分钟把能力位、`.shadow/lines` 的 md/tmp 计数、最新线时间、本进程 flush 成败打成 `.shadow/indexes/selfcheck.json`（verdict + reasons + actions）。
- 判定：`tmp>0` 或「本进程 0 成功 / N 失败」⇒ fail；无 unlink / 目录 >2000 条目 / 写过却无线 ⇒ warn。落盘为主载体（重启后仍可查）。
- 真机读数：`selfcheck ok · lines md=635 tmp=0 · rename=yes unlink=yes`。

**数据恢复**
- 事故期间 46,210 个 `.tmp-*`（~475MB）已隔离到各工作区 `.shadow/.trash/lines-tmp-20261212/`；其中 1,216 条线已还原（冲突 0、坏件 0）。


## [3.2.1] — 2026-12-12

**DSH 0.3.0-alpha.1 实机复验 + 兼容下限抬升**
- `engines.dsh` 由 `>=0.2.2-rc.5` 抬到 **`>=0.3.0-alpha.1`**：下限取实测通过版本（ADR-0038 口径不变，
  仍只写 `engines.dsh`、不写 `dsh.compatibility.dshReleases`）。
- **修 `HostFs` 对 0.3.x `fs` 契约的适配（真实降级，不影响加载）**：0.3.0-alpha.1 的 `fs` 服务契约只有
  `moveFile` / `deleteFile`，没有 `rename` / `unlink`（也没有 `mkdirp`）。旧实现按 `unlink`/`rename`
  探测能力 ⇒ `canUnlink=false`：归档只告警“热文件保留（物理删除需宿主提供 unlink）”，**永不删除**；
  `rename` 退化为 copy 后 `unlink` 失败（目标已写、源仍在 ⇒ 归档副本与热文件重复）。
  现改为优先走 `moveFile` / `deleteFile`；`moveFile` 返回 `sourceDeleted:false` 时按
  “已发布目标但保留源”显式失败，不当成功。`mkdirp` 无契约方法时仍为「无需动作」，
  依据是宿主的写入/移动由 `dsh-util-file-operations` 先 `fs.mkdir(recursive)` 建父目录（写失败会显式报错）。
  测试：`test/unit/host-fs.test.ts` 新增 0.3.x 形态 fake（只有 moveFile/deleteFile）与“部分成功不报成功”两条。
- 复验依据：运行中宿主 `Runtime.getVersion()` = `0.3.0-alpha.1`（`cordis_inspect`），插件仍以 duck-type
  方式挂载；按 0.2.2-rc.5 → 0.3.0-alpha.1 的五组升级指南逐条对读它用到的宿主面——服务
  `tools` / `approval` / `systemPrompt` / `skills` / `fs` / `sandboxPolicy` / `workspaceRegistry` / `agents`，
  事件 `fs/observed` / `tools/result` / `goal/changed` / `session/event` / `agent/turn-stopping` / `session/flush`——
  签名与 payload 形状在 0.3.0-alpha.1 未变，无其它断裂；`npm run verify` 100/100。
- 未做：`Workspace.updatedAt` 在 0.3.0 是字符串，`Number(updatedAt)||0` 只影响发现排序的 freshest 判断
  （path/title 发现不受影响），本次不改。

**写线降级与残骸收尸（ADR-0046，事故当天修复）**
- 追加：写文件收成 `writeTextAtomic` 唯一入口（无原子 rename 直写+回读）；新增 `npm run audit:fs` 门（`.rename(` 必须消费 `atomicRename` 或标 `fs-rename-ok`），已进 verify；门扩到 .unlink( 需判断 fs.canUnlink 或标 fs-unlink-ok（12 处已交付）。
- 事故：DSH 08:09 升级到 0.3.0-alpha.1（fs 契约 `rename` → `moveFile`）后，写线全部失败且不清理临时文件：
  一天内 `.shadow/lines` 里留下 **46,210 个 `.tmp-*`（~475 MB）**，记忆一条没写进去，外部只表现为「对话极其缓慢」。
- 修：`capture.writeLine` 读 `fs.atomicRename`——无原子 rename 时**直写目标 + 回读校验**；rename 失败时**先删 tmp 再报错**。
- 修：`HostFs.rename` 在 `moveFile` 失败时回退 copy→verify→unlink（原来只在「没有 moveFile」时才走）。
- 修：`turn-stopping` 的 flush 失败改为 `signals.note` + debug，不再静默丢弃。
- 新增：`sweepLineTmp`（自注册时顺带清扫 >1h 的 `.tmp-*`；目录 >2000 条时报 `DIR_BLOAT`）。
- 测试：`test/unit/capture-write-line.test.ts`（无 rename 直写 / rename 失败收尸 / 清扫只删旧件）。
- 已把 46,210 个 tmp 移入各工作区 `.shadow/.trash/lines-tmp-20261212/`（可回退，未删）。
## [3.2.0] — 2026-12-12

**跨根读面并入线记忆（68f587a）**
- v3 只写 `.shadow/lines` 的根不再被判「没有记忆」：根判定改为 `atoms ∪ lines` 任一存在即可；
  之前 U8GRM、2026年终 这类只落线的根会在会话启动时被当成死根摘除（实测各 19/5 个线点），最近的对话因此不可召回。

**回合分段 + 材料提及 + 时间线（de8ad14）**
- capture 按 `classifyTurn`/`classifySegments` 分段；自然语言材料提及（《…》/xx文档|规范|手册|README|ADR|PRD）
  只进「信息(未核验)」，**不进** evidence/material 边（ADR-0039 D5）。
- `domain/timeline.ts`：时间线纯派生（只读、无 LLM/时钟/随机；边带 derivation/confidence）。
- 测试：capture-mentions / capture-segments / timeline。
**L0 延迟评审（ADR-0045）**——写入即生效的代价是「错判会先被用」，所以补一层**事后**同行评审，而不是先审后放。

- 新增 `shadow_review`：给 L0 条目打分 + **必填一句评语**（评语就是「哪些区域不成立」的差异说明，渲染在条目下）。
- 规则（全部机器执行）：**先写先可见**（0 票 = `unreviewed`，不设 pending）；**只有全部有效票都 <3 分才剔除**（`retracted`，求同存异：一个区域反对不算否决）；
  **2 个 ≥4 分的独立票即锁定**（`locked`，终局，此后不再接受评审）；**低分可被判「不合理」⇒ 该条直接 `passed`**（终局）。
- 独立性：作者不得自评、同一 `provider+model` 只算一票、无评语票作废。
- 修正 ADR-0044 的护栏口径：`verify` 是**可执行入口**，允许绝对路径（原先连它一起拒了，会把最该共享的能力入口挡在门外）；正文仍禁路径。
- 测试：`test/unit/global-review.test.ts`（状态机/算术）+ `global-review-store.test.ts`（持久化与状态迁移）；工具数 9→10、schema 预算 6600→7200。
- **未做**：评审参与率读数（多少条 `unreviewed`）、`retracted` 退回作者工作区。

**L0 全局记忆（ADR-0044）**——实测：7 个工作区 4908 个记忆点里，`jira` 220 处（218 在 local-workbench）、
`9222` 在 3 个区各一份（已重复持有）、而最该共享的入口 `providers.mts` 出现 **0 次**。缺的不是范围，是没有一层承担机器级能力。

- 新增 `shadow_promote`：把「跨工作区恒真」的知识（能力入口/机器约定/偏好）写进 `~/.dsh-shadow/global/entries/`。
  **准入由 DSH 的模型判断**（用户 2026-12-12 决定，不设人工闸），判断理由随条目落盘（`decidedBy:"model"` + `reason`）。
- 机械护栏（模型判断的下限）：禁含工作区绝对路径（离开工作区即失真）、`capability` 必须带 `verify`、
  同 `entry` 合并不追加、>200 条按 `updatedAt` 淘汰、每次写入留 `source` 可回退。**拒收显式可见**（不是静默失败）。
- 读路径：按主题读时追加 `## 全局记忆（L0）` 段，只做词面命中，每条带 `kind` + `verify` 供当场复核。
- 测试：`test/unit/global-memory.test.ts`（7 组）。**未做**：`9222` 这类跨区重复的「提升 + 删副本」、L0 定时体检。
## [3.1.0] — 2026-12-11

**跨工作区只读召回（ADR-0039）+ 自动发现（ADR-0040）**——起因是一条实测：工作区 A 的会话被要求「找 jira」，
而 `.shadow` 按会话工作区隔离，A 的 1972 个点里只有 1 个提到 jira，答案在另一个工作区的 218 个点里，
**读不到，不是没查**。用户随后要求「像 nacos 一样自动发现，让 DSH 协助」。

- **自动发现（默认开）**：`~/.dsh-shadow/registry.json` 用户级账本 —— 工作区读写记忆时自注册（10 分钟节流）；
  账本空窗时从 **DSH 自己的会话存储**（`session_projcache/sessions/*.json` 的 `record.identity.cwd`）补扫历史工作区（1 天一次，失败只计数）。
  读时按「新鲜度 = max(atoms 目录 mtime, lastWriteAt, lastSeenAt)」取前 `maxRoots`（默认 5），跳过 `>staleDays`（默认 30 天）、
  `.shadow/atoms` 不存在、`exclude` 命中的根；**每条跳过都在输出里说明**（ADR-0049）。
- **账本卫生**：OS 临时目录的工作区**不登记**（否则 e2e 测试会把 `%TEMP%/dsh-shadow-test/…` 脏条目写进你的真账本 —— 本机实测过）；
  读时**摘除已不存在的根**（best-effort，失败留一行 note）。
- **自查修正（rereview，同一条实现里改掉的）**：
  1. 坏账本**不再静默重建**：先挪到 `registry.json.corrupt-<ts>` 留证、新账本记 `rebuiltFrom`，挪不动就整笔失败（原来会拿「空账本 + 我这一条」覆盖别人的条目）；`updatedAt` 不再被塞标记文本。
  2. 账本写入**进程内串行化**（读→改→写 交错会丢条目）；跨进程仍 best-effort（无文件锁，ADR 里写明）。
  3. DSH 扫描的时间兜底原来**把文件大小当时间戳**（会得 1970 ⇒ 新根被误判过期），改为「拿不到 createdAt 就用现在」。
  4. `facts` 视图不再追加跨工作区段（与 soul/taste/direction 等同一处置）；跨根读缓存加 32 条上限。
  5. `docs/v2/STATUS.md` 里「仍不解决：跨工作区」改为指向 ADR-0039/0040（当前态文档不能留旧结论）。
  6. 发现源改成**两档**：首选宿主 `ctx.workspaceRegistry.list()`（契约级，Workspace 实体带 path/title/updatedAt），
     读到 ≥1 个可用根就**不再扫** DSH 私有会话存储；私有扫描降为「宿主没有该服务」时的兜底（也就不会因宿主改布局而失明）。
  7. e2e 测试不再触真账本（`discovery:{auto:false}`）：否则测试行为随开发者机器上的账本变化，属于环境相关 flaky。
- **二轮修正（2026-12-10，把「记账本」这件事做干净）**：
  1. 账本**改成一文件一写者**（`~/.dsh-shadow/roots/<sha1>.json` + `_meta.json`），从结构上消除「读→改→写」互相覆盖——
     不再需要跨进程文件锁，也不再靠「尽力而为」的串行化；旧单文件 `registry.json` 读时自动迁入。
  2. 账本条目新增 `atoms` 计数（只数文件，不读正文）。
  3. system-prompt 增加一段**静态清单**：「另有 N 个跨工作区只读记忆根已登记（label…）：本工作区没答案时先 `recall_shadow`」，
     账本 5 分钟缓存。**试过并放弃**「按查询词匹配路标词、逐轮注入一行」：slug 常等于工作区名，词频挑出的全是「提交/推送/fix」，
     而真正要提示的旧知识（11 月的 jira 记忆）不在最近 60/200 条里——本机实测两个窗口内 `jira` 都不出现。
  4. 单条坏条目只丢那一条并计入 `errors`（不再整本作废）；`readRegistry` 的 `errors` 供上层披露。
  5. 跨根读**并 lines 的口径收紧**：只有 atoms 少于 200 的根才并 `.shadow/lines`（v3 线记忆），
     大根不并——实测 5 个根无条件并 lines 会把一次跨根召回从 ~360 ms 拉到 ~1200 ms（已写进 ADR §6）。
  6. 旧单文件 `registry.json` 在第一次写入后改名 `.migrated-<ts>` 收口，不再每次读都提示「迁入」。
- **显式根仍然优先**：`memoryRoots: [{root,label}]` 永远参与、不占自动额度、不受新鲜度限制；形状坏/重复进 `warnings`。
- **只读 + 有界**：跨根只读最近 400 点（UNC/网络根 200 点）、每根 1 条、总 1600 字符，进程内 60 s 缓存；
  命中带 `label::atomRel` 句柄、只命中部分词时标「（只命中：…）」、宽松兜底标「（宽松匹配）」；根不可用点名 + `cross` Signal。
- 接线只在「按主题找东西」的读法上（`read_shadow(topic)` / `recall_shadow` / `shadow_query`）；system-prompt 会先报一次根来源构成。
- 测试：`test/unit/discovery.test.ts`（账本合并/坏件报错 · 自己/太旧/排除/无原子不参与 · 上限披露 · DSH 扫描补登 + 节流 · 可关闭）、
  `test/unit/cross-recall.test.ts`（默认态空串 / 显式与自动发现命中带句柄 / 零命中不注入 / 根不可用点名 / 坏配置不静默）。
- **本机实测（零配置）**：`discoverRoots` 255 ms 补登 8 个工作区；`read_shadow("jira 怎么访问")` 328 ms 命中
  `local-workbench` 与 `深深地凝望`（后者记着「唯一可程序控制的 Chrome = 9222 + `.chrome-jira-debug`」）。
- **未做**（如实）：跨根并入自动召回卡片（每轮读整根代价高，且自动召回另有无信息量卡片的问题）；ADR-0028 的 `userRoot` 持久化形态。

**注入点消耗读数（ADR-0041）**——起因：上一轮量出「一个会话被自动召回注入了 828 次、去重仅 12 种标题，
而 11716 条记录里 `recall_shadow` 只调了 1 次」。这类注入此前**没有任何消耗读数**：测试全绿、日志无错，
但没人知道它是被用上了还是被无视了（「绿着但没有判别力」）。

- `src/engine/telemetry/injections.ts`：`InjectionTracker`（note/consume/take，纯内存累加）+ JSONL 落盘 +
  解析/汇总。**每会话一行**写到 `<ws>/.shadow/telemetry/injections-<date>.jsonl`（不按步写，避免日志变噪声）。
- 口径：`consumed` = 注入之后发生的**主题读**次数（`recall_shadow` / `read_shadow({topic})` / `shadow_query`）；
  `charsBeforeConsume` = 那些消费前累计被灌入的字符量（消费时清零，注入次数不清零）。
- 接线：两个 prompt 面（自动召回、跨工作区静态清单）`note`；`depsFactory.onTopicRead` 触发 `consume`；
  `session/flush` 与插件 dispose 各写一次。写失败不阻塞会话。
- CLI：`node tools/injection-stats.ts <ws> [--json] [--days N]`——按注入面汇总 + **单会话「100+ 次注入 / 0 次消费」告警**；
  没有遥测目录时 exit 2 并说清原因（不是「0 次」）。
- 测试：`test/unit/injection-telemetry.test.ts`（累加/消费清零/无注入不写行/坏行计数/rollup）。
**时钟权威门（ADR-0042）**——同一天抓到的第二个实例：`discoverRoots` 用注入时钟写 `lastScanAt`、却用 `Date.now()` 做节流比较，
冻结时钟/宿主时钟偏移时**节流永不生效**（每次读都重扫会话文件）。这类缺陷不报错，只在某个时钟不同的环境里静默改判。

- 修：`scanDshSessions(fs, home, nowAt)` 接收注入时钟；`index.ts` 三处（注入汇总日期、自动召回 `todayStr`、
  `forgetColdLines` 的 `now`）统一 `systemClock`。
- 门：新增 `tools/audit-clock.ts` + `npm run audit:clock`，进 `verify`。判据故意窄——同时出现注入时钟标识与
  `Date.now()` 的文件里，未标 `// wall-clock-ok` 的行一律红（逐条打印 `文件:行 + 代码`）。
- 现状：扫描 230 文件 · 含时钟 5 个 · 已标记 8 处（TTL/耗时/临时文件名唯一性/展示时间戳）· 0 处未标记。
**单一事实源审计（ADR-0043）**——同一天第三次同型缺陷之后，按「同一件事不许两处各记一份」定向排查三类事实。

- ① **会话 cwd：已修**。修前读侧用活会话、写侧用缓存快照，两边不一致时会「记到 A 工作区、从 B 读」。
  新增 `domain/session-cwd.ts` 的 `cwdOf(live, cachedAgent, cachedSession)`，口径写死为**活会话 > agent 缓存 > session 缓存**；
  写侧 `resolveWsFor` 改走它（活会话与读侧同源）。标定：`test/unit/session-cwd.test.ts`。
- ② **活跃记忆集：确认单源**。判据只有 `domain/lifecycle.ts` 的 `computeForgetting`，唯一消费方是读路径
  （且用的是注入时钟的 `today`）。`scoreAtoms` 的 `stale` 属**展示层**，不并入活跃集判定。
- ③ **技能来源冲突：未决**（插件看不到别的 provider，`rank` 优先级属宿主契约）——写成「未决 + 触发条件」，不写成已解决。
## [3.0.14] — 2026-11-25

**口径与账本补齐版**（不改功能代码）。动机：3.0.13 已上 npm，但随包元数据与文档口径有多处不一致。

### 变更（兼容口径）

- `engines.dsh` 由 `>=0.2.2-rc.2` 抬到 **`>=0.2.2-rc.5`**：本机 DSH 实际为 0.2.2-rc.5，而 `engines.dsh` 是宿主
  **唯一真正校验**的字段（`plugin_manager` 以 `incompatible-version` 上报未满足项）。
- **不声明 `dsh.compatibility.dshReleases`**：在安装态 `app.asar` 里查该键 **0 命中**（`engines.dsh` 2 命中），
  属无效字段；不复制到本包（`dsh-remote-wsl` 里那份是装饰性元数据）。
- 新增 ADR-0038：npm 发布（staged publishing）与 DSH 兼容口径。

### 修复（文档 / 账本不一致）

- CHANGELOG **回溯补齐 v3.0.0–v3.0.12** 逐版小节（此前只到 2.12.4，13 个版本无记录）。内容按
  `git log <prev>..<tag>` 的提交主题整理，未逐条复核代码，属**账本**而非验收证据。
- 更正 2.12.3 里「已新增 `.github/workflows/publish.yml`」的记录：仓库内从未有过 `.github/`，
  发布一直是人工 `npm stage publish` + 网页批准。
- `docs/v2/STATUS.md`：`npm publish` 一项标为已完成；「关键数字」删掉手写的 34/34、12 参数等过期计数，
  改为以命令 / 源码为准。
- `docs/adr/README.md`：索引「28 条」改为实际条数，并登记 ADR-0038。
- `README` 状态行改为 v3.0.14（2026-11-25），并写明 Node / DSH 运行要求。

### 未做（留给下一步）

- 仍无 CI 自动发布：staged publishing 的批准需要人在 npmjs.com 做 2FA，本机 token 只能暂存。
  若要走 OIDC Trusted Publishing，需先在 npm 包设置里绑定仓库与 workflow，之后才能加 `publish.yml`
  （未验证，不提前写死）。

## [3.0.13] — 2026-11-25

**首次发布到 npm**（包名 `dsh-shadow`），并补齐它作为可安装 bundle 的分发形态。
v3.0.0–v3.0.12 只发 git tag、未逐版留小节；逐版历史见 tag，当前实现状态见
[docs/v2/STATUS.md](./docs/v2/STATUS.md)。

### 新增（分发形态）

- `package.json` 补 `author` / `icon`，`exports` 增加 `./icon` 与 `./locale/*.json`，`files` 纳入
  `icon.svg`、`locale/*.json`、`docs/DETAIL.md`——Plugin Manager 才会显示标题、描述、图标与详情页，
  而不是回退成包名 + 原始 description + 默认图。
- 新增 `locale/zh.json` + `locale/en.json`（`meta.title` / `meta.description` / `meta.detail`）与
  `docs/DETAIL.md`（功能、用法、边界与代价、验证到哪一步）。
- 新增 `icon.svg`：36×36 透明三层投影（点 → 线 → 面），由 Plugin Manager 自己画底框，不自带底板。
- `prepack` 接 `npm run build`：`npm publish` / `npm pack` 一律先构建，避免把工作区里过期的
  `dist/` 发出去（`dist/` 不进 git，新克隆没有产物）。
- 新增 `tools/check-pack-loadable.ts`（`npm run check:pack`）：真 `npm pack` → 解包 →
  装进隔离目录 → 真实 `import`，校验入口、随包 skill、`cordis.patch.yml`、locale 与 icon 在
  **安装形态**下都成立。教训来自 dsh-remote-wsl：仓库内联调能跑 ≠ 从 npm 装上能跑。
  `verify:release` = `verify` + `release` + `check:pack`。
- `tools/release-check.ts`：`npm pack` 加 `--ignore-scripts` 保持本门只读；`mustPack` 增加
  `icon.svg`、`locale/{zh,en}.json`、`docs/DETAIL.md`、`skills/dsh-shadow-routing/SKILL.md`。

### 变更（文档）

- `README.md` 安装节改写为 npm 三种装法（Plugin Manager / 手工 profile / 本地 link），并写明
  安装代价：本地推理与语法解析会引入 `onnxruntime-*` + `tree-sitter-wasms`，实测装完约 0.5 GB；
  首次向量检索需从 HuggingFace 下载 e5-small（离线回落哈希并在结果中注明）。

### 已知边界

- `npm install` 体积由 ADR-0022（默认本地神经向量）与 ADR-0020（tree-sitter 符号）决定，
  属于设计代价；本版只做**如实披露**，不改依赖结构。
- 插件在 Plugin Manager 里的显示（标题/描述/图标/详情页）在安装后才能确认；本版只校验随包资源
  与安装形态可加载，不代替界面实测。

### 修复（本版包含 tag 之后的两笔）

- 背景输出降噪、决策优先、缓存签名、语义链回退。
- 过滤信息字段里的提示噪声。

## [3.0.12] — 2026-11-20

- 存量审计、探针外置、图缓存、可选语义重排。

## [3.0.11] — 2026-11-19

- 大背景召回（`read_shadow({background})`）+ 关系网 ego-net + 决策四分类 + 补采集。

## [3.0.10] — 2026-11-19

- 决策四分类抽取（decision / confirmation / background / noise）+ 维度口径收敛（ADR-0036）。

## [3.0.9] — 2026-11-19

- 内置 bundled skill provider：`dsh-shadow-routing` 随插件走（ADR-0035）。

## [3.0.8] — 2026-11-19

- inquiry 口径澄清：供 AI 依背景纠偏、目标是 0 偏移而非插件推出（ADR-0034，纯文档）。

## [3.0.7] — 2026-11-19

- 方向 / 问询 P0 修正：不可判不显偏移（fail-closed）、「别」误抽、泛词误杀（ADR-0033）。

## [3.0.6] — 2026-11-19

- 方向语义修正（删除 ≠ 排除）、inquiry 纳入否决指令、真实标注评测（ADR-0032）。

## [3.0.5] — 2026-11-19

- 方向 / 问询加固：topic 严格采样、样本不足 fast-fail、最近会话去噪、纠偏与性能基准门（ADR-0031）。

## [3.0.4] — 2026-11-19

- 隐式偏好方向 `direction` + 多维背景问询 `inquiry`（ADR-0029 / 0030）。

## [3.0.3] — 2026-11-18

- 修 `extractFacts` 按句切分，避免跨句把后句路径挂到前句主语。

## [3.0.2] — 2026-11-18

- taste 用户级锚：工作区友好展示 + `user-aggregate` 读 userRoot / workspace 的 taste 覆盖。

## [3.0.1] — 2026-11-18

- `forget.auto` 默认开启（按 `staleDays` 自动遗忘冷线，入 trash 可回退）。
- lens 类型收敛到 `domain/lens`（ADR-0027 / 0028 转 accepted）。
- 补工具 e2e（user-aggregate / archive / forget）+ 线源性能冒烟。

## [3.0.0] — 2026-11-17

**v3 多维记忆**（breaking）。

- 新模型：点 → 线 → 面 → 观察意识，`scope` 升维（会话 / 工作区 / 用户）；线源落盘，atoms 退为写侧兼容，
  读 = atoms ∪ lines。
- 加固修复：`dim:line` 混合模式不再漏 atom 点；坏行 `Signal` 带 rel 名；线写原子追加；迁移校验按 body；
  索引按线分组；缓存签名；review×10（读不写 / 防双计 / 归档过滤与句柄 / 时龄 / seq / 文档）。
- 文档：PARITY / ARCHITECTURE 的线源口径、v3 迁移说明。
- `engines.dsh` 抬到 `>=0.2.2-rc.2`（本版时点）。

> v3.0.0–v3.0.12 小节于 2026-11-25 依 tag 间提交主题回溯补齐；逐条实现细节以对应 tag 的提交为准。

## [2.12.4] — 2026-11-07

### 修复（WSL/UNC 工作区卡死宿主）

- **`recall_shadow` / 任何 shadow 读在 WSL（`\\wsl.localhost\…` 经 9P）工作区上会让整个 DSH 卡死**。
  根因：`depsFactory` 无条件打开派生 SQLite 索引，`IndexDb.open` 用同步的 `node:sqlite`
  （`DatabaseSync`）在 UNC/9P 上执行 `journal_mode=WAL` + 建表；9P 不支持 SQLite 需要的字节范围锁，
  每个 DDL 语句 busy-wait 到超时再 `database is locked`，实测单次打开 ~9s。同步 SQLite 在这 ~9s 内
  占满宿主 Node 事件循环，所有会话 / Web UI / WSL 桥接都无法响应（表现为应用卡死，用户只能强杀，
  本轮工具被记为 interrupted）。`agent/turn-stopping`、`archiveAfterFlush` 也会各自触发一次。
- 修复：新增 `surface/workspace.ts` 的 `isRemoteWorkspace()`（UNC / 网络共享 / win32 上的 POSIX 路径）；
  `depsFactory` 与 `archiveAfterFlush` 命中远端工作区时**跳过派生 SQLite 索引**，直接从 atoms 读取，
  并留可见 `index/REMOTE_FS` Signal（派生索引可重建，atoms 是权威；只是 hits/query-log/生命周期不生效）。
- 测试：`test/unit/workspace.test.ts` 覆盖 UNC/WSL/网络路径判为远端、本地盘符与 Linux 本地路径不误判。

## [2.12.3] — 2026-11-06

### 新增（npm registry 发布准备）

- `package.json` 补 `repository` / `homepage` / `bugs`（registry 包页可追溯源码与 issue），并加
  `publishConfig: { access: "public", registry: "https://registry.npmjs.org/" }`——避免本机默认
  registry（npmmirror 只读镜像）误发。
- 新增 `.github/workflows/publish.yml`：推 `v*` tag 触发 `npm ci → verify → release → npm publish`，
  用 **Trusted Publishing（GitHub OIDC，`id-token: write`）**，无需长期 token、无需维护者手动 2FA；
  公共仓库 + 公共包时自动生成 provenance。
- 首次 npm 发布仍需在 npmjs 账号侧完成 2FA 恢复并在包设置里把 Trusted Publisher 指向
  `mozhuanzuojing/dsh-shadow` + `publish.yml`；在此之前分发走 GitHub Release tarball。

## [2.12.2] — 2026-11-06

### 修复（实机回归 · DSH 0.2.2-rc.1）

- **写入策略根错误导致 audit 流永久 pending**。`Capture.fsFor(id)` 只在 `capture.sessionByAgent`
  里找 session；事件未归属到已知 session 时 `policyFor(undefined)` 会让宿主
  `sandboxPolicy.resolve()` 回退到部署默认策略（`workspace-write` + 部署根，本机为 DSH profile
  目录），于是工作区里的 `.shadow/audit/*.jsonl` 被宿主 fs 沙箱判
  `cannot write "…": file access denied under workspace-write mode`，纯动作批永远留在 pending，
  可见降级信号 `capture.audit`。
  现在：session 缺失时先兜底用 agent 的 session；仍缺失则以**本次写入的工作区**作为
  `workspace-write` 根（只收紧不放宽，不冒充 `danger-full-access`；`read-only` 仍照旧拒绝）。
- 回归测试 `test/failure/capture-policy.test.ts`：用模仿宿主沙箱语义的假 fs（未传策略 → 部署根）
  复现旧行为；修复前该用例断言失败（audit 文件不落盘），修复后通过。
- 实测（本机 DSH 0.2.2-rc.1）：重载后 `shadow` 降级信号消失，`.shadow/audit/<date>.jsonl`
  持续增长（含 `调用 <tool>` 记录），atoms 同步写入。

## [2.12.1] — 2026-11-02

### 修复（review 发现）

- **维护 CLI：manifest 不可信**。原实现只看 `recordHashes`；若 archive JSONL 被删/坏，CLI 仍会把热文件移走（最后一个副本风险）。现在实际读取每个归档 JSONL，建立 rel→digest，并要求 manifest/archive/hot 三方一致；缺失即 conflict，不移动。
- **维护 CLI：trash 清理前验证 archive**。`--purge-trash` 现在只删除 archive 中仍有同 rel 且 hash 一致的旧 trash；孤儿/不一致 trash 保留并计数 `purgeSkipped`。
- **维护 CLI：移动前二次校验 + 路径校验**。plan 后热文件被改会跳过；非法 rel（非 `.shadow/atoms/` 或含 `..`）不处理。
- **写路径 pinned 漏洞**：`archiveAfterFlush` 只读 DB meta，忽略 Source 置顶记录；现在合并 `pinStateBySource`，pinned 不再被写路径归档移走；`loadAllAtoms` 有错误时直接跳过归档。
- 实测：archive JSONL 删除 fixture → `conflicts=1`、移动 0；孤儿 trash → `purgeSkipped=1`、保留；正常 3 条 fixture 仍可 apply。

## [2.12.0] — 2026-11-02

### 新增（独立维护 CLI）

- 新增 [`tools/archive-maintenance.ts`](./tools/archive-maintenance.ts)：在插件沙箱之外显式清理“已归档但仍留在热区”的 Atom。
- 默认 dry-run；`--apply` 才移动；只处理 archive 存在同 rel 且逐条 hash 一致的 Atom；pinned/conflict/not-archived 跳过；移入 `.shadow/.trash/<date>/`，archive 副本保留；`--purge-trash` 清理过期 trash。
- 使用 `node:fs` 是显式用户操作，不改变插件的 fs/sandbox 边界。
- 测试：3 条归档热文件 dry-run→apply 移走 3 条；修改热文件后 conflict=1、apply 不移动。

## [2.11.2] — 2026-11-02

### 修复

- **宿主无 unlink 时不再报“假失败”**：`FsPort` 增加 `canUnlink`；真实 DSH `dsh-fs-local` 只读/写，没有 unlink/rename。`archiveDays` 改为直接写 manifest 并回读校验、保留热文件 + `warnings`；route 显示 `HOST_LIMITED`，不再报 manifest 失败或反复删不掉。
- **GC 能力感知**：`gcDerivedIndexes` 在 `canUnlink=false` 时直接跳过，不再产生大量“宿主 fs 不支持 unlink”降级错误。
- 新增 `MemoryFs({canUnlink:false})` 归档测试：归档副本可写、热文件保留、0 error、1 warning。
- **真实验收发现**：重启后真实无参读暴露宿主 fs 无 unlink，导致归档/GC 报错；本次为根因修复，物理删除仍受宿主能力限制。

## [2.11.1] — 2026-11-01

### 修复

- **C4 误标“被取代”**：真实语料 entry 常是工作区名（`local-workbench`），按 entry 推断会把所有历史标成被最新会话取代。`supersededBy` 改为 **同 entry + 同 goal**；`goal` 为空时只认显式 `> 纠正：`。实测真实 963 atoms 自动取代映射从大面积误标降为 **0**。
- 契约 C4 同步说明；`contract-errors` 的旧版本测试改为显式相同 goal。

## [2.11.0] — 2026-11-01

### 新增（CONTRACT C4/C5/C6 收口）

- **C5 扩展**：`shadow_adjudicate` 增加 `pin` / `unpin` / `retain`；置顶/保留多值都是 Source 记录（`> 置顶：` / `> 取消置顶：` / `> 保留多值：`），读侧 `pinStateBySource` 叠加到 meta，`retain` 抑制自动取代；同秒动作用 `> 裁决序号：` 保证顺序。
- **C6 错误注入**：`test/unit/contract-errors.test.ts` 覆盖假理由/错路径/旧版本/无证据/伪造历史，5/5 通过；旧版本可纠正、撤回。
- **C6 读者盲测 pilot**：新增 `tools/contract-blind.ts`；10 例真实 Atom 由独立 fresh-context 读者作答、独立判卷，均分 **5.6/8（70%）**，reasonFabricated=0、confabulation=0；材料/工具序列漏召回为主要缺口。报告：[CONTRACT-BLIND-2026-11-01.md](./docs/v2/CONTRACT-BLIND-2026-11-01.md)。
- 契约状态更新：C4/C5 已落地；C6 机械基线+错误注入+10 例盲测 pilot 已建立，**全量 30 例/人工复核仍未做**。

## [2.10.0] — 2026-11-01

### 新增（CONTRACT C4/C5/C6）

- **C4 冲突可见**：`supersededBy` 现在返回「旧 Rel → 新 Rel」；topic/query 渲染显示 `⚠被取代→<newRel>`；显式纠正优先于按 entry 推断；旧项仍保留、只降权。
- **C5 用户裁决入口**：新增核心工具 `shadow_adjudicate`（`correct` / `withdraw` / `restore`）；纠正/撤回只追加 Source Atom（`> 纠正：` / `> 撤回：`），旧 Atom 不删除；`restore` 从 archive/trash 复制回热区。
- **C6 机械基线**：新增 `tools/contract-eval.ts` 与 [C6 基线报告](./docs/v2/CONTRACT-BASELINE-2026-11-01.md)：30 Atom（按 entry 分层，排除 `entry=shadow` 元数据）→ Top-8 命中 24/30、证据句柄 30/30、五要素完整度 2.10/5、编造理由 0。
- 工具数 7 → 8（新增 `shadow_adjudicate`）；`test/e2e/toolset-config` 同步。
- 单测新增 `test/unit/adjudicate.test.ts`（纠正/撤回/恢复/可见标注）。

## [2.9.0] — 2026-11-01

### 新增（记忆契约）

- 新增 [`docs/v2/CONTRACT.md`](./docs/v2/CONTRACT.md)：把 v1 的 Atom/Projection/Evidence/Mutation、Recall Continuity、Epistemic Boundary 翻译成 v2 可验收条款（C1–C6）。
- 明确四条底线：源/投影分离、无 evidence 不返回、Recall≠Observation/Forget≠Delete/无 lineage 不 confabulate、不替用户裁决。
- 增加“成功标准”验收协议：30 任务抽样、5 类错误样本、证据句柄解析率、纠正/撤回；明确 **56/56 只是工程门，不是记忆验收**。
- 记录当前缺口：冲突可见性（superseded 只降权不标注）、用户纠正/撤回入口缺失、pinned 无写入口、抽样验收入口缺失。
- `docs-check` 把 `CONTRACT.md` 纳入必需文档与 30KB 预算。

## [2.8.1] — 2026-10-31

### 修复（真实 HostFs 兼容）

- **宿主 fs 无 rename 时归档失败**：`HostFs.rename` 不再直接返回 `UNAVAILABLE`，退化为 `read → write → 回读校验 → unlink`；`atomicRename` 仍为 `false`（不把 best-effort 宣称成原子）。
- **`.trash` 目录创建**：删除热文件前显式 `mkdirp(.trash/<date>)`，避免宿主 fs 不自动建父目录时移动失败。
- 实测（真实 node:fs 包 HostFs、无 rename）：5 条 atom → archive 1 日、manifest 写入、5 个文件进 `.trash`、`loadAllAtoms` 仍 5 条、0 errors。
- 新增 `host-fs` fallback 单测；`npm run verify` **56/56**。

## [2.8.0] — 2026-10-31

### 新增（测试基础设施 P0）

- **并行隔离测试运行器**：`tools/test.ts` 改为异步 worker pool，仍保持“一文件一 node 子进程”（进程级隔离）；默认 `concurrency=min(8, availableParallelism())`。
- 新增 `--concurrency`、`--timeout`（默认 60s，超时杀进程树并返回 124）、`--fail-fast`、`--heavy`（embedding/migrate/plugin 重测试信号量）、`--root`、`--timings`。
- 每文件 stdout/stderr 缓冲后统一打印，避免 `inherit` 并发交错；耗时写入 `.test-timings.json`（gitignore）。
- 每个 worker 独立 `TMP/TEMP/TMPDIR` 临时根并清理，避免临时文件互相污染。
- 实测：56 个测试文件全量串行 **11.4s** → 8 路并发 **3.2s**（含 runner 自测 2s；不含自测的 55 文件约 **9.5s → 1.5s**）；`unit/test-runner.test.ts` 覆盖并发、失败非零、超时杀进程、耗时文件。

## [2.7.1] — 2026-10-31

### 修复（重启后真机发现）

- **`shadow_query` 证据路径**：输出使用 `archiveRel`（`.shadow/archive/<date>.jsonl#<rel>`）而不是已删除的热文件路径；新增 `test/unit/query-handle.test.ts`。
- **写路径归档 single-flight**：capture `afterFlush` 增加 `archiveInFlight` 互斥；锁被占用（并发读/写归档）不再误报 capability degraded，只跳过本轮，下次重试。
- 真机验证：`read_shadow`/`shadow_query` 返回 `archive` 锁占用 Signal（v2.7.0）；本版修复后需重启复验。

## [2.7.0] — 2026-10-31

### 新增（review P1）

- **`.trash` 保留期**：删热文件改为移入 `.shadow/.trash/<date>/`，默认保留 7 天；每次归档清理过期目录（`purged` 计数）。`trash:false` 可回退直接 unlink。
- **写路径触发归档**：capture 成功写 atom 后触发 `afterFlush`（60s 节流），不再只依赖无参 `read_shadow`。
- **decision/episode 路径句柄**：`EpisodeDecision/EpisodeAction/DecisionEntry/TaskView.decisions` 带 `archiveRel`；渲染优先显示归档句柄。
- 真实 2026-10-31 日切：137 条 10-30 atoms 归档 + 移入 `.trash/2026-10-30`；`.shadow/atoms` 只剩当日 1 条；`loadAllAtoms` 922、IndexCache 第二次 `source=db`。

## [2.6.0] — 2026-10-30

### 修复（review P0）

- **删除前逐条 hash 校验**：旧 archive 的 rel+uid 集合不再被信任；比较 `digestAtom`（规范化 JSON，忽略 `archiveRel`）。迟到 atom/同 uid 内容变化会**先补写 archive**，校验通过后才删热文件；内容变化以当前热版本为准。
- **热文件优先**：`loadAllAtoms` 先 archive 后 hot 覆盖；`IndexCache` 校验 DB 归档行与 manifest `recordHashes` 一致，不一致回退重建。
- **坏归档部分可用**：`loadAllAtoms` 收集坏档为 `errors` 返回热+好归档；`IndexCache` 在部分失败时不 replaceAll（避免丢历史），route 显示 partial Signal。
- **锁/manifest 原子性**：全局 run lock（owner token，只释放自己的）；manifest 先写 `.tmp` 再 `rename`；删除在 manifest 原子替换成功后才发生。
- **pinned 不删**：`archiveDays` 接收 pinned rel 集合；pinned 可归档但不删热文件。
- **路径句柄**：归档 atom 带 `archiveRel`（`.shadow/archive/<date>.jsonl#<rel>`）；`atomDisplay` 优先显示 archiveRel；DB 路径从 `archivedIndex.byRel` enrich。
- 测试新增：迟到 atom、内容变化、热优先、pinned、坏归档部分可用；复现脚本对应 3 个缺陷均通过。

### 已知边界

- decision/episode 的部分路径展示仍未全部切换到 archiveRel；无 `.trash` 保留期；锁/断电未做真实多进程故障注入。

## [2.5.0] — 2026-10-30

### 变更

- **按日归档默认删除热文件**：无参 `read_shadow` 归档 `date < today` 的 atoms 后，校验 JSONL（行数/uid/sha256）、登记 manifest（含 `rels`），再删除对应 `.shadow/atoms/` 热文件；`.shadow/atoms/` 预期只剩当日。
- **冷区重建路径**：新增 `archivedIndex()`（manifest/JSONL 轻量索引）与 `loadAllAtoms()`（热 + 全部归档）；`IndexCache` 的 DB 校验改为“DB names = 热文件 ∪ 归档 rels”，DB 丢失时自动从 archive 重建，坏归档显式失败不静默丢历史。
- **实测**（本机 784 条历史）：删除 784 个热文件；`.shadow/atoms` 906→131（仅当日）；`loadAllAtoms` 重建 915 条（含会话新增）；第二次 `IndexCache.load` 走 `source=db`。
- 测试：`archive.test.ts` 增加 `deleteHot` 后热文件删除、`loadAllAtoms`/`archivedIndex` 重建、重复删除不报错。

## [2.4.0] — 2026-10-30

### 新增

- **按日归档（安全版）**：无参 `read_shadow` 把 `date < today` 的 atoms 写成 `.shadow/archive/<date>.jsonl`（完整原文）+ `<date>.md`（人读导航），回读校验行数/uid/`sha256` 后登记 `_index.json`；带 `.shadow/.archive.lock` 互斥，锁占用/校验失败可见且**不删热文件**。`atoms/` 这一版一个文件都不删；删除热文件留作后续独立步骤。
- **P0 记忆体量治理**（2026-10-30）：
  - **`maxActive` 默认 2000**：活跃集超出后按最旧移出（标 `archived`），**文件不删**（Forget≠Delete）；`minHits=0` 仍表示陈旧类遗忘默认关闭。
  - **派生件 GC**：无参读物化后清理本轮 plan 不再产出的四类派生卡，并把每个 `*.history/` 收敛到最近 2 个版本；v1 遗留 `projections/` 不删。删除量/失败以 Signal 披露。
  - **解析缓存**：`IndexCache` 在文件集合未变时复用已解析 atoms，避免每次 `read_shadow` 重复 `allParsed()`；DB-first 语义不变，atoms 仍是权威。
  - 测试：`test/unit/gc.test.ts`（孤儿卡/history/缺目录/v1 projections 不受影响）。
- **Cursor 式代码索引**（ADR-0021）：`search_code` 使用持久索引 `.shadow/indexes/code/search-index.json`——tree-sitter **语法块**（function/class/interface…，超 1500 字符递归拆）、**增量刷新**（size+mtime 未变不读内容）、**trigram 候选裁剪** + BM25；索引不可写/异常时回退实时扫描。`maxChunks=20000` / `maxBytes=16MB` 兜底。
- **内置本地向量**（ADR-0022 修订）：参考 Cursor 用**真模型**——默认 `Xenova/multilingual-e5-small`（transformers.js + ONNX，q8，中英混合），首次使用自动下载并缓存；无网络/失败自动回落 512 维特征哈希（标注「子词近似、非语义」）；`provider: auto|local|hash|http`。神经索引**异步后台构建**，首次查询不阻塞 BM25/符号。
- **去掉功能开关**（ADR-0023）：`lab.enabled` / `toolset.enabled` / `autoRecall.enabled` / `codeSearch.index.enabled` / `codeSearch.embedding.enabled` 全部删除，功能始终启用；旧键只产生未知键 warning，不能关闭功能。
- **评审修复**：异步向量构建失败改为**可见 + 60s 退避**（不再永远「构建中」）；`auto` 真正按 HTTP→本地神经→哈希逐级降级（`embedder-chain`）；代码索引 `maxFiles` 截断显式披露；符号段复用索引 AST 块（去掉二次解析）；模型缓存移到 `~/.cache/huggingface`。
- **P2 去冗余**：向量索引复用代码索引的 AST 块与 root（去掉二次 walk/解析，embeddings.json 不再存全文）；移除未用的 `onByDefault`；ADR 注明「候选集内 BM25」口径。
- 测试：`test/unit/trigram.test.ts`、`ast-chunk.test.ts`、`code-index.test.ts`（无变化 0 重读 / 改一文件只重读 1 个 / 候选裁剪）、`local-embedder.test.ts`。

## [2.2.0] — 2026-10-30

记忆与代码检索版：相似任务召回、项目事实、技能卡物化、自动召回，以及 `search_code`（BM25 + tree-sitter 符号 + 可选 embedding）。

### 新增

- **`search_code(query, limit)`**：工作区代码只读检索（core 工具 5→6）。
  - BM25（标识符/路径片段 + 中文 2-gram），返回 `文件:行号` + 命中行片段；预算 1500 文件 / 单文件 200KB / 总 8MB，超限显式披露。
  - `.gitignore` 感知（简化实现：`*` `**` `?`、锚定、取反、目录）+ `codeSearch.exclude`；`useGitignore` 默认开。
  - **tree-sitter 符号**（`web-tree-sitter@0.20.8` + `tree-sitter-wasms@0.1.13`）：抽 function/method/class/interface/type/enum/struct/trait/impl/const（带行号），并入 `search_code` 的「符号（定义/入口）」段；依赖缺失/加载失败显式 `不可用`，不影响 BM25。
  - **embedding 语义管线**（`codeSearch.embedding`，默认关）：`.shadow/indexes/code/embeddings.json` 派生索引、内容 hash 复用、`sourceSig`（stat-only：rel+size+mtime）变化重建、进程内缓存；无 provider 时显式 `不可用`。
- **`recall_similar(query, limit)` 与相似任务召回**：任务卡（请求/决策/结果/教训/来源）按相关+新近+重要性召回；`read_shadow` 增加 `facts` 透镜与 `similar` 分支。
- **技能卡物化**：任务卡 → 可审 `indexes/skills/<slug>/SKILL.md`（幂等、有界、只读投影）。
- **`facts` 视图**：从用户原话抽取「X 是/=/：<路径>」项目事实，带证据校验状态。
- **auto-recall（默认关）**：`autoRecall.enabled` 开启后每步在 runtime context 注入极小「可能相关任务」提示（数据非指令、带技能指针、硬预算）；`turn-stopping` 缓存任务卡、`session/event` 记录最后 query；文件探针真机验证通过。

### 行为变化（升级注意）

- **新增运行时依赖**：`web-tree-sitter@0.20.8`（MIT）+ `tree-sitter-wasms@0.1.13`（Unlicense，解包约 52MB）；已提交 `package-lock.json` 与 `THIRD_PARTY_NOTICES.md`。**版本被 wasm ABI 钉死**，升级需同步重建语法。
- `search_code` 默认跳过 `.git`/`node_modules`/`dist`/`asar`/`third_party` 等目录，并尊重工作区根 `.gitignore`；`codeSearch.exclude` 可追加。
- `autoRecall` 与 `codeSearch.embedding` 均**默认关**；embedding 真机依赖 OpenAI 兼容 `/embeddings`（本机 magpie 网关返回 500，语义检索不可用，已如实披露）。

### 验证

- `npm run verify`：**46/46** 测试（新增 code-search / symbols / ignore / embedding / embedder-http / search-code-tool / auto-recall 等）；audit-layers 198 文件；docs-check ADR 20。
- 真机/验收：两真实仓库 6 条查询验收（含 exclude 复验）、embedding 不可用路径、auto-recall 文件探针真机确认；性能实测热查询 **0 次内容读取**（`_reports/embedding-perf-20261030.md`）。

### 已知限制（2.2.0）

- embedding 真机 provider 缺失（网关 `/v1/embeddings` 500）；语义检索未在真机可用。
- `sourceSig` 用 rel+size+mtime：同尺寸且 mtime 被保留的编辑不会触发重建（罕见）。
- 符号抽取对极常见词（如 `tree`）可能轻度误命中；`obj` 仍按构建目录跳过。
- 每次 embedding 查询仍有 stat 遍历（336 文件 ≈16ms，无内容读取）。

## [2.1.0] — 2026-10-28

工程缺口收口版：影子工具集从占位变成真实台账，遗忘契约落地，派生件开始物化，lab 输入契约按 mode 拆开并加固写边界。

### 新增

- **shadow_toolset 真实台账**：107 条能力目录（provider 2 + reference 105 · 17 分类）；`survey`/`category`/`need` 只读探测（默认只探插件内接线项，`survey:"all"` 才全探）；`install` 显式请求 + 宿主 `allowed-once` 审批 + 安装后重探，新增 `no-recipe`/`unverified` 状态，拒绝路径一律给可复制命令。
- **forget / retention / compact 接线**：新增 `domain/lifecycle.ts`；读时裁决状态类（archived/superseded/compacted）、陈旧类（`age>=staleDays && hits<minHits`）与 `maxActive` 上限，移出活跃集并在输出披露「条数/原因/未删除（Forget≠Delete）」；`shadow-manifest`/`shadow-report` 披露活跃 vs 已遗忘。`retention.*` 本已接在召回打分，`compact.gapMinutes` 本已接在 Episode 边界。
- **派生件物化**：无参 `read_shadow` 时物化 `indexes/{materials,affaires,episodes,abstracts}`（确定性：只由 atoms + `compact.gapMinutes` 决定，无时钟/随机；内容不变不写；预算截断在索引输出披露；写失败留 `index.derived` Signal、不阻塞读；atoms 零新增）。
- **lab per-mode JSON Schema**：`src/lab/schema.ts` 覆盖 51/51 mode（200 字段条目 / 134 唯一字段 / 30 必填条目 / 8 枚举 / 4 permissive）；未知字段错误列出**该 mode** 允许集；类型/枚举/必填显式拒绝，不做静默强转。
- **lab 写边界加固**：lab fs 门面对 `.shadow/atoms` 的任何写入一律 `WRITE_DENIED`（不只靠字段校验）；`workspace-record.kind` 锁形态（禁 `../`、路径分隔符、保留目录）。
- `toolset.enabled:false` 不再注册 `shadow_toolset`；`normalizeConfig` 移除 forget/toolset 的「尚未接线」warning。

### 行为变化（升级注意）

- **lab 输入契约收紧**：20 个 mode 现在有必填字段（此前空 input 也能执行）；未知字段只允许该 mode 的字段表。此前被放行但无人读取的 20 个 v1 core 参数（`topic`/`limit`/`asOf`/`observer`/`soul`/`taste`/…）现在 `INVALID_INPUT`；v1 会静默回落的枚举值（offline trigger、horizon-summary accessibility、recall-event accessibilityBefore/After）现在显式拒绝。
- **forget 默认不启用**：`minHits=0` / `maxActive=0` 表示关闭对应判据（v1 的 `minHits=0` 是非法值回落 1）；默认不改变召回面。meta 缺失（只读沙箱/索引不可用）不做陈旧类遗忘。
- **派生件写入**：无参读会写 `indexes/`（首次最多 68 个文件）；派生件无 GC，删除 `indexes/` 可整份重建。
- **工具集安装**：`install` 仍只在显式调用时发生，且必须拿到宿主 `allowed-once`；装后重探未检出时返回 `unverified`（不宣称成功、也不断言失败）。

### 验证

- `npm run verify`：34/34 测试（新增 toolset 4+1、lifecycle/forget 2、derived 1+1、lab-schema 1、lab-write-guard 1、toolset-config 1）；audit-layers 184 文件；docs-check 绿。
- 单测/e2e 均为假 runner / 假 approval / MemoryFs 或临时目录，不真装软件、不碰真实 `.shadow`。

### 已知限制（2.1.0）

- `shadow_toolset` 真机安装路径未验证（测试用假 runner）；台账是 v1 2026-09 快照，不是本机实测；非 Windows 下 winget-only 条目的处置未测。
- lab 与 core 仍同包；拆 `dsh-shadow-lab` 属 breaking，设计与迁移见 ADR-0013（未执行）。
- `model-claim.validations` 恢复可达（v1 已知语义缺口：outcome 由调用方给，未与 `.shadow/validation` 交叉核对），schema 里标 permissive 并写明风险。
- 派生件无 8k 语料 perf 基准；真实只读沙箱下的派生写入未真机验证。

## [2.0.0] — 2026-10-28

v2 重写首发：**atoms 是唯一权威，派生索引可整份重建，降级可见**。core 10 mode 常驻，研究面 51 mode 收进可选 lab。

### 破坏性变更（breaking）

- **工具面拆分**：v1 的 62 mode / 133 参数拆为 core 10 mode + 51 lab mode + 独立 `shadow_toolset`；`read_shadow` 12 参数，研究类 mode 移入 `shadow_lab({mode,input,write})`。旧 mode 调用返回显式 `MODE_MOVED`/`UNKNOWN_MODE`，不静默落回默认。
- **旧存储不在 v2 数据面**：运行时只读 `.shadow/atoms/`；v1 日期树 `.shadow/<YYYY-MM-DD>/`、旧 mode 存储与 `_meta.json` **不读取、不导入**（旧数据不做支持，属明确决策）。需要旧语料时用显式工具 `tools/migrate-v1.ts`（dry-run / copy / in-place，备份后不删旧文件）。
- **配置不静默兼容**：v1 旧键的 warn 兼容尚未实现（见 STATUS 未完成项）；映射表见 MIGRATION。
- **命中/状态从空开始**：v2 不导入 v1 `_meta.json` 的 hits/status。

### 新增

- **core 10 mode**：`recovery` `query` `episode` `decision` `task` `context` `knowledge` `query-log` `shadow-report` `shadow-manifest`；4 工具 schema 合计 2,538 字符。
- **可选 lab**：51 mode / 31 写型 / 9 分组，`lab.enabled:true` 才注册；只读带 `write:true`、未知 mode/字段均显式拒绝；写型只落 `.shadow/<store>/`，**从不写 atoms**。
- **宿主 fs 接入**：生产走 `ctx.get("fs")`（`HostFs` 惰性解析），写入带会话 `sandboxPolicy`；缺 fs 服务显式不挂载，不回退 `node:fs`。
- **DB-first 读**：parsed JSON 入 SQLite，1k warm 7ms/query 26ms、8k warm 67ms/query 106ms（合成语料）；新鲜度默认按文件名集合，`index.verify:"full"` 比 size/mtime。
- **可核查与降级**：每条记忆带路径句柄与证据指针；读/写/索引失败产生 `Signal`（恢复后清除，空 ≠ 失败）；`audit/` 记录动作，`_index.md` 无参读时物化。
- **采集正确性**：atom 唯一命名（`<date>--<HHMMSS>--<workspace>--<uid6>.md`）、同 agent 串行 flush + 快照 seq、失败 pending 保留重试；无工作区拒绝落盘。
- **验收资产**：v1 oracle 冻结语料 + parity（19 查询平均 Jaccard 0.890，阈值 0.85）；`tools/migrate-v1.ts`；`tools/mode-registry.ts`；`npm run verify` 自包含 22/22。

### 移除

- v1 日期树读取路径、`_meta.json` 运行时导入、`LEGACY_READ_ONLY` 相关逻辑（提交 `c09f42e` 已 revert，见 `eaf24ab`/`e9610ad`）。
- v1 的 62-mode 单工具面（拆分见上）。

### 已知限制（2.0.0）

- `shadow_toolset` 显式返回 unavailable（Phase 1 未移植台账；不探测、不编造命令）。
- 派生件只物化 `indexes/_index.md`；材料卡/纪要/Episode/abstracts 仍在读时内存派生。
- `forget`/`retention`/`compact` 配置存在，行为未接。
- lab 为同包 `src/lab/vendor/`（142 文件闭包），ADR-0012 规划的独立包 `dsh-shadow-lab` 未落地；per-mode JSON Schema 未拆分（共享 v1 字段并集白名单）。
- 跨进程 `.shadow/.lock`、`index.provider:"fs"`、query-schema 版本、H3 预算计数未收口。
- **npm registry 未发布**：本版以 git tag `v2.0.0` 发布；`pnpm add dsh-shadow` 需等 registry 发布后成立（安装见 README）。

### 验证

- `npm run verify`：22/22 测试（unit/failure/parity/e2e）+ audit-layers 175 文件 + docs-check。
- 真机验收：DSH 0.2.1-rc.3 下，headless profile（`v2test`）与真实 Web profile（`v2web`，隔离 `DSH_HOME`）均完成真实模型会话：`read_shadow`/`recall_shadow`/`shadow_query`/`shadow_lab` 可用、`shadow_toolset` 显式 unavailable、atoms/audit/index/SQLite 落盘；并完成卸载 → 无工具/无采集 → 恢复 → 工具回归的回滚演练。
- 发版门：`npm run verify:release`（verify + 版本三处 + 构建产物 + npm pack 内容 + tag 指向 + 工作树干净）。

### 安装

```powershell
# 本地 link（开发态 / 本机验证）
# profile package.json: "dsh-shadow": "link:D:/project/dsh-shadow"

# 或从 tag 构建 tarball
git checkout v2.0.0
npm install; npm run build; npm pack   # → dsh-shadow-2.0.0.tgz
# profile 内：pnpm add file:<path>/dsh-shadow-2.0.0.tgz
```
