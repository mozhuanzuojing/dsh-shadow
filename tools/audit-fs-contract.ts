/**
 * fs 契约门（ADR-0046）：`atomicRename` 必须有消费方。
 *
 * 事故由来：`FsPort.atomicRename` 定义了「宿主有没有原子 rename」，但 `capture.writeLine` 从来没读它，
 * 直接 `fs.writeText(tmp) → fs.rename(...)`。DSH 0.3.x 宿主只有 `moveFile`、rename 失败 ⇒ 每次 flush
 * 留一个 4KB 残骸，一天 46,210 个（~475MB），而记忆一条没写进去。
 *
 * 判据（窄）：除两个**实现层**文件（`store/fs.ts`、`store/host-fs.ts`）外，任何 `.rename(` 调用点必须满足其一：
 * 1. 该文件出现过 `atomicRename` 或 `writeTextAtomic`（说明写文件走了统一入口/做了能力位判断）；
 * 2. 该行带 `// fs-rename-ok: <为什么这是纯移动、没有临时文件>`（搬运文件用，无 tmp 可留）。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = "src";
const IMPL = new Set(["src/store/fs.ts", "src/store/host-fs.ts"]);
const MARK = "fs-rename-ok";
const CALL = /\.rename\(/;

const files: string[] = [];
const walk = (dir: string): void => {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (n.endsWith(".ts")) files.push(relative(".", p).replace(/\\/g, "/"));
  }
};
walk(ROOT);

const violations: { file: string; line: number; text: string }[] = [];
let marked = 0;
let allowedByGuard = 0;

for (const f of files) {
  if (IMPL.has(f)) continue;
  const text = readFileSync(f, "utf8");
  const lines = text.split("\n");
  if (!lines.some((l) => CALL.test(l))) continue;
  const guarded = /\b(atomicRename|writeTextAtomic)\b/.test(text);
  for (const [i, l] of lines.entries()) {
    if (!CALL.test(l)) continue;
    if (l.includes(MARK)) {
      marked += 1;
      continue;
    }
    if (guarded) {
      allowedByGuard += 1;
      continue;
    }
    violations.push({ file: f, line: i + 1, text: l.trim().slice(0, 120) });
  }
}

if (violations.length) {
  console.error(`[audit-fs] ${violations.length} 处 rename 没有消费 atomicRename：`);
  for (const v of violations) console.error(`  - ${v.file}:${v.line}  ${v.text}`);
  console.error(
    `  写文件请走 store/fs.ts 的 writeTextAtomic（无原子 rename 的宿主会直写+回读校验）；` +
      `纯搬运（无临时文件）在该行加 // ${MARK}: <原因>。`,
  );
  process.exit(1);
}
console.log(`[audit-fs] ok · 扫描 ${files.length} 文件 · 走统一入口 ${allowedByGuard} 处 · 显式搬运 ${marked} 处`);
