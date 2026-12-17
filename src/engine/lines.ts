// fs-unlink-ok: 只删 .shadow/lines/*.tmp-*（自己写入失败的残骸），删不掉下次清扫会重试
/**
 * v2 engine —— 线容器物化 + 从线重建（ADR-0026 Phase B/D）。
 *
 * 「让点回到线」：atoms 按 `session + entry + gap` 归并成线，物化 `.shadow/lines/`；
 * 每个点内嵌**完整 atom 正文**（base64），故可 `loadAtomsFromLines` 无损重建——
 * 这是"删热 atom、以线为源"的前提（守恒、可回放）。
 *
 * A+B 双锚：atoms 是证据账本（A）；线是派生/可升为源的一等容器（B）。
 */

import type { ParsedAtom } from "../contract/types.js";
import type { FsPort } from "../store/fs.js";
import type { SignalStore } from "./signals.js";
import { parseAtom } from "../domain/parse.js";
import { appendPoint, lineIdFor, parseLine, parseLineHeader, renderLineHeader, selectColdLines, shouldExtend, type LinePoint } from "../domain/lines.js";

export interface BuiltLine {
  rel: string;
  text: string;
  points: number;
}

const atOf = (a: ParsedAtom): string => {
  const t = String(a.time || "000000").padEnd(6, "0");
  return `${a.date} ${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}`;
};

const pointTextOf = (a: ParsedAtom): string => {
  const s = String(a.summary || "").trim();
  if (s && s !== "（无摘要）") return s;
  const u = a.userMessages[0];
  if (u) return String(u).replace(/^用户：/, "").slice(0, 80);
  const d = a.decisionEvents[0];
  if (d) return String(d.statement || "").slice(0, 80);
  return a.goal || a.entry || "(无)";
};

/** 点(atom) → 线文件（纯函数）。每点归且仅归一条线；点内嵌完整正文。 */
export const buildLineFiles = (atoms: ParsedAtom[], gapMinutes = 60): BuiltLine[] => {
  const sorted = [...atoms].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  const lines: BuiltLine[] = [];
  let curKey = "";
  let curId = "";
  let curText: string | null = null;
  let lastAt = "";
  let seq = 0;
  let points = 0;
  let startAt = "";

  const flush = (): void => {
    if (curText) lines.push({ rel: `.shadow/lines/${curId}.md`, text: curText, points });
  };

  for (const a of sorted) {
    const key = `${a.agent || ""}|${a.entry || ""}`;
    const at = atOf(a);
    const iso = at.replace(" ", "T");
    const extend = curText !== null && curKey === key && shouldExtend(lastAt.replace(" ", "T"), iso, gapMinutes);
    if (!extend) {
      flush();
      curKey = key;
      startAt = iso;
      curId = lineIdFor(a.agent || "", a.entry || "", iso);
      curText = renderLineHeader({ lineId: curId, session: a.agent || "", entry: a.entry || "", startAt });
      seq = 0;
      points = 0;
    }
    seq += 1;
    const p: LinePoint = { seq, at: at.slice(11), kind: a.kind, rel: `.shadow/lines/${curId}.md#${seq}`, text: pointTextOf(a), body: a.body };
    curText = appendPoint(curText, { lineId: curId, session: a.agent || "", entry: a.entry || "", startAt }, p);
    points += 1;
    lastAt = at;
  }
  flush();
  return lines;
};

/** 物化：把线写到 `.shadow/lines/`（幂等：内容不变不写；失败留 Signal）。 */
export const materializeLines = async (
  fs: FsPort,
  ws: string,
  atoms: ParsedAtom[],
  signals?: SignalStore,
  gapMinutes = 60,
): Promise<{ written: number; lines: number; errors: number }> => {
  const built = buildLineFiles(atoms, gapMinutes);
  const base = String(ws).replace(/\\/g, "/").replace(/\/+$/, "");
  let written = 0;
  let errors = 0;
  for (const L of built) {
    const rel = `${base}/${L.rel}`;
    const cur = await fs.readText(rel);
    if (cur.ok && cur.value === L.text) continue;
    const w = await fs.writeText(rel, L.text);
    if (w.ok) written += 1;
    else errors += 1;
  }
  if (errors) signals?.note("lines", "PARTIAL", `${errors} 条线写入失败`, "线容器未更新；atoms 不受影响，可重建。");
  else signals?.clear("lines");
  return { written, lines: built.length, errors };
};

