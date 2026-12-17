import assert from "node:assert/strict";
import { BriefTracker, parseBriefLines, rollupBriefs } from "../../dist/engine/telemetry/brief.js";
import { InjectionTracker } from "../../dist/engine/telemetry/injections.js";

const t = new BriefTracker();
t.noteColdAttempt("s1", "/ws/a", "new");
t.noteColdInjected("s1", "/ws/a", "new", 700);
t.noteColdAttempt("s1", "/ws/a", "compact");
t.noteColdSkipped("s1", "/ws/a", "compact", "no_relay");
t.noteColdAttempt("s2", "/ws/a", "new");
t.noteColdSkipped("s2", "/ws/a", "new", "no_match");
t.noteTool("s2", "/ws/a", true, 1500);
t.noteTool("s2", "/ws/a", false, 0);
const s1 = t.take("s1", "2026-12-17");
assert.ok(s1);
assert.equal(s1!.kind, "brief-summary");
assert.equal(s1!.cold.attempts, 2);
assert.equal(s1!.cold.injected, 1);
assert.equal(s1!.cold.skipped, 1);
assert.equal(s1!.cold.chars, 700);
assert.equal(s1!.cold.kinds.new!.injected, 1);
assert.equal(s1!.cold.kinds.compact!.skipped, 1);
assert.equal(s1!.cold.skipReasons.no_relay, 1);
assert.equal(t.take("s1", "2026-12-17"), null, "take 后清空，不重复写行");

const s2 = t.take("s2", "2026-12-17");
assert.ok(s2);
assert.equal(s2!.tool.calls, 2);
assert.equal(s2!.tool.ok, 1);
assert.equal(s2!.tool.failed, 1);
assert.equal(s2!.tool.chars, 1500);

const empty = new BriefTracker();
empty.noteColdSkipped("no-attempt", "/ws/a", "new", "x"); // 没 attempt 但有状态；take 也要能拿到
assert.ok(empty.take("no-attempt", "2026-12-17")?.cold.skipped === 1);
const never = new BriefTracker();
assert.equal(never.take("absent", "2026-12-17"), null);

const parsed = parseBriefLines([
  JSON.stringify(s1),
  "not json",
  JSON.stringify({ kind: "injection-summary", session: "x" }),
  JSON.stringify(s2),
]);
assert.equal(parsed.rows.length, 2);
assert.equal(parsed.bad, 2, "坏行/别的遥测类型不混入 brief");
const roll = rollupBriefs(parsed.rows);
assert.equal(roll.sessions, 2);
assert.equal(roll.cold.injected, 1);
assert.equal(roll.tool.calls, 2);
assert.equal(roll.cold.skipReasons.no_relay, 1);

// 独立性：给旧 InjectionTracker 记注入，不影响 brief tracker；brief 也不给自己记消费。
const inj = new InjectionTracker();
inj.note("s2", "/ws/a", "auto-recall", 100);
const b2 = new BriefTracker();
b2.noteTool("s2", "/ws/a", true, 100);
assert.equal(inj.take("s2", "2026-12-17")?.consumed, 0);
assert.equal(b2.take("s2", "2026-12-17")?.tool.calls, 1);
assert.equal(b2.take("s2", "2026-12-17"), null);

console.log("✔ brief telemetry：独立计数 / 跳过原因 / 工具调用 / take 清空 / 坏行隔离 / 不并入 ADR-0041");
