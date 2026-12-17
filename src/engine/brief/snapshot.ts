/**
 * engine/brief — 只读快照：把读面（atoms ∪ lines）过滤成 brief 可用的活跃集。
 *
 * 纪律：
 * - 预载路径不经 depsFactory（不注册/不自检/不写文件）；只在本地索引已存在时用只读连接取 meta
 *   （不建库、不迁移、不写 WAL），与 runRead 的 lifecycle/meta 过滤同口径；
 * - 不写回任何文件；
 * - 与 runRead 采用同一组过滤（meta/pin -> computeForgetting -> cleanRetrievalAtoms -> 剔除 superseded）。
 */

import type { NormalizedConfig } from "../../contract/config.js";
import type { AtomMeta, ParsedAtom } from "../../contract/types.js";
import { err, ok, type Outcome } from "../../contract/outcome.js";
import { INDEX_DB } from "../../contract/paths.js";
import { computeForgetting } from "../../domain/lifecycle.js";
import { buildSegmentBriefs, type SegmentBrief } from "../../domain/brief.js";
import { cleanRetrievalAtoms, supersededBy } from "../read/recall.js";
import { loadMemoryFace } from "../read/face.js";
import { loadAllAtoms } from "../../store/archive.js";
import { withLines } from "../read/face.js";
import type { ReadDeps } from "../read/types.js";
import { isRemoteWorkspace, type FsPort } from "../../store/fs.js";
import { readMetaMapReadOnly } from "../../store/index-db.js";
import { applyPinState, metaOf } from "../read/route.js";

export interface BriefSnapshot {
  atoms: ParsedAtom[];
  cards: SegmentBrief[];
  /** 线解析失败等告警；读侧必须展示，不能把「坏件」当「无匹配」。 */
  lineErrors: string[];
  warnings: string[];
  omittedSuperseded: number;
  preparedAt: number;
}

export interface BriefSnapshotInput {
  fs: FsPort;
  ws: string;
  config: NormalizedConfig;
  now: Date;
}

export const selectBriefAtoms = (
  atoms: ParsedAtom[],
  meta: Map<string, AtomMeta>,
  config: NormalizedConfig,
  now: Date,
): { atoms: ParsedAtom[]; omittedSuperseded: number } => {
  const forgetting = computeForgetting(atoms, meta, config.forget, now);
  const clean = cleanRetrievalAtoms(forgetting.active);
  const superseded = supersededBy(clean);
  const kept = clean.filter((a) => !superseded.has(a.rel));
  return { atoms: kept, omittedSuperseded: superseded.size };
};

/**
 * 后台预载：只读 hot atoms ∪ lines。
 * 本地已有 index.sqlite 时只读连接取 meta（与 runRead 的 archived/compacted/stale/pin 过滤同口径）；
 * 远端工作区与 runRead 一样不用索引，meta 为空。索引存在但读不到 → 返回错误（本次不注入），
 * 不能把「未知 meta」当「全部 active」而复活已遗忘内容。
 */
export const loadBriefSnapshotLight = async (input: BriefSnapshotInput): Promise<Outcome<BriefSnapshot>> => {
  // 冷启动在 pre-step 的等待窗口里跑：8 路有界并发让 657 行真实语料能在默认预算内就绪。
  const face = await loadMemoryFace(input.fs, input.ws, { lineConcurrency: 8 });
  if (!face.ok) return face;
  let meta = new Map<string, AtomMeta>();
  if (!isRemoteWorkspace(input.ws)) {
    const base = String(input.ws).replace(/\\/g, "/").replace(/\/+$/, "");
    const indexPath = `${base}/${INDEX_DB}`;
    let st: Awaited<ReturnType<FsPort["stat"]>>;
    try {
      st = await input.fs.stat(indexPath);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const code = (e as { code?: unknown } | null)?.code;
      const missing = code === "NOT_FOUND" || /NOT_FOUND|ENOENT|no such file|not found|目标不存在|不存在/i.test(message);
      if (!missing) {
        return err("UNAVAILABLE", `预载无法确认派生 meta（${message}）；为避免复活已遗忘内容，本次不生成简报。`);
      }
      st = err("NOT_FOUND", message);
    }
    if (st.ok) {
      const read = await readMetaMapReadOnly(indexPath);
      if (!read.ok) return read;
      meta = read.value;
    } else if (st.error.code !== "NOT_FOUND") {
      return err(st.error.code, `预载无法确认派生 meta（${st.error.message}）；为避免复活已遗忘内容，本次不生成简报。`);
    }
  }
  meta = applyPinState(meta, face.value.atoms);
  const selected = selectBriefAtoms(face.value.atoms, meta, input.config, input.now);
  const warnings = face.value.lineErrors.map((m) => `线读取告警：${m}`);
  return {
    ok: true,
    value: {
      atoms: selected.atoms,
      cards: buildSegmentBriefs(selected.atoms, input.config.compact.gapMinutes),
      lineErrors: face.value.lineErrors,
      warnings,
      omittedSuperseded: selected.omittedSuperseded,
      preparedAt: input.now.getTime(),
    },
  };
};

/** 工具路径：复用 deps（带 index/log 的常规读）一次载入后得到同一口径的快照。 */
export const loadBriefSnapshotFromDeps = async (deps: ReadDeps): Promise<Outcome<BriefSnapshot>> => {
  let base: Outcome<{ atoms: ParsedAtom[]; errors: { rel: string; code: string; message: string }[] }>;
  if (deps.loadAtoms) base = await deps.loadAtoms();
  else {
    const hot = await loadAllAtoms(deps.fs, deps.ws);
    if (!hot.ok) return hot;
    const face = await withLines(deps.fs, deps.ws, hot.value.atoms, { lineConcurrency: 8 });
    base = {
      ok: true,
      value: {
        atoms: face.atoms,
        errors: [...(hot.value.errors ?? []), ...face.lineErrors.map((m) => ({ rel: "", code: "LINE", message: m }))],
      },
    };
  }
  if (!base.ok) return base;
  let meta: Map<string, AtomMeta>;
  try {
    meta = metaOf(deps, base.value.atoms);
  } catch (e) {
    return err("UNAVAILABLE", `brief 读取 meta 失败：${e instanceof Error ? e.message : String(e)}`);
  }
  const selected = selectBriefAtoms(base.value.atoms, meta, deps.config, new Date(deps.clock.now()));
  const warnings = base.value.errors.map((e) => `${e.code === "LINE" ? "线读取告警" : "读取告警"}：${e.message}`);
  return {
    ok: true,
    value: {
      atoms: selected.atoms,
      cards: buildSegmentBriefs(selected.atoms, deps.config.compact.gapMinutes),
      lineErrors: base.value.errors.filter((e) => e.code === "LINE").map((e) => e.message),
      warnings,
      omittedSuperseded: selected.omittedSuperseded,
      preparedAt: deps.clock.now().getTime(),
    },
  };
};
