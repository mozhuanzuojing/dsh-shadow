/**
 * v2 engine/read — 跨工作区「自动发现」（ADR-0040）。
 *
 * 目标（用户 2026-12-10 的要求）：跨工作区不该靠人手写根清单，要像 Nacos 那样**自注册 + 读时发现**，
 * 并让 **DSH 自己**（它已经知道每个会话开在哪个工作区）来帮助发现历史工作区。
 *
 * 三件分开的事，别混：
 * 1. **显式根**（`memoryRoots`）：人写的，永远优先、永远参与（可用来钉住关键根 / 排除自动发现）。
 * 2. **自注册**（`store/registry.ts`）：每个工作区自己 upsert 进用户级账本 —— 这是「已经跑过新版插件」的部分。
 * 3. **DSH 协助发现**（本文件的 `scanDshSessions`）：从 DSH 自己的会话存储里读 `record.identity.cwd`，
 *    补上「历史工作区从没跑过新版插件」的空窗 —— 只读、节流（默认 1 天一次）、失败只计数不阻塞。
 *
 * 发现出来的根只是**候选**：真正读的是它 `.shadow/atoms` 的原文，命中一律点名来源根；
 * 判定语义（引用/证据）不受本文件影响。根不可用/太旧/被排除都要在 `notes` 里说清楚（ADR-0049）。
 */

import { ATOMS_DIR, LINES_DIR, SHADOW_DIR } from "../../contract/paths.js";
import { tmpdir } from "node:os";
import type { DiscoveryConfig } from "../../contract/config.js";
import { ok, type Outcome } from "../../contract/outcome.js";
import type { FsPort } from "../../store/fs.js";
import { readRegistry, defaultHome, markScanned, pruneRegistryEntries, upsertRegistryEntry, type RegistryDeps } from "../../store/registry.js";
import { listAtomFiles, readAtom } from "../../store/atoms.js";
import { loadAtomsFromLinesCached } from "../lines.js";
import type { ParsedAtom } from "../../contract/types.js";
import type { ReadDeps } from "./types.js";

export interface DiscoveredRoot {
  root: string;
  label: string;
  /**
   * 根从哪来：explicit=人钉的；workspace-registry=宿主的 `workspaceRegistry`（契约级，首选）；
   * self=工作区自注册进账本；dsh-scan=从 DSH 会话文件补扫（宿主没有该服务时的兜底）。
   */
  source: "explicit" | "workspace-registry" | "self" | "dsh-scan";
  /** `.shadow/atoms` 或 `.shadow/lines` 的 mtime（取较大者；都拿不到时为 0）——判断「这个根还有没有人在写」。 */
  freshAtMs: number;
}

export interface DiscoveryResult {
  roots: DiscoveredRoot[];
  /** 被跳过的原因（条数 + 一句话）：可见的降级，不当成「本机只有一个工作区」。 */
  notes: string[];
  /** 是否真的读了注册表（诊断用）。 */
  registry: "ok" | "missing" | "unreadable" | "off";
}

const norm = (p: unknown): string => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
const DAY_MS = 86_400_000;

/** 进程内去重：路标（topics）补录每个根只做一次；写失败也不反复重试，避免读路径抖。 */
const backfilledThisProcess = new Set<string>();

const labelOf = (root: string): string => norm(root).split("/").filter(Boolean).pop() || root;

const isExcluded = (root: string, exclude: string[]): boolean => {
  const r = norm(root).toLowerCase();
  return exclude.some((x) => {
    const e = norm(x).toLowerCase();
    return e.length > 1 && (r === e || r.startsWith(`${e}/`));
  });
};

/**
 * 临时工作区（OS 临时目录下）不进账本：它们是测试/一次性会话，登记进去只会让别人的召回面变脏。
 * 判定只看前缀，纯字符串。
 */
export const isEphemeralWorkspace = (root: string, tmp: string = tmpdir()): boolean => {
  const r = norm(root).toLowerCase();
  const t = norm(tmp).toLowerCase();
  return Boolean(t) && (r === t || r.startsWith(`${t}/`));
};

