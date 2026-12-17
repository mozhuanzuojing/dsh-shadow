/**
 * engine/brief/eval — 从真实 DSH session.v4.jsonl.zstd 里按「用户回合」重算 brief 指标。
 *
 * 口径：
 * - 一个「用户回合」= 有 source.kind==='user' 的真实用户消息的 turn；续跑/子代理消息不算；
 * - steps = assistant/message 次数（≈思考/执行步数）；reasoningBlocks = reasoning 内容块；
 * - toolCalls 优先用 tool/call 事件（真实执行），缺失时回退 assistant 的 tool-call 内容块；
 * - brief 注入 = turn 内出现 source.kind==='dsh-shadow-brief' 的 user/message；
 * - auto-recall = runtime-context 文本含 "dsh-shadow 自动召回"（旧提示的可见标记）。
 *
 * 本模块不做 I/O、不做 zstd；由 CLI 解压后传文本。配对 A/B 只接受同 prompt（规范化哈希）的回合对。
 */

import { createHash } from "node:crypto";

export interface SessionMeta {
  id: string;
  cwd: string;
  createdAt?: number;
  delegationDepth: number;
  agentPreset?: string;
  compactionEnds: number;
}

export interface TurnMetrics {
  sessionId: string;
  turn: number;
  seqStart: number;
  firstUserTurn: boolean;
  hasUserPrompt: boolean;
  promptHash: string;
  promptHead: string;
  startAt: number;
  endAt?: number;
  durationMs?: number;
  endReason: string;
  completed: boolean;
  steps: number;
  reasoningBlocks: number;
  reasoningChars: number;
  toolCalls: number;
  shadowBriefCalls: number;
  memoryToolCalls: number;
  autoRecallHints: number;
  briefInjected: boolean;
  briefCount: number;
  briefChars: number;
  briefKind: string;
  compactCheckpoint: boolean;
  toolNames: Record<string, number>;
}

export interface ParsedSession {
  meta: SessionMeta;
  turns: TurnMetrics[];
  badLines: number;
  eventCount: number;
}

interface MutableTurn extends TurnMetrics {
  assistantToolCalls: number;
  assistantToolNames: Record<string, number>;
  promptText: string;
  lastSeq: number;
}

const MEMORY_TOOLS = new Set([
  "recall_shadow",
  "read_shadow",
  "shadow_query",
  "recall_similar",
  "shadow_brief",
  "shadow_adjudicate",
  "shadow_promote",
  "shadow_review",
]);

const promptOf = (data: any): string => {
  const content = data?.content;
  if (Array.isArray(content)) {
    return content.filter((c: any) => c?.type === "text" && typeof c.text === "string").map((c: any) => c.text).join("\n").trim();
  }
  return typeof data?.text === "string" ? data.text.trim() : "";
};

const normPrompt = (s: string): string => s.replace(/\r\n/g, "\n").trim().replace(/[ \t]+/g, " ");

const hashPrompt = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);

const newTurn = (sessionId: string, turn: number, seq: number, time: number): MutableTurn => ({
  sessionId, turn, seqStart: seq, firstUserTurn: false, hasUserPrompt: false,
  promptHash: "", promptHead: "", startAt: time, endReason: "", completed: false,
  steps: 0, reasoningBlocks: 0, reasoningChars: 0, toolCalls: 0, shadowBriefCalls: 0, memoryToolCalls: 0,
  autoRecallHints: 0, briefInjected: false, briefCount: 0, briefChars: 0, briefKind: "",
  compactCheckpoint: false, toolNames: {}, assistantToolCalls: 0, assistantToolNames: {},
  promptText: "", lastSeq: seq,
});

/**
 * 解析一个 session 的 jsonl 文本（已解压）。坏行进 badLines，不静默混入。
 */
