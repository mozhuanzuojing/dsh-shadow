/**
 * v2 store — L0 全局记忆的**延迟评审**（ADR-0045）。
 *
 * 口径（用户 2026-12-12 定稿，三轮修订后的最终形态）：
 * - **先写先可见**：0 票也能用（`unreviewed`），不设 pending 等待；
 * - **延迟打分、延迟判断**：别的区域（不同 `provider+model`）路过时打分，有票即重算；
 * - **只有全部低分才剔除**（`allLow` ⇒ `retracted`，不再展示）——「求同存异」：一个区域反对不算否决；
 * - **2 个高分即锁定**（≥ `T_HIGH` 的独立票 ≥2 ⇒ `locked`，终局，不再接受评审）；
 * - **评语必填**：低分票的评语就是「哪些区域不成立」的差异说明，挂在条目上，不是被平均掉的噪声。
 *
 * 不变量：
 * 1. 作者不得自评；同一 `provider+model` 只算一票（换会话刷分不算独立）；
 * 2. 无评语的票整票作废（不计入任何判定）；
 * 3. 锁定后不再改判（低分票保留为差异附注）；
 * 4. 撤回不是删除：记录连同评语留存，`retractedAt` 可审计。
 */

export const T_LOW = 3;
export const T_HIGH = 4;
export const MAX_NOTE = 200;

export interface Reviewer {
  provider: string;
  model: string;
}

export interface Score {
  by: Reviewer;
  score: number;
  note: string;
  at: string;
  /** 被判「不合理」的低分票：内容保留（可审计），但不参与判定。 */
  dismissed?: { by: Reviewer; note: string; at: string };
}

/** unreviewed=0 票；tentative=有票但既未全低也未锁；locked=2 高分终局；retracted=全部低分。 */
export type VerdictStatus = "unreviewed" | "tentative" | "locked" | "retracted" | "passed";

export interface Verdict {
  status: VerdictStatus;
  /** 有效票数（去自评、去无评语、按 reviewer 去重后）。 */
  n: number;
  /** ≥ T_HIGH 的票数。 */
  high: number;
  low: number;
  tLow: number;
  tHigh: number;
  /** `locked` 时记录是哪两票给的定论（可审计）。 */
  lockedBy?: string[];
  /** `passed` 时记录被判定为不合理的那条低分票（可审计）。 */
  passedBy?: { target: string; by: Reviewer; note: string };
  at?: string;
}

export interface GlobalVisibility {
  visible: boolean;
  /** 可见但未定论（capability 走这条路）：读时标「未复核/未定论」。 */
  unverified: boolean;
}

export const reviewerId = (r: Reviewer | undefined): string =>
  `${String(r?.provider ?? "").toLowerCase()}/${String(r?.model ?? "").toLowerCase()}`;

export const sameReviewer = (a: Reviewer | undefined, b: Reviewer | undefined): boolean =>
  Boolean(a && b) && reviewerId(a) === reviewerId(b);

/** 一枚票的机械校验：分数 1..5、评语必填 ≤200、身份必须含 provider+model。 */
export const validateScore = (input: { by?: Reviewer; score?: unknown; note?: unknown }): string[] => {
  const problems: string[] = [];
  const s = Number(input.score);
  if (!Number.isFinite(s) || s < 1 || s > 5) problems.push(`score 必须是 1..5 的有限数（收到 ${JSON.stringify(input.score)}）`);
  const note = String(input.note ?? "").trim();
  if (!note) problems.push("NOTE_REQUIRED：必须写一句评语（低分票的评语就是「哪些区域不成立」的差异说明）");
  else if (note.length > MAX_NOTE) problems.push(`评语过长（${note.length} > ${MAX_NOTE}）`);
  if (!String(input.by?.provider ?? "").trim() || !String(input.by?.model ?? "").trim()) {
    problems.push("评审者身份必须含 provider 与 model（只给 session 不算独立区域）");
  }
  return problems;
};