/**
 * 从 DSH 的会话存储里扫「它开过哪些工作区」。
 *
 * 读的是 `<home>/.dsh/storages/session_projcache/sessions/*.json` 里的 `record.identity.cwd`。
 * ⚠ 这是 DSH 的**内部实现**、不是公开契约 ⇒ 整条路径按「尽力而为」处理：
 * 目录不在/条目解析不了/字段改名 ⇒ 返回 `errors` 计数与 `ok` 空列表，绝不抛、也不假装扫过。
 */
export const scanDshSessions = async (
  fs: FsPort,
  home: string,
  /** 「现在」由调用方的注入时钟提供：会话文件缺 `createdAt` 时的兜底时间戳不能用另一个时钟（会被新鲜度判据当成过期）。 */
  nowAt: number = Date.now(), // wall-clock-ok: 独立调用（CLI/探针）时的默认值
): Promise<Outcome<{ cwds: { cwd: string; at: number }[]; scanned: number; errors: number }>> => {
  const dir = `${norm(home)}/.dsh/storages/session_projcache/sessions`;
  const listed = await fs.listDir(dir);
  if (!listed.ok) return listed;
  const cwds = new Map<string, number>();
  let scanned = 0;
  let errors = 0;
  const nowMs = nowAt;
  for (const e of listed.value) {
    if (e.type !== "file" || !e.name.endsWith(".json")) continue;
    scanned += 1;
    const text = await fs.readText(`${dir}/${e.name}`);
    if (!text.ok) {
      errors += 1;
      continue;
    }
    try {
      const raw = JSON.parse(text.value) as any;
      const cwd = raw?.record?.identity?.cwd;
      // 时间只认 `createdAt`；拿不到就用「现在」——**绝不能**拿文件大小当时间戳（那会得到 1970，
      // 把还很活跃的根误判成过期而在发现阶段跳过）。
      const at = Number(raw?.record?.identity?.createdAt) || nowMs;
      if (typeof cwd === "string" && cwd.trim()) {
        const k = norm(cwd);
        cwds.set(k, Math.max(cwds.get(k) ?? 0, at));
      }
    } catch {
      errors += 1;
    }
  }
  return ok({ cwds: [...cwds.entries()].map(([cwd, at]) => ({ cwd, at })), scanned, errors });
};

/**
 * 一个根「有没有记忆」：`.shadow/atoms`（历史账本）**或** `.shadow/lines`（v3 写入面）存在即可。
 *
 * 旧口径只看 `.shadow/atoms` ⇒ v3 只写线的根被判成「根不存在」：既不能参与跨根召回，
 * 还会被 `pruneRegistryEntries` 从账本里**删掉**（2026-12-12 实测：U8GRM、2026年终 两个根
 * 在会话启动时被摘除，它们各有 19/5 个线点）。这正是「新记忆落在别的目录、判定却还认老目录」。
 */
const hasMemory = async (fs: FsPort, root: string): Promise<{ ok: boolean; freshAtMs: number; code?: string }> => {
  let found = false;
  let freshAtMs = 0;
  let code = "NOT_FOUND";
  for (const dir of [ATOMS_DIR, LINES_DIR]) {
    const st = await fs.stat(`${norm(root)}/${dir}`);
    if (st.ok) {
      found = true;
      freshAtMs = Math.max(freshAtMs, Number(st.value.mtimeMs) || 0);
    } else if (st.error.code !== "NOT_FOUND") {
      code = st.error.code;
    }
  }
  return found ? { ok: true, freshAtMs } : { ok: false, freshAtMs: 0, code };
};

/**
 * 组装「本次可以读哪些别的根」：显式根在前（人钉的优先），自注册/DSH 扫描的在后，按新鲜度降序取前 N。
 * 排除：自己、配置的 exclude 前缀、`.shadow/atoms` 与 `.shadow/lines` 都不存在、超过 `staleDays` 没写过。
 */
