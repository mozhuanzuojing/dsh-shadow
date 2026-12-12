/**
 * v3 engine — 插件自检（ADR-0047）：把「记忆到底有没有在工作」打成一份可读体检单。
 *
 * 由来（2026-12-12 写线事故）：DSH 升级后写线连续失败 11 小时，外部只表现为「对话变慢」，
 * 直到人感觉不对才发现。根因之一不是 bug，而是**没有人在看**：信号只在内存、临时文件只在目录里。
 *
 * 自检回答四个问题（全部机器可判，不依赖 LLM）：
 * 1. 宿主能力：`atomicRename` / `canUnlink` 是否可用（不支持时的写法差异）；
 * 2. 写路径：最近有没有成功写入（最新 `.md` 距今）、失败计数；
 * 3. 残骸：`.shadow/lines/*.tmp-*` 有没有在涨（这是「写失败但没人知道」的直接指纹）；
 * 4. 规模：`lines` / `atoms` 条目数（过大即变慢）。
 *
 * 落点：`<ws>/.shadow/indexes/selfcheck.json`（覆盖写，最后一份即可）+ 返回一行摘要供 signals/日志。
 */

import type { Outcome } from "../contract/outcome.js";
import { err, ok } from "../contract/outcome.js";
import type { FsPort } from "../store/fs.js";
import { orphanTmpWritesCount, writeTextAtomic } from "../store/fs.js";

export interface SelfCheckInput {
  fs: FsPort;
  ws: string;
  now: Date;
  /** 本进程累计的落盘结果（没有就传 undefined，自检会标注「未知」而不是假装成功）。 */
  flush?: { ok: number; fail: number; lastError?: string };
  /** 最近一次成功写入的时刻（本进程观察到的）；没有则靠文件 mtime。 */
  lastWriteAt?: number;
}

export interface SelfCheckReport {
  at: string;
  ws: string;
  verdict: "ok" | "warn" | "fail";
  capabilities: { atomicRename: boolean; canUnlink: boolean };
  /** newestMdAt 是**线起点**时间（来自文件名），不是最后一次追加；只作参考。 */
  lines: { md: number; tmp: number; newestMdAt: string | null; newestMdAgeMin: number | null };
  atoms: number;
  /** 本进程临时文件回收失败次数（>0 说明宿主 unlink 有问题，残骸会积累）。 */
  orphans: number;
  flush: { ok: number; fail: number; lastError?: string } | null;
  reasons: string[];
  actions: string[];
}

/** 从线文件名解析时间（`2026-12-12--194433--…` ⇒ 本地时间的时间戳）；不是线名返回 null。 */
export const nameTimeMs = (name: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})--(\d{2})(\d{2})(\d{2})--/.exec(String(name));
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss] = m;
  const t = new Date(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm), Number(ss)).getTime();
  return Number.isFinite(t) ? t : null;
};
const ageMin = (now: number, at: number | null): number | null => (at == null ? null : Math.max(0, Math.round((now - at) / 60000)));