/** 汇总有效票：自评、无评语、同 reviewer 重复票都不算。 */
export const effectiveScores = (scores: Score[], author: Reviewer | undefined): Score[] => {
  const latest = new Map<string, Score>();
  for (const s of scores ?? []) {
    if (!s?.by) continue;
    if (author && sameReviewer(s.by, author)) continue;
    if (s.dismissed) continue;
    if (!String(s.note ?? "").trim()) continue;
    const n = Number(s.score);
    if (!Number.isFinite(n) || n < 1 || n > 5) continue;
    latest.set(reviewerId(s.by), s);
  }
  return [...latest.values()];
};

/** 延迟判断：纯函数，随时按当前票重算（幂等）。 */
export const computeVerdict = (
  scores: Score[],
  author: Reviewer | undefined,
  opts: { tLow?: number; tHigh?: number; now?: string } = {},
): Verdict => {
  const tLow = Number(opts.tLow ?? T_LOW);
  const tHigh = Number(opts.tHigh ?? T_HIGH);
  const valid = effectiveScores(scores, author);
  const high = valid.filter((s) => Number(s.score) >= tHigh);
  const low = valid.filter((s) => Number(s.score) < tLow);
  if (high.length >= 2) {
    return {
      status: "locked",
      n: valid.length,
      high: high.length,
      low: low.length,
      tLow,
      tHigh,
      lockedBy: high.slice(0, 2).map((s) => reviewerId(s.by)),
      at: opts.now,
    };
  }
  // 低分被判定「不合理」⇒ 直接标记为通过（终局）：这条低分不再参与否决。
  const dismissedLow = (scores ?? []).find((x) => x.dismissed && Number(x.score) < tLow);
  if (dismissedLow) {
    return {
      status: "passed",
      n: valid.length,
      high: high.length,
      low: low.length,
      tLow,
      tHigh,
      passedBy: { target: reviewerId(dismissedLow.by), by: dismissedLow.dismissed!.by, note: dismissedLow.dismissed!.note },
      at: opts.now,
    };
  }  if (valid.length === 0) return { status: "unreviewed", n: 0, high: 0, low: 0, tLow, tHigh, at: opts.now };

  if (low.length === valid.length) return { status: "retracted", n: valid.length, high: 0, low: low.length, tLow, tHigh, at: opts.now };
  return { status: "tentative", n: valid.length, high: high.length, low: low.length, tLow, tHigh, at: opts.now };
};

/** 读路径可见性：撤回的不显示；capability 一律可见（未锁定时标 unverified）。 */
export const visibilityOf = (kind: string, verdict: Verdict): GlobalVisibility => {
  if (verdict.status === "retracted") return { visible: false, unverified: false };
  const locked = verdict.status === "locked";
  return kind === "capability" ? { visible: true, unverified: !locked } : { visible: true, unverified: !locked };
};

/** 锁定后不再接受评审（工具层据此返回明确失败，而不是静默忽略）。 */
export const reviewClosed = (verdict: Verdict | undefined): boolean =>
  verdict?.status === "locked" || verdict?.status === "passed";

/** 读路径标记（一行）：让「尚未复核 / 已定论 / 有区域反对」在**使用现场**可见。 */
export const verdictBadge = (verdict: Verdict, lowNotes: string[] = []): string => {
  const parts: string[] = [];
  if (verdict.status === "unreviewed") parts.push("未复核");
  else if (verdict.status === "locked") parts.push(`已定论 · ${verdict.high} 高票${verdict.lockedBy?.length ? `（${verdict.lockedBy.join(" / ")}）` : ""}`);
  else if (verdict.status === "passed") parts.push(`已通过（低分被判不合理：${verdict.passedBy?.target ?? "?"}）`);
  else parts.push(`${verdict.n} 区域复核 · ${verdict.high} 高 / ${verdict.low} 低`);
  if (verdict.status !== "locked" && verdict.low > 0 && lowNotes.length) parts.push(`⚠ ${verdict.low} 区域认为不成立：${lowNotes[0]}`);
  return parts.join(" · ");
};