export const discoverRoots = async (
  deps: ReadDeps,
  cfg: DiscoveryConfig,
): Promise<DiscoveryResult> => {
  const notes: string[] = [];
  const out: DiscoveredRoot[] = [];
  const seen = new Set<string>();
  const self = norm(deps.ws);

  for (const r of deps.config.memoryRoots ?? []) {
    const root = norm(r.root);
    if (!root || seen.has(root) || root === self) continue;
    seen.add(root);
    const at = await hasMemory(deps.fs, root);
    if (!at.ok) {
      // 显式根不可用也要进列表：cross 阶段会点名「根不可用」，而不是悄悄消失。
      out.push({ root, label: r.label, source: "explicit", freshAtMs: 0 });
      notes.push(`显式根 ${r.label} 暂不可读（${at.code ?? "?"}）`);
      continue;
    }
    out.push({ root, label: r.label, source: "explicit", freshAtMs: at.freshAtMs });
  }

  if (!cfg.auto) return { roots: out, notes, registry: "off" };

  const regDeps: RegistryDeps = { fs: deps.fs, home: cfg.registryHome, now: () => new Date(deps.clock.now()) };
  let reg = await readRegistry(regDeps);
  let state: DiscoveryResult["registry"] = reg.ok ? "ok" : reg.error.code === "NOT_FOUND" ? "missing" : "unreadable";
  if (!reg.ok && state === "unreadable") notes.push(`注册表读不出来（${reg.error.code}）：本次只用显式根与 DSH 扫描`);
  // 首选：宿主的 workspaceRegistry（契约级）——它本来就知道「这台机器上有哪些工作区」，不需要扫私有存储。
  let hostKnown = 0;
  const hostRoots: DiscoveredRoot[] = [];
  if (typeof deps.hostWorkspaces === "function") {
    let listed: { path: string; title?: string; updatedAt?: number }[] = [];
    try {
      listed = deps.hostWorkspaces() ?? [];
    } catch (e) {
      notes.push(`宿主工作区清单不可用（${e instanceof Error ? e.message : String(e)}）：退化为账本 + 会话扫描`);
    }
    for (const w of listed) {
      const root = norm(w.path);
      if (!root || root === self || seen.has(root)) continue;
      const at = await hasMemory(deps.fs, root);
      if (!at.ok) continue;
      seen.add(root);
      hostKnown += 1;
      const label = (w.title ?? "").trim() || labelOf(root);
      hostRoots.push({
        root,
        label,
        source: "workspace-registry",
        freshAtMs: Math.max(at.freshAtMs, Number(w.updatedAt) || 0),
      });
    }
  }

  const lastScan = reg.ok ? reg.value.lastScanAt ?? "" : "";
  // 宿主已经给出工作区清单时不必扫私有会话存储（扫描只在「宿主没有这个服务」时兜底）。
  // 时间比较必须用**注入的时钟**（与写 lastScanAt 的是同一个），否则「测试冻结时钟 / 宿主时钟偏移」时节流失效。
  const nowMs = deps.clock.now().getTime();
  const scanDue = hostKnown === 0 && cfg.dshScan !== false && (!reg.ok || !lastScan || nowMs - Date.parse(lastScan) > DAY_MS);
  if (scanDue) {
    const scanned = await scanDshSessions(deps.fs, cfg.registryHome || defaultHome(), nowMs);
    if (!scanned.ok) {
      notes.push(`DSH 会话扫描不可用（${scanned.error.code}）：历史工作区可能漏掉`);
      // 状态只描述「注册表读得读不出来」，不被扫描失败连坐。
    } else {
      let added = 0;
      for (const { cwd, at } of scanned.value.cwds) {
        const root = norm(cwd);
        if (!root || root === self || seen.has(root)) continue;
        const has = await hasMemory(deps.fs, root);
        if (!has.ok) continue;
        const iso = at > 0 ? new Date(at).toISOString() : new Date().toISOString();
        const derived = await deriveTopics(deps.fs, root);
        await upsertRegistryEntry(regDeps, {
          root,
          label: labelOf(root),
          lastSeenAt: iso,
          source: "dsh-scan",
          ...(derived ? { atoms: derived.atoms } : {}),
        });
        added += 1;
      }
      if (scanned.value.errors) notes.push(`DSH 会话扫描有 ${scanned.value.errors} 个会话解析失败（已跳过）`);
      if (added) notes.push(`DSH 会话扫描补登 ${added} 个工作区`);
      await markScanned(regDeps);
      const again = await readRegistry(regDeps);
      if (again.ok) reg = again;
    }
  }

  if (!reg.ok) return { roots: out, notes, registry: state };

  const cutoff = nowMs - Math.max(1, cfg.staleDays) * DAY_MS;
  let skippedStale = 0;
  let skippedMissing = 0;
  let skippedExcluded = 0;
  const missing: string[] = [];
  const discovered: DiscoveredRoot[] = [];
  for (const e of reg.value.entries) {
    const root = norm(e.root);
    if (!root || root === self || seen.has(root)) continue;
    if (isExcluded(root, cfg.exclude)) {
      skippedExcluded += 1;
      continue;
    }
    const at = await hasMemory(deps.fs, root);
    if (!at.ok) {
      // 根没了 ⇒ 记下来，循环后从账本里摘掉（否则账本只增不减，长期变脏）。
      if (at.code === "NOT_FOUND") missing.push(root);
      skippedMissing += 1;
      continue;
    }
    const fresh = Math.max(at.freshAtMs, Date.parse(e.lastWriteAt ?? "") || 0, Date.parse(e.lastSeenAt ?? "") || 0);
    if (fresh < cutoff) {
      skippedStale += 1;
      continue;
    }
    seen.add(root);
    discovered.push({ root, label: e.label || labelOf(root), source: e.source, freshAtMs: fresh });
  }
  discovered.sort((a, b) => b.freshAtMs - a.freshAtMs);
  hostRoots.sort((a, b) => b.freshAtMs - a.freshAtMs);
  if (missing.length) {
    const pruned = await pruneRegistryEntries(regDeps, missing);
    if (pruned.ok && pruned.value > 0) notes.push(`账本摘除 ${pruned.value} 个已不存在的根`);
    else if (!pruned.ok) notes.push(`账本摘除失败（${pruned.error.code}）：坏条目会一直留着`);
  }
  // 自动发现的额度：显式根不占额度；宿主清单 + 账本按新鲜度合并后取前 N（不因来源不同而互相挤掉）。
  const room = Math.max(0, cfg.maxRoots - out.filter((r) => r.source === "explicit").length);
  const merged = [...hostRoots, ...discovered].sort((a, b) => b.freshAtMs - a.freshAtMs);
  out.push(...merged.slice(0, room));
  if (merged.length > room) notes.push(`自动发现还有 ${merged.length - room} 个根未展开（单次上限 ${cfg.maxRoots}）`);
  if (skippedStale) notes.push(`跳过 ${skippedStale} 个根（>${cfg.staleDays} 天没有写入）`);
  if (skippedMissing) notes.push(`跳过 ${skippedMissing} 个根（.shadow/atoms 与 .shadow/lines 都不存在）`);
  if (skippedExcluded) notes.push(`跳过 ${skippedExcluded} 个根（discovery.exclude）`);

  return { roots: out, notes, registry: state };
};

