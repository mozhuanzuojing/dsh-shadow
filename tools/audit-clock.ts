/**
 * 时钟权威门（ADR-0042）：同一个判据不许出现两个时间源。
 *
 * 由来（2026-12-11）：`discoverRoots` 用注入时钟写 `lastScanAt`、却用 `Date.now()` 做节流比较，
 * 于是「测试冻结时钟 / 宿主时钟偏移」时节流永远不生效；同类事故还有 `expiredByAge`、`selectColdLines`。
 * 这类缺陷**不会报错**：它只在某个时钟不同的环境里静默改变判断。
 *
 * 判据（窄，只抓一类）：
 * - 文件里**同时**出现注入时钟（`clock.now` / `deps.clock` / `systemClock` / 形参 `clock`）与 `Date.now()` ⇒ 视为可疑；
 * - 该 `Date.now()` 行尾带 `// wall-clock-ok` ⇒ 放行（用于 TTL 缓存、耗时测量、文件名唯一性这类**用墙钟才对**的场合）；
 * - 行内是 `Date.now(),` 这种传给「本身默认墙钟」的形参也仍需标记 —— 门只认标记，不猜意图。
 *
 * 只答「有没有可疑点」，答不了「这个墙钟用得对不对」。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = "src";
const MARK = "wall-clock-ok";

const files: string[] = [];
const walk = (dir: string): void => {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (n.endsWith(".ts")) files.push(p);
  }
};
walk(ROOT);

const CLOCK = /\b(clock\.now|deps\.clock|systemClock|clock)\b/;
const WALL = /Date\.now\(\)/;

const violations: { file: string; line: number; text: string }[] = [];
let suspiciousFiles = 0;
let marked = 0;

for (const f of files) {
  const text = readFileSync(f, "utf8");
  if (!CLOCK.test(text)) continue;
  const lines = text.split("\n");
  if (!lines.some((l) => WALL.test(l))) continue;
  suspiciousFiles += 1;
  for (const [i, l] of lines.entries()) {
    if (!WALL.test(l)) continue;
    if (l.includes(MARK)) {
      marked += 1;
      continue;
    }
    violations.push({ file: relative(".", f).replace(/\\/g, "/"), line: i + 1, text: l.trim().slice(0, 110) });
  }
}

if (violations.length) {
  console.error(`[audit-clock] ${violations.length} 处「注入时钟与墙钟并存且未标记」：`);
  for (const v of violations) console.error(`  - ${v.file}:${v.line}  ${v.text}`);
  console.error(`  同一判据只认一个时间源：改用注入时钟；若墙钟才是对的（TTL/耗时/文件名唯一性），在该行尾加 // ${MARK} 并写清为什么。`);
  process.exit(1);
}
console.log(`[audit-clock] ok · 扫描 ${files.length} 文件 · 含时钟 ${suspiciousFiles} 个 · 已标记 ${marked} 处`);
