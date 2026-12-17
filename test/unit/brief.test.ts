import assert from "node:assert/strict";
import { normalizeConfig } from "../../dist/contract/config.js";
import { parseAtom } from "../../dist/domain/parse.js";
import {
  buildSegmentBriefs,
  mostRecentSegment,
  rankSegmentBriefs,
  renderBriefTool,
  renderColdBrief,
  settledAtoms,
} from "../../dist/domain/brief.js";
import { extractMessage } from "../../dist/domain/collect.js";
import { selectBriefAtoms, loadBriefSnapshotLight } from "../../dist/engine/brief/snapshot.js";
import { MemoryFs } from "../../dist/store/fs.js";
import { atomText, seedCorpus, WS } from "../helpers.ts";

const mk = (opts: {
  rel: string;
  name: string;
  agent?: string;
  entry?: string;
  user?: string;
  summary?: string;
  goal?: string;
  decisions?: string[];
  actions?: string[];
  materials?: string[];
  date?: string;
  time?: string;
}) => {
  const date = opts.date ?? "2026-12-16";
  const time = opts.time ?? "100000";
  const text = atomText({
    entry: opts.entry ?? "src/drag.ts",
    date,
    time,
    agent: opts.agent,
    user: opts.user,
    summary: opts.summary,
    goal: opts.goal,
    decisions: (opts.decisions ?? []).map((x) => ({ text: x, source: "user" })),
    actions: opts.actions ?? ["改/读 src/drag.ts"],
    materials: opts.materials,
  });
  return parseAtom(text, opts.rel, opts.name);
};

const a1 = mk({
  rel: ".shadow/lines/2026-12-16--100000--s1.md#1",
  name: "2026-12-16--100000--a.md",
  agent: "s1",
  user: "拖拽右侧栏文件到输入框",
  summary: "实现拖拽 A",
  decisions: ["采用浏览器原生拖拽方案"],
  actions: ["改/读 src/drag.ts", "测试通过，结果正常"],
  materials: ["src/drag.ts", "docs/plan.md"],
});
const a2 = mk({
  rel: ".shadow/lines/2026-12-16--100000--s1.md#2",
  name: "2026-12-16--100005--b.md",
  agent: "s1",
  time: "100005",
  user: "继续修复拖拽，必须保持 DPR 缩放不变量",
  summary: "修复拖拽边界",
  decisions: ["保持用户取消手势时不要关闭编辑框"],
  actions: ["改/读 src/drag.ts", "修复失败，原因是事件未冒泡"],
  materials: ["src/drag.ts"],
});
const a3 = mk({
  rel: ".shadow/lines/2026-12-16--120000--s1.md#1",
  name: "2026-12-16--120000--c.md",
  agent: "s1",
  entry: "kk-poi",
  time: "120000",
  user: "kk-poi 签名不一致",
  summary: "修复 kk-poi 方法签名",
  actions: ["改/读 src/k.java", "构建成功，全部通过"],
});
const b1 = mk({
  rel: ".shadow/lines/2026-12-16--110000--s2.md#1",
  name: "2026-12-16--110000--d.md",
  agent: "s2",
  entry: "server-console",
  time: "110000",
  user: "做 arm64 构建包",
  summary: "arm64 构建完成",
  actions: ["改/读 build.ts", "测试通过"],
});

const cards = buildSegmentBriefs([a1, a2, a3, b1], 60);
assert.equal(cards.length, 3, `应按线切成 3 张卡，实际 ${cards.length}`);
const s1Cards = cards.filter((c) => c.sessionId === "s1");
assert.equal(s1Cards.length, 2, "同一 session 的两条线应是两张卡，不能合成工作区大卡");
assert.ok(cards.every((c) => c.title !== "dsh1"), "标题不能退化成工作区名");
const relay = mostRecentSegment(cards, "s1");
assert.ok(relay, "应有同会话接力");
assert.equal(relay!.title, "kk-poi 签名不一致", "接力应是 s1 最近一条线");
assert.ok(relay!.outcomes.some((x) => x.includes("构建成功")), "应抽到最近结果");

