/**
 * v2 store — fs port：真实文件系统与忠实内存实现共用同一接口。
 *
 * 关键语义：NOT_FOUND 与 IO/PERMISSION 必须可区分；空目录是 ok([])，读失败是 err。
 */

import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { err, ok, type Outcome } from "../contract/outcome.js";

export interface FsEntry {
  name: string;
  type: "file" | "dir" | "other";
  size?: number;
  version?: string;
}

export interface FsStat {
  size: number;
  mtimeMs: number;
  version?: string;
}

export interface FsPort {
  /** false = 宿主没有原子 rename（如 DSH fs 只暴露 writeText）；writeAtom 直接写目标并依赖 exists 守卫。 */
  atomicRename?: boolean;
  /** false = 宿主没有 unlink；archive/GC 必须保留热文件，不得假装删除。 */
  canUnlink?: boolean;
  resolve(p: string): Promise<{ displayPath: string }>;
  readText(p: string): Promise<Outcome<string>>;
  writeText(p: string, text: string): Promise<Outcome<FsStat>>;
  appendText(p: string, text: string): Promise<Outcome<void>>;
  listDir(p: string): Promise<Outcome<FsEntry[]>>;
  stat(p: string): Promise<Outcome<FsStat>>;
  exists(p: string): Promise<boolean>;
  rename(from: string, to: string): Promise<Outcome<void>>;
  unlink(p: string): Promise<Outcome<void>>;
  mkdirp(p: string): Promise<Outcome<void>>;
}

const codeOf = (e: unknown): string => {
  if (e && typeof e === "object" && "code" in e && typeof (e as { code?: unknown }).code === "string") {
    return (e as { code: string }).code;
  }
  return "IO";
};

const notFound = (p: string): Outcome<never> => err("NOT_FOUND", `目标不存在：${p}`, { path: p });

const mapError = (e: unknown, p: string): Outcome<never> => {
  const code = codeOf(e);
  if (code === "ENOENT") return notFound(p);
  if (code === "EACCES" || code === "EPERM") return err("PERMISSION", `无权访问：${p}`, { path: p, code });
  return err("IO", `读/写失败：${p}（${code}）`, { path: p, code }, true);
};

export const realFs: FsPort = {
  atomicRename: true,
  canUnlink: true,
  async resolve(p) {
    return { displayPath: path.resolve(String(p)) };
  },
  async readText(p) {
    try {
      return ok(await fsp.readFile(p, "utf8"));
    } catch (e) {
      return mapError(e, p);
    }
  },
  async writeText(p, text) {
    try {
      await fsp.mkdir(path.dirname(p), { recursive: true });
      await fsp.writeFile(p, text, "utf8");
      const st = await fsp.stat(p);
      return ok({ size: st.size, mtimeMs: st.mtimeMs, version: `${st.size}:${Math.floor(st.mtimeMs)}` });
    } catch (e) {
      return mapError(e, p);
    }
  },
  async appendText(p, text) {
    try {
      await fsp.mkdir(path.dirname(p), { recursive: true });
      await fsp.appendFile(p, text, "utf8");
      return ok(undefined);
    } catch (e) {
      return mapError(e, p);
    }
  },
  async listDir(p) {
    try {
      const entries = await fsp.readdir(p, { withFileTypes: true });
      return ok(
        entries.map((e) => ({
          name: e.name,
          type: e.isDirectory() ? "dir" : e.isFile() ? "file" : "other",
        })),
      );
    } catch (e) {
      if (codeOf(e) === "ENOTDIR") return notFound(p);
      return mapError(e, p);
    }
  },
  async stat(p) {
    try {
      const st = await fsp.stat(p);
      return ok({ size: st.size, mtimeMs: st.mtimeMs, version: `${st.size}:${Math.floor(st.mtimeMs)}` });
    } catch (e) {
      return mapError(e, p);
    }
  },
  async exists(p) {
    try {
      await fsp.access(p);
      return true;
    } catch {
      return false;
    }
  },
  async rename(from, to) {
    try {
      await fsp.mkdir(path.dirname(to), { recursive: true });
      await fsp.rename(from, to);
      return ok(undefined);
    } catch (e) {
      return mapError(e, `${from} → ${to}`);
    }
  },
  async unlink(p) {
    try {
      await fsp.unlink(p);
      return ok(undefined);
    } catch (e) {
      return mapError(e, p);
    }
  },
  async mkdirp(p) {
    try {
      await fsp.mkdir(p, { recursive: true });
      return ok(undefined);
    } catch (e) {
      return mapError(e, p);
    }
  },
};

/** 测试用内存 fs：目录隐式存在；写版本单调递增；与 realFs 语义一致。 */
/**
 * 工作区是否在「非本地 / 无法给 SQLite 加锁」的文件系统上（UNC、WSL 9P、SMB）。
 *
 * 判定口径（保守，宁可跳过索引也不冒同步阻塞的险）：
 * - 归一化后以 `//` 开头 → UNC / 网络共享（`\\wsl.localhost\…`、`\\server\share\…`）。
 * - Windows 宿主上出现 POSIX 绝对路径（`/home/g/…`）→ 没有本地盘根，属异世界路径。
 *
 * 放在 store 而不是 surface：它描述的是**文件系统性质**（读/索引/跨根召回都要用），
 * 而 engine 不得 import surface（`tools/audit-layers.ts` 的层门）。
 */
export const isRemoteWorkspace = (ws: string, platform: string = process.platform): boolean => {
  const s = String(ws ?? "").replace(/\\/g, "/");
  if (s.startsWith("//")) return true;
  if (platform === "win32" && s.startsWith("/") && !/^\/[A-Za-z]:/.test(s)) return true;
  return false;
};
export class MemoryFs implements FsPort {
  readonly atomicRename = true;
  readonly canUnlink: boolean;
  private files = new Map<string, string>();
  private clock = 0;

