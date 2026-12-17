/**
 * engine/brief — `shadow_brief` 的一次取全编排（只读）。
 *
 * 一次载入 + 一次排序；不调用旧 surface 工具、不跑 embedding、不写索引。
 */

import type { ContextStatus } from "../../contract/types.js";
import { err, ok, type Outcome } from "../../contract/outcome.js";
import type { ReadDeps } from "../read/types.js";
import type { FsPort } from "../../store/fs.js";
import { buildSegmentBriefs, mostRecentSegment, rankSegmentBriefs, renderBriefTool, settledAtoms, type BriefEvidence, type SegmentBrief } from "../../domain/brief.js";
import { loadBriefSnapshotFromDeps } from "./snapshot.js";
import { searchCodeSnapshot } from "../read/code-index.js";

export interface BriefToolRequest {
  query: string;
  limit?: number;
  maxTokens?: number;
  sessionId?: string;
}

export interface BriefToolResult {
  text: string;
  chars: number;
}

const absOf = (ws: string, p: string): string =>
  /^[A-Za-z]:[\\/]|^\//.test(p) ? p : `${String(ws).replace(/\\/g, "/").replace(/\/+$/, "")}/${p}`;

/** 只核验“路径是否存在”，不证明内容/决策正确。 */
export const verifyBriefPaths = async (
  fs: FsPort,
  ws: string,
  paths: string[],
  max = 5,
): Promise<BriefEvidence[]> => {
  const out: BriefEvidence[] = [];
  const seen = new Set<string>();
  for (const raw of paths) {
    const p = String(raw ?? "").trim();
    if (!p || seen.has(p)) continue;
    seen.add(p);
    let status: ContextStatus = "unknown";
    try {
      const st = await fs.stat(absOf(ws, p));
      status = st.ok ? "validated" : st.error.code === "NOT_FOUND" ? "stale" : "unknown";
    } catch {
      status = "unknown";
    }
    out.push({ path: p, status });
    if (out.length >= max) break;
  }
  return out;
};

const cardEvidencePaths = (relay: SegmentBrief | null, similar: { card: SegmentBrief }[], max = 5): string[] => {
  const out: string[] = [];
  const add = (p: string): void => {
    if (p && !out.includes(p) && out.length < max) out.push(p);
  };
  for (const e of relay?.evidence ?? []) add(e);
  for (const s of similar) for (const e of s.card.evidence) add(e);
  return out;
};

export const runBriefTool = async (deps: ReadDeps, req: BriefToolRequest): Promise<Outcome<BriefToolResult>> => {
  const query = String(req.query ?? "").trim();
  if (!query) return err("INVALID", "shadow_brief 需要 query（当前任务一句话/标识符）。");
  const snap = await loadBriefSnapshotFromDeps(deps);
  const sessionId = String(req.sessionId ?? "");
  const limit = Math.max(1, Math.min(5, Number(req.limit ?? 2) || 2));
  const warnings: string[] = [];
  let cards: ReturnType<typeof buildSegmentBriefs> = [];
  let relay: SegmentBrief | null = null;
  if (snap.ok) {
    cards = snap.value.cards;
    warnings.push(...snap.value.warnings);
  // 接力只看「已有助手输出/动作」的点：当前轮刚采集、尚无回复的用户点不能当历史回显。
    relay = sessionId
      ? mostRecentSegment(buildSegmentBriefs(settledAtoms(snap.value.atoms), deps.config.compact.gapMinutes), sessionId)
      : null;
  } else {
    warnings.push(`记忆读取失败（${snap.error.code}）：${snap.error.message}；第 1/2 节不可用，代码/证据仍返回`);
  }
  const similar = snap.ok
    ? rankSegmentBriefs(cards, query, {
      limit,
      minMatched: 2,
      excludeSessionId: sessionId || undefined,
    })
    : [];
  const evidence = await verifyBriefPaths(deps.fs, deps.ws, cardEvidencePaths(relay, similar, 5), 5);
  let code: { status: "ready" | "unbuilt"; hits?: { rel: string; start: number; end: number; kind: string; name: string; snippet: string }[]; message?: string };
  try {
    const snapshot = await searchCodeSnapshot({ fs: deps.fs, ws: deps.ws }, query, 3);
    code = snapshot.status === "ready"
      ? { status: "ready", hits: snapshot.hits }
      : { status: "unbuilt" };
  } catch (e) {
    code = { status: "unbuilt", message: `代码快照失败：${e instanceof Error ? e.message : String(e)}` };
  }
  const maxTokens = Math.max(256, Math.min(2000, Number(req.maxTokens ?? 1000) || 1000));
  const maxChars = Math.max(1024, Math.min(8000, maxTokens * 4));
  const text = renderBriefTool({ query, relay, similar, code, evidence, warnings, maxChars });
  return ok({ text, chars: text.length });
};
