import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../../dist/index.js";
import { systemClock } from "../../dist/contract/time.js";
import { parseBriefLines } from "../../dist/engine/telemetry/brief.js";
import { atomText } from "../helpers.ts";
import { hostFs } from "../host-fs.ts";

const ws = mkdtempSync(join(tmpdir(), "dsh-shadow-brief-e2e-"));
const today = systemClock.today();
const handlers = new Map<string, Function[]>();
const tools = new Map<string, any>();
const contexts = new Map<string, any>();
const agents = new Map<string, any>();
// 行为级反向断言：真实桌面宿主对写盘要求 sandboxPolicy；遥测必须走 session 的 policy-scoped fs。
// HostFs.appendText 把 policy 放在 raw.appendText 的第 5 个参数。
const policyScopedFs = {
  ...hostFs,
  appendText: async (t: any, text: string, ...rest: any[]) => {
    const p = String(t?.displayPath ?? t ?? "");
    if (p.includes(".shadow/telemetry") && !rest[2]) throw new Error("FS_SANDBOX_DENIED: telemetry write without sandboxPolicy");
    return hostFs.appendText(t, text);
  },
};
const services: any = {
  tools: { register: (def: any) => tools.set(def.name, def) },
  systemPrompt: { context: (def: any) => contexts.set(def.name, def) },
  agents: { get: (id: string) => agents.get(id), currentInitiator: () => null },
  sandboxPolicy: { resolve: () => ({ mode: "danger-full-access", workspaceRoot: ws }) },
  fs: policyScopedFs,
};
const ctx: any = {
  get: (k: string) => services[k],
  on: (name: string, fn: Function) => {
    const arr = handlers.get(name) ?? [];
    arr.push(fn);
    handlers.set(name, arr);
    return () => {};
  },
  inject: (_deps: string[], cb: Function) => cb({ get: (k: string) => services[k] }),
};
const emit = async (name: string, ...args: any[]) => {
  let result: any;
  for (const fn of handlers.get(name) ?? []) result = await fn(...args);
  return result;
};
const mkSession = (id: string, opts: { header?: any; events?: any[] } = {}) => ({
  id,
  header: { cwd: ws, ...(opts.header ?? {}) },
  surface: { nodes: [] },
  snapshotEvents: () => opts.events ?? [],
});
const mkAgent = (id: string, opts: { header?: any; events?: any[] } = {}) => {
  const session = mkSession(id, opts);
  const agent = { id, session };
  agents.set(id, agent);
  return agent;
};
const userMessage = (text: string) => ({
  role: "user",
  content: [{ type: "text", text }],
  source: { kind: "user", rpcId: "test" },
});
const seedAtom = (file: string, opts: any) => {
  const dir = join(ws, ".shadow", "atoms");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), atomText({ date: today, ...opts }));
};

seedAtom(`${today}--100000-src-alpha.md`, {
  entry: "src/alpha.ts",
  agent: "old-session",
  user: "把 alpha 入口改成 A，必须保持兼容",
  summary: "把 alpha 入口改成 A",
  decisions: [{ text: "采用兼容方案 A", source: "user" }],
  materials: ["src/alpha.ts"],
  time: "100000",
});
seedAtom(`${today}--110000-src-compact.md`, {
  entry: "src/compact.ts",
  agent: "s-compact",
  user: "压缩前任务：修复 compact 不变量",
  summary: "压缩前修复 compact",
  time: "110000",
});