export const buildSelfCheck = async (input: SelfCheckInput): Promise<Outcome<SelfCheckReport>> => {
  const base = String(input.ws ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!base) return err("INVALID", "自检缺工作区（ws 为空）");
  const nowMs = input.now.getTime();
  const linesDir = `${base}/.shadow/lines`;

  const md: { name: string; mtime: number }[] = [];
  let tmp = 0;
  let entries = 0;
  const ls = await input.fs.listDir(linesDir);
  if (ls.ok) {
    for (const f of ls.value) {
      if (f.type !== "file") continue;
      entries += 1;
      if (f.name.includes(".tmp-")) {
        tmp += 1;
        continue;
      }
      if (!f.name.endsWith(".md")) continue;
      // 线文件名自带时间（`YYYY-MM-DD--HHMMSS--session--entry.md`）：**以它为准**。
      // 2026-12-12 实测：DSH 0.3.x 的宿主 `stat` 不返回 mtime（拿到 0 / undefined），
      // 用 mtime 判断「最新写入」会得到 1970，自检就误报 warn。文件名是唯一两侧都可靠的时间源。
      const fromName = nameTimeMs(f.name);
      if (fromName != null) {
        md.push({ name: f.name, mtime: fromName });
        continue;
      }
      const st = await input.fs.stat(`${linesDir}/${f.name}`);
      const m = st.ok ? Number(st.value.mtimeMs) : NaN;
      md.push({ name: f.name, mtime: Number.isFinite(m) && m > 946684800000 ? m : NaN });
    }
  }
  const newestMd = md.reduce<number | null>((acc, x) => (Number.isFinite(x.mtime) && (acc == null || x.mtime > acc) ? x.mtime : acc), null);
  const newestMdAgeMin = ageMin(nowMs, newestMd);

  const atomsLs = await input.fs.listDir(`${base}/.shadow/atoms`);
  const atoms = atomsLs.ok ? atomsLs.value.filter((f) => f.type === "file" && f.name.endsWith(".md")).length : 0;

  const reasons: string[] = [];
  const actions: string[] = [];
  let verdict: SelfCheckReport["verdict"] = "ok";

  const bump = (v: SelfCheckReport["verdict"]): void => {
    if (v === "fail" || (v === "warn" && verdict === "ok")) verdict = v;
  };

  if (input.fs.atomicRename === false) {
    reasons.push("宿主 fs 无原子 rename（atomicRename=false）：写文件走「直写 + 回读校验」");
  }
  if (input.fs.canUnlink === false) {
    reasons.push("宿主 fs 无 unlink/deleteFile：归档/遗忘/清扫无法删除文件（会保留热文件）");
    bump("warn");
    actions.push("确认宿主 fs 契约；删除类功能按「保留」降级，不要假装已清理");
  }

  const orphans = orphanTmpWritesCount();
  if (orphans > 0) {
    reasons.push(`临时文件回收失败 ${orphans} 次（宿主 unlink/deleteFile 未生效？残骸会积累）`);
    bump("warn");
    actions.push("查 HostFs.unlink 与宿主 deleteFile 契约；必要时改用「移到 .trash」代替删除");
  }
  if (tmp > 0) {
    reasons.push(`lines 目录有 ${tmp} 个 .tmp-* 残骸（写失败未收尸的指纹）`);
    bump("fail");
    actions.push("查 flush 失败原因；残骸会在下次自注册清扫时删除（>1h 的）");
  }
  if (input.flush && input.flush.fail > 0 && input.flush.ok === 0) {
    reasons.push(`本进程落盘 0 成功 / ${input.flush.fail} 失败（最后一次：${input.flush.lastError ?? "?"}）`);
    bump("fail");
    actions.push("看 .shadow/lines 是否在涨 tmp；查 HostFs.moveFile/写入权限");
  }
  // 「写过但目录里一条线都没有」才是真异常；不用「文件名时间 vs 最近写入」比较——
  // 线文件名是**线起点**时间，往旧线追加会让它显得很旧（2026-12-12 实测误报过一次）。
  if ((input.flush?.ok ?? 0) > 0 && md.length === 0) {
    reasons.push("本进程有成功落盘，但 .shadow/lines 里没有任何线文件（可能写到了别的工作区）");
    bump("warn");
  }
  if (entries > 2000) {
    reasons.push(`lines 条目 ${entries} 个（>2000 会拖慢每次 listDir/flush）`);
    bump("warn");
    actions.push("检查 .tmp 残骸或误写入的点文件；必要时归档冷线");
  }
  if (!ls.ok) {
    reasons.push(`读不到 .shadow/lines（${ls.error.code}）：本工作区还没有线记忆`);
  }

  const report: SelfCheckReport = {
    at: input.now.toISOString(),
    ws: base,
    verdict,
    capabilities: { atomicRename: input.fs.atomicRename !== false, canUnlink: input.fs.canUnlink !== false },
    lines: { md: md.length, tmp, newestMdAt: newestMd == null ? null : new Date(newestMd).toISOString(), newestMdAgeMin },
    atoms,
    orphans,
    flush: input.flush ?? null,
    reasons,
    actions,
  };

  const dest = `${base}/.shadow/indexes/selfcheck.json`;
  const mk = await input.fs.mkdirp(`${base}/.shadow/indexes`);
  if (mk.ok) {
    const w = await writeTextAtomic(input.fs, dest, `${JSON.stringify(report, null, 2)}\n`);
    if (!w.ok) return w;
  }
  return ok(report);
};

/** 一行摘要（给 signals / 启动日志）：结构固定，便于 grep。 */
export const renderSelfCheckLine = (r: SelfCheckReport): string =>
  `selfcheck ${r.verdict} · lines md=${r.lines.md} tmp=${r.lines.tmp} · atoms=${r.atoms} · ` +
  `rename=${r.capabilities.atomicRename ? "yes" : "no"} unlink=${r.capabilities.canUnlink ? "yes" : "no"}` +
  (r.reasons.length ? ` · ${r.reasons[0]}` : "");
