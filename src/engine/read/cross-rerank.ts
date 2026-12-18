/**
 * 跨工作区记忆召回的第二路重排（B/C 层）：只在 n-best 候选上做语义排序。
 *
 * 边界：
 * - 不改 atom 原文、不改句柄；只返回候选句柄顺序和相似度账本。
 * - 只接受真语义 embedder（neural/http）；local:hash 是词面子词近似，过滤掉。
 * - 任何 embedding 失败都返回 used:false，由调用方回退 A 层词面顺序并显式披露。
 */

import { cosine } from "../../domain/embedding.js";
import type { Embedder } from "./embedding.js";

export interface RerankItem {
  handle: string;
  /** 送进 docPrefix + embedder 的候选文本（调用方做长度预算）。 */
  text: string;
  locator: boolean;
}

/** 只有真语义 embedder 可进入第二路；哈希/未知实现一律拒绝（ADR-0022）。 */
export const isSemanticEmbedder = (e: Embedder): boolean => /^(neural|http):/.test(e.id);
export const semanticEmbedders = (embedders: Embedder[]): Embedder[] => embedders.filter(isSemanticEmbedder);

export interface RerankScore {
  cosine: number;
  lexRank: number;
  semRank: number;
  fused: number;
}

export interface RerankOutcome {
  used: boolean;
  attempted: boolean;
  model?: string;
  reason?: string;
  timedOut?: boolean;
  order: string[];
  scores: Map<string, RerankScore>;
}

export interface RerankOptions {
  /** 第二路总时间预算；到点立即返回 A 层顺序，后台推理继续，结果留给后续查询的缓存。 */
  timeoutMs?: number;
}

export const DEFAULT_RERANK_TIMEOUT_MS = 5000;

const withTimeout = <T>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`语义重排超时（${ms}ms）`)), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });

const RRF_K = 60;
const RRF_W = 1;
/** 进程内向量缓存（id + 前缀 + 文本）；只是加速，不落盘、不是索引。 */
const CACHE_MAX = 4000;
const vecCache = new Map<string, number[]>();
const cacheKey = (emb: Embedder, prefix: string, text: string): string =>
  `${emb.id}\u0000${prefix}\u0000${text}`;
const putCache = (key: string, vec: number[]): void => {
  if (vecCache.size >= CACHE_MAX) {
    const first = vecCache.keys().next().value;
    if (first !== undefined) vecCache.delete(first);
  }
  vecCache.set(key, vec);
};

export const clearRerankCache = (): void => vecCache.clear();

const embedCached = async (emb: Embedder, prefix: string, texts: string[]): Promise<number[][]> => {
  const out: (number[] | undefined)[] = texts.map((t) => vecCache.get(cacheKey(emb, prefix, t)));
  const missing = texts.map((t, i) => ({ t, i })).filter(({ i }) => !out[i]);
  if (missing.length) {
    const vecs = await emb.embed(missing.map(({ t }) => `${prefix}${t}`));
    if (!Array.isArray(vecs) || vecs.length !== missing.length) {
      throw new Error(`embedding 返回数量不匹配（${Array.isArray(vecs) ? vecs.length : "非数组"} != ${missing.length}）`);
    }
    missing.forEach(({ t, i }, j) => {
      const vec = vecs[j];
      if (!Array.isArray(vec) || !vec.length || !vec.every((x) => Number.isFinite(x))) {
        throw new Error("embedding 返回了空/非法向量");
      }
      out[i] = vec;
      putCache(cacheKey(emb, prefix, t), vec);
    });
  }
  return out as number[][];
};

/**
 * 在 n-best 上做 embedding 重排，与 A 层用 RRF 融合。
 * 受保护命中（locator/路径线索）保持在最前；embedding 只重排其余候选。
 */
export const rerankByEmbedding = async (
  items: RerankItem[],
  query: string,
  embedders: Embedder[] = [],
  opts: RerankOptions = {},
): Promise<RerankOutcome> => {
  const none = (reason?: string, attempted = false, timedOut = false): RerankOutcome => ({
    used: false,
    attempted,
    reason,
    timedOut,
    order: items.map((i) => i.handle),
    scores: new Map(),
  });
  if (items.length < 2) return none();
  // 哈希向量是词面近似，不是语义模型；禁止把它当第二路语义排序。
  const semantic = semanticEmbedders(embedders);
  if (!semantic.length) return none("只有哈希向量（非语义），跳过语义重排");

  let lastErr = "";
  let timedOut = false;
  const timeoutMs = Math.max(0, Number(opts.timeoutMs ?? DEFAULT_RERANK_TIMEOUT_MS));
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : Infinity;
  for (const emb of semantic) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      lastErr = `语义重排超时（${timeoutMs}ms）`;
      timedOut = true;
      break;
    }
    try {
      const work = async () => {
        const [qv] = await embedCached(emb, emb.queryPrefix ?? "", [query]);
        if (!qv || !qv.length) throw new Error("query embedding 为空");
        const docVecs = await embedCached(emb, emb.docPrefix ?? "", items.map((i) => i.text));
        if (docVecs.some((v) => v.length !== qv.length)) throw new Error("query/doc 向量维度不一致");
        return { qv, docVecs };
      };
      const { qv, docVecs } = await withTimeout(work(), remaining);
      const scored = items.map((item, lexRank) => ({
        item,
        lexRank,
        cos: cosine(qv, docVecs[lexRank]!),
      }));
      const semOrder = [...scored].sort((a, b) => b.cos - a.cos || a.lexRank - b.lexRank);
      const semRank = new Map<string, number>();
      semOrder.forEach((s, i) => semRank.set(s.item.handle, i));
      const scores = new Map<string, RerankScore>();
      for (const s of scored) {
        const sr = semRank.get(s.item.handle) ?? s.lexRank;
        const fused = 1 / (RRF_K + s.lexRank + 1) + RRF_W / (RRF_K + sr + 1) + 0.02 * s.cos;
        scores.set(s.item.handle, { cosine: s.cos, lexRank: s.lexRank, semRank: sr, fused });
      }
      const locators = items.filter((i) => i.locator);
      const rest = items.filter((i) => !i.locator);
      const orderedRest = [...rest].sort((a, b) => {
        const sa = scores.get(a.handle)!;
        const sb = scores.get(b.handle)!;
        return sb.fused - sa.fused || sb.cosine - sa.cosine || sa.lexRank - sb.lexRank;
      });
      return {
        used: true,
        attempted: true,
        model: emb.id,
        order: [...locators, ...orderedRest].map((i) => i.handle),
        scores,
      };
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
      if (/超时/.test(lastErr)) {
        timedOut = true;
        break;
      }
    }
  }
  return none(lastErr || "embedding 不可用", true, timedOut);
};
