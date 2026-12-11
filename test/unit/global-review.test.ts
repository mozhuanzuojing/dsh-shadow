import assert from "node:assert/strict";
import {
  T_LOW,
  T_HIGH,
  reviewerId,
  sameReviewer,
  validateScore,
  effectiveScores,
  computeVerdict,
  visibilityOf,
  reviewClosed,
  verdictBadge,
} from "../../dist/store/global-review.js";

// ADR-0045：L0 延迟评审 —— 先写先可见、全部低分才剔除、2 个高分锁定、评语必填、作者不得自评。
// 这条规则的形状是「求同存异」：一个区域反对不算否决；两个区域背书才算定论。

const author = { provider: "deepseek", model: "v4.1-flash" };
const other = (model: string) => ({ provider: "deepseek", model });
const s = (model: string, score: number, note = "理由") => ({ by: other(model), score, note, at: "2026-12-12T00:00:00Z" });

// 1) 身份
assert.equal(reviewerId({ provider: "DS", model: "X" }), "ds/x");
assert.ok(sameReviewer({ provider: "a", model: "b" }, { provider: "A", model: "B" }));
assert.ok(!sameReviewer(author, other("v4.1-flash")) === false, "同 provider 同 model 视为同一区域");

// 2) 一枚票的校验：评语必填、1..5、身份要 provider+model
assert.ok(validateScore({ by: other("m"), score: 4, note: "  " }).some((p) => p.includes("NOTE_REQUIRED")));
assert.ok(validateScore({ by: other("m"), score: 9, note: "x" }).some((p) => p.includes("1..5")));
assert.ok(validateScore({ by: { provider: "", model: "" }, score: 4, note: "x" }).some((p) => p.includes("provider")));
assert.equal(validateScore({ by: other("m"), score: 4, note: "跨区成立" }).length, 0);
assert.ok(validateScore({ by: other("m"), score: 4, note: "x".repeat(201) }).some((p) => p.includes("过长")));

// 3) 有效票：自评/无评语/重复 reviewer 都不算
const raw = [s("m1", 5), { ...s("m2", 1), note: "  " }, { ...s("deepseek", 5), by: author }, s("m1", 2, "覆盖前一票")];
const eff = effectiveScores(raw as never, author);
assert.equal(eff.length, 1, "只剩 m1 的有效票（m2 无评语、作者自评、m1 重复取最新）");
assert.equal(Number(eff[0]!.score), 2, "同一 reviewer 重复票取最后一次");

// 4) 零票 = unreviewed（先写先可见，不 pending）
const v0 = computeVerdict([], author);
assert.equal(v0.status, "unreviewed");
assert.equal(visibilityOf("convention", v0).visible, true, "0 票也可见（延迟判断）");

// 5) 一个区域反对不算否决（求同存异）⇒ tentative 仍可见
const v1 = computeVerdict([s("a", 2), s("b", 3)], author);
assert.equal(v1.status, "tentative");
assert.equal(v1.low, 1);
assert.equal(visibilityOf("convention", v1).visible, true);

// 6) **全部**低分才剔除 ⇒ retracted，且不展示
const v2 = computeVerdict([s("a", 1), s("b", 2)], author);
assert.equal(v2.status, "retracted");
assert.equal(visibilityOf("convention", v2).visible, false, "全部低分才不可见");
assert.equal(visibilityOf("capability", v2).visible, false, "capability 也会被全低分剔除");

// 7) 2 个高分 ⇒ locked（终局），且之后低分不改判
const v3 = computeVerdict([s("a", T_HIGH), s("b", 5), s("c", 1)], author);
assert.equal(v3.status, "locked");
assert.ok(v3.high >= 2);
assert.ok(v3.lockedBy && v3.lockedBy.length === 2, "锁定要留下是哪两票");
assert.ok(reviewClosed(v3), "锁定后不再接受评审");
const v4 = computeVerdict([s("a", T_HIGH), s("b", T_HIGH), s("c", 1), s("d", 1)], author);
assert.equal(v4.status, "locked", "锁后加再多低分也不改判");

// 8) 1 个高分不够锁 ⇒ tentative
assert.equal(computeVerdict([s("a", 5), s("b", 2)], author).status, "tentative");

// 9) capability 未锁定 ⇒ 可见但 unverified（策略 A）
assert.equal(visibilityOf("capability", v0).unverified, true, "capability 未复核要标 unverified");
assert.equal(visibilityOf("capability", v3).unverified, false, "锁定后不再 unverified");
assert.equal(visibilityOf("convention", v0).unverified, true);

// 10) 读路径标记：未复核 / 已定论 / 有区域反对
assert.ok(verdictBadge(v0).includes("未复核"));
assert.ok(verdictBadge(v3).includes("已定论"));
const badge = verdictBadge(v1, ["deepseek/m：只对本项目成立"]);
assert.ok(badge.includes("认为不成立"));

console.log(`✔ global-review：延迟评审（0 票可见 / 全低才剔除 / 2 高锁定 / 评语必填 / 自评拒收）· T_LOW=${T_LOW} T_HIGH=${T_HIGH}`);
