/**
 * brief-eval — 全回合口径读真实 DSH session 日志，评估冷启动简报 / shadow_brief。
 *
 * 只读、不调用模型、不写 DSH 日志。支持两种模式：
 *  1) 单语料观察：同一批 session 中按“本回合是否出现 dsh-shadow-brief 注入”分组（非随机，不能当因果）；
 *  2) 配对 A/B：--control-dir 旧日志 vs --treatment-dir 新日志，按规范化 user prompt 的哈希配对，
 *     输出 steps / toolCalls / reasoningBlocks 的配对差、bootstrap 95% CI、符号检验。
 *
 * 用法：
 *   node tools/brief-eval.ts [--sessions-dir PATH] [--cwd SUBSTR] [--since YYYY-MM-DD] [--until YYYY-MM-DD]
 *                            [--first-turn] [--include-subagents] [--json]
 *                            [--control-dir PATH --treatment-dir PATH] [--ws PATH]
 *
 * 指标口径：steps = assistant/message 次数；toolCalls = tool/call 事件（缺失回退 assistant 的 tool-call 块）。
 * 只有带 source.kind==='user' 的真实用户消息的回合计入（子代理默认排除）。
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { zstdDecompressSync } from "node:zlib";
import {
  parseSessionLog,
  summarizeTurns,
  splitByBrief,
  userTurns,
  pairTurns,
  verdictOf,
  type TurnMetrics,
  type ParsedSession,
  type PairedResult,
  type GroupStats,
} from "../dist/engine/brief/eval.js";
import { parseBriefLines, rollupBriefs, type BriefSummary } from "../dist/engine/telemetry/brief.js";

interface CliArgs {
  sessionsDir?: string;
  controlDir?: string;
  treatmentDir?: string;
  cwd?: string;
  since?: string;
  until?: string;
  firstTurn: boolean;
  includeSubagents: boolean;
  json: boolean;
  ws?: string;
}

const parseArgs = (argv: string[]): CliArgs => {
  const a: CliArgs = { firstTurn: false, includeSubagents: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const next = (): string | undefined => argv[++i];
    if (k === "--sessions-dir") a.sessionsDir = next();
    else if (k === "--control-dir") a.controlDir = next();
    else if (k === "--treatment-dir") a.treatmentDir = next();
    else if (k === "--cwd") a.cwd = next();
    else if (k === "--since") a.since = next();
    else if (k === "--until") a.until = next();
    else if (k === "--ws") a.ws = next();
    else if (k === "--first-turn") a.firstTurn = true;
    else if (k === "--include-subagents") a.includeSubagents = true;
    else if (k === "--json") a.json = true;
    else if (k === "--help" || k === "-h") {
      console.log("用法: node tools/brief-eval.ts [--sessions-dir PATH] [--cwd SUBSTR] [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--first-turn] [--include-subagents] [--json] [--control-dir PATH --treatment-dir PATH] [--ws PATH]");
      process.exit(0);
    } else {
      console.error(`[brief-eval] 未知参数：${k}`);
      process.exit(2);
    }
  }
  return a;
};

const dayStart = (d: string): number | null => {
  const t = Date.parse(`${d}T00:00:00`);
  return Number.isFinite(t) ? t : null;
};
const dayEnd = (d: string): number | null => {
  const t = Date.parse(`${d}T00:00:00`);
  return Number.isFinite(t) ? t + 86_400_000 : null;
};

const walk = (dir: string, out: string[] = []): string[] => {
  if (!existsSync(dir)) return out;
  let entries: any[];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const ent of entries) {
    const p = join(dir, String((ent as any).name));
    if ((ent as any).isDirectory?.()) walk(p, out);
    else if (/^session\.v4\.jsonl(\.zstd|\.zst)?$/.test(String((ent as any).name))) out.push(p);
  }
  return out;
};

const readSessionFile = (p: string): { text?: string; error?: string } => {
  try {
    const buf = readFileSync(p);
    if (/\.zst(?:d)?$/.test(p)) return { text: zstdDecompressSync(buf).toString("utf8") };
    return { text: buf.toString("utf8") };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
};

interface Loaded {
  sessions: { file: string; parsed: ParsedSession }[];
  turns: TurnMetrics[];
  files: string[];
  unreadable: { file: string; error: string }[];
  badLines: number;
}

const loadTurns = (dir: string, args: CliArgs): Loaded => {
  const files = walk(resolve(dir));
  const since = args.since ? dayStart(args.since) : null;
  const until = args.until ? dayEnd(args.until) : null;
  const needle = args.cwd ? args.cwd.toLowerCase() : "";
  const sessions: { file: string; parsed: ParsedSession }[] = [];
  const unreadable: { file: string; error: string }[] = [];
  let badLines = 0;
  for (const file of files) {
    const r = readSessionFile(file);
    if (r.text === undefined) { unreadable.push({ file, error: r.error ?? "unreadable" }); continue; }
    const fallbackId = /[/\\]([^/\\]+)[/\\]session\.v4\.jsonl/.exec(file)?.[1] ?? file;
    const parsed = parseSessionLog(r.text, fallbackId);
    badLines += parsed.badLines;
    if (!args.includeSubagents && parsed.meta.delegationDepth > 0) continue;
    if (needle && !parsed.meta.cwd.toLowerCase().includes(needle)) continue;
    sessions.push({ file, parsed });
  }
  const turns: TurnMetrics[] = [];
  for (const s of sessions) {
    for (const t of s.parsed.turns) {
      if (!t.hasUserPrompt) continue;
      if (since !== null && t.startAt < since) continue;
      if (until !== null && t.startAt >= until) continue;
      if (args.firstTurn && !t.firstUserTurn) continue;
      turns.push(t);
    }
  }
  turns.sort((a, b) => a.startAt - b.startAt || a.sessionId.localeCompare(b.sessionId));
  return { sessions, turns, files, unreadable, badLines };
};

interface TelemetryRollup {
  files: string[];
  rows: { summary: ReturnType<typeof rollupBriefs>; rows: BriefSummary[] };
  bad: number;
}

const readTelemetry = (ws: string, args: CliArgs): TelemetryRollup | null => {
  const dir = join(resolve(ws), ".shadow", "telemetry");
  if (!existsSync(dir)) return null;
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => /^brief-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort(); } catch { return null; }
  const since = args.since ?? "0000-00-00";
  const until = args.until ?? "9999-99-99";
  const picked = names.filter((n) => {
    const d = /^brief-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(n)?.[1] ?? "";
    return d >= since && d <= until;
  });
  const texts = picked.map((n) => readFileSync(join(dir, n), "utf8"));
  const parsed = parseBriefLines(texts);
  return { files: picked, rows: { summary: rollupBriefs(parsed.rows), rows: parsed.rows }, bad: parsed.bad };
};

const printStats = (label: string, s: GroupStats | undefined, indent = "  "): void => {
  if (!s) { console.log(`${indent}${label}: (no data)`); return; }
  console.log(`${indent}${label}: turns=${s.turns} sessions=${s.sessions} steps(mean/median/p90)=${s.stepsMean}/${s.stepsMedian}/${s.stepsP90} tools/turn=${s.toolCallsMean} reasoningBlocks/turn=${s.reasoningBlocksMean} shadow_brief=${s.shadowBriefCallsTotal} briefInjectedTurns=${s.briefInjectedTurns} autoRecallHintTurns=${s.autoRecallHintTurns} completion=${(s.completionRate * 100).toFixed(1)}%`);
};

const printPaired = (label: string, p: PairedResult, indent = "  "): void => {
  const ci = p.bootstrap95 ? `[${p.bootstrap95[0]}, ${p.bootstrap95[1]}]` : "(n<2)";
  const v = verdictOf(p);
  console.log(`${indent}${label}: pairs=${p.pairs.length} unmatched(A/B)=${p.unmatchedControl}/${p.unmatchedTreatment} meanSteps A/B=${p.meanControlSteps}/${p.meanTreatmentSteps} diff(mean/median)=${p.meanDiffSteps}/${p.medianDiffSteps} (${p.percentChange}%) bootstrap95=${ci} fewer/tie/more=${p.treatmentFewer}/${p.ties}/${p.controlFewer} signP=${p.signTestP} Δtools=${p.meanDiffToolCalls} ΔreasoningBlocks=${p.meanDiffReasoningBlocks} verdict=${v.label} (${v.reason})`);
};

const main = (): void => {
  const args = parseArgs(process.argv.slice(2));
  const compare = Boolean(args.controlDir && args.treatmentDir);
  if (Boolean(args.controlDir) !== Boolean(args.treatmentDir)) {
    console.error("[brief-eval] --control-dir 与 --treatment-dir 必须同时给出");
    process.exit(2);
  }
  const control = compare ? loadTurns(args.controlDir!, args) : null;
  const treatment = compare ? loadTurns(args.treatmentDir!, args) : null;
  const single = compare ? null : loadTurns(args.sessionsDir ?? join(homedir(), ".dsh", "sessions"), args);
  const telemetry = args.ws ? readTelemetry(args.ws, args) : (single ? readTelemetry(process.cwd(), args) : null);
  const warnings: string[] = [];
  if (compare) {
    if (treatment!.turns.filter((t) => t.briefInjected).length === 0) warnings.push("treatment 中没有 dsh-shadow-brief 注入：可能新版未加载/未重启，或本批不是新会话");
    if (control!.turns.filter((t) => t.briefInjected).length > 0) warnings.push("control 中也出现了 brief 注入：对照组被污染");
    if (control!.unreadable.length || treatment!.unreadable.length) warnings.push("存在不可读 session 文件（见 JSON）");
  }

  if (args.json) {
    const out: any = { mode: compare ? "paired-ab" : "single-observational", args };
    if (compare) {
      const allA = summarizeTurns(userTurns(control!.turns));
      const allB = summarizeTurns(userTurns(treatment!.turns));
      const firstA = summarizeTurns(userTurns(control!.turns).filter((t) => t.firstUserTurn));
      const firstB = summarizeTurns(userTurns(treatment!.turns).filter((t) => t.firstUserTurn));
      out.control = { files: control!.files, badLines: control!.badLines, unreadable: control!.unreadable, stats: allA, firstTurn: firstA };
      out.treatment = { files: treatment!.files, badLines: treatment!.badLines, unreadable: treatment!.unreadable, stats: allB, firstTurn: firstB };
      out.paired = pairTurns(userTurns(control!.turns), userTurns(treatment!.turns));
      out.pairedFirstTurn = pairTurns(userTurns(control!.turns).filter((t) => t.firstUserTurn), userTurns(treatment!.turns).filter((t) => t.firstUserTurn));
      out.verdict = { all: verdictOf(out.paired), firstTurn: verdictOf(out.pairedFirstTurn) };
      // 不把完整 prompt 输出；hash/head 足够复核配对。
      out.paired.pairs = out.paired.pairs.map((p: any) => ({ key: p.key, promptHead: p.promptHead, diffSteps: p.diffSteps, diffToolCalls: p.diffToolCalls, control: { sessionId: p.control.sessionId, turn: p.control.turn, steps: p.control.steps, tools: p.control.toolCalls, brief: p.control.briefInjected }, treatment: { sessionId: p.treatment.sessionId, turn: p.treatment.turn, steps: p.treatment.steps, tools: p.treatment.toolCalls, brief: p.treatment.briefInjected, briefKind: p.treatment.briefKind } }));
      out.pairedFirstTurn.pairs = out.pairedFirstTurn.pairs.map((p: any) => ({ key: p.key, promptHead: p.promptHead, diffSteps: p.diffSteps, diffToolCalls: p.diffToolCalls, control: { sessionId: p.control.sessionId, turn: p.control.turn, steps: p.control.steps, tools: p.control.toolCalls, brief: p.control.briefInjected }, treatment: { sessionId: p.treatment.sessionId, turn: p.treatment.turn, steps: p.treatment.steps, tools: p.treatment.toolCalls, brief: p.treatment.briefInjected, briefKind: p.treatment.briefKind } }));
    } else {
      const u = userTurns(single!.turns);
      const split = splitByBrief(single!.turns);
      out.files = single!.files;
      out.badLines = single!.badLines;
      out.unreadable = single!.unreadable;
      out.stats = { all: summarizeTurns(u), brief: summarizeTurns(split.brief), control: summarizeTurns(split.control), firstTurn: summarizeTurns(u.filter((t) => t.firstUserTurn)) };
      out.warnings = ["单语料按是否注入 brief 分组是观察性，不是随机 A/B；不能直接当因果。"];
    }
    out.warnings = [...(out.warnings ?? []), ...warnings];
    if (telemetry) out.telemetry = { files: telemetry.files, bad: telemetry.bad, ...telemetry.rows };
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (compare) {
    console.log(`[brief-eval] 配对 A/B · control=${resolve(args.controlDir!)} (files=${control!.files.length}) · treatment=${resolve(args.treatmentDir!)} (files=${treatment!.files.length}) · 坏行=${control!.badLines + treatment!.badLines}`);
    const allA = summarizeTurns(userTurns(control!.turns));
    const allB = summarizeTurns(userTurns(treatment!.turns));
    printStats("A control 全回合", allA);
    printStats("B treatment 全回合", allB);
    const firstA = summarizeTurns(userTurns(control!.turns).filter((t) => t.firstUserTurn));
    const firstB = summarizeTurns(userTurns(treatment!.turns).filter((t) => t.firstUserTurn));
    printStats("A control 冷启动首回合", firstA);
    printStats("B treatment 冷启动首回合", firstB);
    const pa = pairTurns(userTurns(control!.turns), userTurns(treatment!.turns));
    const pf = pairTurns(userTurns(control!.turns).filter((t) => t.firstUserTurn), userTurns(treatment!.turns).filter((t) => t.firstUserTurn));
    console.log("[brief-eval] 配对（按规范化 user prompt 哈希；全回合）");
    printPaired("全回合", pa);
    printPaired("首回合", pf);
    const v = verdictOf(pa);
    console.log(`[brief-eval] 判断：${v.label} — ${v.reason}（全回合；样本 ${pa.pairs.length} 对）`);
    if (telemetry) {
      const s = telemetry.rows.summary;
      console.log(`[brief-eval] telemetry：cold attempts=${s.cold.attempts} injected=${s.cold.injected} skipped=${s.cold.skipped} chars=${s.cold.chars} skips=${JSON.stringify(s.cold.skipReasons)} · tool calls=${s.tool.calls} ok=${s.tool.ok} failed=${s.tool.failed} chars=${s.tool.chars}`);
    }
    for (const w of warnings) console.warn(`⚠ ${w}`);
    return;
  }

  const u = userTurns(single!.turns);
  const split = splitByBrief(single!.turns);
  console.log(`[brief-eval] 单语料观察 · ${resolve(args.sessionsDir ?? join(homedir(), ".dsh", "sessions"))} · files=${single!.files.length} sessions=${single!.sessions.length} 用户回合=${u.length} 坏行=${single!.badLines}`);
  printStats("含 brief 注入", summarizeTurns(split.brief));
  printStats("无 brief 注入", summarizeTurns(split.control));
  printStats("全部用户回合", summarizeTurns(u));
  console.log("⚠ 单语料按是否注入 brief 分组是观察性的，不是随机 A/B；要真实对照请用 --control-dir 旧日志 --treatment-dir 新日志。");
  if (telemetry) {
    const s = telemetry.rows.summary;
    console.log(`[brief-eval] telemetry：cold attempts=${s.cold.attempts} injected=${s.cold.injected} skipped=${s.cold.skipped} chars=${s.cold.chars} skips=${JSON.stringify(s.cold.skipReasons)} · tool calls=${s.tool.calls} ok=${s.tool.ok} failed=${s.tool.failed} chars=${s.tool.chars}`);
  }
  for (const w of warnings) console.warn(`⚠ ${w}`);
};

main();
