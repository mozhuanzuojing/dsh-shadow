/**
 * v2 contract — 领域类型（只声明，无运行时依赖）。
 */

export type AtomKind = "memory" | "consolidated" | "metadata" | "unknown";

export interface AtomAxes {
  locus: string;
  when: string;
  soul: string;
  role: string;
  intent: string;
}

export interface DecisionEvent {
  statement: string;
  source: string;
  reason?: string;
}

/** 一条记忆 = 一个 atoms/*.md 的解析结果。 */
export interface ParsedAtom {
  /** workspace 相对路径（POSIX 分隔符），如 `.shadow/atoms/2026-10-01--120000-src--ab12cd.md`。 */
  rel: string;
  /** 文件名（不含目录）。 */
  name: string;
  date: string;
  time: string;
  slug: string;
  /** v2 唯一后缀；v1 旧文件为 undefined。 */
  uid?: string;
  entry: string;
  project: string;
  agent: string;
  goal: string;
  summary: string;
  axes: AtomAxes;
  materials: string[];
  /** 信息（事实/材料/约束）：与决策并列，背景的一部分（来自 `> 信息：`）。 */
  info?: string[];
  decisions: string[];
  decisionEvents: DecisionEvent[];
  userMessages: string[];
  actions: string[];
  thinkLines: string[];
  /** 原文（用于打分 / 片段 / 重建）。 */
  body: string;
  /** 冷区归档中的稳定句柄（`.shadow/archive/<date>.jsonl#<rel>`）；热文件存在时缺省。 */
  archiveRel?: string;
  /** 用户显式纠正：被纠正的 Atom rel（来自 `> 纠正：`）。 */
  corrects?: string;
  /** 用户撤回某条纠正记录：被撤回的 correction Atom rel（来自 `> 撤回：`）。 */
  withdraws?: string;
  /** 用户置顶：目标 Atom rel（来自 `> 置顶：`）；源记录，可重建。 */
  pins?: string;
  /** 用户取消置顶：目标 Atom rel（来自 `> 取消置顶：`）。 */
  unpins?: string;
  /** 用户选择保留多值：目标 Atom rel（来自 `> 保留多值：`）；抑制自动取代标注。 */
  retains?: string;
  /** 同一进程内裁决记录的单调序号；用于同秒 pin/unpin 的先后。 */
  adjudicationSeq?: number;
  kind: AtomKind;
}

/** 冷/热/取代/归档等生命周期标签由派生索引给出；source 文件本身不存状态。 */
export type LifecycleStatus = "active" | "stale" | "superseded" | "archived" | "compacted";

export interface AtomMeta {
  rel: string;
  hits: number;
  status: LifecycleStatus;
  firstAt?: string;
  lastAt?: string;
  /** 用户 pin 后不参与遗忘。 */
  pinned?: boolean;
}

export interface EpisodeDecision {
  text: string;
  rel: string;
  /** 冷区句柄（若该 atom 已归档）。 */
  archiveRel?: string;
  at: string;
}

export interface EpisodeAction {
  text: string;
  rel: string;
  /** 冷区句柄（若该 atom 已归档）。 */
  archiveRel?: string;
  at: string;
}

export interface Episode {
  id: string;
  startedAt: string;
  endedAt: string;
  project: string;
  agent: string;
  title: string;
  objective: string;
  memoryCount: number;
  memoryRefs: string[];
  entries: string[];
  decisions: EpisodeDecision[];
  actions: EpisodeAction[];
  materials: string[];
}

export interface DecisionEntry {
  text: string;
  statement: string;
  reason: string;
  source: string;
  rel: string;
  /** 冷区句柄（若该 atom 已归档）。 */
  archiveRel?: string;
  at: string;
}

export interface DecisionLineage {
  byEntry: Record<string, DecisionEntry[]>;
  count: number;
}

export interface TaskView {
  id: string;
  title: string;
  trigger: string;
  objective: string;
  constraints: string[];
  status: "active" | "completed" | "abandoned";
  statusNote?: string;
  startedAt?: string;
  endedAt?: string;
  decisions: { text: string; source: string; reason: string; rel: string; archiveRel?: string; at: string }[];
  outcomes: string[];
  evidence: string[];
  memoryRefs: string[];
}

export type ContextStatus = "validated" | "stale" | "unknown";

export interface ContextRef {
  subject: string;
  value: string;
  source: string;
  status: ContextStatus;
  transformed?: string;
  rule?: string;
}

/** 可见降级信号；active 才渲染，成功时 clear。 */
export interface Signal {
  capability: string;
  code: string;
  message: string;
  effect: string;
  firstAt: number;
  lastAt: number;
  count: number;
  active: boolean;
}

export interface WorkspaceScope {
  kind: "explicit" | "session" | "fallback";
  ws: string;
  notice?: string;
}

export const CORE_MODES = [
  "recovery",
  "query",
  "episode",
  "decision",
  "task",
  "context",
  "knowledge",
  "query-log",
  "shadow-report",
  "shadow-manifest",
] as const;

export type CoreMode = (typeof CORE_MODES)[number];

/**
 * 跨工作区只读记忆根（ADR-0039）。
 *
 * `root` 是**别的**工作区根（其下有 `.shadow/atoms`）；`label` 只用于输出里点名来源。
 * 约束（ADR-0039 §2.3）：**只能由人写进配置**——agent 不得自行登记根，
 * 否则「被记住什么」会由被判者自己控制（同 ADR-0108 §2.3 的授权模型）。
 */
export interface MemoryRoot {
  root: string;
  label?: string;
}

export interface ShadowConfig {
  shadowRoot?: string;
  projectRoot?: string;
  /** 元素可写字符串（`label` 取路径末段）或 `{root,label}`；形状校验见 `contract/config.ts`。 */
  memoryRoots?: (MemoryRoot | string)[];
  /** 自动发现（ADR-0040）：默认开；`auto:false` 回到「只认 memoryRoots」。 */
  discovery?: {
    auto?: boolean;
    maxRoots?: number;
    staleDays?: number;
    exclude?: string[];
    dshScan?: boolean;
    registryHome?: string;
  };
  capture?: {
    echo?: "audit" | "memory";
    consent?: boolean;
    summary?: "auto" | "off" | "deterministic";
    /** 落盘单位：atom=一回合一个文件（旧）；line=同一段对话追加到一条线文件（默认，ADR-0026）。 */
    unit?: "atom" | "line";
  };
  recall?: {
    budget?: number;
    limit?: number;
    cooldownTurns?: number;
    deprioritize?: string[];
    lossDisclosure?: boolean;
  };
  retention?: { halfLifeDays?: number; staleDays?: number };
  forget?: { staleDays?: number; minHits?: number; maxActive?: number; auto?: boolean };
  compact?: { gapMinutes?: number };
  index?: { provider?: "sqlite" | "fs"; verify?: "token" | "full" };
  telemetry?: { queryLog?: boolean; hits?: boolean };
  autoRecall?: { limit?: number };
  /** 冷启动简报 + shadow_brief（v2 方案）。不含 enabled 开关（ADR-0023）；只调预算/范围。 */
  brief?: {
    maxChars?: number;
    maxSimilar?: number;
    prepareWaitMs?: number;
    scope?: "root" | "all";
  };
  codeSearch?: {
    exclude?: string[];
    useGitignore?: boolean;
    index?: { maxChunks?: number; maxBytes?: number };
    embedding?: { provider?: "auto" | "local" | "hash" | "http"; baseURL?: string; apiKeyEnv?: string; model?: string; neuralModel?: string; maxChunks?: number };
  };
}
