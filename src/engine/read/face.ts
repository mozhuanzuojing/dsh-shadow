/**
 * v2 engine/read —— **读面**（唯一实现）：一个工作区的「记忆」= `atoms ∪ lines`。
 *
 * 为什么单独一个文件：这条口径原先散在三处各写一遍，于是每新增一条读路径就重新发明一次
 * 「什么是记忆」——2026-12-12 的跨根搜不到就是其中一处：
 * - `index.ts` 的手并（对，但只覆盖本工作区的 DB/fs 读）
 * - `cross.ts` 的自算（错：`atoms 零命中` 且 `atoms<200` 才并线）
 * - `route.ts` 的兜底（错：没有注入 `loadAtoms` 时只读 atoms，测试/CLI 走这条）
 *
 * v3 起 `capture.unit=line`（默认）把新记忆只写进 `.shadow/lines/`，atoms 退为历史账本与证据源。
 * 所以「读面」必须只有一个构造函数：任何读路径要候选池，都从这里取。
 *
 * 边界：只读、不写；不判证据、不排序。
 */

import type { ParsedAtom } from "../../contract/types.js";
import { ok, type Outcome } from "../../contract/outcome.js";
import type { FsPort } from "../../store/fs.js";
import { listAtomFiles, readAtom } from "../../store/atoms.js";
import { loadAtomsFromLinesCached, unionByRel } from "../lines.js";

export interface MemoryFace {
  /** atoms（证据账本）∪ lines（新记忆），按 rel / 正文去重后的候选池。 */
  atoms: ParsedAtom[];
  /** 来自 atoms 的条数（去重前）。 */
  fromAtoms: number;
  /** 来自 lines 的条数（去重前）。 */
  fromLines: number;
  /** 线读不出来/解析失败的原因；**atoms 仍可用**，调用方必须让它可见（ADR-0049）。 */
  lineErrors: string[];
}

export interface LineOpts {
  /**
   * 只读最近 N 个线文件（文件名=日期+时间，按名倒序）。0/未传 = 全读。
   * 按次计预算的读面（跨工作区召回）用这个把代价压到毫秒级。
   */
  lineTailFiles?: number;
  /** 线的有界并发读取（默认 1）。见 `LineReadOpts.concurrency`。 */
  lineConcurrency?: number;
}

/** 线错误（字符串）→ 载入错误（带 rel/code）；各调用方共用同一映射，避免各写一套。 */
export const lineLoadError = (message: string): { rel: string; code: string; message: string } => ({
  rel: /^([^\s:]+)/.exec(message)?.[1] ?? "",
  code: "LINE",
  message,
});

/**
 * 把一个 atom 集合并上 lines —— **唯一的「并线」实现**。
 *
 * atoms 的来源可以是 fs、也可以是 DB/索引（见 `index.ts` 的 `loadAtoms`）；
 * 无论哪种，线都要并进来：原子与线点在同一个候选池里按同一套分打分。
 * 线读不出来**不**让 atoms 变成不可用（atoms 仍是账本），错误进 `lineErrors`。
 */
export const withLines = async (
  fs: FsPort,
  ws: string,
  atoms: ParsedAtom[],
  opts: LineOpts = {},
): Promise<MemoryFace> => {
  let fromLines: ParsedAtom[] = [];
  let lineErrors: string[] = [];
  try {
    const loaded = await loadAtomsFromLinesCached(fs, ws, { tailFiles: opts.lineTailFiles, concurrency: opts.lineConcurrency });
    fromLines = loaded.atoms;
    lineErrors = loaded.errors;
  } catch (e) {
    // 线坏了不能拖垮读：但必须让调用方看见（不静默）。
    lineErrors = [e instanceof Error ? e.message : String(e)];
  }
  return { atoms: unionByRel(fromLines, atoms), fromAtoms: atoms.length, fromLines: fromLines.length, lineErrors };
};

export interface FaceOpts extends LineOpts {
  /**
   * 只看最近 N 个 atom（文件名=日期+时间，取尾部）。0/未传 = 全部。
   * 跨工作区召回用这个给每个根设窗口（每根最近 400 / UNC 200）。
   */
  atomCap?: number;
}

/**
 * 从磁盘读一个工作区的读面：**最近 N 个 atom ∪ 最近 M 个线文件**。
 * 根不可用（列不出 `.shadow/atoms`）时返回错误码，由调用方点名（ADR-0049）；
 * 「空工作区」返回空面（`listAtomFiles` 把 NOT_FOUND 当空）——v3 新根就是这种：没有 atoms 只有线。
 */
export const loadMemoryFace = async (fs: FsPort, ws: string, opts: FaceOpts = {}): Promise<Outcome<MemoryFace>> => {
  const files = await listAtomFiles(fs, ws);
  if (!files.ok) return files;
  const cap = Math.max(0, Math.floor(Number(opts.atomCap) || 0));
  const recent = cap ? files.value.slice(Math.max(0, files.value.length - cap)) : files.value;
  const atoms: ParsedAtom[] = [];
  for (const f of recent) {
    const atom = await readAtom(fs, ws, f.rel);
    if (atom.ok) atoms.push(atom.value);
  }
  return ok(await withLines(fs, ws, atoms, opts));
};