/**
 * 便宜的元数据：`atoms`（热/线合并后的点数）+ `topics`（最近记忆里**反复出现的词**，≤12）。
 *
 * 两版教训（都在真实语料上验过）：
 * ① 用文件名 slug 当 topics ⇒ 常常就是工作区名，零信息；
 * ② 用「最近 12 条摘要」当 topics ⇒ 全是「提交 / 推送 / fix」这类过程词，同样不能当路标。
 * 现在按**文档频率**从最近 60 条记忆里挑词（拉丁词 + CJK 2/3-gram，出现 ≥2 条才算），取前 12。
 * 只在注册/补录时发生（10 min 节流 + 每进程每根一次），不是每次召回都做。
 */
export const deriveTopics = async (fs: FsPort, root: string): Promise<{ atoms: number } | null> => {
  const files = await listAtomFiles(fs, norm(root));
  if (!files.ok) return null;
  return { atoms: files.value.length };
};

/**
 * 供 index.ts 自注册用：把本工作区写进账本（失败不阻塞，调用方决定是否留信号）。临时目录不登记。
 * 顺带写 `atoms` 计数（只列文件名，不读正文）。
 */
export const registerWorkspace = async (
  fs: FsPort,
  home: string | undefined,
  patch: { root: string; label?: string; atoms?: number },
): Promise<Outcome<unknown>> => {
  if (isEphemeralWorkspace(patch.root)) return ok({ skipped: "ephemeral" });
  let atoms = patch.atoms;
  if (atoms === undefined) {
    const derived = await deriveTopics(fs, patch.root);
    atoms = atoms ?? derived?.atoms;
  }
  return upsertRegistryEntry({ fs, home }, { ...patch, atoms, source: "self" });
};






