/**
 * v3 domain — 时间线（纯派生、只读）：把点按时间排成「前因→本点→后果」的有序骨架。
 *
 * 只读、无 LLM、无时钟、无随机；不改 source。边=推断，必须带 derivation/confidence。
 * 不搬 lab/vendor/selfhood/temporal（它依赖 observation traces，核心不产）。
 */
import type { ParsedAtom } from "../contract/types.js";

export type TimelineLinkType = "followed_by" | "possible_causal_link";

export interface TimelineNode {
  rel: string;
  when: string;
  kind: "decision" | "info" | "user" | "other";
  summary: string;
}

export interface TimelineLink {
  from: string;
  to: string;
  type: TimelineLinkType;
  confidence: number;
  derivation: string;
}

export interface Timeline {
  nodes: TimelineNode[];
  links: TimelineLink[];
  /** 超过 maxNodes 未展开的点数（>0 必须披露）。 */
  truncated?: number;
}

const lineOf = (rel: string): string => rel.split("#")[0] ?? rel;
const tsOf = (a: ParsedAtom): string => `${a.date} ${a.time ?? ""}`.trim();
const kindOf = (a: ParsedAtom): TimelineNode["kind"] => {
  if ((a.decisionEvents?.length ?? 0) > 0 || (a.decisions?.length ?? 0) > 0) return "decision";
  if ((a.info?.length ?? 0) > 0) return "info";
  if ((a.userMessages?.length ?? 0) > 0) return "user";
  return "other";
};

export interface TimelineOpts {
  maxNodes?: number;
  maxLinks?: number;
}

/**
 * 以 seeds 为起点，取它们所在**整条线**的点，按时间升序：
 * - `followed_by`：同线相邻（置信 1，rule=timestamp_order）；
 * - `possible_causal_link`：决策 ← 同线紧邻前一点（置信 0.6，rule=decision_follows_observation，**非因果断言**）。
 */
export const buildTimeline = (atoms: ParsedAtom[], seeds: string[], opts: TimelineOpts = {}): Timeline => {
  const maxNodes = Math.max(1, opts.maxNodes ?? 20);
  const maxLinks = Math.max(1, opts.maxLinks ?? 30);
  const seedSet = new Set(seeds);
  const lines = new Set(seeds.map(lineOf));
  const cand = atoms.filter((a) => seedSet.has(a.rel) || lines.has(lineOf(a.rel)));
  const sorted = [...cand].sort((x, y) => tsOf(x).localeCompare(tsOf(y)) || x.rel.localeCompare(y.rel));
  const truncated = Math.max(0, sorted.length - maxNodes);
  const kept = sorted.slice(0, maxNodes);

  const nodes: TimelineNode[] = kept.map((a) => ({
    rel: a.rel,
    when: tsOf(a),
    kind: kindOf(a),
    summary: String(a.summary || a.userMessages?.[0] || "").slice(0, 80),
  }));

  const links: TimelineLink[] = [];
  for (let i = 0; i < kept.length - 1; i++) {
    const a = kept[i]!;
    const b = kept[i + 1]!;
    if (lineOf(a.rel) !== lineOf(b.rel)) continue;
    links.push({ from: a.rel, to: b.rel, type: "followed_by", confidence: 1, derivation: "timestamp_order" });
  }
  for (let i = 1; i < kept.length; i++) {
    const a = kept[i - 1]!;
    const b = kept[i]!;
    if (lineOf(a.rel) !== lineOf(b.rel)) continue;
    if (kindOf(b) !== "decision") continue;
    links.push({
      from: a.rel,
      to: b.rel,
      type: "possible_causal_link",
      confidence: 0.6,
      derivation: "decision_follows_observation",
    });
  }

  const out: Timeline = { nodes, links: links.slice(0, maxLinks) };
  if (truncated > 0) out.truncated = truncated;
  return out;
};
