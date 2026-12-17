import assert from "node:assert/strict";
import { normalizeConfig } from "../../dist/contract/config.js";
import { parseAtom } from "../../dist/domain/parse.js";
import {
  buildSegmentBriefs,
  mostRecentSegment,
  rankSegmentBriefs,
  renderBriefTool,
  renderColdBrief,
} from "../../dist/domain/brief.js";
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

console.log("✔ brief：按线切段 / 相似与续接排序 / 冷启动与工具渲染 / maxChars / 生命周期过滤 / 轻量快照");
