import assert from "node:assert/strict";
import { normalizeConfig } from "../../dist/contract/config.js";
import { fixedClock } from "../../dist/contract/time.js";
import { SignalStore } from "../../dist/engine/signals.js";
import { Capture } from "../../dist/engine/write/capture.js";
import { MemoryFs } from "../../dist/store/fs.js";
import { WS } from "../helpers.ts";

const clock = fixedClock("2026-12-03T10:00:00");
const mk = (fs: MemoryFs) =>
  new Capture({
    fs,
    config: normalizeConfig({ shadowRoot: WS, capture: { unit: "atom" } }),
    clock,
    signals: new SignalStore(),
    resolveWs: () => WS,
  });

const fs = new MemoryFs();
const c = mk(fs);
c.onSessionEvent(
  { id: "s1", header: { cwd: WS } },
  { type: "user/message", data: { content: [{ type: "text", text: "参考那份设计文档，接口在 src/auth.ts" }] } },
);
const r = await c.flush("s1");
if (!r.ok) throw new Error(r.error.message);
const ls = await fs.listDir(`${WS}/.shadow/atoms`);
if (!ls.ok) throw new Error(ls.error.message);
const atom = await fs.readText(`${WS}/.shadow/atoms/${ls.value[0]!.name}`);
if (!atom.ok) throw new Error(atom.error.message);

const matLine = (atom.value.match(/> 背景\/材料：(.+)/) || [])[1] ?? "";
assert.ok(matLine.includes("src/auth.ts"), `可解析路径应进材料：${matLine}`);
assert.ok(!matLine.includes("设计文档"), `不可解析提及不得进材料/证据：${matLine}`);
assert.ok(atom.value.includes("提及（未核验）：参考那份设计文档"), `提及应进信息并标未核验：${atom.value}`);

console.log("✔ capture-mentions：路径→材料(证据)；自然语言提及→信息(未核验)，不进材料");
