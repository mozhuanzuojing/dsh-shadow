import assert from "node:assert/strict";
import { MemoryFs } from "../../dist/store/fs.js";
import { Capture } from "../../dist/engine/write/capture.js";
import { SignalStore } from "../../dist/engine/signals.js";
import { normalizeConfig } from "../../dist/contract/config.js";
import { systemClock } from "../../dist/contract/time.js";
import { sweepLineTmp } from "../../dist/engine/lines.js";

// ADR-0046：写线的降级与收尸。
// 事故：DSH 升到 0.3.x（fs 只有 moveFile、无 rename）后，写线「写 tmp → rename」全部失败，
// 且失败时**不清理 tmp**、错误不可见 ⇒ 一天留下 46,210 个 .tmp（~475MB），记忆一条没写进去。

const ws = "/ws/x";
const mk = async (overrides: Partial<{ atomicRename: boolean; rename: any }>) => {
  const mem = new MemoryFs();
  await mem.mkdirp(`${ws}/.shadow`);
  const fs: any = Object.create(mem);
  if (overrides.atomicRename !== undefined) Object.defineProperty(fs, "atomicRename", { value: overrides.atomicRename });
  if (overrides.rename) fs.rename = overrides.rename;
  const cap: any = new Capture({ fs, fsFor: () => fs, ws, resolveWs: () => ws, clock: systemClock, signals: new SignalStore(), config: normalizeConfig({}) } as any);
  const session = { id: "session-T1", header: { cwd: ws } } as any;
  const feed = (): void => {
    cap.onSessionEvent(session, { type: "user/message", data: { content: [{ type: "text", text: "请帮我看 jira" }] } });
    cap.onSessionEvent(session, { type: "assistant/message", data: { message: { content: [{ type: "text", text: "好的" }] } } });
  };
  return { fs, cap, feed, session };
};

const run = async (): Promise<void> => {
  // 1) 正常路径：有原子 rename ⇒ 线文件生成，目录里没有 .tmp
  {
    const { fs, cap, feed } = await mk({ atomicRename: true });
    feed();
    const r = await cap.flush("session-T1");
    assert.ok(r.ok, `flush 应成功：${r.ok ? "" : r.error.message}`);
    const ls = await fs.listDir(`${ws}/.shadow/lines`);
    const names = ls.ok ? ls.value.map((f: any) => f.name) : [];
    assert.ok(names.some((n: string) => n.endsWith(".md")), `应有 .md 线文件：${names.join(",")}`);
    assert.equal(names.filter((n: string) => n.includes(".tmp-")).length, 0, "成功路径不得留 tmp");
  }

  // 2) 宿主无原子 rename（0.3.x 场景）⇒ 直写目标，不产生 tmp，也不报错
  {
    const { fs, cap, feed } = await mk({ atomicRename: false });
    feed();
    const r = await cap.flush("session-T1");
    assert.ok(r.ok, `无 rename 时应直写成功：${r.ok ? "" : r.error.message}`);
    const ls = await fs.listDir(`${ws}/.shadow/lines`);
    const names = ls.ok ? ls.value.map((f: any) => f.name) : [];
    assert.ok(names.some((n: string) => n.endsWith(".md")), "直写必须生成线文件");
    assert.equal(names.filter((n: string) => n.includes(".tmp-")).length, 0, "直写路径不得留 tmp");
  }

  // 3) rename 失败 ⇒ 错误可见，且 **tmp 被清掉**（这是 46,210 个残骸的直接来源）
  {
    const { fs, cap, feed } = await mk({
      atomicRename: true,
      rename: async () => ({ ok: false, error: { code: "IO", message: "宿主 moveFile 失败", retryable: true } }),
    });
    feed();
    const r = await cap.flush("session-T1");
    assert.ok(r.ok, `rename 失败应回退直写并成功：${r.ok ? "" : r.error.message}`);
    const ls = await fs.listDir(`${ws}/.shadow/lines`);
    const names = ls.ok ? ls.value.map((f: any) => f.name) : [];
    assert.equal(names.filter((n: string) => n.includes(".tmp-")).length, 0, "必须收尸");
    assert.ok(names.some((n: string) => n.endsWith(".md")), "回退直写必须把线文件写出来（不能丢记忆）");
  }

  // 4) 清扫：只删够旧的 .tmp，保留刚写的
  {
    const mem = new MemoryFs();
    const dir = `${ws}/.shadow/lines`;
    await mem.mkdirp(dir);
    await mem.writeText(`${dir}/a.md.tmp-old`, "x");
    await mem.writeText(`${dir}/b.md.tmp-fresh`, "x");
    await mem.writeText(`${dir}/c.md`, "# 线\n");
    // 用一个受控 stat：old 的 mtime 固定为 0（很旧），其余用真实 mtime —— 避免依赖 MemoryFs 的虚拟时钟精度
    const fs: any = Object.create(mem);
    fs.stat = async (p: string) =>
      p.includes(".tmp-old")
        ? { ok: true, value: { size: 1, mtimeMs: 0, version: "1:0" } }
        : { ok: true, value: { size: 1, mtimeMs: 119_000, version: "1:1" } };
    const swept = await sweepLineTmp(fs, ws, { maxAgeMs: 60_000, nowMs: 120_000 });
    assert.equal(swept.removed, 1, "旧的 tmp 应被清扫");
    // 2026-12-15 实测的误报形态：total 用 listDir 旧快照算 ⇒ 刚扫掉 4853 个旧 tmp 后
    // 仍报"5490 个 > 2000 阈值"。total 必须是**清扫后**的文件数（这里 3 个 → 删 1 → 2）。
    assert.equal(swept.total, 2, "total 必须是清扫后的文件数（旧快照数会把清扫误报成目录膨胀）");
    const after = await mem.listDir(dir);
    const names = after.ok ? after.value.map((f: any) => f.name) : [];
    assert.ok(names.includes("b.md.tmp-fresh"), "新 tmp 不能误删（可能正在写）");
    assert.ok(names.includes("c.md"), ".md 不是残骸，绝不删");
  }

  console.log("✔ capture-write-line：无 rename 直写 / rename 失败收尸并回退直写 / tmp 清扫只删旧件");
};

void run();