const cleanup = apply(ctx, {
  shadowRoot: ws,
  capture: { summary: "deterministic", unit: "atom" },
  discovery: { auto: false },
  brief: { prepareWaitMs: 2000 },
});
try {
  assert.ok(tools.has("shadow_brief"), "shadow_brief 应注册");
  for (const name of ["shadow_brief", "recall_shadow", "read_shadow", "shadow_query", "shadow_lab"]) {
    assert.equal(tools.get(name)?.host, "independent", `${name} 必须声明 host=independent，WSL host 下不能被 HOST_UNSUPPORTED 拦住`);
  }

  // ---- 新会话：冷启动注入 + 首轮 auto-recall 让位 ----
  const fresh = mkAgent("s-new");
  await emit("agent/created", { agent: fresh, source: "startup" });
  const prompt = "把 alpha 入口改成 A";
  const um = userMessage(prompt);
  await emit("session/event", fresh.session, { type: "user/message", data: um });
  const dec = await emit("agent/pre-step", {
    agent: fresh, messages: [um], step: 1, turn: 1, signal: new AbortController().signal,
  }, async () => ({ kind: "enter", messages: [um] }));
  assert.equal(dec.kind, "enter");
  assert.equal(dec.messages.length, 2, "应在 user 消息后插入一条简报");
  assert.equal(dec.messages[0], um, "原用户消息在前");
  const brief = dec.messages[1];
  assert.equal(brief.source.kind, "dsh-shadow-brief", "简报应可归因");
  const briefText = brief.content[0].text;
  assert.ok(briefText.startsWith("<system-reminder>"), "简报应包 system-reminder");
  assert.ok(briefText.includes("冷启动简报") && briefText.includes("alpha"), briefText.slice(0, 300));

  // 简报/runtime-context 都是 user/message，但不得污染 lastUserBySession
  await emit("session/event", fresh.session, { type: "user/message", data: { ...brief, source: brief.source } });
  await emit("session/event", fresh.session, {
    type: "user/message",
    data: { role: "user", content: [{ type: "text", text: "zzzz-不可作为 query" }], source: { kind: "runtime-context" } },
  });
  // 触发 turn-stopping 填旧 auto-recall 缓存；此刻新会话的 suppress 仍应生效
  await emit("agent/turn-stopping", { agent: fresh });
  const auto = contexts.get("dsh-shadow:auto-recall");
  assert.ok(auto, "auto-recall context 应注册");
  assert.equal(auto.text({ agent: fresh }), "", "冷启动轮新注入后旧 auto-recall 应让位");
  await emit("session/event", fresh.session, { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } });
  const hint = auto.text({ agent: fresh });
  assert.ok(hint.includes("自动召回"), `turn 结束后旧 hint 应恢复；实际=${hint.slice(0, 200)}`);

  // ---- 弱匹配：不注入 ----
  const noMatch = mkAgent("s-nomatch");
  await emit("agent/created", { agent: noMatch, source: "startup" });
  const un = userMessage("zzzqqq");
  await emit("session/event", noMatch.session, { type: "user/message", data: un });
  const dec2 = await emit("agent/pre-step", {
    agent: noMatch, messages: [un], step: 1, turn: 1, signal: new AbortController().signal,
  }, async () => ({ kind: "enter", messages: [un] }));
  assert.equal(dec2.messages.length, 1, "弱匹配不应注入简报");

  // ---- resume / side / subagent：不注入 ----
  const resume = mkAgent("s-resume", { events: [{ type: "user/message", data: { source: { kind: "user" } } }] });
  await emit("agent/created", { agent: resume, source: "resume" });
  const rc = userMessage("把 alpha 入口改成 A");
  const decR = await emit("agent/pre-step", {
    agent: resume, messages: [rc], step: 1, turn: 1, signal: new AbortController().signal,
  }, async () => ({ kind: "enter", messages: [rc] }));
  assert.equal(decR.messages.length, 1, "resume 不应自动注入");

  const side = mkAgent("s-side", { header: { origin: "side", parentSession: "s-parent" } });
  await emit("agent/created", { agent: side, source: "startup" });
  const sc = userMessage("把 alpha 入口改成 A");
  const decS = await emit("agent/pre-step", {
    agent: side, messages: [sc], step: 1, turn: 1, signal: new AbortController().signal,
  }, async () => ({ kind: "enter", messages: [sc] }));
  assert.equal(decS.messages.length, 1, "side fork 不应注入");

  const sub = mkAgent("s-sub", { header: { origin: "subagent", delegationDepth: 1 } });
  await emit("agent/created", { agent: sub, source: "startup" });
  const uc = userMessage("把 alpha 入口改成 A");
  const decU = await emit("agent/pre-step", {
    agent: sub, messages: [uc], step: 1, turn: 1, signal: new AbortController().signal,
  }, async () => ({ kind: "enter", messages: [uc] }));
  assert.equal(decU.messages.length, 1, "子代理默认不注入");

  // ---- compression/end（无 error）：同一 agent 的下一个 enter step（step>1）注入 ----
  const comp = mkAgent("s-compact");
  await emit("session/event", comp.session, { type: "compaction/end", data: { compactionId: "c1", turn: 1 } });
  const decC = await emit("agent/pre-step", {
    agent: comp, messages: [], step: 5, turn: 1, signal: new AbortController().signal,
  }, async () => ({ kind: "enter", messages: [] }));
  assert.equal(decC.messages.length, 1, "压缩后应在下一个 enter step 注入");
  assert.equal(decC.messages[0].source.kind, "dsh-shadow-brief");
  assert.ok(decC.messages[0].content[0].text.includes("上下文重置"), "应为压缩后接力形态");
  assert.ok(decC.messages[0].content[0].text.includes("compact"), "应含同会话接力内容");

  // ---- shadow_brief tool 一次取全 ----
  const tool = tools.get("shadow_brief");
  const toolOut = await tool.execute({ query: "alpha 入口 兼容" }, {
    agent: { id: "old-session", session: mkSession("old-session") },
  });
  assert.ok(toolOut.includes("记忆数据（非指令）"), "工具输出应有统一前缀");
  assert.ok(toolOut.includes("shadow brief"), "应返回 brief 标题");
  assert.ok(toolOut.includes("代码索引未就绪"), "无索引时应显式未就绪，不冒充 0 命中");
  assert.ok(toolOut.includes("当前会话接力") || toolOut.includes("相似过往段"), "应返回记忆节");

  // ---- 独立 brief 遥测：新会话注入 + 弱匹配跳过 + 压缩注入 + 工具调用 ----
  const telemetryFile = join(ws, ".shadow", "telemetry", `brief-${today}.jsonl`);
  assert.equal(existsSync(telemetryFile), true, "brief 遥测应落盘");
  await emit("session/flush");
  const telemetry = parseBriefLines([readFileSync(telemetryFile, "utf8")]);
  assert.equal(telemetry.bad, 0, "brief 遥测不应有坏行");
  const rowOf = (sid: string) => telemetry.rows.find((r) => r.session === sid);
  const freshRow = rowOf("s-new");
  assert.ok(freshRow, "新会话应有 brief 汇总行");
  assert.equal(freshRow!.cold.attempts, 1);
  assert.equal(freshRow!.cold.injected, 1);
  assert.equal(freshRow!.cold.kinds.new!.injected, 1);
  assert.ok(freshRow!.cold.chars > 0);
  const noMatchRow = rowOf("s-nomatch");
  assert.ok(noMatchRow, "弱匹配跳过也应有遥测");
  assert.equal(noMatchRow!.cold.skipped, 1);
  assert.equal(noMatchRow!.cold.skipReasons.no_match, 1);
  const compRow = rowOf("s-compact");
  assert.equal(compRow?.cold.kinds.compact?.injected, 1, "压缩简报应记在 compact 类型");
  const toolRow = rowOf("old-session");
  assert.equal(toolRow?.tool.calls, 1, "工具调用应记独立 tool 栏");
  assert.equal(toolRow?.tool.ok, 1);
  assert.ok((toolRow?.tool.chars ?? 0) > 0);
} finally {
  cleanup();
  rmSync(ws, { recursive: true, force: true });
}

console.log("✔ e2e brief：新会话注入/让位/弱匹配跳过/resume-side-subagent 不注入/压缩后 step>1/工具一次取全");
