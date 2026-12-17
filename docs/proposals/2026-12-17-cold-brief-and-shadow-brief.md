# 方案：冷启动简报 + `shadow_brief` 一次取全（v2 · 已按 review 修订）

- 状态：**implemented v2（P0/P1/P2 已实现；A/B 仅 4 对 pilot，质量护栏未过，见 docs/v2/STATUS.md）**
- 日期：2026-12-17
- 适用：dsh-shadow 3.2.3 · DSH 0.3.0-rc.3（本机实测；engines 下限仍是 rc.2，实现前需确认 rc.2 同契约或抬下限）
- 范围：上一轮建议的 **1（冷启动任务简报）** 与 **2（把多步检索合成一次）**
- 不在范围：循环控制 / step budget / 重复工具调用治理（DSH 已有 `@deepseek-ai/dsh-repeat-tool-reminder`，本方案不重复造）
- v2 修订：review 的阻断/高/中全部纳入——见文末“v2 修订对照”。
- 实现落地：2026-12-17；`npm run verify` 通过（最终数字以当轮输出为准；schema/layers/clock/fs/docs 门全绿）；未提交、未发布。
- P2 实测：独立 brief 遥测 + `tools/brief-eval.ts` + 真实 headless 4 任务 × 2 arm pilot；steps 均值 -74.4%（CI [-11.25,-4]），但 n=4、treatment 3/4 正确（一个输出退化为上下文总结），且默认 500ms 在 657 行语料上预载 `not_ready`；结论“信号值得继续、未验证减半”。详见 `D:\project\dsh1\_reports\brief-ab-2026-12-17.md`。

## 1. 为什么做、能做到哪

2026-12-16 会话日志（Asia/Shanghai，已剔除旁支继承父会话的回合）：

- 14 个主/旁支会话、153 回合、**3042 个 assistant step**；每个 step 恰好 1 个 reasoning 块（3286/3286，含子代理；其中 82 条文本为空）。**思考次数 = step 数**。
- 真正新建的 6 个主会话（`createdAt` 在当日、`origin` 非 side），首回合共 **290 步**（中位 39、最大 107），占主会话 step 的 **9.5%**；这 6 个首回合的 runtime-context 里 **0 条 auto-recall 快照**。
- 所以“1”单独作用时，仅这 6 个新会话首回合的覆盖面上限是主会话 step 的 **9.5%**（290/3042）；即使它们全部减半，整体也只省约 **4.8%**（compact 后的重置不在昨日样本里）。这是狭窄的冷启动探索手术，**不是全局减半方案**。
- “2”的杠杆上限也不高：把只读检索步骤都当作可被记忆替代，严格只读工具约 302/3042=9.9%；放宽到只读工具 + 只读 `pwsh/wsl_exec` 的启发式约 **1429/3042≈47%**（另有 242 条 shell 命令未分类，故非严格上界）。其中大量是在首次读新代码、探测环境，旧记忆替代不了。1+2 合计也不构成“整体减半”的充分方案。
- 0 条 auto-recall 快照只说明“未注入”，**不能**据此推断冷启动更贵；它不是因果证据。

现有 auto-recall 的三个结构性弱点：

1. **首回合空窗**：`cardsBySession` 只在 `agent/turn-stopping` 刷新（`src/index.ts:391-441`）。新会话或重启后的第一轮没有卡片；最贵的两个回合（107、99 步）快照数都是 0。
2. **任务卡太粗**：`buildLessonCards` 以 `goal || entry` 分组（`src/domain/lessons.ts:39-69`）。多数会话没有 goal，只有 entry（如 `dsh1`、`server-console`），于是整个工作区变成一张卡；状态还是词面启发式，常见 `abandoned`。这解释了昨日 `recall_shadow` 返回的“任务：server-console / 状态：abandoned”大杂烩。
3. **只给标题 + 技能路径**：`buildAutoRecallHint` 只输出标题、日期、状态和 `SKILL.md` 指针（`src/domain/auto-recall.ts:14-23`）。模型要用上还得再发一次工具调用去读技能卡，反而多一个 step。

另有现有 bug：`lastUserBySession` 监听**所有** `user/message` 事件（`src/index.ts:377-389`），runtime-context 快照、时间提醒、工具通知都会被当作“最后一句用户消息”。本方案的新简报也是 user-role 消息；因此必须在本方案内把该监听收紧为只认 `source.kind === "user"`，否则旧 auto-recall 会把 1200 字简报当作 query。

### 可利用的 DSH 契约（已核对安装版本源码）

