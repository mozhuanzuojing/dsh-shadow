/**
 * fs 契约门（ADR-0046）：能力位必须有消费方。
 *
 * 事故由来：`FsPort.atomicRename` 定义了「宿主有没有原子 rename」，但 `capture.writeLine` 从来没读它，
 * 直接 `fs.writeText(tmp) → fs.rename(...)`。DSH 0.3.x 宿主只有 `moveFile`、rename 失败 ⇒ 每次 flush
 * 留一个 4KB 残骸，一天 46,210 个（~475MB），而记忆一条没写进去。
 *
 * 两条规则（窄，只查 `.rename(` / `.unlink(`）：
 *
 * 1. `.rename(`：除 `store/fs.ts`、`store/host-fs.ts`（实现层）外，要么文件里出现
 *    `atomicRename` / `writeTextAtomic`（走了统一入口），要么该行标 `// fs-rename-ok: <纯搬运，无临时文件>`。
 * 2. `.unlink(`：除实现层外，要么文件里出现 `canUnlink`（删前判断宿主能力），
 *    要么文件里说明 `fs-unlink-ok: <为什么失败可接受>`（如：删的是自己刚写的临时文件/过期缓存）。
 *
 * 它答不了「这个删除该不该做」，只答「有没有人在处理宿主能力差异」。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = "src";
const IMPL = new Set(["src/store/fs.ts", "src/store/host-fs.ts"]);
const RENAME_MARK = "fs-rename-ok";
const UNLINK_MARK = "fs-unlink-ok";
const RENAME_CALL = /\.rename\(/;
const UNLINK_CALL = /\.unlink\(/;

const files: string[] = [];
const walk = (dir: string): void => {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (n.endsWith(".ts")) files.push(relative(".", p).replace(/\\/g, "/"));
  }
};
walk(ROOT);

type Violation = { file: string; line: number; text: string; kind: "rename" | "unlink" };
const violations: Violation[] = [];
let renameGuarded = 0;
let renameMarked = 0;
let unlinkGuarded = 0;

for (const f of files) {
  if (IMPL.has(f)) continue;
  const text = readFileSync(f, "utf8");
  const lines = text.split("\n");
  const hasRename = lines.some((l) => RENAME_CALL.test(l));
  const hasUnlink = lines.some((l) => UNLINK_CALL.test(l));
  if (!hasRename && !hasUnlink) continue;

  const renameGuard = /\b(atomicRename|writeTextAtomic)\b/.test(text);
  const unlinkGuard = /\bcanUnlink\b/.test(text) || text.includes(UNLINK_MARK);

  for (const [i, l] of lines.entries()) {
    if (hasRename && RENAME_CALL.test(l)) {
      if (l.includes(RENAME_MARK)) renameMarked += 1;
      else if (renameGuard) renameGuarded += 1;
      else violations.push({ file: f, line: i + 1, text: l.trim().slice(0, 110), kind: "rename" });
    }
    if (hasUnlink && UNLINK_CALL.test(l)) {
      if (unlinkGuard) unlinkGuarded += 1;
      else violations.push({ file: f, line: i + 1, text: l.trim().slice(0, 110), kind: "unlink" });
    }
  }
}

if (violations.length) {
  const renameV = violations.filter((v) => v.kind === "rename");
  const unlinkV = violations.filter((v) => v.kind === "unlink");
  console.error(`[audit-fs] ${violations.length} 处没有处理宿主能力差异：`);
  for (const v of violations) console.error(`  - [${v.kind}] ${v.file}:${v.line}  ${v.text}`);
  if (renameV.length) {
    console.error(
      `  rename：写文件请走 store/fs.ts 的 writeTextAtomic；纯搬运在该行加 // ${RENAME_MARK}: <原因>。`,
    );
  }
  if (unlinkV.length) {
    console.error(
      `  unlink：删除前判断 fs.canUnlink，或在该文件说明 // ${UNLINK_MARK}: <为什么失败可接受>。`,
    );
  }
  process.exit(1);
}
console.log(
  `[audit-fs] ok · 扫描 ${files.length} 文件 · rename 统一入口 ${renameGuarded} / 显式搬运 ${renameMarked} · unlink 已交付 ${unlinkGuarded}`,
);