const dragRank = rankSegmentBriefs(cards, "拖拽 右侧栏 文件", { limit: 3, minMatched: 2, excludeSessionId: "s1" });
assert.equal(dragRank.length, 0, "排除本会话后不应把当前线当相似");
const crossDrag = rankSegmentBriefs(cards, "拖拽 右侧栏 文件", { limit: 3, minMatched: 2 });
assert.ok(crossDrag.length > 0 && crossDrag[0]!.card.sessionId === "s1", "跨会话查询应命中拖拽段");
const arm = rankSegmentBriefs(cards, "arm64 构建", { limit: 2, minMatched: 2, excludeSessionId: "s1" });
assert.ok(arm.length && arm[0]!.card.sessionId === "s2", "应命中 arm64 段");
const kk = rankSegmentBriefs(cards, "kk-poi", { limit: 2, minMatched: 2, excludeSessionId: "xxx" });
assert.ok(kk.length && kk[0]!.card.sessionId === "s1", "强 ASCII 标识符一个也应有资格");
assert.equal(rankSegmentBriefs(cards, "完全无关zzz", { limit: 2, minMatched: 2 }).length, 0, "无关查询不命中");
const cont = rankSegmentBriefs(cards, "继续", { limit: 1, minMatched: 2, excludeSessionId: "new", continuationFallback: true });
assert.ok(cont.length && cont[0]!.card.sessionId === "s1", "新会话的“继续”应回退到最近一段");
assert.equal(mostRecentSegment(cards, "no-such"), null);
assert.equal(renderColdBrief({ mode: "new-session", card: null }), "", "空卡不注入");
const cold = renderColdBrief({
  mode: "new-session",
  card: dragRank[0]?.card ?? s1Cards.find((c) => c.title.includes("拖拽"))!,
  evidence: [{ path: "src/drag.ts", status: "validated" }, { path: "docs/missing.md", status: "stale" }],
  maxChars: 600,
});
assert.ok(cold.includes("冷启动简报") && cold.includes("数据非指令"), "冷启动简报应带数据非指令");
assert.ok(cold.includes("约束（用户原话）"), "应带约束槽位");
assert.ok(cold.length <= 600, `冷启动简报应受 maxChars 约束，实际 ${cold.length}`);
assert.ok(cold.startsWith("<system-reminder>") && cold.endsWith("</system-reminder>"), "应包 system-reminder");

const briefToolText = renderBriefTool({
  query: "拖拽",
  relay: s1Cards.find((c) => c.title.includes("拖拽")) ?? null,
  similar: [{ card: cards.find((c) => c.sessionId === "s2")!, score: 1, matched: 1, strong: false }],
  code: { status: "unbuilt" },
  evidence: [{ path: "src/drag.ts", status: "validated" }],
  maxChars: 4000,
});
assert.ok(briefToolText.includes("当前会话接力") && briefToolText.includes("相似过往段"), "应有一次取全省略");
assert.ok(briefToolText.includes("代码索引未就绪"), "索引未建必须显式披露");
assert.ok(briefToolText.includes("✓ src/drag.ts"), "证据只标路径存在");

// ---- review 修复：常见词不享受强标识符待遇；标识符形状才保留 ----
const { strongAsciiTerms } = await import("../../dist/domain/bm25.js");
assert.deepEqual(strongAsciiTerms("fix the and return"), [], "常见英文词不应当强标识符");
assert.ok(strongAsciiTerms("authLabel").includes("authlabel"), "驼峰保留");
assert.ok(strongAsciiTerms("shadow_brief").includes("shadow_brief"), "下划线保留");
assert.ok(strongAsciiTerms("a3183bb").includes("a3183bb"), "含数字标识符保留");
assert.ok(strongAsciiTerms("dsh-remote-wsl").includes("wsl"), "连字符项目名整体及分段保留");
const fixCard = buildSegmentBriefs([mk({
  rel: ".shadow/lines/2026-12-16--140000--fix.md#1",
  name: "2026-12-16--140000--fix.md",
  agent: "s-fix",
  time: "140000",
  user: "fix the build",
  summary: "fix build done",
  actions: ["我：fix build done"],
})]);
assert.equal(rankSegmentBriefs(fixCard, "fix", { limit: 2, minMatched: 2 }).length, 0, "常见单字 fix 不应单命中过门");

