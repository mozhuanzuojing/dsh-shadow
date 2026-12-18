/**
 * v2 contract — 配置（14 个顶层键；capture/forget/discovery 含子键）。
 *
 * 原则：显式 0 保留（不写 `|| default`）；未知键在 normalize 时收集为 warnings，不静默。
 */

import type { ShadowConfig } from "./types.js";

export interface NormalizedConfig {
  shadowRoot?: string;
  projectRoot?: string;
  /** 跨工作区只读记忆根（ADR-0039）：`label` 已补齐，`root` 已规范化；空 = 默认态（行为不变）。 */
  memoryRoots: NormalizedMemoryRoot[];
  /** 自动发现（ADR-0040）。 */
  discovery: DiscoveryConfig;
  capture: Required<NonNullable<ShadowConfig["capture"]>>;
  recall: Required<NonNullable<ShadowConfig["recall"]>>;
  retention: Required<NonNullable<ShadowConfig["retention"]>>;
  forget: Required<NonNullable<ShadowConfig["forget"]>>;
  compact: Required<NonNullable<ShadowConfig["compact"]>>;
  index: Required<NonNullable<ShadowConfig["index"]>>;
  telemetry: Required<NonNullable<ShadowConfig["telemetry"]>>;
  autoRecall: Required<NonNullable<ShadowConfig["autoRecall"]>>;
  brief: {
    maxChars: number;
    maxSimilar: number;
    prepareWaitMs: number;
    scope: "root" | "all";
  };
  codeSearch: Required<NonNullable<ShadowConfig["codeSearch"]>>;
  warnings: string[];
}

/** 自动发现（ADR-0040）：自注册 + DSH 会话扫描 + 读时发现；`auto:false` 回到「只认 memoryRoots」。 */
export interface DiscoveryConfig {
  auto: boolean;
  /** 单次召回最多用几个自动发现的根（显式根不占这个额度）。 */
  maxRoots: number;
  /** 超过这么多天没写入的根不再自动参与（显式根不受限）。 */
  staleDays: number;
  /** 前缀排除（如 `D:/tmp`）。 */
  exclude: string[];
  /** 是否从 DSH 自己的会话存储里补扫历史工作区（默认开，1 天一次）。 */
  dshScan: boolean;
  /** 用户级账本目录的父目录（默认 `~`）；测试注入用。 */
  registryHome?: string;
}

/** 规范化后的跨工作区根：`label` 必填（缺失时取路径末段）。 */
export interface NormalizedMemoryRoot {
  root: string;
  label: string;
}

const labelOfRoot = (root: string): string => {
  const segs = String(root).replace(/\\/g, "/").replace(/\/+$/, "").split("/").filter(Boolean);
  return segs.length ? segs[segs.length - 1]! : root;
};

/**
 * 跨工作区根：只做「形状」校验，不判路径存在性（那是读时的事：**根不可用必须点名**，ADR-0049）。
 * 坏条目**不静默** —— 写进 warnings（配置面）并由调用方在输出里可见。
 */
const normalizeMemoryRoots = (value: unknown, warnings: string[]): NormalizedMemoryRoot[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    warnings.push("memoryRoots 必须是数组（元素可为字符串或 {root,label}）；已忽略该键。");
    return [];
  }
  const out: NormalizedMemoryRoot[] = [];
  const seen = new Set<string>();
  for (const [i, item] of value.entries()) {
    const raw = typeof item === "string" ? { root: item } : item;
    const root = typeof (raw as { root?: unknown })?.root === "string" ? (raw as { root: string }).root.trim() : "";
    if (!root) {
      warnings.push(`memoryRoots[${i}] 缺少 root（空/非字符串）；已忽略该条。`);
      continue;
    }
    const norm = root.replace(/\\/g, "/").replace(/\/+$/, "");
    if (!norm) {
      warnings.push(`memoryRoots[${i}] 规范化后为空；已忽略该条。`);
      continue;
    }
    const labelRaw = typeof (raw as { label?: unknown })?.label === "string" ? (raw as { label: string }).label.trim() : "";
    const label = labelRaw || labelOfRoot(norm);
    if (seen.has(norm)) {
      warnings.push(`memoryRoots[${i}] 与前面的根重复（${norm}）；已去重。`);
      continue;
    }
    seen.add(norm);
    out.push({ root: norm, label });
  }
  return out;
};

