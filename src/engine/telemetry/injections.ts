/**
 * v2 engine/telemetry — 注入点消耗读数（ADR-0041）。
 *
 * 为什么：v3.0.13 的自动召回曾在**一个会话里注入 828 次**，去重后只有 12 种标题，模型直接学会忽略它；
 * 而「有没有用」当时没有任何读数，所以半年后才发现。这条机制只回答三个问题：
 * ① 每会话注入了多少次、多少字符（按注入面分）；② 注入之后**到底有没有**调 recall/主题读；
 * ③ 消费率与「每次消费前平均被灌了多少字符」。
 *
 * 边界：只统计、不判定相关性（相关性是读路径的事）；写盘失败**不阻塞**会话，但不静默（返回 Outcome）。
 * 落点：`<ws>/.shadow/telemetry/injections-<date>.jsonl`（每会话一行汇总，不按步写——否则日志本身又成噪声）。
 */

import type { Outcome } from "../../contract/outcome.js";
import { ok } from "../../contract/outcome.js";
import type { FsPort } from "../../store/fs.js";

export type InjectionSurface = "auto-recall" | "cross-inventory" | "cross-section";

export interface SurfaceStat {
  n: number;
  chars: number;
}

export interface InjectionSummary {
  kind: "injection-summary";
  session: string;
  ws: string;
  date: string;
  /** 按注入面聚合：注入了多少次、多少字符。 */
  surfaces: Partial<Record<InjectionSurface, SurfaceStat>>;
  /** 注入之后发生过多少次「主题读」（recall_shadow / read_shadow({topic}) / shadow_query）。 */
  consumed: number;
  /** 那些消费发生时，已经被灌进去的字符总量（越小越好）。 */
  charsBeforeConsume: number;
  firstAt: string;
  lastAt: string;
}

interface PendingState {
  ws: string;
  surfaces: Map<InjectionSurface, SurfaceStat>;
  chars: number;
  consumed: number;
  charsBeforeConsume: number;
  firstAt: number;
  lastAt: number;
}

/**
 * 进程内累加器：每次注入 add，每次主题读 consume；会话 flush 时 take 出一行汇总。
 * 纯内存、确定性；同一 session 反复 note 只累加（不写盘），所以每步注入不会放大 I/O。
 */
export class InjectionTracker {
  private map = new Map<string, PendingState>();

  private stateOf(session: string, ws: string): PendingState {
    let s = this.map.get(session);
    if (!s) {
      s = { ws, surfaces: new Map(), chars: 0, consumed: 0, charsBeforeConsume: 0, firstAt: Date.now(), lastAt: Date.now() };
      this.map.set(session, s);
    }
    if (ws) s.ws = ws;
    return s;
  }

  note(session: string, ws: string, surface: InjectionSurface, chars: number, now = Date.now()): void {
    if (!session || chars <= 0) return;
    const s = this.stateOf(session, ws);
    const cur = s.surfaces.get(surface) ?? { n: 0, chars: 0 };
    s.surfaces.set(surface, { n: cur.n + 1, chars: cur.chars + chars });
    s.chars += chars;
    s.lastAt = now;
  }

  /** 主题读发生：把「当前已灌入的字符量」记到这次消费上，然后清零（下一次消费重新计）。 */
  consume(session: string, now = Date.now()): boolean {
    const s = session ? this.map.get(session) : undefined;
    if (!s || s.chars <= 0) return false;
    s.consumed += 1;
    s.charsBeforeConsume += s.chars;
    s.chars = 0;
    for (const [k, v] of s.surfaces) s.surfaces.set(k, { n: v.n, chars: 0 });
    s.lastAt = now;
    return true;
  }

  sessions(): string[] {
    return [...this.map.keys()];
  }

  /**
   * 取走一个会话的汇总（flush 用）。**没有任何注入**时返回 null（不写空行）。
   * 注意：`surfaces[n].chars` 在消费后会被清零，`chars` 只反映「尚未被消费」的量——
   * 这是刻意的：我们要的是「每次消费前被灌了多少」，不是历史总量。
   */
  take(session: string, date: string): InjectionSummary | null {
    const s = this.map.get(session);
    if (!s) return null;
    const totalN = [...s.surfaces.values()].reduce((a, v) => a + v.n, 0);
    if (totalN <= 0) {
      this.map.delete(session);
      return null;
    }
    const surfaces: Partial<Record<InjectionSurface, SurfaceStat>> = {};
    for (const [k, v] of s.surfaces) surfaces[k] = { n: v.n, chars: v.chars };
    this.map.delete(session);
    return {
      kind: "injection-summary",
      session,
      ws: s.ws,
      date,
      surfaces,
      consumed: s.consumed,
      charsBeforeConsume: s.charsBeforeConsume,
      firstAt: new Date(s.firstAt).toISOString(),
      lastAt: new Date(s.lastAt).toISOString(),
    };
  }
}

/** 追加一行汇总到 `<ws>/.shadow/telemetry/injections-<date>.jsonl`；失败**不阻塞**，交给调用方决定是否披露。 */
export const appendInjectionSummary = async (fs: FsPort, summary: InjectionSummary): Promise<Outcome<void>> => {
  const dir = `${String(summary.ws).replace(/\\/g, "/").replace(/\/+$/, "")}/.shadow/telemetry`;
  const mk = await fs.mkdirp(dir);
  if (!mk.ok) return mk;
  return fs.appendText(`${dir}/injections-${summary.date}.jsonl`, `${JSON.stringify(summary)}\n`);
};

/** 解析若干 jsonl 文本（测试与 CLI 共用）：坏行跳过并计数，不静默。 */
export const parseInjectionLines = (texts: string[]): { rows: InjectionSummary[]; bad: number } => {
  const rows: InjectionSummary[] = [];
  let bad = 0;
  for (const text of texts) {
    for (const line of String(text ?? "").split("\n")) {
      if (!line.trim()) continue;
      try {
        const raw = JSON.parse(line) as InjectionSummary;
        if (raw && raw.kind === "injection-summary" && typeof raw.session === "string") rows.push(raw);
        else bad += 1;
      } catch {
        bad += 1;
      }
    }
  }
  return { rows, bad };
};

export interface SurfaceRollup {
  surface: string;
  n: number;
  chars: number;
}

/** 汇总成一屏可读的表（CLI 用）：按注入面 + 全局消费率。 */
export const rollupInjections = (rows: InjectionSummary[]): {
  sessions: number;
  consumed: number;
  consumedRate: number;
  charsBeforeConsume: number;
  perSurface: SurfaceRollup[];
} => {
  const per = new Map<string, SurfaceRollup>();
  let consumed = 0;
  let charsBeforeConsume = 0;
  for (const r of rows) {
    consumed += r.consumed ?? 0;
    charsBeforeConsume += r.charsBeforeConsume ?? 0;
    for (const [surface, v] of Object.entries(r.surfaces ?? {})) {
      const cur = per.get(surface) ?? { surface, n: 0, chars: 0 };
      cur.n += v?.n ?? 0;
      cur.chars += v?.chars ?? 0;
      per.set(surface, cur);
    }
  }
  const total = [...per.values()].reduce((a, v) => a + v.n, 0);
  return {
    sessions: rows.length,
    consumed,
    consumedRate: total > 0 ? Math.min(1, consumed / Math.max(1, rows.length)) : 0,
    charsBeforeConsume,
    perSurface: [...per.values()].sort((a, b) => b.n - a.n),
  };
};

export const emptyTracker = (): InjectionTracker => new InjectionTracker();
export const okNoop = (): Outcome<void> => ok(undefined);
