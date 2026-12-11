/**
 * 注入点消耗读数（ADR-0041）——只读 CLI：把 `<ws>/.shadow/telemetry/injections-*.jsonl` 汇总成一屏。
 *
 * 判据口径：**注入多少次 / 多少字符** 是「成本」；**conasted（主题读次数）** 是「有没有人来查」。
 * 消费率低 ≠ 注入有害（可能一次注入就省了三次摸索），但「注入 800 次、消费 0 次」一定是噪声。
 *
 * 用法：
 *   node tools/injection-stats.ts [<workspace>] [--json] [--days 7]
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseInjectionLines, rollupInjections } from "../dist/engine/telemetry/injections.js";

const args = process.argv.slice(2);
const json = args.includes("--json");
const daysArg = args.indexOf("--days");
const days = daysArg >= 0 ? Number(args[daysArg + 1]) || 7 : 7;
const wsArg = args.find((a) => !a.startsWith("--") && !/^\d+$/.test(a));
const ws = resolve(wsArg ?? process.cwd());

const dir = join(ws, ".shadow", "telemetry");
let files: string[] = [];
try {
  files = readdirSync(dir).filter((n) => /^injections-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n));
} catch {
  console.error(`[injection-stats] 没有遥测目录：${dir}（还没跑过带注入的会话，或工作区不含 .shadow）`);
  process.exit(2);
}

const cutoff = Date.now() - days * 86_400_000;
const picked = files
  .filter((n) => {
    const d = /^injections-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(n)?.[1];
    return d ? Date.parse(`${d}T00:00:00`) >= cutoff : false;
  })
  .sort();

const texts = picked.map((n) => readFileSync(join(dir, n), "utf8"));
const { rows, bad } = parseInjectionLines(texts);
const roll = rollupInjections(rows);

if (json) {
  console.log(JSON.stringify({ ws, files: picked, bad, ...roll, rows }, null, 2));
} else {
  console.log(`[injection-stats] ${ws} · 文件 ${picked.length} 个 · 会话 ${roll.sessions} 行 · 坏行 ${bad}`);
  if (!roll.perSurface.length) console.log("  （窗口内没有注入记录）");
  for (const s of roll.perSurface) {
    const perSession = roll.sessions ? (s.n / roll.sessions).toFixed(1) : "0";
    console.log(`  - ${s.surface.padEnd(16)} 注入 ${String(s.n).padStart(5)} 次 · ${String(s.chars).padStart(7)} 字符 · 每会话 ${perSession} 次`);
  }
  console.log(`  · 主题读（消费）次数 ${roll.consumed} · 消费前累计灌入字符 ${roll.charsBeforeConsume}`);
  // 「横幅化」的判据按**单会话**看：一个会话被灌了 100+ 次却一次都没来查，才是噪声（全局求和会掩盖它）。
  const worst = rows
    .filter((r) => (r.consumed ?? 0) === 0)
    .map((r) => ({ session: r.session, n: Object.values(r.surfaces ?? {}).reduce((a, v) => a + (v?.n ?? 0), 0) }))
    .sort((a, b) => b.n - a.n)[0];
  if (worst && worst.n > 100) {
    console.log(`  ⚠ 会话 ${worst.session} 注入 ${worst.n} 次、0 次主题读：这就是「横幅化」的形态（ADR-0041 §2），先砍频次再谈内容。`);
  }
}


