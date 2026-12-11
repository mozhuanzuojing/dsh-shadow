import assert from "node:assert/strict";
import {
  InjectionTracker,
  appendInjectionSummary,
  parseInjectionLines,
  rollupInjections,
} from "../../dist/engine/telemetry/injections.js";
import { MemoryFs } from "../../dist/store/fs.js";

// ADR-0041：注入点消耗读数 —— 只回答「注入多少 / 之后有没有真的来查」，不判定相关性。
// 判据：每会话一行汇总、不按步写；消费后字符量清零（要的是「每次消费前被灌了多少」）。

const run = async (): Promise<void> => {
  const t = new InjectionTracker();
  const S = "s1";
  const W = "/ws/a";

  // 1) 只统计、不写盘：同一会话反复注入只累加
  t.note(S, W, "auto-recall", 120);
  t.note(S, W, "auto-recall", 80);
  t.note(S, W, "cross-inventory", 60);
  t.note(S, W, "auto-recall", 0); // 0 字符不计
  const sum = t.take(S, "2026-12-11");
  assert.ok(sum, "有注入就应有汇总");
  assert.equal(sum!.surfaces["auto-recall"]!.n, 2, "自动召回应记 2 次");
  assert.equal(sum!.surfaces["auto-recall"]!.chars, 200);
  assert.equal(sum!.surfaces["cross-inventory"]!.n, 1);
  assert.equal(sum!.consumed, 0, "还没主题读 ⇒ 消费 0");
  assert.equal(sum!.ws, W);

  // 2) 无注入：take 返回 null（不写空行）
  assert.equal(t.take("nobody", "2026-12-11"), null, "没有注入不应产生汇总");

  // 3) 消费语义：主题读时把「当前已灌入字符」记到这次消费上，然后清零
  const t2 = new InjectionTracker();
  t2.note("s2", W, "auto-recall", 100);
  t2.note("s2", W, "auto-recall", 50);
  assert.equal(t2.consume("s2"), true, "有注入时主题读应记一次消费");
  t2.note("s2", W, "auto-recall", 30);
  assert.equal(t2.consume("s2"), true);
  assert.equal(t2.consume("s2"), false, "没有新注入时再读不算新消费");
  const s2 = t2.take("s2", "2026-12-11")!;
  assert.equal(s2.consumed, 2);
  assert.equal(s2.charsBeforeConsume, 100 + 50 + 30, "两次消费前分别被灌 150 与 30");
  assert.equal(s2.surfaces["auto-recall"]!.n, 3, "注入次数不被消费清零（成本口径）");

  // 4) 落盘 + 解析 roundtrip（路径 = <ws>/.shadow/telemetry/injections-<date>.jsonl）
  const fs = new MemoryFs();
  const w = await appendInjectionSummary(fs, { ...sum!, ws: "/ws/a" });
  assert.ok(w.ok, "写汇总应成功");
  const text = await fs.readText("/ws/a/.shadow/telemetry/injections-2026-12-11.jsonl");
  assert.ok(text.ok, "文件应落在 telemetry 下");
  const parsed = parseInjectionLines([text.value, "{坏行}\n", ""]);
  assert.equal(parsed.rows.length, 1, "坏行跳过、好行保留");
  assert.equal(parsed.bad, 1, "坏行必须计数（不静默）");

  // 5) rollup：跨会话聚合 + 「注入很多但 0 消费」可被识别
  const noisy = {
    ...sum!,
    session: "x",
    consumed: 0,
    charsBeforeConsume: 0,
    surfaces: { "auto-recall": { n: 828, chars: 120_000 } },
  };
  const roll = rollupInjections([sum!, noisy]);
  assert.equal(roll.sessions, 2);
  assert.equal(roll.perSurface[0]!.n, 830, "按注入面求和");
  assert.equal(roll.consumed, 0);

  console.log("✔ injection-telemetry：累加/消费清零/无注入不写行/落盘解析跳过坏行/跨会话 rollup");
};

void run();
