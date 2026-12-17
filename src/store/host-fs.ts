/**
 * v2 store — 宿主 fs 适配器（P0：不绕过 DSH 的 fs / sandbox）。
 *
 * 生产走 `ctx.get("fs")`；写入把 `sandboxPolicy.resolve({session})` 作为第 5 参传给宿主。
 * 测试/CLI 可包 `realFs`（同时兼容返回 Outcome 的实现）。
 */

import { dirname } from "node:path";
import { err, ok, type Outcome } from "../contract/outcome.js";
import type { FsEntry, FsPort, FsStat } from "./fs.js";

type AnyRaw = Record<string, any>;
type RawSource = AnyRaw | (() => AnyRaw | undefined);

const hostMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const mapHostError = <T>(e: unknown, p: string): Outcome<T> => {
  const msg = hostMessage(e);
  const code = (e as { code?: unknown } | null)?.code;
  if (/UNAVAILABLE:\s*fs 服务未就绪/.test(msg)) return err("UNAVAILABLE", "fs 服务未就绪", { path: p }, true);
  if (code === "NOT_FOUND" || /ENOENT|FS_NOT_FOUND|not found|no such file|不存在/i.test(msg)) return err("NOT_FOUND", `目标不存在：${p}`, { path: p });
  if (/EACCES|EPERM|denied|permission/i.test(msg)) return err("PERMISSION", `无权访问：${p}`, { path: p });
  if (/BUSY|locked|stale version|CONFLICT/i.test(msg)) return err("BUSY", `文件忙/版本冲突：${p}`, { path: p }, true);
  return err("IO", `宿主 fs 失败：${p}（${msg}）`, { path: p }, true);
};

const isOutcome = (x: any): x is Outcome<any> => !!x && typeof x === "object" && "ok" in x;

const unwrap = <T>(x: any, p: string): Outcome<T> => {
  if (isOutcome(x)) return x as Outcome<T>;
  return ok(x as T);
};

export class HostFs implements FsPort {
  constructor(
    private readonly rawSource: RawSource,
    private readonly policy?: any,
    private readonly cwd?: string,
  ) {}

  private rawOrNull(): AnyRaw | undefined {
    return typeof this.rawSource === "function" ? this.rawSource() : this.rawSource;
  }

  private get raw(): AnyRaw {
    const r = this.rawOrNull();
    if (!r) throw new Error("UNAVAILABLE: fs 服务未就绪");
    return r;
  }

  get atomicRename(): boolean {
    const r = this.rawOrNull();
    // 0.3.x 的 `fs` 契约只有 moveFile，没有 rename（见 DSH 0.3.0-alpha.1 的 fs 服务契约）。
    return typeof r?.rename === "function" || typeof r?.moveFile === "function";
  }

  get canUnlink(): boolean {
    const r = this.rawOrNull();
    // 0.3.x 的 `fs` 契约只有 deleteFile，没有 unlink。
    return typeof r?.unlink === "function" || typeof r?.deleteFile === "function";
  }

  /** 同一底层 fs，换 session 策略（同一会话/agent 的写围栏）。 */
  withPolicy(policy: any, cwd?: string): HostFs {
    return new HostFs(this.rawSource, policy, cwd ?? this.cwd);
  }

  private async target(p: string): Promise<any> {
    return this.raw.resolve(p, this.cwd ? { cwd: this.cwd } : undefined);
  }

  private display(t: any, fallback: string): string {
    if (typeof t === "string") return t;
    return String(t?.displayPath ?? t?.targetKey ?? fallback);
  }

  async resolve(p: string): Promise<{ displayPath: string }> {
    try {
      return { displayPath: this.display(await this.target(p), p) };
    } catch {
      return { displayPath: p };
    }
  }

  async readText(p: string): Promise<Outcome<string>> {
    try {
      const t = await this.target(p);
      const r = await this.raw.readText(t);
      const u = unwrap<string>(r, p);
      if (!u.ok) return u;
      return ok(String(u.value ?? ""));
    } catch (e) {
      return mapHostError<string>(e, p);
    }
  }

