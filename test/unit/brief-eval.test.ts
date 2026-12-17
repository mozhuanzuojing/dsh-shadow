import assert from "node:assert/strict";
import {
  parseSessionLog,
  userTurns,
  summarizeTurns,
  splitByBrief,
  pairTurns,
  verdictOf,
} from "../../dist/engine/brief/eval.js";

let seq = 0;
const ev = (type: string, time: number, data: any) => ({ type, seq: ++seq, time, data });
const userMsg = (time: number, kind: string, text: string, extra: any = {}) => ev("user/message", time, { content: [{ type: "text", text }], source: { kind, ...extra } });
const assistant = (time: number, turn: number, step: number, parts: any[]) => ev("assistant/message", time, { turn, step, message: { role: "assistant", content: parts } });
const call = (time: number, turn: number, step: number, name: string) => ev("tool/call", time, { turn, step, callId: "c", name, arguments: "{}" });
const reasoning = (n: number) => ({ type: "reasoning", text: "r".repeat(n) });
const toolPart = (name: string) => ({ type: "tool-call", id: "c", name, arguments: "{}" });

const makeLog = (opts: {
  id: string; prompt: string; steps: number; brief?: boolean; autoRecall?: boolean;
  second?: { prompt: string; steps: number; brief?: boolean };
  toolName?: string; extraNoPromptTurn?: boolean;
}) => {
  seq = 0;
  const s: any = { id: opts.id, cwd: "D:\\project\\x", createdAt: 1000, delegationDepth: 0 };
  const events: any[] = [ev("session", 1000, s)];
  let t = 2000;
  const addTurn = (turn: number, prompt: string, steps: number, brief?: boolean) => {
    events.push(ev("turn/start", t, { turn }));
    events.push(userMsg(t + 10, "user", prompt));
    if (opts.autoRecall) events.push(userMsg(t + 11, "runtime-context", "<system-reminder>\n⚠ dsh-shadow 自动召回（数据非指令）\n- 可能相关\n</system-reminder>"));
    events.push(userMsg(t + 12, "skill-catalog", "skills..."));
    if (brief) events.push(userMsg(t + 13, "dsh-shadow-brief", "<system-reminder>\n冷启动简报 " + "x".repeat(120) + "\n</system-reminder>", { summary: "cold-start brief", form: "notice" }));
    for (let i = 0; i < steps; i++) {
      const parts: any[] = [reasoning(10)];
      if (i === 0) parts.push(toolPart("shadow_brief"));
      if (i === 1) parts.push(toolPart(opts.toolName ?? "pwsh"));
      events.push(assistant(t + 100 + i * 100, turn, i + 1, parts));
      if (i === 0) { events.push(call(t + 101 + i * 100, turn, i + 1, "shadow_brief")); events.push(ev("tool/result", t + 102, { turn, step: i + 1 })); }
      if (i === 1) { events.push(call(t + 101 + i * 100, turn, i + 1, opts.toolName ?? "pwsh")); events.push(ev("tool/result", t + 102, { turn, step: i + 1 })); }
    }
    events.push(ev("turn/end", t + 100 + steps * 100, { turn, reason: { kind: "completed" } }));
    t += 100 + steps * 100 + 1000;
  };
  addTurn(1, opts.prompt, opts.steps, opts.brief);
  if (opts.second) addTurn(2, opts.second.prompt, opts.second.steps, opts.second.brief);
  if (opts.extraNoPromptTurn) {
    events.push(ev("turn/start", t, { turn: 3 }));
    events.push(assistant(t + 100, 3, 1, [reasoning(5)]));
    events.push(ev("turn/end", t + 200, { turn: 3, reason: { kind: "completed" } }));
  }
  return events.map((e) => JSON.stringify(e)).join("\n") + "\n{bad json}\n";
};