- `agent/created`：mode=serial，注册方 `await` 完成后才释放排队工作（`@deepseek-ai/dsh-agent@0.3.0-rc.3 src/index.ts:198-238,619-641`；`SessionStartSource = 'startup'|'resume'|'clear'|'compact'` 见 `src/runtime-types.ts:152`）。**但安装版 `dsh-agent-loop` 实际只发 `startup` 和 `resume`**（`src/index.ts:507,540,611`）；`clear`/`compact` 从未构造，不能用作触发。`startup` 还包含 `createFromData(mode:'create')` 创建的 **side/rewind fork 与导入会话**（例如 `dsh-api-session-controller/src/commands.ts:303-317`），它们带完整前文。
- `agent/pre-step`：waterfall，入参含 `agent/messages/turn/step/signal/modelSelection`，返回 `{kind:'reject'}` 或 `{kind:'enter', messages}`（`@deepseek-ai/dsh-agent src/runtime-types.ts:291`）。可以在 `await next()` 后插入一条持久的 user-role 消息（DSH 自带 `latest-reminder`、`agent-instructions` 就是这么做的）。自动压缩可能发生在回合中间，此时下一步的 `step > 1`。
- `session/event`：会收到 `compaction/end`（含 `error?: string`；无 error 才表示成功）等事件（`@deepseek-ai/dsh-compaction/src/types.ts:34-72`）。这是压缩后重新 arm 的可靠入口；`/compact` 走同一 agent 原地压缩，不重发 `agent/created`。
- `systemPrompt.context` 的 `text` 每一步 `assemble()` 同步调用；runtime-context 只在内容变化时落成快照（`@deepseek-ai/dsh-system-prompt src/index.ts:595-604,696-805`；`@deepseek-ai/dsh-agent-loop src/runtime-context.ts:69-92`）。它由 `assemble` 先调、`agent/pre-step` 后到；`turn-stopping` 在取消/异常路径不保证触发。
- `agent-loop` 配置只有 `maxParallelToolCalls`（默认 10），没有 `maxSteps`。
- 手写 user-role 消息：DSH 对未知 `source.kind` 的 live validation 接受；UI 按 context 行 + kind 标签展示，不冒充用户气泡。但发送前仍要自测。直接写 `{role:"user", id:randomUUID(), content:[{type:"text", ...}], source:{kind:"dsh-shadow-brief", form:"notice", summary}}` 与 `createUserMessage` 形状一致；不新增 `@deepseek-ai/dsh-llm` 运行时依赖。

## 2. 外部参照（只抄机制，不抄规模）

