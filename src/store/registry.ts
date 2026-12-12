// fs-unlink-ok: 删临时文件/已死根/迁移后的旧账本；删不掉下次写或扫描会再处理
/**
 * v2 store — 工作区注册表（ADR-0040）：用户级的一本「哪些工作区有记忆」的账。
 *
 * 为什么需要它：`.shadow` 由会话 cwd 决定，插件每个工作区各跑一份。若没有一本用户级的账，
 * 「跨工作区召回」就只能靠人在配置里手写根清单——换个工作区就漏一个，等于没做自动发现。
 *
 * **布局（v2，2026-12-10 复查后改）**：**一个根一个文件**，不是一本大 JSON。
 * ```
 * ~/.dsh-shadow/roots/<sha1(root)[:16]>.json   # 每个工作区只写自己的文件
 * ~/.dsh-shadow/_meta.json                     # 只有 lastScanAt（扫描节流）
 * ```
 * 为什么：旧的「单文件 + 读→改→写」在多宿主/多进程同时注册时会互相覆盖（一个进程读到旧内容再写回，
 * 另一个刚写的条目就没了）。**一文件一写者**从结构上消除这个竞争——不需要文件锁，也不靠重试。
 * 代价：读要 listDir 一遍（本机 8 个条目，毫秒级），写只碰自己那一个文件。
 *
 * 边界：这本账只服务**召回面**，不改任何证据/判定语义；条目只是「候选根」，取证读的是 `.shadow/atoms` 原文。
 */

import { createHash } from "node:crypto";
import { homedir } from "node:os";
import type { Outcome } from "../contract/outcome.js";
import { err, ok } from "../contract/outcome.js";
import type { FsPort } from "./fs.js";

export const REGISTRY_VERSION = 2;
export const MAX_ENTRIES = 200;
const DIR = ".dsh-shadow";
const ROOTS = "roots";
const META = "_meta.json";
const LEGACY = "registry.json";

export interface RegistryEntry {
  root: string;
  label: string;
  /** 最近一次「这个工作区还活着」的时刻（ISO）。 */
  lastSeenAt: string;
  /** 最近一次写入记忆的时刻（ISO，可选）。 */
  lastWriteAt?: string;
  /** 已知 atom 数（只作展示/排序线索，不是判定）。 */
  atoms?: number;

  /** 怎么进来的：self=工作区自己注册；workspace-registry=宿主清单；dsh-scan=从宿主会话记录里发现的。 */
  source: "self" | "workspace-registry" | "dsh-scan";
}

export interface RegistryFile {
  version: number;
  updatedAt: string;
  /** 上次从宿主会话记录里扫工作区的时刻（用于节流，不参与判定）。 */
  lastScanAt?: string;
  entries: RegistryEntry[];
  /** 读的时候遇到的坏文件（不静默；调用方决定是否披露）。 */
  errors?: string[];
}

export interface RegistryDeps {
  fs: FsPort;
  /** 用户主目录；测试注入。默认 USERPROFILE/HOME/homedir()。 */
  home?: string;
  now?: () => Date;
}

const norm = (p: unknown): string => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");

export const defaultHome = (): string =>
  norm(process.env.USERPROFILE || process.env.HOME || homedir() || ".") || ".";

export const registryDir = (home?: string): string => `${norm(home || defaultHome())}/${DIR}`;
export const registryRootsDir = (home?: string): string => `${registryDir(home)}/${ROOTS}`;
export const registryMetaPath = (home?: string): string => `${registryDir(home)}/${META}`;
/** 旧布局（单文件）；只用于迁移与「坏件留证」的路径拼接。 */
export const registryPath = (home?: string): string => `${registryDir(home)}/${LEGACY}`;

export const emptyRegistry = (): RegistryFile => ({ version: REGISTRY_VERSION, updatedAt: new Date(0).toISOString(), entries: [] });

export const rootFileKey = (root: string): string => createHash("sha1").update(norm(root)).digest("hex").slice(0, 16);

const entryPath = (home: string | undefined, root: string): string => `${registryRootsDir(home)}/${rootFileKey(root)}.json`;