/** 只有“未传 / null / NaN”才回落；显式 0 保留。 */
export const numOr = (value: unknown, fallback: number): number => {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

export const normalizeConfig = (raw: ShadowConfig | undefined, warnings: string[] = []): NormalizedConfig => {
  const c = raw ?? {};
  const known = new Set([
    "shadowRoot", "projectRoot", "memoryRoots", "discovery", "capture", "recall", "retention", "forget",
    "compact", "index", "telemetry", "autoRecall", "brief", "codeSearch",
  ]);
  for (const k of Object.keys(c as Record<string, unknown>)) {
    if (!known.has(k)) warnings.push(`未知配置键：${k}（v2 只认 ${[...known].join(" / ")}）`);
  }
  if (c.recall?.cooldownTurns !== undefined) warnings.push("recall.cooldownTurns 在 v2-dev 尚未接线");
  if (c.recall?.lossDisclosure !== undefined) warnings.push("recall.lossDisclosure 在 v2-dev 尚未接线");
  if (c.index?.provider !== undefined) warnings.push("index.provider 在 v2-dev 尚未接线（当前固定 sqlite）");
  return {
    shadowRoot: typeof c.shadowRoot === "string" && c.shadowRoot.trim() ? c.shadowRoot.trim() : undefined,
    projectRoot: typeof c.projectRoot === "string" && c.projectRoot.trim() ? c.projectRoot.trim() : undefined,
    memoryRoots: normalizeMemoryRoots(c.memoryRoots, warnings),
    discovery: {
      // 默认开（用户 2026-12-10 明确要求自动发现）；有界：50 个根 / 30 天新鲜度 / 可 exclude。
      // 5 个根的旧默认会把 OpenAPI-Gateway 等历史根挡在跨区召回之外（2026-12-18 实测）。
      auto: c.discovery?.auto !== false,
      maxRoots: Math.max(0, Math.min(50, numOr(c.discovery?.maxRoots, 50))),
      staleDays: Math.max(1, Math.min(3650, numOr(c.discovery?.staleDays, 30))),
      exclude: Array.isArray(c.discovery?.exclude)
        ? c.discovery!.exclude!.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim())
        : [],
      dshScan: c.discovery?.dshScan !== false,
      registryHome:
        typeof c.discovery?.registryHome === "string" && c.discovery.registryHome.trim()
          ? c.discovery.registryHome.trim()
          : undefined,
    },
    capture: {
      echo: c.capture?.echo === "memory" ? "memory" : "audit",
      consent: c.capture?.consent === true,
      summary: c.capture?.summary === "off" ? "off" : c.capture?.summary === "deterministic" ? "deterministic" : "auto",
      unit: c.capture?.unit === "atom" ? "atom" : "line",
    },
    recall: {
      budget: Math.max(256, Math.min(8000, numOr(c.recall?.budget, 1600))),
      limit: Math.max(1, Math.min(30, numOr(c.recall?.limit, 10))),
      cooldownTurns: Math.max(0, numOr(c.recall?.cooldownTurns, 0)),
      deprioritize: Array.isArray(c.recall?.deprioritize)
        ? c.recall!.deprioritize!.filter((x): x is string => typeof x === "string" && !!x.trim())
        : [],
      lossDisclosure: c.recall?.lossDisclosure !== false,
    },
    retention: {
      halfLifeDays: Math.max(0.01, numOr(c.retention?.halfLifeDays, 7)),
      staleDays: Math.max(1, numOr(c.retention?.staleDays, 14)),
    },
    forget: {
      staleDays: Math.max(1, numOr(c.forget?.staleDays, 14)),
      minHits: Math.max(0, numOr(c.forget?.minHits, 0)),
      maxActive: Math.max(0, numOr(c.forget?.maxActive, 2000)),
      auto: c.forget?.auto !== false,
    },
    compact: {
      gapMinutes: Math.max(0, numOr(c.compact?.gapMinutes, 60)),
    },
    index: {
      provider: c.index?.provider === "fs" ? "fs" : "sqlite",
      verify: c.index?.verify === "full" ? "full" : "token",
    },
    telemetry: {
      queryLog: c.telemetry?.queryLog !== false,
      hits: c.telemetry?.hits !== false,
    },
    autoRecall: {
      limit: Math.max(1, Math.min(5, numOr(c.autoRecall?.limit, 2))),
    },
    brief: {
      maxChars: Math.max(400, Math.min(2400, numOr(c.brief?.maxChars, 1200))),
      maxSimilar: Math.max(1, Math.min(3, numOr(c.brief?.maxSimilar, 1))),
      prepareWaitMs: Math.max(0, Math.min(2000, numOr(c.brief?.prepareWaitMs, 500))),
      scope: c.brief?.scope === "all" ? "all" : "root",
    },
    codeSearch: {
      exclude: Array.isArray(c.codeSearch?.exclude)
        ? c.codeSearch!.exclude!.filter((x): x is string => typeof x === "string" && !!x.trim())
        : [],
      useGitignore: c.codeSearch?.useGitignore !== false,
      index: {
        maxChunks: Math.max(1, Math.min(200000, numOr(c.codeSearch?.index?.maxChunks, 20000))),
        maxBytes: Math.max(100_000, Math.min(200_000_000, numOr(c.codeSearch?.index?.maxBytes, 16_000_000))),
      },
      embedding: {
        provider:
          c.codeSearch?.embedding?.provider === "local" || c.codeSearch?.embedding?.provider === "http" || c.codeSearch?.embedding?.provider === "hash"
            ? c.codeSearch.embedding.provider
            : "auto",
        baseURL: typeof c.codeSearch?.embedding?.baseURL === "string" && c.codeSearch.embedding.baseURL.trim() ? c.codeSearch.embedding.baseURL.trim() : "http://127.0.0.1:3425/v1",
        apiKeyEnv: typeof c.codeSearch?.embedding?.apiKeyEnv === "string" && c.codeSearch.embedding.apiKeyEnv.trim() ? c.codeSearch.embedding.apiKeyEnv.trim() : "MAGPIE_GATEWAY_KEY",
        model: typeof c.codeSearch?.embedding?.model === "string" ? c.codeSearch.embedding.model.trim() : "",
        neuralModel: typeof c.codeSearch?.embedding?.neuralModel === "string" ? c.codeSearch.embedding.neuralModel.trim() : "",
        maxChunks: Math.max(1, Math.min(50000, numOr(c.codeSearch?.embedding?.maxChunks, 2000))),
      },
    },
    warnings,
  };
};
