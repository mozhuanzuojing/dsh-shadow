import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";

const root = mkdtempSync(join(tmpdir(), "dsh-shadow-brief-eval-"));
const mkLog = (id: string, steps: number, brief: boolean) => {
  let seq = 0;
  const ev = (type: string, time: number, data: any) => ({ type, seq: ++seq, time, data });
  const events: any[] = [
    ev("session", 1000, { id, cwd: "D:\\project\\x", createdAt: 1000, delegationDepth: 0 }),
    ev("turn/start", 2000, { turn: 1 }),
    ev("user/message", 2001, { content: [{ type: "text", text: "把 alpha 改成 A" }], source: { kind: "user" } }),
  ];
  if (brief) events.push(ev("user/message", 2002, { content: [{ type: "text", text: "<system-reminder>冷启动简报</system-reminder>" }], source: { kind: "dsh-shadow-brief", summary: "cold-start brief" } }));
  for (let i = 0; i < steps; i++) events.push(ev("assistant/message", 2100 + i * 100, { turn: 1, step: i + 1, message: { role: "assistant", content: [] } }));
  events.push(ev("turn/end", 2100 + steps * 100, { turn: 1, reason: { kind: "completed" } }));
  return events.map((e) => JSON.stringify(e)).join("\n") + "\n";
};
const writeSession = (dir: string, sid: string, steps: number, brief: boolean) => {
  const d = join(dir, sid);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "session.v4.jsonl.zstd"), zstdCompressSync(Buffer.from(mkLog(sid, steps, brief))));
};
const control = join(root, "control");
const treatment = join(root, "treatment");
writeSession(control, "session-a", 5, false);
writeSession(treatment, "session-b", 3, true);
const ws = join(root, "ws");
mkdirSync(join(ws, ".shadow", "telemetry"), { recursive: true });
writeFileSync(join(ws, ".shadow", "telemetry", "brief-2026-12-17.jsonl"), JSON.stringify({
  kind: "brief-summary", session: "session-b", ws, date: "2026-12-17",
  cold: { attempts: 1, injected: 1, skipped: 0, chars: 100, kinds: { new: { attempts: 1, injected: 1, skipped: 0, chars: 100 } }, skipReasons: {} },
  tool: { calls: 2, ok: 2, failed: 0, chars: 3000 }, firstAt: "2026-12-17T00:00:00.000Z", lastAt: "2026-12-17T00:00:01.000Z",
}) + "\n");
try {
  const jsonRun = spawnSync(process.execPath, ["tools/brief-eval.ts", "--control-dir", control, "--treatment-dir", treatment, "--ws", ws, "--json"], { encoding: "utf8", cwd: process.cwd() });
  assert.equal(jsonRun.status, 0, jsonRun.stderr);
  const j = JSON.parse(jsonRun.stdout);
  assert.equal(j.mode, "paired-ab");
  assert.equal(j.control.stats.turns, 1);
  assert.equal(j.treatment.stats.turns, 1);
  assert.equal(j.paired.pairs.length, 1);
  assert.equal(j.paired.meanDiffSteps, -2);
  assert.equal(j.paired.percentChange, -40);
  assert.equal(j.treatment.stats.briefInjectedTurns, 1);
  assert.equal(j.pairedFirstTurn.pairs.length, 1);
  assert.equal(j.telemetry.summary.cold.injected, 1);
  assert.equal(j.telemetry.summary.tool.calls, 2);
  assert.equal(j.pairs, undefined, "JSON 不输出重复的临时配对列表");

  const textRun = spawnSync(process.execPath, ["tools/brief-eval.ts", "--sessions-dir", treatment], { encoding: "utf8", cwd: process.cwd() });
  assert.equal(textRun.status, 0, textRun.stderr);
  assert.ok(textRun.stdout.includes("单语料观察"));
  assert.ok(textRun.stdout.includes("观察性"), "单语料模式必须提示非因果");
  assert.ok(textRun.stdout.includes("含 brief 注入"));

  const pairText = spawnSync(process.execPath, ["tools/brief-eval.ts", "--control-dir", control, "--treatment-dir", treatment], { encoding: "utf8", cwd: process.cwd() });
  assert.equal(pairText.status, 0, pairText.stderr);
  assert.ok(pairText.stdout.includes("配对 A/B"));
  assert.ok(pairText.stdout.includes("判断："));
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log("✔ e2e brief-eval CLI：zstd 真实格式解析 / 配对 A/B / 单语料观察声明 / telemetry 合并");