  constructor(seed: Record<string, string> = {}, opts: { canUnlink?: boolean } = {}) {
    this.canUnlink = opts.canUnlink !== false;
    for (const [k, v] of Object.entries(seed)) this.files.set(this.norm(k), v);
  }

  private norm(p: string): string {
    return String(p).replace(/\\/g, "/").replace(/\/+/g, "/");
  }

  async resolve(p: string): Promise<{ displayPath: string }> {
    return { displayPath: this.norm(p) };
  }

  async readText(p: string): Promise<Outcome<string>> {
    const v = this.files.get(this.norm(p));
    return v === undefined ? notFound(p) : ok(v);
  }

  async writeText(p: string, text: string): Promise<Outcome<FsStat>> {
    const key = this.norm(p);
    this.files.set(key, text);
    this.clock += 1;
    return ok({ size: Buffer.byteLength(text, "utf8"), mtimeMs: this.clock, version: `v${this.clock}` });
  }

  async appendText(p: string, text: string): Promise<Outcome<void>> {
    const key = this.norm(p);
    this.files.set(key, (this.files.get(key) ?? "") + text);
    this.clock += 1;
    return ok(undefined);
  }

  async listDir(p: string): Promise<Outcome<FsEntry[]>> {
    const base = this.norm(p).replace(/\/+$/, "");
    const prefix = base + "/";
    const names = new Map<string, FsEntry["type"]>();
    for (const k of this.files.keys()) {
      if (!k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      const first = rest.split("/")[0]!;
      if (!first) continue;
      names.set(first, rest.includes("/") ? "dir" : "file");
    }
    return ok([...names.entries()].map(([name, type]) => ({ name, type })));
  }

  async stat(p: string): Promise<Outcome<FsStat>> {
    const key = this.norm(p);
    const v = this.files.get(key);
    if (v === undefined) {
      const prefix = key.replace(/\/+$/, "") + "/";
      return [...this.files.keys()].some((k) => k.startsWith(prefix))
        ? ok({ size: 0, mtimeMs: this.clock, version: `d${this.clock}` })
        : notFound(p);
    }
    return ok({ size: Buffer.byteLength(v, "utf8"), mtimeMs: this.clock, version: `f${this.clock}` });
  }

  async exists(p: string): Promise<boolean> {
    const key = this.norm(p);
    if (this.files.has(key)) return true;
    const prefix = key.replace(/\/+$/, "") + "/";
    return [...this.files.keys()].some((k) => k.startsWith(prefix));
  }

  async rename(from: string, to: string): Promise<Outcome<void>> {
    const a = this.norm(from);
    const b = this.norm(to);
    const v = this.files.get(a);
    if (v === undefined) return notFound(from);
    this.files.delete(a);
    this.files.set(b, v);
    this.clock += 1;
    return ok(undefined);
  }

  async unlink(p: string): Promise<Outcome<void>> {
    const key = this.norm(p);
    if (!this.files.delete(key)) return notFound(p);
    this.clock += 1;
    return ok(undefined);
  }

  async mkdirp(_p: string): Promise<Outcome<void>> {
    return ok(undefined);
  }
}

/**
 * 「写一份文件」的唯一入口（ADR-0046）：把 `atomicRename` 这条能力位的判断**收一处**。
 *
 * - `atomicRename !== false`：写同目录临时文件 → rename → 失败时**删掉临时文件**；
 * - `atomicRename === false`（DSH 0.3.x 宿主 fs）：**直接写目标**，再用回读逐字校验兜住半写。
 *
 * 为什么收一处：2026-12-12 的写线事故里，`FsPort.atomicRename` 早就定义了，但调用方**没有读它**，
 * 于是「tmp + rename」在无 rename 的宿主上必然失败并留下残骸（一天 46,210 个）。凡是写文件的地方都走这里，
 * `tools/audit-fs-contract.ts` 会把绕开它的 `.rename(` 标红。
 */
/** 进程内统计：临时文件回收失败次数（宿主 unlink/deleteFile 不可用或报错）。供自检上报。 */
let orphanTmpWrites = 0;
export const orphanTmpWritesCount = (): number => orphanTmpWrites;
export const resetOrphanTmpWrites = (): void => {
  orphanTmpWrites = 0;
};
/** 调用方自己回收失败时记一笔（capture 的写线路径）。 */
export const noteOrphanTmp = (): void => {
  orphanTmpWrites += 1;
};

export const writeTextAtomic = async (fs: FsPort, dest: string, text: string): Promise<Outcome<void>> => {
  if (fs.atomicRename === false) {
    const w = await fs.writeText(dest, text);
    if (!w.ok) return w;
    const back = await fs.readText(dest);
    if (!back.ok || back.value !== text) return err("IO", `写后回读不一致：${dest}`, { path: dest }, true);
    return ok(undefined);
  }
  const tmp = `${dest}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`; // wall-clock-ok: 临时文件名唯一性
  const w = await fs.writeText(tmp, text);
  if (!w.ok) return w;
  const mv = await fs.rename(tmp, dest);
  if (!mv.ok) {
    // rename 失败不等于「不能写」：回收临时文件后**回退直写 + 回读校验**，
    // 宁可少一次原子性，也不要丢内容（2026-12-12 实测宿主 moveFile 偶发失败但仍可写）。
    await fs.unlink(tmp);
    if (await fs.exists(tmp)) noteOrphanTmp();
    const w = await fs.writeText(dest, text);
    if (!w.ok) return mv;
    const back = await fs.readText(dest);
    if (!back.ok || back.value !== text) return mv;
    return ok(undefined);
  }
  return ok(undefined);
};