const parseEntry = (raw: unknown): RegistryEntry | null => {
  const e = raw as RegistryEntry;
  const root = norm(e?.root);
  if (!root) return null;
  return {
    root,
    label: String(e.label ?? "").trim() || root.split("/").pop() || root,
    lastSeenAt: String(e.lastSeenAt ?? ""),
    lastWriteAt: e.lastWriteAt ? String(e.lastWriteAt) : undefined,
    atoms: Number.isFinite(e.atoms) ? Number(e.atoms) : undefined,

    source: e.source === "dsh-scan" ? "dsh-scan" : e.source === "workspace-registry" ? "workspace-registry" : "self",
  };
};

/**
 * 读账本。缺件 = 空账本；**单条坏文件只丢弃那一条并计入 `errors`**（不整本作废、不静默）。
 */
export const readRegistry = async (deps: RegistryDeps): Promise<Outcome<RegistryFile>> => {
  const dir = registryRootsDir(deps.home);
  const listed = await deps.fs.listDir(dir);
  const errors: string[] = [];
  const entries: RegistryEntry[] = [];
  if (listed.ok) {
    for (const f of listed.value) {
      if (f.type !== "file" || !f.name.endsWith(".json")) continue;
      const text = await deps.fs.readText(`${dir}/${f.name}`);
      if (!text.ok) {
        errors.push(`${f.name}: ${text.error.code}`);
        continue;
      }
      try {
        const one = parseEntry(JSON.parse(text.value));
        if (one) entries.push(one);
        else errors.push(`${f.name}: 缺 root`);
      } catch {
        errors.push(`${f.name}: 解析失败`);
      }
    }
  } else if (listed.error.code !== "NOT_FOUND") {
    return listed;
  }

  let lastScanAt: string | undefined;
  const meta = await deps.fs.readText(registryMetaPath(deps.home));
  if (meta.ok) {
    try {
      const raw = JSON.parse(meta.value) as { lastScanAt?: unknown };
      if (typeof raw.lastScanAt === "string" && raw.lastScanAt) lastScanAt = raw.lastScanAt;
    } catch {
      errors.push(`${META}: 解析失败`);
    }
  }

  // 迁移：老布局是单文件 `registry.json`。读到了就并进来（同一 root 以新目录为准），并把旧文件改名留证。
  const legacy = await deps.fs.readText(registryPath(deps.home));
  if (legacy.ok) {
    try {
      const raw = JSON.parse(legacy.value) as { entries?: unknown[]; lastScanAt?: unknown };
      const old = Array.isArray(raw.entries) ? raw.entries : [];
      const seen = new Set(entries.map((e) => norm(e.root)));
      let migrated = 0;
      for (const item of old) {
        const one = parseEntry(item);
        if (!one || seen.has(norm(one.root))) continue;
        seen.add(norm(one.root));
        entries.push(one);
        migrated += 1;
      }
      if (!lastScanAt && typeof raw.lastScanAt === "string") lastScanAt = raw.lastScanAt;
      if (migrated) errors.push(`已从旧布局 ${LEGACY} 迁入 ${migrated} 条（下次写入会落到 roots/）`);
    } catch {
      errors.push(`${LEGACY}: 旧布局解析失败`);
    }
  }

  entries.sort((a, b) => String(b.lastSeenAt).localeCompare(String(a.lastSeenAt)));
  return ok({
    version: REGISTRY_VERSION,
    updatedAt: entries[0]?.lastSeenAt ?? "",
    lastScanAt,
    entries,
    errors: errors.length ? errors : undefined,
  });
};

const writeEntryFile = async (deps: RegistryDeps, entry: RegistryEntry): Promise<Outcome<void>> => {
  const dir = registryRootsDir(deps.home);
  const mk = await deps.fs.mkdirp(dir);
  if (!mk.ok) return mk;
  const body = `${JSON.stringify({ version: REGISTRY_VERSION, ...entry }, null, 2)}\n`;
  const dest = entryPath(deps.home, entry.root);
  if (deps.fs.atomicRename === false) {
    const w = await deps.fs.writeText(dest, body);
    return w.ok ? ok(undefined) : w;
  }
  const tmp = `${dir}/.${rootFileKey(entry.root)}.tmp`;
  const w = await deps.fs.writeText(tmp, body);
  if (!w.ok) return w;
  const mv = await deps.fs.rename(tmp, dest);
  if (!mv.ok) {
    await deps.fs.unlink(tmp);
    return mv;
  }
  return ok(undefined);
};