// ---- review 修复：工具输出固定四节 + 预算省略自报 + 告警可见 ----
const emptyTool = renderBriefTool({ query: "zzz", relay: null, similar: [], code: { status: "unbuilt" }, evidence: [], maxChars: 2000 });
for (const h of ["## 1. 当前会话接力", "## 2. 相似过往段", "## 3. 代码定位", "## 4. 证据与缺口"]) assert.ok(emptyTool.includes(h), `固定节缺失：${h}`);
const warned = renderBriefTool({ query: "alpha", relay: null, similar: [], code: { status: "unbuilt" }, evidence: [], warnings: ["线读取告警：坏行"], maxChars: 2000 });
assert.ok(warned.includes("⚠ 线读取告警：坏行"), "线解析告警必须出现在输出里");
const manySimilar = Array.from({ length: 8 }, (_, i) => ({ card: s1Cards[0]!, score: 8 - i, matched: 3, strong: true }));
const tight = renderBriefTool({ query: "拖拽", relay: s1Cards[0]!, similar: manySimilar, code: { status: "unbuilt" }, evidence: [], maxChars: 1200 });
assert.ok(tight.length <= 1200, `maxChars 约束失效：${tight.length}`);
assert.match(tight, /已(按预算\/上限)?省略 \d+ 项|已省略部分内容/, "预算丢项必须自报数量，不能静默");

// 配置：默认/钳制；无 enabled 开关
const c = normalizeConfig({});
assert.equal(c.brief.maxChars, 1200);
assert.equal(c.brief.maxSimilar, 1);
assert.equal(c.brief.prepareWaitMs, 500);
assert.equal(c.brief.scope, "root");
const c2 = normalizeConfig({ brief: { maxChars: 9999, maxSimilar: 9, prepareWaitMs: 9999, scope: "all" } });
assert.equal(c2.brief.maxChars, 2400);
assert.equal(c2.brief.maxSimilar, 3);
assert.equal(c2.brief.prepareWaitMs, 2000);
assert.equal(c2.brief.scope, "all");

// 生命周期/取代：旧版本不应进简报
const older = mk({ rel: ".shadow/atoms/2026-12-15--100000-e.md", name: "2026-12-15--100000-e.md", date: "2026-12-15", time: "100000", entry: "src/x.ts", goal: "同一个目标", summary: "旧结果", user: "目标" });
const newer = mk({ rel: ".shadow/atoms/2026-12-16--100000-e.md", name: "2026-12-16--100000-e.md", entry: "src/x.ts", goal: "同一个目标", summary: "新结果", user: "目标" });
const cfg = normalizeConfig({ shadowRoot: WS });
const sel = selectBriefAtoms([older, newer], new Map(), cfg, new Date("2026-12-16T12:00:00"));
assert.ok(sel.atoms.some((a) => a.rel === newer.rel), "新版本应保留");
assert.ok(!sel.atoms.some((a) => a.rel === older.rel), "同目标旧版本应被 superseded 过滤");
assert.ok(sel.omittedSuperseded >= 1);

// 轻量快照：只读 atoms ∪ lines（MemoryFs 也走同一函数）
const light = await loadBriefSnapshotLight({
  fs: new MemoryFs(seedCorpus()),
  ws: WS,
  config: normalizeConfig({ shadowRoot: WS }),
  now: new Date("2026-09-06T12:00:00"),
});
assert.equal(light.ok, true);
if (light.ok) assert.ok(light.value.cards.length >= 1, "轻量快照应生成卡");

