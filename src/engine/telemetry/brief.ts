/**
 * v2 engine/telemetry — 独立 brief 遥测（不并入 ADR-0041 的 InjectionSurface/consume）。
 *
 * 回答：
 * - 冷启动/压缩简报尝试了多少次、注入/跳过多少、跳过原因、注入字符；
 * - `shadow_brief` 工具调用了多少次、成功/失败、返回字符。
 *
 * 落点：`<ws>/.shadow/telemetry/brief-<YYYY-MM-DD>.jsonl`（每会话一行汇总；写失败不阻塞但不静默）。
 * 纯内存累加，turn-stopping / session/flush / dispose 时 take 落盘；不记录 query 原文。
 */

import type { Outcome } from "../../contract/outcome.js";
import { ok } from "../../contract/outcome.js";
import type { FsPort } from "../../store/fs.js";

export type ColdBriefKind = "new" | "compact";

export interface BriefColdKindStat {
  attempts: number;
  injected: number;
  skipped: number;
  chars: number;
}

export interface BriefColdStat extends BriefColdKindStat {
  kinds: Partial<Record<ColdBriefKind, BriefColdKindStat>>;
  skipReasons: Record<string, number>;
}

export interface BriefToolStat {
  calls: number;
  ok: number;
  failed: number;
  chars: number;
}

export interface BriefSummary {
  kind: "brief-summary";
  session: string;
  ws: string;
  date: string;
  cold: BriefColdStat;
  tool: BriefToolStat;
  firstAt: string;
  lastAt: string;
}

interface PendingState {
  ws: string;
  cold: BriefColdStat;
  tool: BriefToolStat;
  firstAt: number;
  lastAt: number;
}

const emptyKind = (): BriefColdKindStat => ({ attempts: 0, injected: 0, skipped: 0, chars: 0 });
const emptyCold = (): BriefColdStat => ({ attempts: 0, injected: 0, skipped: 0, chars: 0, kinds: {}, skipReasons: {} });
const emptyTool = (): BriefToolStat => ({ calls: 0, ok: 0, failed: 0, chars: 0 });

export class BriefTracker {
  private map = new Map<string, PendingState>();

  private stateOf(session: string, ws: string): PendingState {
    let s = this.map.get(session);
    if (!s) {
      s = { ws, cold: emptyCold(), tool: emptyTool(), firstAt: Date.now(), lastAt: Date.now() };
      this.map.set(session, s);
    }
    if (ws) s.ws = ws;
    s.lastAt = Date.now();
    return s;
  }

  private kindOf(s: PendingState, kind: ColdBriefKind): BriefColdKindStat {
    return (s.cold.kinds[kind] ??= emptyKind());
  }

  noteColdAttempt(session: string, ws: string, kind: ColdBriefKind): void {
    if (!session) return;
    const s = this.stateOf(session, ws);
    s.cold.attempts += 1;
    this.kindOf(s, kind).attempts += 1;
  }

  noteColdInjected(session: string, ws: string, kind: ColdBriefKind, chars: number): void {
    if (!session) return;
    const s = this.stateOf(session, ws);
    const n = Math.max(0, Math.floor(Number(chars) || 0));
    s.cold.injected += 1;
    s.cold.chars += n;
    const k = this.kindOf(s, kind);
    k.injected += 1;
    k.chars += n;
  }

  noteColdSkipped(session: string, ws: string, kind: ColdBriefKind, reason: string): void {
    if (!session) return;
    const s = this.stateOf(session, ws);
    s.cold.skipped += 1;
    s.cold.skipReasons[reason] = (s.cold.skipReasons[reason] ?? 0) + 1;
    this.kindOf(s, kind).skipped += 1;
  }

  noteTool(session: string, ws: string, ok: boolean, chars: number): void {
    if (!session) return;
    const s = this.stateOf(session, ws);
    s.tool.calls += 1;
    if (ok) s.tool.ok += 1;
    else s.tool.failed += 1;
    s.tool.chars += Math.max(0, Math.floor(Number(chars) || 0));
  }

  sessions(): string[] {
    return [...this.map.keys()];
  }