/**
 * 自注册 / 部分更新：**只写自己那个文件**（一文件一写者 ⇒ 不需要跨进程锁），
 * 条目仍在合并旧字段（label/lastWriteAt/atoms 不被空值抹掉）。
 * 超过 MAX_ENTRIES 时按 lastSeenAt 淘汰最旧（删除对应文件）。
 */
export const upsertRegistryEntry = async (
  deps: RegistryDeps,
  patch: { root: string; label?: string; lastSeenAt?: string; lastWriteAt?: string; atoms?: number;  source?: "self" | "workspace-registry" | "dsh-scan" },
): Promise<Outcome<RegistryEntry>> => {
  const root = norm(patch.root);
  if (!root) return err("INVALID", "注册表的 root 为空");
  const now = (deps.now?.() ?? new Date()).toISOString();
  const prevRead = await deps.fs.readText(entryPath(deps.home, root));
  let prev: RegistryEntry | undefined;
  if (prevRead.ok) {
    try {
      prev = parseEntry(JSON.parse(prevRead.value)) ?? undefined;
    } catch {
      prev = undefined; // 自己这条坏了：下面整条重写（并把它当重建）
    }
  }
  const next: RegistryEntry = {
    root,
    label: patch.label?.trim() || prev?.label || root.split("/").pop() || root,
    lastSeenAt: patch.lastSeenAt ?? now,
    lastWriteAt: patch.lastWriteAt ?? prev?.lastWriteAt,
    atoms: patch.atoms ?? prev?.atoms,
    source: patch.source ?? prev?.source ?? "self",
  };
  const wrote = await writeEntryFile(deps, next);
  if (!wrote.ok) return wrote;

  // 旧布局一次性收口：`roots/` 已经有内容后，把 `registry.json` 改名留证，避免每次读都重复「迁入」提示。
  const legacy = await deps.fs.readText(registryPath(deps.home));
  if (legacy.ok) {
    await deps.fs.rename(registryPath(deps.home), `${registryPath(deps.home)}.migrated-${Date.now()}`);
  }

  // 有界：只在「明显超限」时才扫一遍（每次注册都数一遍没必要，但超限了必须收）。
  const listed = await deps.fs.listDir(registryRootsDir(deps.home));
  if (listed.ok && listed.value.filter((f) => f.type === "file" && f.name.endsWith(".json")).length > MAX_ENTRIES) {
    const all = await readRegistry(deps);
    if (all.ok) {
      for (const stale of all.value.entries.slice(MAX_ENTRIES)) {
        await deps.fs.unlink(entryPath(deps.home, stale.root));
      }
    }
  }
  return ok(next);
};

/**
 * 摘除已经不存在/不该再参与的根（Nacos 会踢掉不健康实例，这里同理）。
 * best-effort：返回成功摘除数；失败交给调用方决定是否披露。
 */
export const pruneRegistryEntries = async (deps: RegistryDeps, roots: string[]): Promise<Outcome<number>> => {
  let removed = 0;
  let lastError: string | undefined;
  for (const root of roots) {
    const p = entryPath(deps.home, root);
    const del = await deps.fs.unlink(p);
    if (del.ok) removed += 1;
    else if (del.error.code !== "NOT_FOUND") lastError = del.error.code;
  }
  if (lastError && !removed) return err("IO", `账本条目删不掉（${lastError}）`);
  return ok(removed);
};

/** 只更新扫描时刻（节流用）；不成功就算了，不能让它阻塞召回。 */
export const markScanned = async (deps: RegistryDeps): Promise<void> => {
  const mk = await deps.fs.mkdirp(registryDir(deps.home));
  if (!mk.ok) return;
  const now = (deps.now?.() ?? new Date()).toISOString();
  await deps.fs.writeText(registryMetaPath(deps.home), `${JSON.stringify({ version: REGISTRY_VERSION, lastScanAt: now }, null, 2)}\n`);
};



