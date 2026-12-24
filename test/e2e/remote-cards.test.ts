import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../../dist/index.js";
import { realFs } from "../../dist/store/fs.js";
import { systemClock } from "../../dist/contract/time.js";
import { atomText } from "../helpers.ts";

const local = mkdtempSync(join(tmpdir(), "dsh-shadow-remote-cards-")).replace(/\\/g, "/");
const FAKE = "//wsl.localhost/fake/remote-ws";
const today = systemClock.today();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const atomsDir = join(local, ".shadow", "atoms");
const linesDir = join(local, ".shadow", "lines");
mkdirSync(atomsDir, { recursive: true });
mkdirSync(linesDir, { recursive: true });

// 主记忆：能生成 auto-recall 卡片的 alpha 决策。
writeFileSync(
  join(atomsDir, `${today}--100000-src-alpha.md`),
  atomText({
    date: today,
    entry: "src/alpha.ts",
    agent: "old-session",
    user: "把 alpha 入口改成 A，必须保持兼容",
    summary: "把 alpha 入口改成 A",
    decisions: [{ text: "采用兼容方案 A", source: "user" }],
    materials: ["src/alpha.ts"],
    time: "100000",
  }),
);
// 填充 atom：让“每轮全量读”足够慢，旧实现会在 await 内读穿 60 个文件。
for (let i = 0; i < 60; i++) {
  writeFileSync(
    join(atomsDir, `${today}--10${String(i).padStart(4, "0")}-filler-${i}.md`),
    atomText({ entry: `src/filler-${i}.ts`, date: today, time: `10${String(i).padStart(4, "0")}`, summary: `filler ${i}` }),
  );
}
// 无关会话的线文件：旧 findOpenLineOnDisk 会把它们逐个读一遍。
for (let i = 0; i < 30; i++) {
  writeFileSync(join(linesDir, `${today}--0900${String(i).padStart(2, "0")}--other-session-${i}--entry-${i}.md`), "unrelated\n");
}

let atomReads = 0;
let lineReads = 0;
const pathOf = (t: any): string => String(t?.displayPath ?? t?.targetKey ?? t);
const toLocal = (t: any): string => {
  const p = pathOf(t).replace(/\\/g, "/");
  if (p === FAKE) return local;
  if (p.startsWith(`${FAKE}/`)) return local + p.slice(FAKE.length);
  return p;
};
const unwrap = (r: any): any => {
  if (r && typeof r === "object" && "ok" in r) {
    if (!r.ok) throw Object.assign(new Error(r.error.message), { code: r.error.code });
    return r.value;
  }
  return r;
};
// 模拟桌面宿主 fs 契约 + 9P 慢读：每次读 atom/line 文件 40ms。
const slowFs = {
  async resolve(p: string) {
    return { displayPath: String(p), targetKey: String(p) };
  },
  async readText(t: any) {
    const p = toLocal(t);
    if (p.includes("/.shadow/atoms/")) atomReads += 1;
    if (p.includes("/.shadow/lines/")) lineReads += 1;
    if (p.includes("/.shadow/atoms/") || p.includes("/.shadow/lines/")) await sleep(40);
    return String(unwrap(await realFs.readText(p)) ?? "");
  },
  async writeText(t: any, text: string) {
    return unwrap(await realFs.writeText(toLocal(t), text));
  },
  async appendText(t: any, text: string) {
    return unwrap(await realFs.appendText(toLocal(t), text));
  },
  async listDir(t: any) {
    const entries = unwrap(await realFs.listDir(toLocal(t))) as any[];
    return entries.map((e) => ({ name: e.name, type: e.type === "dir" ? "directory" : e.type, size: e.size, version: e.version }));
  },
  async stat(t: any) {
    return unwrap(await realFs.stat(toLocal(t)));
  },
  async rename(a: any, b: any) {
    return unwrap(await realFs.rename(toLocal(a), toLocal(b)));
  },
  async unlink(t: any) {
    return unwrap(await realFs.unlink(toLocal(t)));
  },
  async mkdirp(t: any) {
    return unwrap(await realFs.mkdirp(toLocal(t)));
  },
};

const handlers = new Map<string, Function[]>();
const contexts = new Map<string, any>();
const tools = new Map<string, any>();
const agents = new Map<string, any>();
const services: any = {
  tools: { register: (def: any) => tools.set(def.name, def) },
  systemPrompt: { context: (def: any) => contexts.set(def.name, def) },
  agents: { get: (id: string) => agents.get(id), currentInitiator: () => null },
  sandboxPolicy: { resolve: () => ({ mode: "danger-full-access", workspaceRoot: FAKE }) },
  fs: slowFs,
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

const cleanup = apply(ctx, { capture: { summary: "deterministic", unit: "line" }, discovery: { auto: false } });
try {
  const session: any = { id: "s-remote-cards", header: { cwd: FAKE }, surface: { nodes: [] }, snapshotEvents: () => [] };
  const agent: any = { id: "s-remote-cards", session };
  agents.set(agent.id, agent);

  await emit("session/event", session, {
    type: "user/message",
    data: { role: "user", content: [{ type: "text", text: "把 alpha 入口改成 A" }], source: { kind: "user" } },
  });
  await emit("fs/observed", { displayPath: `${FAKE}/src/alpha.ts` }, {}, { agent });

  atomReads = 0;
  lineReads = 0;
  const t0 = Date.now();
  await emit("agent/turn-stopping", { agent });
  const elapsed = Date.now() - t0;

  // 反向断言：turn-stopping 不得在 await 路径全量读 atoms，也不得读无关会话的线。
  assert.ok(elapsed < 1500, `turn-stopping 被远端读阻塞：${elapsed}ms（应 <1500ms）`);
  assert.ok(atomReads <= 5, `turn-stopping await 内读了 ${atomReads} 个 atom（应 0；全量重读会后移后台）`);
  assert.equal(lineReads, 0, "按 session/entry 文件名筛选后，不应读取无关会话的线文件");

  // 功能不丢：后台刷新完成后，下一步的 auto-recall 仍能拿到提示。
  const auto = contexts.get("dsh-shadow:auto-recall");
  assert.ok(auto, "auto-recall context 应注册");
  let hint = "";
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    hint = auto.text({ agent });
    if (hint.includes("自动召回")) break;
    await sleep(50);
  }
  assert.ok(hint.includes("自动召回"), `后台刷新后应有 auto-recall 提示；实际=${hint.slice(0, 200)}`);
  assert.ok(atomReads >= 60, `后台刷新应完成全量读取（实际 atomReads=${atomReads}）`);

  // TTL 内复用：再收尾一次不应再触发全量读。
  atomReads = 0;
  lineReads = 0;
  const t1 = Date.now();
  await emit("agent/turn-stopping", { agent });
  const elapsed2 = Date.now() - t1;
  assert.ok(elapsed2 < 500, `TTL 内二次 turn-stopping 应快速返回：${elapsed2}ms`);
  await sleep(150);
  assert.equal(atomReads, 0, "TTL 内不得重新全量读 atoms");
} finally {
  cleanup();
  // 给后台刷新一点时间收尾，避免清理后仍有写盘。
  await sleep(100);
  rmSync(local, { recursive: true, force: true });
}

console.log("✔ e2e remote：远端 turn-stopping 不阻塞全量读、后台单飞刷新、TTL 复用、按名筛线");