/** 线读取的范围控制：`tailFiles` = 只读最近 N 个线文件（0/未传 = 全读）。 */
export interface LineReadOpts {
  /**
   * 只读最近 N 个线文件（文件名 = `日期--时间--session…`，按名倒序即新到旧）。
   * 用途：跨工作区召回这种「按次计预算」的读面——整根并线在 WSL/9P 根上 ≈ 600 ms/次，
   * 只读最近 16 个文件实测 2–9 ms（ADR-0039 补记）。
   */
  tailFiles?: number;
  /**
   * 有界并发读取线文件（默认 1 = 串行，既有调用不变）。
   * 冷启动预载要在一个 pre-step 窗口内读完真实规模语料，可显式设 8（顺序仍按文件名稳定）。
   */
  concurrency?: number;
}

/** 有界并发 map，结果顺序与输入一致；上限硬钳 32，避免把 9P/网络盘一次打爆。 */
const mapLimit = async <T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> => {
  const n = Math.max(1, Math.min(32, Math.floor(Number(limit) || 1)));
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, () => worker()));
  return out;
};

/** 按文件名（时间序）取最近 N 个；`0/未传` 原样返回。 */
const tailOf = <T extends { name: string }>(files: T[], tailFiles?: number): T[] => {
  const n = Math.max(0, Math.floor(Number(tailFiles) || 0));
  if (!n) return files;
  return files.slice().sort((a, b) => a.name.localeCompare(b.name)).slice(-n);
};

