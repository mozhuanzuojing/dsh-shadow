/**
 * v2 store — 全局（L0）记忆：**跨工作区恒真**的「能力入口 / 约定 / 偏好」（ADR-0044）。
 *
 * 与工作区记忆的分工（判据见 ADR-0044 §2）：
 * - L0 只放**指针 + 契约**（入口命令、端口、caller key 位置、生效条件），**不放**「这个项目为什么」；
 * - 原文/踩坑史/证据路径留在工作区，L0 只带 `source.handle` 指回去。
 *
 * **写入授权（2026-12-12 用户决定，替代 ADR-0039 §2.3 对 L0 的人审要求）**：
 * 由 **DSH 的大模型（会话里的 agent）自行判断**后即可写入 —— 也就是 agent 调 `shadow_promote` 时给的理由就是它的判断。
 * 因此这里不设人工闸，而是用**机器可执行的护栏**把最坏情况挡住（这是「模型判断」能成立的前提）：
 *   1. 全局条目**不得含工作区绝对路径**（`D:\…` / `/home/…` / `\\wsl…`）——它一离开工作区就失真；
 *   2. `kind:"capability"` 必须带 `verify`（一条能跑的验证命令或可判定的生效条件），否则拒收；
 *   3. 同一 `key` 只保留一份（重复提交 = 合并更新，不追加副本）；
 *   4. 有界：超过 `MAX_ENTRIES` 按 `updatedAt` 淘汰最旧（Nacos 式容量约束，不无限膨胀）；
 *   5. 每次写入留 `source`（工作区/会话/句柄/时间），可回退、可审计。
 *
 * 落点：`~/.dsh-shadow/global/entries/<key>.json`（与账本同为「一文件一写者」，无读改写竞争）。
 */

import { createHash } from "node:crypto";
import type { Outcome } from "../contract/outcome.js";
import { err, ok } from "../contract/outcome.js";
import type { FsPort } from "./fs.js";
import { defaultHome, registryDir } from "./registry.js";
import {
  computeVerdict,
  visibilityOf,
  verdictBadge,
  reviewerId,
  validateScore,
  reviewClosed,
  sameReviewer,
  T_LOW,
  type Reviewer,
  type Score,
  type Verdict,
} from "./global-review.js";

export const GLOBAL_KINDS = ["capability", "convention", "preference"] as const;
export type GlobalKind = (typeof GLOBAL_KINDS)[number];

export const MAX_ENTRIES = 200;
const MAX_TEXT = 2000;

export interface GlobalEntry {
  key: string;
  kind: GlobalKind;
  /** 命题本身：一句话 + 必要的入口/端口/条件。**不含**工作区绝对路径。 */
  text: string;
  /** 怎么验它还有效（命令或可判定条件）。capability 必填；**允许绝对路径**（它是可执行入口）。 */
  verify?: string;
  /** 模型给的判断理由（为什么它跨工作区恒真）。 */
  reason: string;
  source: { workspace: string; session?: string; handle?: string };
  /** 作者标记（ADR-0045）：谁写的。评审据此挡住自评与同模型刷分。 */
  author?: Reviewer;
  /** 延迟评审：其他区域的打分（每条必须带评语）。 */
  scores?: Score[];
  /** 由 scores 算出（每次写入重算，不手填）。 */
  verdict?: Verdict;
  /** 全部低分被剔除的时间（记录保留，可审计）。 */
  retractedAt?: string;
  createdAt: string;
  updatedAt: string;
  /** 由谁/什么判断（当前固定 "model"；留字段是为了以后区分人/模型）。 */
  decidedBy: "model" | "human";
}

export interface GlobalDeps {
  fs: FsPort;
  home?: string;
  now?: () => Date;
}

const norm = (p: unknown): string => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");

export const globalDir = (home?: string): string => `${registryDir(home)}/global/entries`;
export const globalEntryPath = (key: string, home?: string): string => `${globalDir(home)}/${key}.json`;