export const parseSessionLog = (text: string, fallbackSessionId = ""): ParsedSession => {
  const rawLines = String(text ?? "").split(/\r?\n/);
  const events: any[] = [];
  let badLines = 0;
  for (const line of rawLines) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e === "object" && typeof e.type === "string") events.push(e);
      else badLines += 1;
    } catch {
      badLines += 1;
    }
  }
  const sessionEvent = events.find((e) => e.type === "session");
  const sm = sessionEvent?.data ?? {};
  const meta: SessionMeta = {
    id: String(sessionEvent?.id ?? sm.id ?? fallbackSessionId),
    cwd: String(sessionEvent?.cwd ?? sm.cwd ?? ""),
    ...(typeof (sessionEvent?.createdAt ?? sm.createdAt) === "number" ? { createdAt: sessionEvent?.createdAt ?? sm.createdAt } : {}),
    delegationDepth: Number(sessionEvent?.delegationDepth ?? sm.delegationDepth ?? 0) || 0,
    ...((sessionEvent?.agentPreset ?? sm.agentPreset) ? { agentPreset: String(sessionEvent?.agentPreset ?? sm.agentPreset) } : {}),
    compactionEnds: 0,
  };
  const turns = new Map<number, MutableTurn>();
  let currentTurn: number | null = null;
  const ensure = (turn: number, seq: number, time: number): MutableTurn => {
    let t = turns.get(turn);
    if (!t) { t = newTurn(meta.id, turn, seq, time); turns.set(turn, t); }
    return t;
  };
  for (const e of events) {
    const d = e.data ?? {};
    const seq = Number(e.seq ?? 0);
    const time = Number(e.time ?? 0);
    if (e.type === "turn/start") {
      currentTurn = Number(d.turn ?? seq);
      const t = ensure(currentTurn, seq, time);
      t.startAt = time || t.startAt;
      continue;
    }
    if (e.type === "compaction/end") {
      if (!d.error) meta.compactionEnds += 1;
      continue;
    }
    if (e.type === "turn/end") {
      const num = Number(d.turn ?? currentTurn ?? seq);
      const t = ensure(num, seq, time);
      t.endAt = time;
      t.durationMs = time && t.startAt ? Math.max(0, time - t.startAt) : undefined;
      t.endReason = String(d.reason?.kind ?? d.reason ?? "unknown");
      t.completed = t.endReason === "completed";
      if (currentTurn === num) currentTurn = null;
      continue;
    }
    // user/message 无 data.turn（DSH 日志），跟随当前 turn；其余事件自带 turn。
    const num = Number.isFinite(Number(d.turn)) ? Number(d.turn) : (currentTurn ?? -Math.max(1, seq) - 1);
    const relevant = e.type === "user/message" || e.type === "assistant/message" || e.type === "tool/call" || e.type === "tool/result";
    if (!relevant) continue;
    const t = ensure(num, seq, time);
    t.lastSeq = Math.max(t.lastSeq, seq);
    if (e.type === "user/message") {
      const kind = String(d.source?.kind ?? "");
      const body = promptOf(d);
      if (kind === "user") {
        t.hasUserPrompt = true;
        t.promptText = t.promptText ? `${t.promptText}\n${body}` : body;
        t.promptHead = normPrompt(t.promptText).slice(0, 80);
      } else if (kind === "dsh-shadow-brief") {
        t.briefInjected = true;
        t.briefCount += 1;
        t.briefChars += body.length;
        t.briefKind = String(d.source?.summary ?? "unknown");
      } else if (kind === "runtime-context") {
        if (body.includes("dsh-shadow 自动召回")) t.autoRecallHints += 1;
      } else if (kind === "compact-checkpoint") {
        t.compactCheckpoint = true;
      }
      continue;
    }
    if (e.type === "assistant/message") {
      t.steps += 1;
      const content = Array.isArray(d.message?.content) ? d.message.content : [];
      for (const c of content) {
        if (c?.type === "reasoning" && typeof c.text === "string") {
          t.reasoningBlocks += 1;
          t.reasoningChars += c.text.length;
        } else if (c?.type === "tool-call" && typeof c.name === "string") {
          t.assistantToolCalls += 1;
          t.assistantToolNames[c.name] = (t.assistantToolNames[c.name] ?? 0) + 1;
        }
      }
      continue;
    }
    if (e.type === "tool/call") {
      const name = String(d.name ?? "(unknown)");
      t.toolCalls += 1;
      t.toolNames[name] = (t.toolNames[name] ?? 0) + 1;
      if (name === "shadow_brief") t.shadowBriefCalls += 1;
      if (MEMORY_TOOLS.has(name)) t.memoryToolCalls += 1;
    }
  }
  const list = [...turns.values()].sort((a, b) => a.startAt - b.startAt || a.seqStart - b.seqStart || a.turn - b.turn);
  for (const t of list) {
    const norm = normPrompt(t.promptText);
    t.promptHash = norm ? hashPrompt(norm) : "";
    t.promptHead = norm.slice(0, 80);
    t.firstUserTurn = false;
    if (t.toolCalls === 0 && t.assistantToolCalls > 0) {
      t.toolCalls = t.assistantToolCalls;
      t.toolNames = t.assistantToolNames;
      t.shadowBriefCalls = t.toolNames.shadow_brief ?? 0;
      t.memoryToolCalls = Object.entries(t.toolNames).filter(([n]) => MEMORY_TOOLS.has(n)).reduce((a, [, v]) => a + v, 0);
    }
    delete (t as any).assistantToolCalls;
    delete (t as any).assistantToolNames;
    delete (t as any).promptText;
    delete (t as any).lastSeq;
  }
  let first = true;
  for (const t of list) {
    if (t.hasUserPrompt) { t.firstUserTurn = first; first = false; }
  }
  return { meta, turns: list as TurnMetrics[], badLines, eventCount: events.length };
};

