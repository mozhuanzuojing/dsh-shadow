/**
 * engine/brief — 只读快照：把读面（atoms ∪ lines）过滤成 brief 可用的活跃集。
 *
 * 纪律：
 * - 预载路径只用 fs 读 atoms/lines，不经 depsFactory（不开 SQLite、不写注册表/selfcheck）；
 * - 不写回任何文件；
 * - 与 runRead 采用同一组过滤（meta/pin -> computeForgetting -> cleanRetrievalAtoms -> 剔除 superseded）。
 */

import type { NormalizedConfig } from "../../contract/config.js";
import type { AtomMeta, ParsedAtom } from "../../contract/types.js";
import type { Outcome } from "../../contract/outcome.js";
import { computeForgetting } from "../../domain/lifecycle.js";
import { buildSegmentBriefs, type SegmentBrief } from "../../domain/brief.js";
import { cleanRetrievalAtoms, supersededBy } from "../read/recall.js";
import { loadMemoryFace } from "../read/face.js";
import { loadAllAtoms } from "../../store/archive.js";
import { withLines } from "../read/face.js";
import type { ReadDeps } from "../read/types.js";
import type { FsPort } from "../../store/fs.js";
import { metaOf } from "../read/route.js";

export interface BriefSnapshot {
  atoms: ParsedAtom[];
  cards: SegmentBrief[];
  lineErrors: string[];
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

/** 后台轻量预载：只读 hot atoms ∪ lines（无 SQLite / 无注册 / 无 selfcheck 写入）。 */
export const loadBriefSnapshotLight = async (input: BriefSnapshotInput): Promise<Outcome<BriefSnapshot>> => {
  // 冷启动在 pre-step 的等待窗口里跑：8 路有界并发让 657 行真实语料能在默认预算内就绪。
  const face = await loadMemoryFace(input.fs, input.ws, { lineConcurrency: 8 });
  if (!face.ok) return face;
  const selected = selectBriefAtoms(face.value.atoms, new Map(), input.config, input.now);
  return {
    ok: true,
    value: {
      atoms: selected.atoms,
      cards: buildSegmentBriefs(selected.atoms, input.config.compact.gapMinutes),
      lineErrors: face.value.lineErrors,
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
  } catch {
    meta = deps.meta ?? new Map();
  }
  const selected = selectBriefAtoms(base.value.atoms, meta, deps.config, new Date(deps.clock.now()));
  const lineErrors = base.value.errors.filter((e) => e.code === "LINE").map((e) => e.message);
  return {
    ok: true,
    value: {
      atoms: selected.atoms,
      cards: buildSegmentBriefs(selected.atoms, deps.config.compact.gapMinutes),
      lineErrors,
      omittedSuperseded: selected.omittedSuperseded,
      preparedAt: deps.clock.now().getTime(),
    },
  };
};
