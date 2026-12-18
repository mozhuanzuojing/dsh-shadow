/**
 * v2 domain — BM25 全文检索（中文 2-gram + 拉丁词，纯函数、确定性、无依赖）。
 *
 * 用途：当**严格字面匹配整体零结果**时，作为「宽松兜底」的候选生成与排序。
 * 只作兜底（见 engine/read/modes.ts），不改变既有严格命中排序 ⇒ parity 安全。
 * 中文不分词 ⇒ 用 2-gram 当 term（与 rank.ts 的 cjkBigrams 同一实现）。
 */

import { STOP_BIGRAMS, cjkBigrams } from "./rank.js";
import { tokenize } from "./text.js";

/**
 * 文本 → 检索 term 列表（保留重复，供 TF 统计）：
 * - 拉丁/数字词（≥2 字符，小写）
 * - 中文连续段的 2-gram（去停用 bigram）
 */
export const searchTerms = (text: string): string[] => {
  const s = String(text ?? "");
  const out: string[] = [];
  for (const m of s.toLowerCase().matchAll(/[a-z0-9_]{2,}/g)) out.push(m[0]!);
  for (const b of cjkBigrams(s)) if (!STOP_BIGRAMS.has(b)) out.push(b);
  return out;
};

/**
 * 查询词展开（只用于打分/召回，不改存储）：中文不依赖空格切词。
 * 例如「前端代码路径」→ 前端 / 端代 / 代码 / 码路 / 路径；
 * 短 ASCII 标识符保持原样。抽取 token 里的每个连续中文段：≥3 字展开 2-gram，
 * 2 字保留；混合 token（如 `Webapps-11.0前端代码路径`）的英文/数字部分也保留。
 */
export const expandQueryTerms = (query: string): string[] => {
  const out = new Set<string>();
  for (const t of tokenize(query)) {
    const runs = [...t.matchAll(/[\u4e00-\u9fff]+/g)].map((m) => m[0]);
    if (!runs.length) {
      out.add(t);
      continue;
    }
    const rest = t.replace(/[\u4e00-\u9fff]+/g, " ").trim();
    for (const part of rest.split(/\s+/)) if (part) out.add(part.toLowerCase());
    for (const run of runs) {
      if (run.length >= 3) {
        for (const b of cjkBigrams(run)) if (!STOP_BIGRAMS.has(b)) out.add(b);
      } else if (run.length === 2) {
        out.add(run);
      }
    }
  }
  return [...out];
};

export interface Bm25Doc {
  id: string;
  text: string;
}

export interface Bm25Hit {
  id: string;
  score: number;
  /** 命中的查询 term 数（去重口径）。 */
  matched: number;
}

/**
 * BM25 排序。`k1`/`b` 取常用默认（1.2 / 0.75）。
 * 返回 `matched > 0` 的文档，按 score 降序（同分按 id 升序，确定性）。
 */
export const bm25Rank = (query: string, docs: Bm25Doc[], k1 = 1.2, b = 0.75): Bm25Hit[] => {
  const qTerms = Array.from(new Set(searchTerms(query)));
  if (!qTerms.length || !docs.length) return [];
  const docTerms = docs.map((d) => searchTerms(d.text));
  const N = docs.length;
  const df = new Map<string, number>();
  for (const terms of docTerms) {
    for (const t of new Set(terms)) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const avgdl = docTerms.reduce((a, t) => a + t.length, 0) / Math.max(1, N) || 1;
  const hits: Bm25Hit[] = [];
  docs.forEach((d, i) => {
    const terms = docTerms[i]!;
    if (!terms.length) return;
    const tf = new Map<string, number>();
    for (const t of terms) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    let matched = 0;
    for (const q of qTerms) {
      const f = tf.get(q);
      if (!f) continue;
      matched++;
      const n = df.get(q) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const dl = terms.length;
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * dl) / avgdl)));
    }
    if (matched > 0) hits.push({ id: d.id, score, matched });
  });
  hits.sort((a, b2) => b2.score - a.score || a.id.localeCompare(b2.id));
  return hits;
};

/**
 * 「强 ASCII 标识符」判据（brief / 代码快照共用）：
 * 保留原始大小写，只认带下划线、数字、驼峰或足够长的全小写标识符；
 * 常见英文词（the / fix / and / return 等）不享受单命中通过门槛的待遇。
 */
export const strongAsciiTerms = (query: string): string[] => {
  // 连字符/斜杠复合词（dsh-remote-wsl、kk-poi、src/foo）整体及其≥2字符的分段都算标识符；
  // 普通英文单词（the / fix / and / return）不算。
  const raw = String(query ?? "").match(/[A-Za-z0-9_]+(?:[-/][A-Za-z0-9_]+)*/g) ?? [];
  const out = new Set<string>();
  for (const token of raw) {
    const compound = /[-/]/.test(token) && token.replace(/[-/]/g, "").length >= 3;
    const shaped = /[_0-9]/.test(token) || /[a-z][A-Z]/.test(token) || /^[A-Z]/.test(token) || token.length >= 12;
    if (!compound && !shaped) continue;
    out.add(token.toLowerCase());
    if (compound) {
      for (const part of token.toLowerCase().split(/[-/]/)) if (part.length >= 2) out.add(part);
    }
  }
  return [...out];
};

/** 命中数 ≥2，或命中一个强 ASCII 标识符，才算相关。 */
export const isRelevantBm25Hit = (query: string, hit: Pick<Bm25Hit, "matched">, text: string): boolean => {
  if (hit.matched >= 2) return true;
  const lower = String(text ?? "").toLowerCase();
  return strongAsciiTerms(query).some((t) => lower.includes(t));
};