export const userTurns = (turns: TurnMetrics[]): TurnMetrics[] => turns.filter((t) => t.hasUserPrompt);

export interface GroupStats {
  turns: number;
  sessions: number;
  stepsTotal: number;
  stepsMean: number;
  stepsMedian: number;
  stepsP90: number;
  toolCallsMean: number;
  reasoningBlocksMean: number;
  reasoningCharsMean: number;
  shadowBriefCallsTotal: number;
  briefInjectedTurns: number;
  autoRecallHintTurns: number;
  briefCharsMean: number;
  completionRate: number;
  meanDurationMs: number;
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const a = xs.slice().sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m]! : (a[m - 1]! + a[m]!) / 2;
};
const percentile = (xs: number[], p: number): number => {
  if (!xs.length) return 0;
  const a = xs.slice().sort((x, y) => x - y);
  const idx = Math.max(0, Math.min(a.length - 1, Math.ceil(p * a.length) - 1));
  return a[idx]!;
};
const round = (n: number, digits = 2): number => Number(n.toFixed(digits));

export const summarizeTurns = (turns: TurnMetrics[]): GroupStats => {
  const steps = turns.map((t) => t.steps);
  const durations = turns.map((t) => t.durationMs).filter((x): x is number => typeof x === "number");
  return {
    turns: turns.length,
    sessions: new Set(turns.map((t) => t.sessionId)).size,
    stepsTotal: steps.reduce((a, b) => a + b, 0),
    stepsMean: round(mean(steps)),
    stepsMedian: round(median(steps)),
    stepsP90: percentile(steps, 0.9),
    toolCallsMean: round(mean(turns.map((t) => t.toolCalls))),
    reasoningBlocksMean: round(mean(turns.map((t) => t.reasoningBlocks))),
    reasoningCharsMean: round(mean(turns.map((t) => t.reasoningChars)), 0),
    shadowBriefCallsTotal: turns.reduce((a, t) => a + t.shadowBriefCalls, 0),
    briefInjectedTurns: turns.filter((t) => t.briefInjected).length,
    autoRecallHintTurns: turns.filter((t) => t.autoRecallHints > 0).length,
    briefCharsMean: round(mean(turns.map((t) => t.briefChars)), 1),
    completionRate: round(turns.length ? turns.filter((t) => t.completed).length / turns.length : 0, 3),
    meanDurationMs: round(mean(durations), 0),
  };
};

export interface PairedTurn {
  key: string;
  promptHash: string;
  promptHead: string;
  control: TurnMetrics;
  treatment: TurnMetrics;
  diffSteps: number;
  diffToolCalls: number;
  diffReasoningBlocks: number;
}

export interface PairedResult {
  pairs: PairedTurn[];
  unmatchedControl: number;
  unmatchedTreatment: number;
  meanControlSteps: number;
  meanTreatmentSteps: number;
  meanDiffSteps: number;
  medianDiffSteps: number;
  percentChange: number;
  bootstrap95: [number, number] | null;
  treatmentFewer: number;
  ties: number;
  controlFewer: number;
  signTestP: number;
  meanDiffToolCalls: number;
  meanDiffReasoningBlocks: number;
}

/** 确定性 LCG（不引用 Math.random，便于复现）。 */
const lcg = (seed: number): (() => number) => {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 0x100000000;
  };
};

const bootstrapMean = (xs: number[], iterations = 2000, seed = 0x5b07): [number, number] | null => {
  if (xs.length < 2) return null;
  const rnd = lcg(seed);
  const means: number[] = [];
  for (let i = 0; i < iterations; i++) {
    let sum = 0;
    for (let j = 0; j < xs.length; j++) sum += xs[Math.floor(rnd() * xs.length)]!;
    means.push(sum / xs.length);
  }
  means.sort((a, b) => a - b);
  return [round(means[Math.floor(iterations * 0.025)]!), round(means[Math.floor(iterations * 0.975)]!)];
};

