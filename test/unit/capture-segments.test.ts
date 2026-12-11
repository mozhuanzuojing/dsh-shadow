import assert from "node:assert/strict";
import { classifySegments } from "../../dist/domain/turn.js";
import { extractReason } from "../../dist/domain/collect.js";
import { normalizeConfig } from "../../dist/contract/config.js";
import { fixedClock } from "../../dist/contract/time.js";
import { SignalStore } from "../../dist/engine/signals.js";
import { Capture } from "../../dist/engine/write/capture.js";
import { MemoryFs } from "../../dist/store/fs.js";
import { WS } from "../helpers.ts";

const clock = fixedClock("2026-12-02T10:00:00");
const mk = (fs: MemoryFs) =>
  new Capture({
    fs,
    config: normalizeConfig({ shadowRoot: WS, capture: { unit: "atom" } }),
    clock,
    signals: new SignalStore(),
    resolveWs: () => WS,
  });
const send = (c: Capture, id: string, text: string) =>
  c.onSessionEvent(
    { id, header: { cwd: WS } },
    { type: "user/message", data: { content: [{ type: "text", text }] } },
  );

const LONG =
  "当前网关经常返回 500，而且同步阻塞会让页面一直转圈，所以为了不超时，我们决定把同步改成异步，而且以后再也不要同步阻塞了，之前已经因此出过两次事故。";

// 1) 分句：长消息里能捞出决策，且不产噪声
const segs = classifySegments(LONG);
assert.ok(segs.some((s) => s.cls === "decision"), "长消息应能分句捞出决策");
assert.ok(!segs.some((s) => s.cls === "noise"), "分句不应产噪声");

// 2) 理由：为了… 取原文子句，且止于逗号
assert.equal(extractReason(LONG), "不超时", "理由应止于逗号、取原文");

// 3) 端到端：长消息 → 一条 atom 同时含 决策 + 理由 + 信息
const fs = new MemoryFs();
const c = mk(fs);
send(c, "s1", LONG);
const r = await c.flush("s1");
if (!r.ok) throw new Error(r.error.message);
const ls = await fs.listDir(`${WS}/.shadow/atoms`);
if (!ls.ok) throw new Error(ls.error.message);
const atom = await fs.readText(`${WS}/.shadow/atoms/${ls.value[0]!.name}`);
if (!atom.ok) throw new Error(atom.error.message);
assert.ok(atom.value.includes("> 决策：〔user〕"), atom.value);
assert.ok(atom.value.includes("> 决策理由：") && atom.value.includes("不超时"), atom.value);
assert.ok(atom.value.includes("> 信息："), "长消息（背景）应同时落信息");

// 4) 无理由决策 → 显式「未采集」
const fs2 = new MemoryFs();
const c2 = mk(fs2);
send(c2, "s2", "改成异步");
const r2 = await c2.flush("s2");
if (!r2.ok) throw new Error(r2.error.message);
const ls2 = await fs2.listDir(`${WS}/.shadow/atoms`);
if (!ls2.ok) throw new Error(ls2.error.message);
const atom2 = await fs2.readText(`${WS}/.shadow/atoms/${ls2.value[0]!.name}`);
if (!atom2.ok) throw new Error(atom2.error.message);
assert.ok(atom2.value.includes("> 决策理由：未采集"), "无理由应显式未采集");

// 5) reminder → 约束进信息
const fs3 = new MemoryFs();
const c3 = mk(fs3);
send(c3, "s3", "注意别再同步阻塞");
const r3 = await c3.flush("s3");
if (!r3.ok) throw new Error(r3.error.message);
const ls3 = await fs3.listDir(`${WS}/.shadow/atoms`);
if (!ls3.ok) throw new Error(ls3.error.message);
const atom3 = await fs3.readText(`${WS}/.shadow/atoms/${ls3.value[0]!.name}`);
if (!atom3.ok) throw new Error(atom3.error.message);
assert.ok(atom3.value.includes("约束 注意别再同步阻塞"), "reminder 应落约束信息");

console.log("✔ capture-segments：长消息分句捞决策 + 理由取原文 + 信息并存 + 未采集显式 + 约束入信息");