/** 工作区绝对路径检测（Windows 盘符 / WSL / POSIX home）：L0 条目里出现即失真。 */
const WORKSPACE_ABS = /(?:^|[\s(（"'])(?:[A-Za-z]:[\\/]|\/home\/|\/mnt\/|\\\\wsl|\/\/wsl)/;

export const slugKey = (entry: string): string => {
  const base = String(entry ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const hash = createHash("sha1").update(String(entry ?? "")).digest("hex").slice(0, 8);
  return `${base || "entry"}-${hash}`;
};

export interface PromoteInput {
  entry: string;
  text: string;
  kind: GlobalKind;
  verify?: string;
  reason: string;
  source: { workspace: string; session?: string; handle?: string };
  /** 写这条的模型身份（provider+model）；评审时作者不得自评。 */
  author?: Reviewer;
  decidedBy?: "model" | "human";
}

export interface PromoteResult {
  ok: true;
  entry: GlobalEntry;
  /** created=新建；merged=同 key 合并更新；evicted=因容量被淘汰的 key */
  action: "created" | "merged";
  evicted: string[];
}

/**
 * 机械护栏（模型判断的**下限**）：拒收的每一条都给明确理由，不做「尽力修正」——
 * 数据不完整就该报错，而不是替调用方脑补。
 */
export const validatePromotion = (input: PromoteInput): string[] => {
  const problems: string[] = [];
  const text = String(input.text ?? "").trim();
  if (!String(input.entry ?? "").trim()) problems.push("缺 entry（这条记忆的短名/主题）");
  if (!text) problems.push("缺 text（命题本身）");
  if (text.length > MAX_TEXT) problems.push(`text 过长（${text.length} > ${MAX_TEXT}）`);
  if (!GLOBAL_KINDS.includes(input.kind)) problems.push(`kind 必须是 ${GLOBAL_KINDS.join("/")}`);
  if (!String(input.reason ?? "").trim()) problems.push("缺 reason（为什么它跨工作区恒真）");
  // 只扫**命题正文**：`verify` 是可执行入口，跨区可用就必须允许绝对路径（这正是它的用途）。
  if (WORKSPACE_ABS.test(text)) {
    problems.push("含工作区绝对路径：L0 只放入口/契约，路径会随工作区搬走而失真（把路径留在工作区记忆里，用句柄指回去）");
  }
  if (input.kind === "capability" && !String(input.verify ?? "").trim()) {
    problems.push("capability 必须带 verify（一条能跑的验证命令或可判定的生效条件）——否则它会腐烂成传说");
  }
  return problems;
};

export const readGlobalEntries = async (deps: GlobalDeps): Promise<Outcome<{ entries: GlobalEntry[]; errors: string[] }>> => {
  const dir = globalDir(deps.home);
  const listed = await deps.fs.listDir(dir);
  if (!listed.ok) return listed.error.code === "NOT_FOUND" ? ok({ entries: [], errors: [] }) : listed;
  const entries: GlobalEntry[] = [];
  const errors: string[] = [];
  for (const f of listed.value) {
    if (f.type !== "file" || !f.name.endsWith(".json")) continue;
    const text = await deps.fs.readText(`${dir}/${f.name}`);
    if (!text.ok) {
      errors.push(`${f.name}: ${text.error.code}`);
      continue;
    }
    try {
      const e = JSON.parse(text.value) as GlobalEntry;
      if (!e?.key || !e?.text) {
        errors.push(`${f.name}: 缺 key/text`);
        continue;
      }
      entries.push(e);
    } catch {
      errors.push(`${f.name}: 解析失败`);
    }
  }
  entries.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return ok({ entries, errors });
};

/** 写一条全局条目：同 key 合并（不追加副本）+ 容量淘汰。校验失败**不写**。 */
export const promoteGlobal = async (deps: GlobalDeps, input: PromoteInput): Promise<Outcome<PromoteResult>> => {
  const problems = validatePromotion(input);
  if (problems.length) return err("INVALID", `拒收：${problems.join("；")}`, { problems });
  const now = (deps.now?.() ?? new Date()).toISOString();
  const key = slugKey(input.entry);
  const dir = globalDir(deps.home);
  const mk = await deps.fs.mkdirp(dir);
  if (!mk.ok) return mk;

  const path = globalEntryPath(key, deps.home);
  const prevRead = await deps.fs.readText(path);
  let prev: GlobalEntry | undefined;
  if (prevRead.ok) {
    try {
      prev = JSON.parse(prevRead.value) as GlobalEntry;
    } catch {
      prev = undefined;
    }
  }
  const entry: GlobalEntry = {
    key,
    kind: input.kind,
    text: String(input.text).trim(),
    verify: String(input.verify ?? "").trim() || prev?.verify,
    reason: String(input.reason).trim(),
    source: { ...input.source, workspace: norm(input.source.workspace) },
    author: input.author ?? prev?.author,
    scores: prev?.scores ?? [],
    // 先写先可见：新条目 0 票 ⇒ unreviewed；合并更新时保留已有票并重算（锁定后不再改判）。
    verdict: computeVerdict(prev?.scores ?? [], input.author ?? prev?.author, { now }),
    retractedAt: prev?.retractedAt,
    createdAt: prev?.createdAt ?? now,
    updatedAt: now,
    decidedBy: input.decidedBy ?? "model",
  };
  const body = `${JSON.stringify(entry, null, 2)}\n`;
  const tmp = `${dir}/.${key}.tmp`;
  const w = await deps.fs.writeText(tmp, body);
  if (!w.ok) return w;
  const mv = await deps.fs.rename(tmp, path);
  if (!mv.ok) {
    await deps.fs.unlink(tmp);
    return mv;
  }

  // 容量：超过 MAX_ENTRIES 按 updatedAt 淘汰最旧（含刚刚没动过的老条目）。
  const all = await readGlobalEntries(deps);
  const evicted: string[] = [];
  if (all.ok && all.value.entries.length > MAX_ENTRIES) {
    for (const stale of all.value.entries.slice(MAX_ENTRIES)) {
      if (stale.key === key) continue;
      const del = await deps.fs.unlink(globalEntryPath(stale.key, deps.home));
      if (del.ok) evicted.push(stale.key);
    }
  }
  return ok({ ok: true, entry, action: prev ? "merged" : "created", evicted });
};

/** 渲染成读路径里的一段（L0 命中）：带 kind / verify / 来源工作区，便于当场核验。 */
export const renderGlobalHit = (e: GlobalEntry): string => {
  const verify = e.verify ? ` · 验证：\`${e.verify}\`` : "";
  const verdict = e.verdict ?? { status: "unreviewed" as const, n: 0, high: 0, low: 0, tLow: T_LOW, tHigh: 4 };
  const lowNotes = (e.scores ?? [])
    .filter((s) => Number(s.score) < T_LOW && String(s.note ?? "").trim())
    .map((s) => `${reviewerId(s.by)}：${String(s.note).trim().slice(0, 80)}`);
  return `- [L0 全局·${e.kind}·${verdictBadge(verdict, lowNotes)}] ${e.text.replace(/\s+/g, " ").trim()}${verify} · 来源：${e.source.workspace ? e.source.workspace.split("/").pop() : "?"}`;
};

/** 读路径只拿可见的：`retracted`（全部低分）不出现，其余出现（capability 标 unverified）。 */
export const visibleGlobalEntries = (entries: GlobalEntry[]): GlobalEntry[] =>
  entries.filter(
    (e) => visibilityOf(e.kind, e.verdict ?? { status: "unreviewed", n: 0, high: 0, low: 0, tLow: T_LOW, tHigh: 4 }).visible,
  );

export interface ReviewInput {
  key: string;
  by: Reviewer;
  score: number;
  note: string;
  at?: string;
  /** score=打一枚票（默认）；dismiss=判定某条**低分票不合理**（该条随即标记为通过）。 */
  action?: "score" | "dismiss";
  /** dismiss 时指定要作废的低分票（reviewerId，形如 `provider/model`）。 */
  target?: string;
}

/**
 * 延迟评审：给一条已存在的 L0 条目打分（**必须带评语**）。
 * 锁定后不再接受（明确失败，不静默忽略）；作者不得自评；同 `provider+model` 重复票覆盖而非累加。
 */
export const reviewGlobal = async (
  deps: GlobalDeps,
  input: ReviewInput,
): Promise<Outcome<{ entry: GlobalEntry; verdict: Verdict }>> => {
  const path = globalEntryPath(input.key, deps.home);
  const read = await deps.fs.readText(path);
  if (!read.ok) return err("NOT_FOUND", `没有这条全局条目：${input.key}`);
  let entry: GlobalEntry;
  try {
    entry = JSON.parse(read.value) as GlobalEntry;
  } catch {
    return err("CORRUPT", `条目解析失败：${input.key}`, { path });
  }
  if (reviewClosed(entry.verdict)) {
    return err("CONFLICT", `已定论（${entry.verdict?.high ?? 2} 高票锁定），不再接受评审；异议写进评语也不会改判`);
  }
  // dismiss 不需要 score（它判的是别人的票）；只有打分票才校验分数与评语。
  if ((input.action ?? "score") !== "dismiss") {
    const problems = validateScore({ by: input.by, score: input.score, note: input.note });
    if (problems.length) return err("INVALID", `拒收：${problems.join("；")}`, { problems });
  }
  if (entry.author && sameReviewer(input.by, entry.author)) {
    return err("PERMISSION", "作者不得自评（同 provider+model 也不算独立区域）");
  }
  const at = input.at ?? (deps.now?.() ?? new Date()).toISOString();

  // dismiss：判定某条**低分票不合理** ⇒ 该条随即标记为通过（终局：passed，之后不再评审）。
  if ((input.action ?? "score") === "dismiss") {
    const target = String(input.target ?? "").trim();
    if (!target) return err("INVALID", "dismiss 必须指定 target（要作废的低分票，形如 `provider/model`）");
    if (!String(input.note ?? "").trim()) {
      return err("INVALID", "NOTE_REQUIRED：判定不合理必须写理由（否则就是无声抹掉反对票）");
    }
    if (!String(input.by?.provider ?? "").trim() || !String(input.by?.model ?? "").trim()) {
      return err("INVALID", "判定者身份必须含 provider 与 model");
    }
    const targetScore = (entry.scores ?? []).find((s) => reviewerId(s.by) === target);
    if (!targetScore) return err("NOT_FOUND", `没有该评审者的票：${target}`);
    if (Number(targetScore.score) >= T_LOW) return err("INVALID", `只有低分票可以判不合理（这条是 ${targetScore.score}/5）`);
    if (reviewerId(input.by) === target) return err("PERMISSION", "不能自己判定自己的票不合理");
    const scores: Score[] = (entry.scores ?? []).map((s) =>
      reviewerId(s.by) === target
        ? { ...s, dismissed: { by: { provider: input.by.provider, model: input.by.model }, note: String(input.note).trim(), at } }
        : s,
    );
    const verdict = computeVerdict(scores, entry.author, { now: at });
    const next: GlobalEntry = { ...entry, scores, verdict, updatedAt: at };
    const body = `${JSON.stringify(next, null, 2)}\n`;
    const tmp = `${globalDir(deps.home)}/.${entry.key}.tmp`;
    const w = await deps.fs.writeText(tmp, body);
    if (!w.ok) return w;
    const mv = await deps.fs.rename(tmp, path);
    if (!mv.ok) {
      await deps.fs.unlink(tmp);
      return mv;
    }
    return ok({ entry: next, verdict });
  }
  const scores: Score[] = [
    ...(entry.scores ?? []).filter((s) => reviewerId(s.by) !== reviewerId(input.by)),
    { by: { provider: input.by.provider, model: input.by.model }, score: Number(input.score), note: String(input.note).trim(), at },
  ];
  const verdict = computeVerdict(scores, entry.author, { now: at });
  const next: GlobalEntry = {
    ...entry,
    scores,
    verdict,
    retractedAt: verdict.status === "retracted" ? (entry.retractedAt ?? at) : entry.retractedAt,
    updatedAt: at,
  };
  const body = `${JSON.stringify(next, null, 2)}\n`;
  const tmp = `${globalDir(deps.home)}/.${entry.key}.tmp`;
  const w = await deps.fs.writeText(tmp, body);
  if (!w.ok) return w;
  const mv = await deps.fs.rename(tmp, path);
  if (!mv.ok) {
    await deps.fs.unlink(tmp);
    return mv;
  }
  return ok({ entry: next, verdict });
};

export const emptyGlobalDeps = (fs: FsPort, home?: string): GlobalDeps => ({ fs, home, now: () => new Date() });
export const homeDir = defaultHome;