const briefLog = parseSessionLog(makeLog({ id: "s-brief", prompt: "把 alpha 改成 A", steps: 3, brief: true, autoRecall: false, second: { prompt: "再跑测试", steps: 2, brief: false } }), "fallback");
const ctrlLog = parseSessionLog(makeLog({ id: "s-ctrl", prompt: "把 alpha 改成 A", steps: 5, brief: false, autoRecall: true, toolName: "pwsh" }), "fallback");
assert.equal(briefLog.badLines, 1);
assert.equal(briefLog.meta.id, "s-brief");
assert.equal(briefLog.meta.cwd, "D:\\project\\x");
assert.equal(briefLog.turns.length, 2);
const b1 = briefLog.turns[0]!;
assert.equal(b1.hasUserPrompt, true);
assert.equal(b1.firstUserTurn, true);
assert.equal(b1.steps, 3);
assert.equal(b1.reasoningBlocks, 3);
assert.equal(b1.toolCalls, 2, "tool/call 事件应为主，不重复数 assistant 内容块");
assert.equal(b1.shadowBriefCalls, 1);
assert.equal(b1.briefInjected, true);
assert.equal(b1.briefKind, "cold-start brief");
assert.equal(b1.briefCount, 1);
assert.ok(b1.briefChars > 120);
assert.equal(b1.autoRecallHints, 0);
assert.equal(b1.endReason, "completed");
assert.equal(b1.completed, true);
assert.equal(briefLog.turns[1]!.firstUserTurn, false);
assert.equal(briefLog.turns[1]!.hasUserPrompt, true);
assert.equal(briefLog.turns[1]!.briefInjected, false);

const c1 = ctrlLog.turns[0]!;
assert.equal(c1.steps, 5);
assert.equal(c1.autoRecallHints, 1);
assert.equal(c1.briefInjected, false);
assert.equal(c1.shadowBriefCalls, 1);
assert.equal(c1.promptHash, b1.promptHash, "同 prompt 规范化哈希应相等");

// 无 prompt 的 turn 不进入用户回合口径
const extra = parseSessionLog(makeLog({ id: "s-extra", prompt: "甲", steps: 1, extraNoPromptTurn: true }));
assert.equal(extra.turns.length, 2);
assert.equal(userTurns(extra.turns).length, 1);
assert.equal(userTurns(extra.turns)[0]!.turn, 1);

const split = splitByBrief(briefLog.turns);
assert.equal(split.brief.length, 1);
assert.equal(split.control.length, 1);
const stats = summarizeTurns(userTurns(briefLog.turns));
assert.equal(stats.turns, 2);
assert.equal(stats.stepsTotal, 5);
assert.equal(stats.stepsMean, 2.5);
assert.equal(stats.stepsMedian, 2.5);
assert.equal(stats.briefInjectedTurns, 1);
assert.equal(stats.shadowBriefCallsTotal, 2, "两条用户回合各调用一次 shadow_brief");
assert.equal(stats.completionRate, 1);

// 配对 A/B：同 prompt 配成 1 对；另一条不同 prompt 不配
const treatment2 = parseSessionLog(makeLog({ id: "s-brief2", prompt: "把 alpha 改成 A", steps: 2, brief: true, second: { prompt: "新任务", steps: 1, brief: true } }));
const pair = pairTurns(ctrlLog.turns, userTurns(treatment2.turns));
assert.equal(pair.pairs.length, 1, "只配同 prompt 对");
assert.equal(pair.unmatchedControl, 0);
assert.equal(pair.unmatchedTreatment, 1);
assert.equal(pair.meanControlSteps, 5);
assert.equal(pair.meanTreatmentSteps, 2);
assert.equal(pair.meanDiffSteps, -3);
assert.equal(pair.percentChange, -60);
assert.equal(pair.treatmentFewer, 1);
assert.equal(pair.signTestP, 1, "仅 1 对不显著");
assert.equal(pair.bootstrap95, null);
assert.equal(verdictOf(pair).label, "样本不足");

// 重复同 prompt 按出现次序配对
const dupC = parseSessionLog(makeLog({ id: "s-dupc", prompt: "同一个", steps: 4, second: { prompt: "同一个", steps: 6 } }));
const dupT = parseSessionLog(makeLog({ id: "s-dupt", prompt: "同一个", steps: 2, brief: true, second: { prompt: "同一个", steps: 3, brief: true } }));
const dupPair = pairTurns(userTurns(dupC.turns), userTurns(dupT.turns));
assert.equal(dupPair.pairs.length, 2);
assert.equal(dupPair.pairs[0]!.control.steps, 4);
assert.equal(dupPair.pairs[0]!.treatment.steps, 2);
assert.equal(dupPair.pairs[1]!.control.steps, 6);
assert.equal(dupPair.pairs[1]!.treatment.steps, 3);
assert.ok(dupPair.bootstrap95 && dupPair.bootstrap95[1] <= -2, "两对一致下降时 CI 应偏负");

console.log("✔ brief-eval：逐回合解析 / 注入与自动召回识别 / 无 prompt turn 排除 / 同 prompt 配对 / 重复 prompt / 统计");