  /** 取走一个会话的汇总；完全没有任何 brief 事件时返回 null（不写空行）。 */
  take(session: string, date: string): BriefSummary | null {
    const s = this.map.get(session);
    if (!s) return null;
    const active = s.cold.attempts > 0 || s.cold.injected > 0 || s.cold.skipped > 0 || s.tool.calls > 0;
    this.map.delete(session);
    if (!active) return null;
    return {
      kind: "brief-summary",
      session,
      ws: s.ws,
      date,
      cold: s.cold,
      tool: s.tool,
      firstAt: new Date(s.firstAt).toISOString(),
      lastAt: new Date(s.lastAt).toISOString(),
    };
  }
}

export const appendBriefSummary = async (fs: FsPort, summary: BriefSummary): Promise<Outcome<void>> => {
  const ws = String(summary.ws).replace(/\\/g, "/").replace(/\/+$/, "");
  if (!ws) return ok(undefined);
  const dir = `${ws}/.shadow/telemetry`;
  const mk = await fs.mkdirp(dir);
  if (!mk.ok) return mk;
  return fs.appendText(`${dir}/brief-${summary.date}.jsonl`, `${JSON.stringify(summary)}\n`);
};

export interface BriefFlushFailure {
  session: string;
  ws: string;
  code: string;
  message: string;
}

/**
 * 取走并写入所有会话的 brief 汇总。失败不抛出、不阻塞会话，但必须返回给调用方
 * （由组合根记成 Signal/debug），不能空 catch 静默吞掉。
 */
export const flushBriefTracker = async (
  briefs: BriefTracker,
  fsBySession: Map<string, FsPort>,
  date: string,
): Promise<BriefFlushFailure[]> => {
  const failures: BriefFlushFailure[] = [];
  for (const sid of briefs.sessions()) {
    const sum = briefs.take(sid, date);
    const fsPort = fsBySession.get(sid);
    fsBySession.delete(sid);
    if (!sum || !sum.ws) continue;
    if (!fsPort) {
      failures.push({ session: sid, ws: sum.ws, code: "NO_FS", message: "缺少会话 fs/policy，统计未写入" });
      continue;
    }
    try {
      const r = await appendBriefSummary(fsPort, sum);
      if (!r.ok) failures.push({ session: sid, ws: sum.ws, code: r.error.code, message: r.error.message });
    } catch (e) {
      failures.push({ session: sid, ws: sum.ws, code: "EXCEPTION", message: e instanceof Error ? e.message : String(e) });
    }
  }
  return failures;
};

export const parseBriefLines = (texts: string[]): { rows: BriefSummary[]; bad: number } => {
  const rows: BriefSummary[] = [];
  let bad = 0;
  for (const text of texts) {
    for (const line of String(text ?? "").split("\n")) {
      if (!line.trim()) continue;
      try {
        const raw = JSON.parse(line) as BriefSummary;
        if (raw && raw.kind === "brief-summary" && typeof raw.session === "string" && raw.cold && raw.tool) rows.push(raw);
        else bad += 1;
      } catch {
        bad += 1;
      }
    }
  }
  return { rows, bad };
};

export const rollupBriefs = (rows: BriefSummary[]): {
  sessions: number;
  cold: BriefColdStat;
  tool: BriefToolStat;
} => {
  const cold = emptyCold();
  const tool = emptyTool();
  for (const r of rows) {
    cold.attempts += r.cold.attempts ?? 0;
    cold.injected += r.cold.injected ?? 0;
    cold.skipped += r.cold.skipped ?? 0;
    cold.chars += r.cold.chars ?? 0;
    for (const [k, v] of Object.entries(r.cold.kinds ?? {})) {
      if (!v) continue;
      const cur = (cold.kinds[k as ColdBriefKind] ??= emptyKind());
      cur.attempts += v.attempts ?? 0; cur.injected += v.injected ?? 0; cur.skipped += v.skipped ?? 0; cur.chars += v.chars ?? 0;
    }
    for (const [k, v] of Object.entries(r.cold.skipReasons ?? {})) {
      cold.skipReasons[k] = (cold.skipReasons[k] ?? 0) + (Number(v) || 0);
    }
    tool.calls += r.tool.calls ?? 0;
    tool.ok += r.tool.ok ?? 0;
    tool.failed += r.tool.failed ?? 0;
    tool.chars += r.tool.chars ?? 0;
  }
  return { sessions: new Set(rows.map((r) => r.session)).size, cold, tool };
};