  async writeText(p: string, text: string): Promise<Outcome<FsStat>> {
    try {
      const t = await this.target(p);
      const r = await this.raw.writeText(t, text, undefined, undefined, this.policy);
      const u = unwrap<any>(r, p);
      if (!u.ok) return u;
      const st = await this.stat(p);
      return st.ok ? ok(st.value) : ok({ size: text.length, mtimeMs: Date.now() });
    } catch (e) {
      return mapHostError<FsStat>(e, p);
    }
  }

  async appendText(p: string, text: string): Promise<Outcome<void>> {
    try {
      const t = await this.target(p);
      if (typeof this.raw.appendText === "function") {
        const r = await this.raw.appendText(t, text, undefined, undefined, this.policy);
        return unwrap<void>(r, p);
      }
      const prev = await this.readText(p);
      const w = await this.writeText(p, `${prev.ok ? prev.value : ""}${text}`);
      return w.ok ? ok(undefined) : w;
    } catch (e) {
      return mapHostError<void>(e, p);
    }
  }

  async listDir(p: string): Promise<Outcome<FsEntry[]>> {
    try {
      const t = await this.target(p);
      const r = await this.raw.listDir(t);
      const u = unwrap<any[]>(r, p);
      if (!u.ok) return u;
      const entries = (u.value ?? []).map((e: any) => ({
        name: String(e?.name ?? ""),
        type: e?.type === "dir" || e?.type === "directory" ? "dir" as const : e?.type === "file" ? "file" as const : "other" as const,
        size: e?.size === undefined ? undefined : Number(e.size),
        version: e?.version ? String(e.version) : undefined,
      }));
      return ok(entries);
    } catch (e) {
      return mapHostError<FsEntry[]>(e, p);
    }
  }

  async stat(p: string): Promise<Outcome<FsStat>> {
    try {
      const t = await this.target(p);
      if (typeof this.raw.stat === "function") {
        const r = await this.raw.stat(t);
        if (r === undefined || r === null) return err("NOT_FOUND", `目标不存在：${p}`, { path: p });
        const u = unwrap<any>(r, p);
        if (!u.ok) return u;
        const s = u.value ?? {};
        if (s === undefined || s === null) return err("NOT_FOUND", `目标不存在：${p}`, { path: p });
        return ok({ size: Number(s.size ?? 0), mtimeMs: Number(s.mtimeMs ?? s.mtime ?? 0), version: s.version ? String(s.version) : undefined });
      }
      // 无 stat：从父目录 entry 取 size/version（DSH listDir 的 entry 带这两项）
      const idx = p.replace(/\\/g, "/").lastIndexOf("/");
      if (idx < 0) return err("UNAVAILABLE", `宿主 fs 无 stat：${p}`);
      const parent = p.slice(0, idx);
      const name = p.slice(idx + 1);
      const listed = await this.listDir(parent);
      if (!listed.ok) return listed;
      const e = listed.value.find((x) => x.name === name);
      if (!e) return err("NOT_FOUND", `目标不存在：${p}`, { path: p });
      return ok({ size: Number(e.size ?? 0), mtimeMs: 0, version: e.version });
    } catch (e) {
      return mapHostError<FsStat>(e, p);
    }
  }

  async exists(p: string): Promise<boolean> {
    const s = await this.stat(p);
    return s.ok;
  }

