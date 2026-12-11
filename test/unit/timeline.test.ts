import assert from "node:assert/strict";
import { buildTimeline } from "../../dist/domain/timeline.js";
import type { ParsedAtom } from "../../dist/contract/types.js";

const line = ".shadow/lines/L.md";
// 只给 timeline 消费的字段；其余 ParsedAtom 字段与本测试无关，显式 cast（不伪造完整 parse）。
const A = (rel: string, time: string, extra: Record<string, unknown> = {}): ParsedAtom => ({
  rel, date: "2026-12-01", time, decisions: [], decisionEvents: [], info: [], userMessages: [], summary: "", ...extra,
} as unknown as ParsedAtom);

// 1) 乱序输入 → 严格升序
const a1 = A(`${line}#1`, "10:00");
const a2 = A(`${line}#2`, "10:01");
const a3 = A(`${line}#3`, "10:02");
const t1 = buildTimeline([a3, a1, a2], [a1.rel]);
assert.deepEqual(t1.nodes.map((n) => n.when), ["2026-12-01 10:00", "2026-12-01 10:01", "2026-12-01 10:02"], "应按时间升序");

// 2) 决策 ← 同线前一点：弱因果 0.6 + derivation（非因果断言）
const info = A(`${line}#1`, "10:00", { info: ["网关 500"] });
const dec = A(`${line}#2`, "10:01", { decisions: ["改成异步"] });
const t2 = buildTimeline([info, dec], [dec.rel]);
const c = t2.links.find((l) => l.type === "possible_causal_link");
assert.ok(c, "决策应产弱因果边");
assert.equal(c!.confidence, 0.6);
assert.equal(c!.derivation, "decision_follows_observation");
assert.equal(c!.from, info.rel);

// 3) 孤立点 → 无时间关联（无边）
const solo = A(".shadow/lines/M.md#1", "10:00");
const t3 = buildTimeline([solo], [solo.rel]);
assert.equal(t3.nodes.length, 1);
assert.equal(t3.links.length, 0, "孤立点应无时间关联");

// 4) 超上限 → 披露 truncated
const many = Array.from({ length: 25 }, (_, i) => A(`${line}#${i + 1}`, `10:${String(i).padStart(2, "0")}`));
const t4 = buildTimeline(many, [many[0]!.rel], { maxNodes: 20 });
assert.equal(t4.nodes.length, 20);
assert.equal(t4.truncated, 5, "超限应披露未展开数");

console.log("✔ timeline：升序 + 决策弱因果(0.6) + 孤立点无边 + 超限披露");