/** 回读：线文件 → 点（降维用）。读 hot `.shadow/lines` + 冷 `.shadow/archive/lines`（归档冷但仍可读）。 */
export const loadLines = async (
  fs: FsPort,
  ws: string,
  opts: LineReadOpts = {},
): Promise<{ rel: string; points: LinePoint[]; malformed: number }[]> => {
  const base = String(ws).replace(/\\/g, "/").replace(/\/+$/, "");
  const specs: { sub: string; name: string }[] = [];
  for (const sub of [".shadow/lines", ".shadow/archive/lines"]) {
    const ls = await fs.listDir(`${base}/${sub}`);
    if (!ls.ok) continue;
    for (const f of tailOf(ls.value.filter((x) => x.name.endsWith(".md")), opts.tailFiles)) {
      specs.push({ sub, name: f.name });
    }
  }
  const loaded = await mapLimit(specs, Number(opts.concurrency) || 1, async ({ sub, name }) => {
    const r = await fs.readText(`${base}/${sub}/${name}`);
    if (!r.ok) return null;
    const pts = parseLine(r.value).points;
    const starts = (r.value.match(/^- \[点#/gm) ?? []).length; // 看起来是点行却解析失败的条数（半写/损坏）
    return { rel: `${sub}/${name}`, points: pts, malformed: Math.max(0, starts - pts.length) };
  });
  const out = loaded.filter((x): x is { rel: string; points: LinePoint[]; malformed: number } => x !== null);
  return out;
};

/** 从线无损重建 ParsedAtom（读路径切换 / 迁移校验用）。点 body 是完整 atom 正文。 */
export const loadAtomsFromLines = async (
  fs: FsPort,
  ws: string,
  opts: LineReadOpts = {},
): Promise<{ atoms: ParsedAtom[]; lines: number; errors: string[] }> => {
  const lines = await loadLines(fs, ws, opts);
  const atoms: ParsedAtom[] = [];
  const errors: string[] = [];
  for (const L of lines) {
    if (L.malformed) errors.push(`${L.rel} 有 ${L.malformed} 行点损坏（可能半写/截断）`);
    for (const p of L.points) {
      if (!p.body) {
        errors.push(`${L.rel}#${p.seq} 无 body（旧线？）`);
        continue;
      }
      try {
        const name = p.rel.split("/").pop() || `point-${p.seq}.md`;
        const parsed = parseAtom(p.body, p.rel, name);
        // line 句柄的 rel 不是 atom 文件名，parse 取不到时间 → 从正文 when(...) 补回 date/time。
        const m = /when\((\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d{2}):(\d{2})\)/.exec(p.body);
        if (m) {
          parsed.date = m[1]!;
          parsed.time = `${m[2]}${m[3]}${m[4]}`;
        }
        atoms.push(parsed);
      } catch (e) {
        errors.push(`${p.rel}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  return { atoms, lines: lines.length, errors };
};

/**
 * 读路径并集：atoms(热/新点) ∪ lines(含迁走的老点)，按 rel 去重。
 * 这样「迁移删热 atom」后老点仍从线可见，而 capture 新写的点从 atoms 可见——不丢、不重。
 */
export const unionByRel = (fromLines: ParsedAtom[], fromAtoms: ParsedAtom[]): ParsedAtom[] => {
  const m = new Map<string, ParsedAtom>();
  for (const a of fromAtoms) m.set(a.rel, a); // atoms 优先（rel 唯一）
  // 去掉「body 与某 atom 完全相同」的线点（atom 模式下派生线的副本）→ 防同记忆双计；
  // 只影响 atom↔派生线重叠，不会误删两条独立线点（不同回合 body 带不同 when 时间戳）。
  const atomBodies = new Set(fromAtoms.map((a) => a.body));
  for (const a of fromLines) {
    if (atomBodies.has(a.body)) continue;
    if (!m.has(a.rel)) m.set(a.rel, a);
  }
  return [...m.values()];
};

/** 收集冷线（最后点早于 now-olderThanDays）；archive 与 forget 共用。 */
const collectCold = async (
  fs: FsPort,
  ws: string,
  olderThanDays: number,
  now?: string,
): Promise<{ base: string; cutoff: string; candidates: string[] }> => {
  const base = String(ws).replace(/\\/g, "/").replace(/\/+$/, "");
  const dir = `${base}/.shadow/lines`;
  const ls = await fs.listDir(dir);
  if (!ls.ok) return { base, cutoff: "", candidates: [] };
  const entries: { name: string; text: string }[] = [];
  for (const f of ls.value) {
    if (!f.name.endsWith(".md")) continue;
    const r = await fs.readText(`${dir}/${f.name}`);
    if (r.ok) entries.push({ name: f.name, text: r.value });
  }
  const nowMs = now ? new Date(now).getTime() : Date.now(); // wall-clock-ok: 独立调用（CLI/测试）的默认值，调用方传注入时钟
  const cutoff = new Date(nowMs - Math.max(0, olderThanDays) * 86_400_000).toISOString();
  return { base, cutoff, candidates: selectColdLines(entries, cutoff) };
};

/**
 * 线级遗忘/保留：把冷线整条移入 `.shadow/.trash/lines-forgotten-<ts>`（不裸删、可回退）。
 * 移动后读路径（loadLines 只读 .shadow/lines + archive）不再加载 → 真正 bound 读规模。opts.apply=false 为 dry-run。
 */
export const forgetColdLines = async (
  fs: FsPort,
  ws: string,
  olderThanDays: number,
  opts: { apply: boolean; now?: string },
): Promise<{ cutoff: string; candidates: string[]; moved: number }> => {
  const { base, cutoff, candidates } = await collectCold(fs, ws, olderThanDays, opts.now);
  let moved = 0;
  if (opts.apply && candidates.length) {
    const nowMs = opts.now ? new Date(opts.now).getTime() : Date.now(); // wall-clock-ok: 同上，默认值
    const ts = new Date(nowMs).toISOString().replace(/[:.]/g, "-");
    const trash = `${base}/.shadow/.trash/lines-forgotten-${ts}`;
    const mk = await fs.mkdirp(trash);
    if (mk.ok) {
      for (const name of candidates) {
        const r = await fs.rename(`${base}/.shadow/lines/${name}`, `${trash}/${name}`); // fs-rename-ok: 纯搬运（移入 .trash），不产生临时文件
        if (r.ok) moved += 1;
      }
    }
  }
  return { cutoff, candidates, moved };
};

/** 线级归档：把冷线从 hot `.shadow/lines` 移到 `.shadow/archive/lines`（冷但仍可读；与 forget 不同，不离开读路径）。 */
export const archiveColdLines = async (
  fs: FsPort,
  ws: string,
  olderThanDays: number,
  opts: { apply: boolean; now?: string },
): Promise<{ cutoff: string; candidates: string[]; moved: number }> => {
  const { base, cutoff, candidates } = await collectCold(fs, ws, olderThanDays, opts.now);
  let moved = 0;
  if (opts.apply && candidates.length) {
    const arch = `${base}/.shadow/archive/lines`;
    const mk = await fs.mkdirp(arch);
    if (mk.ok) {
      for (const name of candidates) {
        const r = await fs.rename(`${base}/.shadow/lines/${name}`, `${arch}/${name}`); // fs-rename-ok: 纯搬运（移入归档），不产生临时文件
        if (!r.ok) continue;
        moved += 1;
        // 归档后把点句柄从 `.shadow/lines/` 重写为 `.shadow/archive/lines/`，防死链（C2）。
        const cur = await fs.readText(`${arch}/${name}`);
        if (cur.ok) {
          const h = parseLineHeader(cur.value);
          const pts = parseLine(cur.value).points;
          if (h) {
            let out = renderLineHeader(h);
            for (const p of pts) {
              const nr = p.rel.startsWith(".shadow/lines/") ? `.shadow/archive/lines/${name}#${p.seq}` : p.rel;
              out = appendPoint(out, h, { ...p, rel: nr });
            }
            await fs.writeText(`${arch}/${name}`, out);
          }
        }
      }
    }
  }
  return { cutoff, candidates, moved };
};

// 线解析内存缓存：按「文件集 size 签名」复用——避免每次读都全量读+base64解码+parseAtom。
const lineAtomsCache = new Map<string, { sig: string; res: { atoms: ParsedAtom[]; lines: number; errors: string[] } }>();

/**
 * 读面的签名：只覆盖**这次真的要读的那批文件**（`tailFiles` 时就是最近 N 个）。
 * 全量扫描会为「本次根本不读的老文件」付 stat 代价（WSL/9P 上 143 个文件 ≈ 148 ms）。
 */
export const lineSignature = async (fs: FsPort, ws: string, opts: LineReadOpts = {}): Promise<string> => {
  const base = String(ws).replace(/\\/g, "/").replace(/\/+$/, "");
  const specs: { sub: string; name: string }[] = [];
  for (const sub of [".shadow/lines", ".shadow/archive/lines"]) {
    const ls = await fs.listDir(`${base}/${sub}`);
    if (!ls.ok) continue;
    for (const f of tailOf(ls.value.filter((x) => x.name.endsWith(".md")), opts.tailFiles)) {
      specs.push({ sub, name: f.name });
    }
  }
  const parts = await mapLimit(specs, Number(opts.concurrency) || 1, async ({ sub, name }) => {
    const st = await fs.stat(`${base}/${sub}/${name}`);
    // 用 version(size:mtime) 签名；stat 不可用则给唯一随机 → 强制缓存 miss 重解析（宁可慢，绝不"新点看不到"）。
    const ver = st.ok ? st.value.version ?? `${st.value.size}:${st.value.mtimeMs}` : `?${Date.now()}-${Math.random()}`; // wall-clock-ok: 缓存键唯一性（stat 失败时）
    return `${sub}|${name}:${ver}`;
  });
  return parts.sort().join(";");
};

/** loadAtomsFromLines 的缓存版：读面签名不变则复用上轮解析结果；变了才重解析。 */
export const loadAtomsFromLinesCached = async (
  fs: FsPort,
  ws: string,
  opts: LineReadOpts = {},
): Promise<{ atoms: ParsedAtom[]; lines: number; errors: string[] }> => {
  const key = `${ws}\u0000${Math.max(0, Math.floor(Number(opts.tailFiles) || 0))}`;
  const sig = await lineSignature(fs, ws, opts);
  const c = lineAtomsCache.get(key);
  if (c && c.sig === sig) return c.res;
  const res = await loadAtomsFromLines(fs, ws, opts);
  lineAtomsCache.set(key, { sig, res });
  return res;
};

/**
 * 通用：清扫某个目录里的 `*.tmp-*` 残骸（`writeTextAtomic` 的临时文件命名是 `<dest>.tmp-<ts>-<rand>`）。
 *
 * 为什么需要（ADR-0046）：写新线走「写 tmp → rename」，rename 失败时若不清扫，每回合残留一个 4KB 文件；
 * 2026-12-12 实测一天内 46,210 个（~475MB），目录变大后每次 flush/listDir 都变慢。
 * 只删**够旧**的，避免误删正在写的那一个；返回条数供 signals 上报。
 * `total` = 清扫后的文件数（2026-12-15 修正：旧实现用 listDir 快照数，把刚扫掉的 4853 个旧 tmp
 * 也算进"目录膨胀"，误报 `DIR_BLOAT 5490`）。
 */
export const sweepTmpFiles = async (
  fs: FsPort,
  dir: string,
  opts: { maxAgeMs?: number; nowMs?: number } = {},
): Promise<{ removed: number; kept: number; errors: number; total: number }> => {
  const ls = await fs.listDir(dir);
  if (!ls.ok) return { removed: 0, kept: 0, errors: 0, total: 0 };
  // 阈值从 1h 收到 10min：残骸本来就是「刚写失败」的证据，留太久只会让目录膨胀。
  const maxAge = Math.max(60_000, Number(opts.maxAgeMs ?? 600_000));
  const nowMs = Number(opts.nowMs ?? Date.now()); // wall-clock-ok: 文件 mtime 是墙钟，比较必须同源
  let removed = 0;
  let kept = 0;
  let errors = 0;
  for (const f of ls.value) {
    if (f.type !== "file" || !f.name.includes(".tmp-")) continue;
    const st = await fs.stat(`${dir}/${f.name}`);
    const mtime = st.ok ? Number(st.value.mtimeMs) : NaN;
    if (!Number.isFinite(mtime) || nowMs - mtime < maxAge) {
      kept += 1;
      continue;
    }
    const r = await fs.unlink(`${dir}/${f.name}`);
    if (r.ok) removed += 1;
    else errors += 1;
  }
  // `total` = **清扫后**目录里的文件数（不是 listDir 快照的旧数）。
  // 2026-12-15 实测：一次扫掉 4853 个旧 tmp（12-12 事故遗留），实际目录 637 个文件，
  // 但用快照数算出的 5490 > 2000 ⇒ 误报 `DIR_BLOAT 条目 5490`（"条目"量纲也不明）。
  // 现在 `total - removed` = 清扫后的真实文件数；阈值 2000 只对清扫后的规模报警。
  return { removed, kept, errors, total: ls.value.filter((f) => f.type === "file").length - removed };
};

export const sweepLineTmp = async (
  fs: FsPort,
  ws: string,
  opts: { maxAgeMs?: number; nowMs?: number } = {},
): Promise<{ removed: number; kept: number; errors: number; total: number }> => {
  const base = String(ws).replace(/\\/g, "/").replace(/\/+$/, "");
  return sweepTmpFiles(fs, `${base}/.shadow/lines`, opts);
};