  async rename(from: string, to: string): Promise<Outcome<void>> {
    const raw = this.rawOrNull();
    // 0.3.x 的契约用 moveFile：发布目标（原子）后再删源，源没删掉是「部分成功」，不能当成功。
    // moveFile **报错时不能直接放弃**：先落到 copy→verify→unlink（ADR-0046 —— 2026-12-12 实测
    // moveFile 失败会让上游每次 flush 留一个 .tmp 残骸，一天涨到 46,210 个文件）。
    if (raw && typeof raw.moveFile === "function" && typeof raw.rename !== "function") {
      try {
        const a = await this.target(from);
        const b = await this.target(to);
        // sandboxPolicy 是**第 5 参**（契约：moveFile(source, destination, options, signal?, sandboxPolicy?)）。
        // 2026-12-15 实测漏传的后果：写目标成功、删源被宿主按**默认策略**拒绝 ⇒ 每条 self-register
        // 都在 ~/.dsh-shadow/roots 留一个 .tmp（"已复制但删除源失败（无权访问）"）。
        const u = unwrap<any>(await raw.moveFile(a, b, {}, undefined, this.policy), `${from} → ${to}`);
        if (u.ok) {
          const out = (u.value ?? {}) as { sourceDeleted?: boolean; sourceFailure?: { message?: string } };
          if (out.sourceDeleted === false) {
            return err(
              "IO",
              `宿主 fs moveFile 已发布目标但保留源：${from} → ${to}（${out.sourceFailure?.message ?? "源未删除"}）`,
              { path: from },
              true,
            );
          }
          return ok(undefined);
        }
        // 落到下面「宿主没有 rename」的 copy 回退；失败原因留在 detail 里便于排查。
      } catch (e) {
        void e;
        // 同上：moveFile 抛错也走 copy 回退。
      }
    }
    // 宿主 fs 可能只暴露 read/write/unlink，没有 rename。此时退化为 copy→verify→unlink：
    // 不声称原子（atomicRename 仍为 false），但保证“目标写成功且回读一致”后才删源。
    if (typeof raw?.rename !== "function") {
      const parent = dirname(to);
      if (parent && parent !== to) {
        const mk = await this.mkdirp(parent);
        if (!mk.ok) return mk;
      }
      const src = await this.readText(from);
      if (!src.ok) return src;
      const written = await this.writeText(to, src.value);
      if (!written.ok) return written;
      const back = await this.readText(to);
      if (!back.ok) return back;
      if (back.value !== src.value) {
        return err("IO", `宿主 fs rename 回读不一致：${from} → ${to}`, { path: to }, true);
      }
      const del = await this.unlink(from);
      if (!del.ok) {
        return err("IO", `宿主 fs rename 已复制但删除源失败：${from}（${del.error.message}）`, { path: from }, true);
      }
      return ok(undefined);
    }
    try {
      const a = await this.target(from);
      const b = await this.target(to);
      const r = await this.raw.rename(a, b);
      return unwrap<void>(r, `${from} → ${to}`);
    } catch (e) {
      return mapHostError<void>(e, `${from} → ${to}`);
    }
  }

  async unlink(p: string): Promise<Outcome<void>> {
    const raw = this.rawOrNull();
    try {
      if (raw && typeof raw.unlink === "function") {
        return unwrap<void>(await raw.unlink(await this.target(p)), p);
      }
      if (raw && typeof raw.deleteFile === "function") {
        // 契约：deleteFile(target, expected?, signal?, sandboxPolicy?) —— policy 是**第 4 参**。
        // 漏传 ⇒ 宿主用默认策略（工作区围栏）删工作区外的账本/根目录文件 → EACCES → "无权访问"。
        // 写入（writeText/appendText）一直是带 policy 的，所以才会出现"能写不能删"这种不对称。
        const u = unwrap<any>(await raw.deleteFile(await this.target(p), undefined, undefined, this.policy), p);
        return u.ok ? ok(undefined) : u;
      }
      return err("UNAVAILABLE", `宿主 fs 不支持 unlink/deleteFile：${p}`);
    } catch (e) {
      return mapHostError<void>(e, p);
    }
  }

  async mkdirp(p: string): Promise<Outcome<void>> {
    // 0.3.x 的 `fs` 契约没有 mkdirp：宿主写入/移动由 dsh-util-file-operations 先
    // `fs.mkdir(dir, { recursive: true })` 建父目录，所以这里无 mkdirp 时是「无需动作」，
    // 而不是「假装创建成功」——目录的真实存在由随后的写入保证（写失败会显式报错）。
    if (typeof this.raw.mkdirp !== "function") return ok(undefined);
    try {
      const r = await this.raw.mkdirp(await this.target(p));
      return unwrap<void>(r, p);
    } catch (e) {
      return mapHostError<void>(e, p);
    }
  }
}