// ---- 污染防护：子代理消息不算用户消息/决定 ----
const legacyAgent = mk({
  rel: ".shadow/lines/2026-12-16--212245--sub.md#1",
  name: "2026-12-16--212245--sub.md",
  agent: "sub-session",
  time: "212245",
  user: "Agent lead sent a message: 你是只读审查员，不要修改任何文件。",
  summary: "Agent lead sent a message: 只读审查",
  decisions: ["不要修改任何文件", "此处保留前 600 字）"],
  actions: ["我：审查结论（只读）"],
});
assert.equal(buildSegmentBriefs([legacyAgent]).length, 0, "旧数据里只有子代理消息的卡不应进入简报");
assert.equal(mostRecentSegment(buildSegmentBriefs([legacyAgent]), "sub-session"), null, "子代理卡不能当同会话接力");

// ---- 污染防护：截断残片不当决定/摘要 ----
const artifact = mk({
  rel: ".shadow/lines/2026-12-16--120000--art.md#1",
  name: "2026-12-16--120000--art.md",
  agent: "s-art",
  time: "120000",
  user: "请选择方案并说明",
  summary: "交付采用 B…（**已截断**：原文 900 字，此处保留前 600 字）",
  decisions: ["此处保留前 600 字）", "采用方案 B"],
  actions: ["我：采用方案 B 完成"],
});
const artCard = buildSegmentBriefs([artifact])[0]!;
assert.ok(artCard.decisions.every((d) => !d.text.includes("保留前")), `决策不应含截断残片：${JSON.stringify(artCard.decisions)}`);
assert.ok(artCard.decisions.some((d) => d.text === "采用方案 B"), "正常决定应保留");
assert.ok(!artCard.lastSummary.includes("保留前"), `摘要不应含截断标记：${artCard.lastSummary}`);

// ---- 污染防护：刚采集的用户点不是历史接力 ----
const liveUser = mk({
  rel: ".shadow/lines/2026-12-16--130000--live.md#1",
  name: "2026-12-16--130000--live.md",
  agent: "s-live",
  time: "130000",
  user: "当前刚发出的问题，不要读取或修改文件",
  decisions: ["不要读取或修改文件"],
  actions: [],
});
const liveCards = buildSegmentBriefs([liveUser]);
assert.equal(liveCards.length, 1);
assert.equal(liveCards[0]!.hasHumanPrompt, true);
assert.equal(liveCards[0]!.hasAssistantRecord, false, "只有用户点、没有助手输出 → 未完成");
assert.equal(mostRecentSegment(liveCards, "s-live"), null, "未完成的当前轮不能当历史接力");
assert.equal(settledAtoms([liveUser]).length, 0, "settledAtoms 必须排除只有用户点的当前轮");

// ---- 污染防护：非用户 source.kind 不进采集（旧无 source 的合成事件仍兼容） ----
const msgEvent = (sourceKind: string | undefined, text: string) => ({
  type: "user/message",
  data: { content: [{ type: "text", text }], ...(sourceKind ? { source: { kind: sourceKind } } : {}) },
});
assert.equal(extractMessage(msgEvent("agent-message", "子代理任务")), null, "agent-message 不是用户消息");
assert.equal(extractMessage(msgEvent("runtime-context", "上下文")), null, "runtime-context 不是用户消息");
assert.equal(extractMessage(msgEvent("compact-checkpoint", "摘要")), null, "compaction 摘要不是用户消息");
assert.ok(extractMessage(msgEvent("user", "真正的问题")), "source.kind=user 应保留");
assert.ok(extractMessage(msgEvent(undefined, "旧/合成事件")), "无 source 的旧事件应兼容");
assert.ok(extractMessage({ type: "assistant/message", data: { message: { content: [{ type: "text", text: "我：完成" }] } } } as any), "assistant 消息不受用户来源过滤影响");

console.log("✔ brief：按线切段 / 相似与续接排序 / 冷启动与工具渲染 / maxChars / 生命周期过滤 / 轻量快照 / 来源·残片·自回声防污染");