const comb = (n: number, k: number): number => {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - i + 1)) / i;
  return r;
};

const signTest = (a: number, b: number): number => {
  const n = a + b;
  if (!n) return 1;
  const k = Math.min(a, b);
  let tail = 0;
  for (let i = 0; i <= k; i++) tail += comb(n, i);
  return Math.min(1, (2 * tail) / 2 ** n);
};

/** 按「同 prompt 第 n 次出现」配对；prompt 规范化后 sha256 前 16 位。 */
export const pairTurns = (control: TurnMetrics[], treatment: TurnMetrics[]): PairedResult => {
  const index = (turns: TurnMetrics[]) => {
    const occ = new Map<string, number>();
    const map = new Map<string, TurnMetrics>();
    const sorted = turns.filter((t) => t.hasUserPrompt && t.promptHash).slice().sort((a, b) => a.startAt - b.startAt || a.sessionId.localeCompare(b.sessionId) || a.turn - b.turn);
    for (const t of sorted) {
      const n = occ.get(t.promptHash) ?? 0;
      occ.set(t.promptHash, n + 1);
      map.set(`${t.promptHash}#${n}`, t);
    }
    return map;
  };
  const cm = index(control), tm = index(treatment);
  const pairs: PairedTurn[] = [];
  for (const [key, c] of cm) {
    const t = tm.get(key);
    if (!t) continue;
    pairs.push({
      key, promptHash: c.promptHash, promptHead: c.promptHead, control: c, treatment: t,
      diffSteps: t.steps - c.steps,
      diffToolCalls: t.toolCalls - c.toolCalls,
      diffReasoningBlocks: t.reasoningBlocks - c.reasoningBlocks,
    });
  }
  const diffs = pairs.map((p) => p.diffSteps);
  const fewer = diffs.filter((d) => d < 0).length;
  const more = diffs.filter((d) => d > 0).length;
  const ties = diffs.filter((d) => d === 0).length;
  const meanC = mean(pairs.map((p) => p.control.steps));
  const meanT = mean(pairs.map((p) => p.treatment.steps));
  return {
    pairs,
    unmatchedControl: cm.size - pairs.length,
    unmatchedTreatment: tm.size - pairs.length,
    meanControlSteps: round(meanC),
    meanTreatmentSteps: round(meanT),
    meanDiffSteps: round(mean(diffs)),
    medianDiffSteps: round(median(diffs)),
    percentChange: meanC > 0 ? round((meanT - meanC) / meanC * 100, 1) : 0,
    bootstrap95: bootstrapMean(diffs),
    treatmentFewer: fewer,
    ties,
    controlFewer: more,
    signTestP: round(signTest(fewer, more), 4),
    meanDiffToolCalls: round(mean(pairs.map((p) => p.diffToolCalls))),
    meanDiffReasoningBlocks: round(mean(pairs.map((p) => p.diffReasoningBlocks))),
  };
};

/** 单语料按是否出现 brief 注入分组（观察性，不是随机 A/B）。 */
export const splitByBrief = (turns: TurnMetrics[]): { brief: TurnMetrics[]; control: TurnMetrics[] } => {
  const u = userTurns(turns);
  return { brief: u.filter((t) => t.briefInjected), control: u.filter((t) => !t.briefInjected) };
};

/** 结果一览：给 CLI 判定用；不替用户做 go/no-go。 */
export const verdictOf = (paired: PairedResult): { label: string; reason: string } => {
  if (paired.pairs.length < 2) return { label: "样本不足", reason: `仅 ${paired.pairs.length} 对，不能下结论` };
  const ci = paired.bootstrap95;
  const ciBelowZero = ci ? ci[1] < 0 : false;
  if (paired.percentChange <= -20 && ciBelowZero) return { label: "值得继续", reason: `配对均值下降 ${Math.abs(paired.percentChange)}%，bootstrap 95% CI 上界 ${ci![1]} < 0` };
  if (paired.percentChange >= 20) return { label: "信号为负", reason: `配对均值上升 ${paired.percentChange}%` };
  return { label: "未定", reason: `配对均值变化 ${paired.percentChange}%，CI ${ci ? `[${ci[0]}, ${ci[1]}]` : "样本不足"}` };
};
