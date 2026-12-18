/**
 * 跨工作区召回「下限」对比：同一批探针跑 A 层 only 与 A 层 + embedding。
 * 探针外置，不把个人语料写进仓库：
 *   node tools/bench-cross.ts --ws <ws> --probes <probes.jsonl> [--exclude dsh1] [--timeout 15000] [--strict] [--json out.json]
 *
 * probes.jsonl 每行：
 *   {"q":"自然语言问题","expect":["根标签::句柄前缀", ...],"note":"..."}
 * expect 支持字符串或数组；匹配 handle 包含 expect 即可。
 * 指标：recall@nbest、top1、top3、MRR、错误来源根 top1、零命中、rerank used/timeout、p50/p95。
 * --strict 时要求 embedding 不降低下限（recall@nbest/top1 不降、错误根不增、零命中不增），否则退出码 1。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { realFs } from "../dist/store/fs.js";
import { normalizeConfig } from "../dist/contract/config.js";
import { systemClock } from "../dist/contract/time.js";
import { SignalStore } from "../dist/engine/signals.js";
import { readRegistry, defaultHome } from "../dist/store/registry.js";
import { resolveEmbedderChain } from "../dist/engine/read/embedder-chain.js";
import { crossWorkspaceRecall } from "../dist/engine/read/cross.js";
import { semanticEmbedders } from "../dist/engine/read/cross-rerank.js";
import type { Embedder } from "../dist/engine/read/embedding.js";

interface Probe {
  q: string;
  expect?: string | string[];
  note?: string;
}

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const ws = opt("--ws") || process.env.SHADOW_WS || "";
const probesPath = opt("--probes") || process.env.SHADOW_PROBES || "";
const timeoutMs = Number(opt("--timeout") || 15000);
const strict = args.includes("--strict");
const jsonOut = opt("--json");
const startedAt = new Date().toISOString();
const excludeList = (opt("--exclude") || "dsh1")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const exclude = new Set(excludeList);
if (!ws || !probesPath) {
  console.error("用法: node tools/bench-cross.ts --ws <workspace> --probes <probes.jsonl> [--exclude dsh1] [--timeout 15000] [--strict] [--json out.json]");
  process.exit(2);
}

const probes: Probe[] = readFileSync(probesPath, "utf8")
  .split("\n")
  .map((l) => l.trim())
  .filter(Boolean)
  .map((l, i) => {
    try {
      return JSON.parse(l) as Probe;
    } catch {
      throw new Error(`probes 第 ${i + 1} 行不是合法 JSON`);
    }
  });
for (const [i, p] of probes.entries()) {
  if (!p.q?.trim()) throw new Error(`probes 第 ${i + 1} 行缺 q`);
  const exps = Array.isArray(p.expect) ? p.expect : p.expect ? [p.expect] : [];
  if (!exps.length) throw new Error(`probes 第 ${i + 1} 行缺 expect`);
}

const reg = await readRegistry({ fs: realFs, home: defaultHome(), now: () => new Date(systemClock.now()) });
if (!reg.ok) {
  console.error(`读取登记账本失败：${reg.error.code} ${reg.error.message ?? ""}`);
  process.exit(2);
}
const roots = reg.value.entries
  .filter((e) => !exclude.has(e.label))
  .map((e) => ({ root: e.root, label: e.label }));
const cfg = normalizeConfig({
  shadowRoot: ws,
  memoryRoots: roots,
  discovery: { auto: false },
  codeSearch: { embedding: { provider: (opt("--embedding") || "local") as "auto" | "hash" | "http" | "local" } },
});
const deps = {
  fs: realFs,
  ws,
  config: cfg,
  clock: systemClock,
  signals: new SignalStore(),
};
const embedders: Embedder[] = semanticEmbedders(resolveEmbedderChain(cfg.codeSearch.embedding));
console.log(
  `[bench-cross] at=${startedAt} ws=${ws} probes=${probes.length} timeout=${timeoutMs}ms embedder=${embedders.map((e) => e.id).join(",") || "(none)"}`,
);
console.log(
  `[bench-cross] roots(${roots.length})=${roots.map((r) => r.label).join(",")} exclude=${excludeList.join(",") || "(none)"}`,
);

interface Metrics {
  recallNbest: number;
  top1: number;
  top3: number;
  mrrSum: number;
  wrongRootTop1: number;
  zero: number;
  used: number;
  timedOut: number;
  attempted: number;
  ms: number[];
}
const emptyM = (): Metrics => ({
  recallNbest: 0,
  top1: 0,
  top3: 0,
  mrrSum: 0,
  wrongRootTop1: 0,
  zero: 0,
  used: 0,
  timedOut: 0,
  attempted: 0,
  ms: [],
});
const mA = emptyM();
const mE = emptyM();
const rows: unknown[] = [];
const quant = (xs: number[], p: number): number => {
  if (!xs.length) return 0;
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor((a.length - 1) * p))]!;
};

for (const p of probes) {
  const exps = Array.isArray(p.expect) ? p.expect! : p.expect ? [p.expect] : [];
  const rootsOf = new Set(exps.map((e) => e.split("::")[0]!));
  const score = (r: Awaited<ReturnType<typeof crossWorkspaceRecall>>, m: Metrics) => {
    const handles = r.candidates.map((h) => h.handle);
    const recall = handles.some((h) => exps.some((e) => h.includes(e)));
    const hits = r.hits;
    const idx = hits.findIndex((h) => exps.some((e) => h.handle.includes(e)));
    if (recall) m.recallNbest += 1;
    if (idx >= 0) {
      m.top1 += idx === 0 ? 1 : 0;
      m.top3 += idx < 3 ? 1 : 0;
      m.mrrSum += 1 / (idx + 1);
    }
    if (hits[0] && rootsOf.size && !rootsOf.has(hits[0].label)) m.wrongRootTop1 += 1;
    if (!hits.length) m.zero += 1;
    if (r.rerank?.used) m.used += 1;
    if (r.rerank?.timedOut) m.timedOut += 1;
    if (r.rerank?.attempted) m.attempted += 1;
    return { recall, idx, topLabel: hits[0]?.label ?? "-", rerank: r.rerank ?? null };
  };

  const tA = Date.now();
  const a = await crossWorkspaceRecall(deps, p.q);
  const msA = Date.now() - tA;
  mA.ms.push(msA);
  const sa = score(a, mA);

  const tE = Date.now();
  const e = await crossWorkspaceRecall(deps, p.q, { embedders, rerankTimeoutMs: timeoutMs });
  const msE = Date.now() - tE;
  mE.ms.push(msE);
  const se = score(e, mE);

  const row = {
    q: p.q,
    note: p.note,
    expect: exps,
    A: { ms: msA, ...sa },
    Emb: { ms: msE, ...se },
    rerank: e.rerank,
  };
  rows.push(row);
  console.log(
    `- ${sa.recall ? "R" : "·"}${se.recall ? "R" : "·"} A:${sa.idx >= 0 ? `@${sa.idx + 1}` : "miss"}/${sa.topLabel} ${msA}ms | Emb:${se.idx >= 0 ? `@${se.idx + 1}` : "miss"}/${se.topLabel} ${msE}ms${e.rerank?.used ? " 语义" : e.rerank?.timedOut ? " 超时回退" : ""} · ${p.q.slice(0, 44)}`,
  );
}

const pct = (n: number): string => `${((100 * n) / probes.length).toFixed(1)}%`;
const summary = (name: string, m: Metrics) => ({
  name,
  probes: probes.length,
  recallNbest: m.recallNbest,
  recallRate: m.recallNbest / probes.length,
  top1: m.top1,
  top3: m.top3,
  mrr: m.mrrSum / probes.length,
  wrongRootTop1: m.wrongRootTop1,
  zero: m.zero,
  semanticUsed: m.used,
  timedOut: m.timedOut,
  p50ms: quant(m.ms, 0.5),
  p95ms: quant(m.ms, 0.95),
});
const sA = summary("A-only", mA);
const sE = summary("A+embedding", mE);
console.log("\n[bench-cross] 下限对比（n=%d）", probes.length);
const line = (label: string, s: ReturnType<typeof summary>) =>
  console.log(
    `- ${label}: recall@nbest=${pct(s.recallNbest)} top1=${pct(s.top1)} top3=${pct(s.top3)} MRR=${s.mrr.toFixed(3)} 错根top1=${s.wrongRootTop1}/${probes.length} 零命中=${s.zero} 语义=${s.semanticUsed}/${probes.length} 超时=${s.timedOut} p50=${s.p50ms}ms p95=${s.p95ms}ms`,
  );
line("A-only", sA);
line("A+embedding", sE);
console.log(
  `- Δ: recall@nbest=${mE.recallNbest - mA.recallNbest} top1=${mE.top1 - mA.top1} top3=${mE.top3 - mA.top3} 错根top1=${mE.wrongRootTop1 - mA.wrongRootTop1} 零命中=${mE.zero - mA.zero}`,
);

if (jsonOut) {
  writeFileSync(
    jsonOut,
    JSON.stringify({
      startedAt,
      ws,
      probeCount: probes.length,
      roots: roots.map((r) => r.label),
      exclude: excludeList,
      timeoutMs,
      embedders: embedders.map((x) => x.id),
      A: sA,
      Emb: sE,
      rows,
    }, null, 2),
    "utf8",
  );
  console.log(`[bench-cross] JSON → ${jsonOut}`);
}

const floorBroke =
  mE.recallNbest < mA.recallNbest ||
  mE.top1 < mA.top1 ||
  mE.wrongRootTop1 > mA.wrongRootTop1 ||
  mE.zero > mA.zero;
if (strict) {
  if (floorBroke) {
    console.error("[bench-cross] STRICT FAIL：embedding 降低了下限（见 Δ）。");
    process.exit(1);
  }
  console.log("[bench-cross] STRICT OK：embedding 未降低 recall/top1/错根/零命中下限。");
}