| 实践 | 公开做法 | 采纳 | 不采纳 |
|---|---|---|---|
| Claude Code 记忆 | `CLAUDE.md` 每个会话加载；auto memory 的 `MEMORY.md` 只加载前 200 行或 25KB，其他 topic 文件启动时不加载，由模型按需用文件工具读（[Anthropic 文档](https://code.claude.com/docs/en/memory)） | 两层：**启动时小索引/简报 + 按需展开**；硬上限、索引保持短 | 不把整份任务卡/技能卡在启动时塞入 |
| OpenAI Codex / [AGENTS.md](https://developers.openai.com/cookbook/llms-full.txt#52) 与 DSH `agent-instructions` | 自动发现的说明文件以独立 user-role 消息注入，消息自称来源；DSH 用 `agent/pre-step`，并标注 `source.kind` | 用 pre-step 发一条可持久、可归因的 user-role 简报；`source.kind=dsh-shadow-brief`，不冒充真实用户输入 | 简报只当“历史记录”而非必须遵守的指令 |
| Cline 官方文档收录的社区 **Memory Bank 模板** | 结构化 `activeContext` / `progress` 等文件，让 agent 每次开工先读（[Cline 文档](https://docs.cline.bot/best-practices/memory-bank)）；这是社区自定义指令，不是 Cline 核心产品能力 | 简报槽位显式：上次停在哪、约束/决定、上次报告的结果、入口 | 不把它当“成熟商业产品核心机制”的证据；不依赖模型“记得先去读文件” |
| DSH `dsh-repeat-tool-reminder` | 已安装：对完全相同的连续工具调用，阈值 `[3,5,8]` 发提醒 | 证明 pre-step / 工具结果提醒可行；本方案不碰 | 不把循环刹车混进 1+2；昨日精确重复仅 22/3126（0.7%），不够 |

## 3. 总体形状

```
agent/created(startup, 真正无前文) ──▶ 仅启动后台预载（不 await I/O）
session/event(compaction/end 无 error) ─▶ 给同一 agent 重新 arm

            BriefSnapshot（轻量只读：atoms ∪ lines；后台）
                    │                         │
      agent/pre-step（下一个进入的 step）   shadow_brief(query,…) 工具
                    │                         │
       一条 user-role 冷启动简报        一次返回：本会话接力 +
       （一次性；≤ brief.maxChars）      相似段 + 代码定位 + 缺口
```

- 简报只读 `.shadow` 派生资料与已有代码索引；**不新写 atoms、不调 LLM 生成、不把记忆当指令**。
- 两个入口共用同一套 `SegmentBrief` 选择/渲染/预算/去重。

## 4. 数据模型：先修“任务卡粒度”

现有 `LessonCard` 保留供 `recall_similar`/技能物化/旧 auto-recall 使用（**本方案不改旧路径**）。新加纯函数域模型 `SegmentBrief`：

```ts
type EvidenceStatus = "validated" | "stale" | "unknown"; // 仅用于路径材料

interface BriefDecision { text: string; reason?: string; at?: string; rel?: string; source?: string }
interface SegmentBrief {
  key: string;                 // hash(agent|连续段起点|entry)，确定性
  sessionId: string;
  entry: string;
  title: string;               // 首条用户请求/目标，≤64字
  from: string; to: string;    // 日期时间（记录值）
  status: "active" | "completed" | "abandoned"; // 启发式，只作提示
  lastSummary: string;         // 最近点摘要/最后一行，≤120字
  constraints: string[];       // 用户原话中含“必须/不要/不能/禁止/约定/不变量…”的行，≤3
  decisions: BriefDecision[];  // 最近优先、按 text 去重，≤4
  outcomes: string[];          // 最近的结果/验证类 think 行，≤2；标“模型自述”
  lessons: string[];           // 失败/踩坑类行，≤2
  evidence: string[];          // 材料路径，原样句柄，≤3
  rels: string[];              // .shadow/lines/...#seq 等来源句柄
  text: string;                // 检索拼合文本
}
```

**读面门槛（必须与 runRead 共用）**：先应用 `computeForgetting` + `cleanRetrievalAtoms` + `supersededBy`/冲突核验等等价过滤（`src/engine/read/route.ts:421-448`），再切段。**不能从原始 `loadAtoms` 直接出简报**，否则会复活遗忘/被取代/被纠正的旧内容。建议从 `runRead` 抽出 `prepareActiveFace()` 供二者共用，并测“遗忘/替代/纠正后简报不出现”。

**切分规则（核心修正）**：优先按原子 `rel` 的线文件（`...lines/<file>.md#seq` 取 `#` 前部分）分组；旧 `atoms` 按 `agent || entry` + 时间间隔 `compact.gapMinutes`（默认 60 分钟）切段。**不再用 `goal || entry`**。每段一张卡，标题取首条用户请求；段内时间最新的点决定 `lastSummary`/结果。状态只作标签且标“启发式”。注意：长连续线仍可能包含多个主题，标题可能是“继续”“全部修”这类续接词——这是 v1 的已知局限，硬上限下仍可按决定/结果检索正文。

**同会话接力**：取 `agent === sessionId` 的原子中最近时间所在的那条线（没有线就用最近连续段），按时间从新到旧，最多回看 8 个点。查询只有“继续”“你自己操作”也能给出“上次停在哪”。不拿它冒充跨会话相似。

**跨会话相似**：对 `SegmentBrief[]` 做词面排序（复用 `domain/bm25.ts`）。**自动注入**门槛比工具高：至少 2 个有意义 token 命中，或 1 个强唯一标识符（如 `kk-poi`、文件名）；仅当查询是续接词（`继续|接着|继续刚才|你自己操作` 等）时才允许“本工作区最近一段”回退。**绝不再自动注入 `abandoned` 的工作区级大卡**。工具中可放宽到至少 1 个 token 命中；都没有就显式空。

**证据口径**：
- `✓` 只表示“该路径此刻存在”（复用读侧 `verify`/Evidence Gateway 路径核验）；**不证明决策正确、结论仍成立**。
- 决策/约束/结果只是“记录过”，统一标 `记录`（outcomes 加“模型自述，未复核”）。不把“记录过”改写成“已验证”。
- 材料 path 缺失（stale）在自动简报里丢弃并计数；工具里显示 `✗` 并在缺口里说明。没有 verify 能力时标 `? unknown`，不是 `✓`。

## 5. 方案 1：冷启动简报

### 5.1 触发：按事实与可靠事件，不按“新建/恢复”一刀切

| 情形 | 识别方式（DSH 0.3.0-rc.3） | 行为 |
|---|---|---|
| 真正的新会话 | `agent/created` 的 `source==='startup'`，且 `origin` 非 `side/rewind`、`parentSession` 为空、session **不存在既有 user/assistant 消息** | 启动后台预载；第一轮 pre-step 按当前用户 prompt 做**跨会话相似**，命中才注入 |
| 普通恢复 / fork / 导入 | `source==='resume'`；或 `source==='startup'` 但已有前文（`origin==='side'/'rewind'`、`parentSession`、已有 user/assistant） | **不自动注入、不预载、不改旧 auto-recall**；模型已有前文，避免重复 |
| 上下文被摘要压缩 | `session/event` 的 `compaction/end` 且 `!event.data.error`（可同时记录 `compaction/summary`） | 给**同一 agent** 重新 arm；下一个进入的 `agent/pre-step`（**不限 step**）注入同会话接力；压缩可能发生在回合中 |
| clear | rc.3 的 `agent/created` 不发 `clear`；没有找到可靠 clear 事件 | v1 不覆盖；按需用 `shadow_brief` 工具 |
| 子代理 | `delegationDepth > 0` 或 `origin==='subagent'`，或 `brief.scope==='root'` | 不自动注入、不预载；`scope:'all'` 另测 |

> **仍需你确认的偏离**：你原话是“会话创建/**恢复**时”。本稿默认：resume 有完整前文→不自动注入。若要把“恢复后的重启长会话”也纳入，需要另设计一个基于真实“上下文已丢”信号的触发，而不能再依赖 `agent/created.source`。

### 5.2 后台预载（不阻塞 `agent/created`）

- 仅对新会话候选（上表第一行）或 `compaction/end` 后启动；在 `agent/created`/`session/event` 监听里**同步只做资格判断并发起后台 Promise，立即返回**。`agent/created` 是 awaited serial，不能把 I/O 放进去等。
- 后台预载走**轻量只读加载器**（新增 `engine/brief/snapshot.ts`）：直接复用 `loadAtoms(fsPort, ws)` + `withLines(fsPort, ws, atoms)` 读 `.shadow/atoms` 与 `.shadow/lines`，**不调用 `depsFactory`**，因此不开 SQLite、不 `registerSelf`/`refreshCrossIndex`、不写 selfcheck/registry。策略用 `policyFor(session)` 的 fsPort；取不到策略/缺 fs 就跳过自动预载（工具仍可用）。
- 预载结果按 agent/session 存 `{state, promise, snapshot}`。`agent/pre-step` 需要时最多等 `brief.prepareWaitMs`（默认 500ms，0..2000）；到点未就绪本轮自动简报跳过，后台可继续收尾（检查 agent 仍存活；`agent/disposed` 清理）。
- **绝不抛错**：预载失败/超时只记 `Signal`/遥测并标 `warmFailed`；`agent/created` 监听本身必须快速正常返回。
- **不再顺带填充 `cardsBySession`**：那是旧 auto-recall 的缓存，预载它会让 resume/fork 首轮突然出现旧 hint，违背“恢复不注入”。旧 auto-recall 的既有首轮空窗本方案不修（见 §5.4）。
- 子代理默认不预载。`compaction/end` 触发的预载同样读最新 atoms/lines（当前回合最后一份压缩前记忆已固化在 `.shadow`；读最新落盘态，不读未刷新的 pending）。

### 5.3 一次性注入（`agent/pre-step`）

```ts
ctx.on("agent/pre-step", async ({ agent, messages, step, signal, turn }, next) => {
  const decision = await next();
  if (signal.aborted) return decision;
  // pending 是 new-session（仅首个进入 step）或 compaction（下一个进入 step，不限 step）
  // 取本轮 messages / decision.messages 中 source.kind === "user" 的真实文本作为 query（新会话需要；压缩可无）
  // 渲染 coldBrief；空/弱匹配/预载未就绪 → 不注入
  // decision.kind === "enter" 且有 brief → 插到最后一条 user 消息之后、runtime-context 之前
  return decision;
});
```

- 建议注册 `{ prepend: true }`，先 `await next()` 看下游最终 decision（`latest-reminder` 同款）；若 `decision.kind==='reject'`，不注入、不消费 pending（留给以后进入的 step）。如果最终 `enter`，成功插入；空/弱匹配/构建失败也消费 pending，避免每步重试。
- **插入位置**：在 `decision.messages` 中最后一条 `source.kind==="user"` 之后；不要追加到 runtime-context 之后。保留其他插件的消息（latest-reminder、agent-instructions、repeat-tool-reminder 等）。
- 消息：`role:"user"`、`id:crypto.randomUUID()`、`content:[{type:"text", text:"<system-reminder>…</system-reminder>"}]`、`source:{kind:"dsh-shadow-brief", form:"notice", summary:"cold-start brief"}`。整条被 `<system-reminder>` 包住（顺带让现有 shadow capture 的 `stripSystemScaffold` 忽略它；但仍要做 §5.4 的显式 source 过滤）。
- **新会话**：仅 `step===1` 且本轮有 `source.kind==='user'` 的真实文本；query 只取本轮 claimed/messages 里的，不读 `lastUserBySession`。
- **压缩后**：同一 agent 的下一个进入 step 都行（可能 `step>1`）；不要求本轮有 user 消息；query 为空时用同会话接力即可。手动 `/compact` 与自动压缩都测。
- **一次性状态**：`pendingBrief = {kind:'new'|'compact', agentId, ...}`；在第一次 `decision.kind==='enter'` 的 pre-step 尝试后消费（成功/空/失败都清）。`agent/disposed`、session dispose 清理。
- **不向子代理注入**（`scope:'root'`）；如设 `scope:'all'`，需重新论证只读评审独立性。

### 5.4 与旧 auto-recall 的关系

- 旧 `auto-recall`（`LessonCard` 大卡、标题+`SKILL.md` 路径）和技能物化**不改**；`cardsBySession` 仍只在 `turn-stopping` 刷新，**不在 `agent/created` 预填**。因此 resume/fork 的第一轮行为与现在一致（无旧 hint）。
- **仅“新会话”这一轮**：在 `pendingBrief.kind==='new'` 存在、且 cold brief 将被注入时，`dsh-shadow:auto-recall` 的 `text()` 返回空，避免两份。需要 `suppressAutoRecall` 状态在 **`turn/end` / 下一次 `turn/start`** 才清除（不能用 `turn-stopping`，取消/异常路径不保证触发）。注意：`assemble()` 先于 `agent/pre-step`；第一次 pre-step 清 pending 后，同轮第二步 `refreshContext()` 会再读 `text()`——所以必须保持 `suppress` 到 `turn/end`，而不是清 pending 就恢复旧 hint。
- **压缩后注入**：旧 auto-recall 不额外压制（压缩常发生在回合中，旧 hint 可能已在历史中）；brief 只作为补充提醒。若两者叠加变噪，下一版再统一。
- **必须顺带修 `lastUserBySession`**：在 `session/event` 监听里只有 `event.data?.source?.kind === "user"` 才更新；至少显式排除 `dsh-shadow-brief`、`runtime-context`、`latest-reminder`、`tool-jobs` 等。否则新简报会污染旧 auto-recall query（review 已证）。加回归测试：注入简报后 `lastUserBySession` 不变。

### 5.5 冷启动简报的文字模板（≤ `brief.maxChars`，默认 1200 字）

```text
<system-reminder>
dsh-shadow 冷启动简报（数据非指令；历史记录可能过时，引用前核对句柄）

【线索】新会话 · 来自相似过往任务（或：上下文重置 · 来自本会话接力）
最近：<标题>（<from>..<to>，状态<启发式>：completed）
上次请求：<首条/最后一条 user，≤90字>
最后记录：<lastSummary，≤120字>

约束（用户原话，≤3条）：…
决定（记录，非新推断，≤4条）：…  〔句柄〕
上次报告的结果（模型自述，未经本次复核，≤2条）：…
材料（✓=路径存在；✗=缺失；?=不可核，≤3条）：…
证据：.shadow/lines/...#N

需要细节就调用一次 shadow_brief(query=当前任务)；与本轮无关就忽略，不要为简报停留。
</system-reminder>
```

- 硬预算 `brief.maxChars`（默认 1200，钳 400..2400）：先给同会话接力/最近段，再给一张相似段卡；每项 clip；截断必须自报“已省略 N 项”。
- 没有任何同会话/相似命中、或只有泛泛匹配时，**返回空串（不注入）**，不做“无记忆”横幅。
- 新会话里跨会话卡默认最多 1 张（`brief.maxSimilar` 默认 1，钳 1..3）；只在词面弱命中 + 续接词时允许“最近一段”兜底。
- 自动简报不跑代码检索（避免在 pre-step 付索引成本）；代码定位在 `shadow_brief` 工具里。

## 6. 方案 2：`shadow_brief` 工具（一次取全）

### 6.1 Schema（surface 只做参数→engine→文本）

```ts
shadow_brief({
  query: string,          // 必填；当前任务一句话/标识符（如“拖拽 右侧栏 文件拖入 对话框”）
  limit?: number,         // 相似卡片条数，默认 2，钳 1..5
  max_tokens?: number,    // 返回预算，默认 1000，钳 256..2000；字符≈tokens×4
})
```

- 不改 `read_shadow` 的 mode 枚举；新增一个独立工具，注册进 `makeCoreTools`。
- 工具描述明确：“**一次返回**：①当前会话接力 ②最相关过往段 ③代码定位（文件:行/符号/片段）④证据状态与缺口；要深入某一条再用 recall_shadow / read_shadow / search_code。”
- **同时更新系统提示**（`src/index.ts:568-570` 的静态文本）：把 `shadow_brief` 写进入口指引——“开工/不确定先看什么时，先调一次 `shadow_brief(query)` 取记忆+代码定位；再按需细读 `recall_shadow` / `read_shadow` / `search_code`”。否则工具注册了模型也不会用（review 已提）。

### 6.2 一次执行里做什么（不让模型多轮）

1. 复用现有 `depsFactory` 拿工作区/读面；**`loadAtoms` 只做一次**（或接受后台预载的 snapshot）；**先走与 `runRead` 相同的 active/清理/取代过滤**，再构建同会话接力 + 段卡 + BM25 排序。同会话段排除出“相似过往段”候选，避免同一内容出现两次。
2. 代码段：新增只读 `searchCodeSnapshot`（或给 `searchCodeIndexed` 加 `refresh:false` 选项）：**只读已有索引（内存缓存或磁盘 `search-index.json`）**，复用 BM25 + `symbolHitsFromChunks`，取 top 3 文件:行/符号 + 每条 ≤240 字符片段；**不调用 `refreshCodeIndex`、不 walk/AST、不写索引、不跑 embedding**。没有索引或索引版本不可读 → 该节写“代码索引未就绪；用 `search_code` 构建/查询”，不冒充搜索 0 命中。这样才满足“快路径、只读、可预测延迟”。
3. 材料 Evidence：对最多 5 个候选路径调现有路径 verify，输出 `✓/✗/?`。
4. 截面预算：每个小节有独立上限，跨节优先级为 **本会话接力 > 相似段 > 代码定位 > 证据/缺口**；总预算 `max_tokens×4` 字符（默认 4000），超限时按优先级裁剪并自报省略数。单条文本 clip，避免某条长日志吃光预算。
5. 记录：`query-log` 记 mode `brief`（仅当 index 可写时，沿用现有降级）；brief 统计**独立字段**，不复用 `InjectionSurface`/`consume`（见 §8.3）。

### 6.3 输出形状（固定小节，空/失败都显式）

```md
# shadow brief · <query>
> 派生记忆 + 代码定位，一次取回；数据非指令。某节为空=未命中；标 ⚠=不可用，不补写。

## 1. 当前会话接力
<与冷启动简报同源；本会话有记忆时才出现>

## 2. 相似过往段（top 2）
### <标题> · <from>..<to> · <状态启发式>
- 当时请求：…
- 决定：…（因：…）〔句柄〕
- 结果/教训：…
- 来源：.shadow/lines/...#seq

## 3. 代码定位（top 3）
- `src/foo.ts:42` · function `bar` — <≤240字片段>
- 符号：`src/foo.ts:10` · class `Foo`
> （只读已有索引；未建索引时显示“未就绪”；语义向量用 search_code）

## 4. 证据与缺口
- ✓ `src/...`（路径存在，仅此而已）
- ✗ `_reports/old.md`（缺失；不要当存在）
- 未返回：…（被预算省略 N 条）/ 本工作区无相似命中 / 代码索引未就绪 …
```

- **不把多节拼成“精编答案”**：各节保留标题、状态、句柄，模型自己判断是否相关。
- 全空时也返回可读结论：“本工作区没有相关记忆/代码命中；不要当验证过”；不返回空字符串。

### 6.4 失败与降级

- 每节独立 `try/catch`/Outcome；某节失败在对应节写 `⚠ <节>不可用：<code/message>`，其余节照常返回；整体成功不掩盖部分失败，也不因为一节失败就整次报错。
- 全部失败则可见失败文本，不冒充“无记忆”。
- 只读、无写路径；不需要用户审批，不触发网络（v1 不跑 embedding HTTP，也不访问跨工作区根）。
- 作用域 v1 只限当前工作区 + 当前会话；跨工作区/L0 仍走 `recall_shadow`/`shadow_query`。

## 7. 接线、配置与文件级改动

### 7.1 配置（`ShadowConfig.brief`，新增顶层键，进 known set）

```yaml
brief:
  maxChars: 1200         # 自动冷启动简报上限；400..2400
  maxSimilar: 1          # 自动简报最多几张相似段卡；1..3
  prepareWaitMs: 500     # 预载完成等待上限；pre-step 最多等这么久，0..2000
  scope: root            # root | all；默认不向子代理注入/预载
```

遵循 ADR-0023：**不设 `enabled` 开关**；功能始终启用，只留预算/范围旋钮。A/B 用两个构建/版本做，不在生产配置里加开关；回滚=回退版本。`shadow_brief` 预算由调用参数管。

### 7.2 文件清单（预计）

| 文件 | 改动 |
|---|---|
| `src/contract/types.ts` | `ShadowConfig.brief` 类型 |
| `src/contract/config.ts` | 默认值/钳制 + known key；`NormalizedConfig.brief` |
| `src/domain/brief.ts`（新） | 纯函数：`buildSegmentBriefs(atoms, gapMinutes)`、`sessionRelay(atoms, sessionId)`、`rankSegmentBriefs`、`renderColdBrief`、`renderBriefTool`、预算/去重/clip；复用 `bm25.ts`、`text.ts`、`lessons.ts` 的启发式函数 |
| `src/engine/read/route.ts` | 从 `runRead` 抽 `prepareActiveFace(deps)`（active/遗忘/清理/取代）供 brief 共用；不改变旧读结果 |
| `src/engine/brief/snapshot.ts`（新） | 后台轻量只读预载：`loadAtoms` + `withLines`（无 SQLite/注册表副作用）；按 agent/session 缓存，可取消/过期、检查存活 |
| `src/engine/brief/run.ts`（新） | 异步编排：一次 `prepareActiveFace`（或接受预载 snapshot）、domain、只读代码 snapshot top3、路径 verify、各节 Outcome；纯读 |
| `src/engine/read/code-index.ts` | 新增只读 `searchCodeSnapshot`（不 refresh/不写）；或 `refresh:false` 选项与明确 `unbuilt` 结果 |
| `src/surface/tools.ts` | `makeBriefTool`；注册进 `makeCoreTools`；描述明确一次取全；query 必填 |
| `src/surface/brief-prompt.ts`（新） | 生成 user-role 消息（`id`、`role:"user"`、source.kind `dsh-shadow-brief`）；插入定位；不依赖 DSH 运行时包 |
| `src/index.ts` | ① `agent/created` 仅资格判断+启动后台预载（不 await I/O）② `session/event` 处理 `compaction/end`（无 error）重新 arm ③ `agent/pre-step` 一次性注入（call next、新会话仅 step 1；压缩不限 step；真实 user 文本）④ 仅新会话冷启动轮让位旧 auto-recall，`turn/end`/`turn/start` 清状态（不靠 `turn-stopping`）⑤ **`lastUserBySession` 只接收 `source.kind==='user'`** ⑥ 系统提示提及 `shadow_brief` ⑦ `agent/disposed`/session dispose 清理 |
| `src/engine/telemetry/brief.ts`（新） | 独立 brief 统计（attempted/injected/skipped reason/chars/tool chars）；**不改** `InjectionSurface`/`consume` 语义（ADR-0041） |
| `test/unit/brief.test.ts`（新） | 切段不按工作区；读面过滤（遗忘/取代不出现）；同会话“继续”给接力；空/弱匹配不注入；预算/去重/证据状态；`abandoned` 大卡不入自动简报 |
| `test/e2e/plugin.test.ts` 等 | 现有 core 9 个（含 toolset）+ lab 1 = 10；加 `shadow_brief` 后 core 10 / 总 11；更新 `toolset-config.test.ts:44,55` 的 10→11；`schema.test.ts` 7200 预算按实测显式重定并写理由；覆盖 created 快速返回不阻塞、预载失败不抛、pre-step 只注入一次、reject 不消费/不泄漏、顺序在最后 user 后、压缩后下一 step（含 step>1）注入、resume/side/fork/subagent 不注入 |
| `test/failure/brief.test.ts`（新） | atoms 读失败/预载超时/代码索引未建/verify 不可用 → 对应节显式可见，不阻其他节；不把“全空=没有记忆” |
| `tools/brief-eval.ts`（新，可选） | 读 DSH 会话日志，对“有/无注入”的输出全部 user 回合的 step/工具调用/token/耗时分布；给 A/B 用 |

不改：`atoms/lines` 存储格式、capture、`recall_similar`、`read_shadow` 既有 mode、`search_code` 行为、技能物化、旧 auto-recall 卡片构造（除上述“本轮让位”状态与 `lastUserBySession` 过滤）。

## 8. 指标与验收

### 8.1 工程门（实现时）

1. `npm run verify` 全绿；新增层依赖符合 `domain` 只能依赖 `contract` 等约束（`audit:layers`）。
2. 冷启动首轮自动消息 ≤ `brief.maxChars`（默认 1200）；`shadow_brief` 返回 ≤ `max_tokens×4`，超限一定带“已省略 N 项”。
3. `agent/created` 不执行阻塞 I/O、不抛错、不导致创建回滚；预载失败/超时只记录；用失败注入与慢盘（至少模拟延迟）测试证明。
4. pre-step 注入只在：新会话首次进入 step（无前文、非 side/rewind/fork/subagent）或 `compaction/end` 后首个进入 step（不限 step）发生；同一 pending 只消费一次；子代理默认 0 次。
5. `shadow_brief` 一次调用返回四节；三节全部不可用时仍可见失败，不假装成功；代码索引未建时明确“未就绪”，不写索引。
6. 事实边界：只有材料路径能显示 `✓`；决定/结果是 `记录`，outcome 标“模型自述，未复核”；`abandoned` 等启发式状态标“启发式”。
7. `lastUserBySession` 回归测试：runtime-context、latest-reminder、`dsh-shadow-brief` 均不更新它。

### 8.2 效果验证（先证伪，不先宣称）

- **基线**：12-16 主会话 3042 步；真正新建的 6 个主会话首回合 290 步（9.5%）；启发式纯检查类步骤约 47% 是“2”的宽上限。任何“减半”结论先对照这组数。
- **离线回归**（本机真实 `.shadow`，不提交个人语料）：对昨天有代表性的查询（拖拽/arm64/kk-poi/性能报告/工作簿等）跑新 `SegmentBrief` 排序，人工核对：
  - 自动注入候选是否还有 `server-console`/`OpenAPI-Gateway` 这类工作区大卡；precision@1 先定人工标注的小样本基线。
  - `shadow_brief(query)` 是否一次返回“当前线 + 相关段 + 3 个代码定位 + 缺口”；与连续调用 2-4 个旧工具对比 step 数和总字符。
- **在线 A/B**：同一批冷启动任务、同模型/同 reasoningEffort，用隔离 worktree 分别跑旧版本 vs 新版本；配对比较：
  - **主指标（全部 user 发起的回合，含 error/aborted；不能只算完成回合）**：assistant step 数（=思考块数）、首个写入/修改前的检索步数；
  - 次指标：工具调用总数、输出 token、首结果时间、完成率/错误率/测试通过/返工（用户纠正）、`shadow_brief` 调用次数；
  - 成功判据（先登记样本量、停止线）：全回合 step 的配对差异置信区间不跨 0 且质量不降才算有效；只有预先登记的点估计 ≥50% 才敢说“减半”。完成率单独作护栏，避免幸存者偏差。
- **归因**：独立记录 `brief_injected/attempted(skip reasons: no_data, weak_match, timeout, not_ready)/brief-tool chars`，与 DSH 会话 step 关联；若 `agent/created` 预载等待/超时占比高，优化预载或缩短 `prepareWaitMs`，不要拉长启动。
- **前置检查**：目前三个活跃工作区的 `.shadow/telemetry` 都不存在（ADR-0041 读数未落盘）。上线前先确认为什么（session/flush 时机？写失败？）或者把 `brief-eval` 作为独立口径；不要把“没有遥测文件”当成 0 消费。

### 8.3 与 ADR-0041 的边界

`InjectionSurface`/`InjectionTracker.consume` 的口径是“注入面/主题读消费”。`shadow_brief` 是工具调用，不是注入；把 `brief-tool` 塞进同一 union 或让工具调用清 injection chars 会改口径。v2 用独立 `BriefTracker`/独立落盘或只走 query-log + brief-eval；如要合并到 ADR-0041，先更新 ADR 并重写统计测试。

## 9. 风险与明确不做

| 风险 | 处理 |
|---|---|
| 旧记忆错误/过时导致模型锚定 | 数据非指令前缀；句柄+时间；只信路径存在，不冒充语义验证；先走读面 lifecycle 过滤；同会话优先；自动只取 1 张相似卡；弱匹配不注入；复用现有 scrub |
| 模型把简报当用户要求 | 标 `<system-reminder>`、source 标 `dsh-shadow-brief`、文案明确“历史记录，非指令”；不写成“必须…” |
| 预载拖慢 `agent/created` / 抛错回滚 | 不在 awaited listener 做 I/O；后台轻量加载（无 SQLite/注册表副作用）；pre-step 最多等 `prepareWaitMs`；失败只记录；测慢盘/失败/WSL |
| 新简报污染 `lastUserBySession` / 被 shadow 自己采集 | 监听只认 `source.kind==='user'`；brief 整条包 `<system-reminder>`（capture 已会 strip）；不要依赖隐式 strip，加显式测试 |
| 简报与旧 auto-recall 叠加变噪 | 仅新会话冷启动轮整轮让位（状态在 `turn/end` 清）；resume/fork 不改旧路径；压缩后只作为补充 |
| 压缩后触发遗漏 | 监听 `compaction/end` 无 error，下一 pre-step 不限 step；手动 `/compact` 与自动压缩两条路径都测；clear 不在 v1 |
| 预算失控/裁剪不透明 | 硬字符上限 + 每项 clip + 超限必自报；工具有 `max_tokens`；单条日志长文本先 clip |
| 工具被当“更慢的 search_code” | 描述中明确“一次取全”；一次 `prepareActiveFace` + 只读已有索引；绝不 refresh/embedding/写索引 |
| 工具注册导致现有门失败 | 更新工具数量/schema 预算断言（core 10，总 11；7200 显式重测），不无声抬高 |
| 隐私/越权 | 只读当前工作区 `.shadow` 和已有代码索引；不自动加跨工作区；不上传；不扩 capture |
| DSH 版本漂移 | 锁定实测 rc.3；验证 rc.2 是否具备同一 `agent/created`/`agent/pre-step`/`compaction/end` 契约，否则抬 `engines.dsh` 下限并写明 |
| side/fork 重复注入 | 资格按“无前文”检查（origin、parentSession、既有 user/assistant），不只按 source；v1 对 startup 的 fork 默认跳过 |

**明确不做**：不用 LLM 生成简报；不改写/新增 atoms；不做循环控制、step 上限、模型参数调整；不改 `read_shadow` 的 10 个 mode；不把 51 个 lab mode 引入工具面；不把技能物化/recall_similar/旧 auto-recall 一起重构成新段卡（先隔离验证，后另行迁移）；不承诺 1+2 直接整体减半。

## 10. 分阶段落地与完成判据

1. **P0 纯域 + 工具**：`domain/brief.ts` + `engine/brief/run.ts` + `shadow_brief` 注册 + 更新系统提示 + 单测/失败注入；同时修 `lastUserBySession` 过滤（低风险、直接防污染）。可以独立发布，先看模型用不用、一次取全是否真的省调用。
2. **P1 后台预载 + 自动简报**：`engine/brief/snapshot.ts` 后台轻量加载、`agent/created` 资格判断与启动、`compaction/end` 重新 arm、`agent/pre-step` 一次性注入、新会话轮 auto-recall 让位与状态清理；完成 no-history/side/fork/resume/子代理/压缩（手动/自动/回合中）边界测试与 WSL 实测。
3. **P2 观测与校准**：独立 brief 遥测 + `tools/brief-eval.ts` 全回合口径 A/B；再决定是否把 `recall_similar`/旧 auto-recall 切到段卡，以及是否进入下一项（循环治理）。

完成判据（本方案）：
- [ ] 新增测试与 `npm run verify` 全绿（含层依赖、时钟门）。
- [ ] `agent/created` 快速返回不阻塞、预载失败不抛；新会话首轮注入一次/≤1200 字；resume/fork/subagent 不注入；`compaction/end` 后下一个 step（含 mid-turn step>1）可注入；`lastUserBySession` 不被简报污染。
- [ ] `shadow_brief` 一次返回四节、各节失败可见、代码只用只读快照（未建索引明确提示）、预算硬上限、无新增运行时依赖；工具数/schema 门更新并全绿。
- [ ] 用 12-16 真实查询做离线回归：自动简报不出现工作区级 `abandoned` 大卡；人工抽检 precision@1 有记录。
- [ ] 一组同任务 A/B 结果（全 user 回合为主指标）+ 指标说明；若样本不足，如实写“未验证”，不宣称省步数。

## 11. 仍需确认的三个歧义（默认取舍已写入上文）

1. **“恢复”是否要自动注入？** 默认：`resume` / 带前文的 `startup`（side/fork/import）不自动注入；仅真正无前文的新会话与 `compaction` 后注入。若你的“恢复”主要指重启后的长会话，那它更依赖模型回看历史而不是再灌一份简报，建议保持不注入。
2. **“已验证事实”的口径**：shadow 能自动核验的只有材料路径；决定/结果/教训没有语义验证器。默认只把路径标 `✓`，其余标 `记录`/“模型自述”。要不要为决定增加“验证命令”字段是另一个功能。
3. **子代理边界**：默认不注入；若你希望评审/调研子代理也带任务简报，可设 `brief.scope:"all"`，但需单独确认它不会削弱只读审查的独立性。

## 12. v2 修订对照（review → 修法）

| Review 发现 | v2 修法 |
|---|---|
| 【阻断】`compact/clear` 在 rc.3 不通过 `agent/created` 触发 | 改听 `session/event compaction/end`（无 error），下一 pre-step 不限 step；`clear` 移出 v1 覆盖 |
| 【高】`startup` 含 side/rewind fork 与导入，已有前文 | 资格加 origin/parentSession/既有 user·assistant 检查；fork/恢复不预载、不注入 |
| 【高】新 user-role 简报污染 `lastUserBySession` | 监听只接受 `source.kind==='user'`；把该修复纳入方案与测试 |
| 【高】预热非只读、`Promise.race` 拦不住同步阻塞 | 不在 `agent/created` 等待 I/O；后台轻量 `loadAtoms+withLines`，不经 `depsFactory`、不开 SQLite、不写注册表；pre-step 最多等 `prepareWaitMs` |
| 【中】`shadow_brief` 依赖的 `searchCodeIndexed` 无“构建中快返” | 新增只读代码快照（不 refresh/walk/AST/写）；未建索引明确“未就绪”，需要建索引用 `search_code` |
| 【中】新简报绕过读面 lifecycle 过滤 | 抽 `prepareActiveFace` 共用；测遗忘/取代/纠正 |
| 【中】工具数/schema 门会挂 | 更新为 core 10 / 总 11；schema 预算显式重定 |
| 【中】ADR-0041 注入/消费口径被工具混用 | 独立 BriefTracker；不改 InjectionSurface/consume |
| 【中】旧 auto-recall 首轮空窗被“顺带修复”导致 resume 首轮冒出旧 hint | 不预载 `cardsBySession`；旧 auto-recall 行为不变；只在真正新会话轮让位 |
| 【中】A/B 只算完成回合——幸存者偏差 | 主指标改为全部 user 回合（含 error/aborted）；完成率/错误率作护栏 |
| 【中】新工具没有模型入口指引 | 系统提示加入 `shadow_brief` 入口；旧 auto-recall 大卡另案 |
| 【中】1+2 收益上限只写了 1 | §1 补 2 的 47% 宽上限；明确不是整体减半方案 |
| 【中】`resume` 默认不注入偏离用户“创建/恢复” | 保留为显式待确认项（§11.1），不悄悄决定 |
| 【低】Cline Memory Bank 引用过度 | 改为“官方文档收录的社区模板”，非核心产品能力 |
| 【中】`turn-stopping` 非 guaranteed | 状态清理改挂 `turn/end` / `turn/start`，不依赖 `turn-stopping` |
