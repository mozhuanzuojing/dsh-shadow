import assert from "node:assert/strict";
import { HostFs } from "../../dist/store/host-fs.js";

// 1) 服务未就绪：返回 UNAVAILABLE，而不是悄悄读 node:fs
{
  const fs = new HostFs(() => undefined);
  const r = await fs.readText("/x");
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error.code, "UNAVAILABLE");
  assert.equal(await fs.exists("/x"), false);
}

// 2) 宿主 stat 对缺失返回 undefined：必须当 NOT_FOUND（不能把“不存在”当 size=0 的存在）
{
  const raw = {
    resolve: async (p: string) => ({ displayPath: p }),
    stat: async () => undefined,
    readText: async () => "",
    listDir: async () => [],
  };
  const fs = new HostFs(raw);
  assert.equal(await fs.exists("/missing"), false);
  const st = await fs.stat("/missing");
  assert.equal(st.ok, false);
  if (!st.ok) assert.equal(st.error.code, "NOT_FOUND");
}

// 3) 惰性服务：先无、后就绪
{
  let raw: any;
  const fs = new HostFs(() => raw);
  const before = await fs.readText("/x");
  assert.equal(before.ok, false);
  raw = { resolve: async (p: string) => ({ displayPath: p }), readText: async () => "hello" };
  const after = await fs.readText("/x");
  assert.equal(after.ok, true);
  if (after.ok) assert.equal(after.value, "hello");
  assert.equal(fs.atomicRename, false);
}

// 4) 宿主无 rename：退化为 copy→回读校验→unlink，不声称原子但必须可用
{
  const files = new Map<string, string>();
  const raw = {
    resolve: async (p: string) => ({ displayPath: p }),
    readText: async (t: any) => {
      const p = t.displayPath;
      if (!files.has(p)) throw new Error(`ENOENT: ${p}`);
      return files.get(p)!;
    },
    writeText: async (t: any, text: string) => {
      files.set(t.displayPath, text);
      return { size: text.length };
    },
    unlink: async (t: any) => {
      if (!files.delete(t.displayPath)) throw new Error(`ENOENT: ${t.displayPath}`);
    },
    listDir: async () => [],
  };
  const fs = new HostFs(raw);
  files.set("/a", "hello");
  const r = await fs.rename("/a", "/b");
  assert.equal(r.ok, true);
  assert.equal(files.has("/a"), false, "源必须删除");
  assert.equal(files.get("/b"), "hello", "目标内容必须回读一致");
  assert.equal(fs.atomicRename, false, "fallback 不能把 rename 宣称为原子");
  const missing = await fs.rename("/missing", "/c");
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.error.code, "NOT_FOUND");
}

// 5) DSH 0.3.x 形态：fs 契约只有 moveFile / deleteFile（没有 rename / unlink / mkdirp）。
//    必须走契约方法；否则 canUnlink=false 会让归档永远不删热文件，rename 会在复制后报错、留下重复。
{
  const files = new Map<string, string>([["/a", "hello"]]);
  const calls: string[] = [];
  const raw = {
    resolve: async (p: string) => ({ displayPath: p }),
    readText: async (t: any) => {
      if (!files.has(t.displayPath)) throw new Error(`ENOENT: ${t.displayPath}`);
      return files.get(t.displayPath)!;
    },
    writeText: async (t: any, text: string) => {
      files.set(t.displayPath, text);
      return { size: text.length };
    },
    moveFile: async (a: any, b: any) => {
      calls.push(`moveFile ${a.displayPath}->${b.displayPath}`);
      if (!files.has(a.displayPath)) throw new Error(`FS_NOT_FOUND: ${a.displayPath}`);
      files.set(b.displayPath, files.get(a.displayPath)!);
      files.delete(a.displayPath);
      return {
        sourceBefore: "hello",
        destination: { operation: "create", version: "v1", before: null, after: "hello" },
        sourceDeleted: true,
      };
    },
    deleteFile: async (t: any) => {
      calls.push(`deleteFile ${t.displayPath}`);
      if (!files.delete(t.displayPath)) throw new Error(`FS_NOT_FOUND: ${t.displayPath}`);
      return { before: "x" };
    },
    listDir: async () => [],
  };
  const fs = new HostFs(raw);
  assert.equal(fs.canUnlink, true, "deleteFile 必须算作可删（否则归档永远不删热文件）");
  assert.equal(fs.atomicRename, true, "moveFile 必须算作可改名");
  const moved = await fs.rename("/a", "/b");
  assert.equal(moved.ok, true);
  assert.equal(files.get("/b"), "hello", "目标内容必须等于源");
  assert.equal(files.has("/a"), false, "源必须删除");
  assert.ok(calls.some((c) => c.startsWith("moveFile")), "必须调用 moveFile，而不是 copy+unlink");
  const removed = await fs.unlink("/b");
  assert.equal(removed.ok, true);
  assert.ok(calls.some((c) => c.startsWith("deleteFile")), "必须调用 deleteFile");

  // 6) moveFile 发布目标但保留源 ⇒ 不能报成功（否则同一条线会既在热区又在归档里）
  files.set("/c", "x");
  const partial = new HostFs({
    ...raw,
    moveFile: async (_a: any, b: any) => {
      files.set(b.displayPath, "x");
      return {
        sourceBefore: null,
        destination: {},
        sourceDeleted: false,
        sourceFailure: { code: "FS_PERMISSION_DENIED", message: "denied" },
      };
    },
  });
  const half = await partial.rename("/c", "/d");
  assert.equal(half.ok, false, "源未删除必须显式失败");
  if (!half.ok) assert.match(half.error.message, /保留源/);
}

// 7) sandboxPolicy 必须按契约位置转发：moveFile 第 5 参、deleteFile 第 4 参。
// 2026-12-15 实测漏传的后果：写入带 policy（允许）、删除没带（宿主用默认策略 ⇒ 工作区外 EACCES），
// 于是每次自注册都在 ~/.dsh-shadow/roots 留一个 .tmp，日志写"已复制但删除源失败（无权访问）"。
{
  const policy = { mode: "danger-full-access", workspaceRoot: "D:/project/dsh1" };
  const seen: any[][] = [];
  const raw = {
    resolve: async (p: string) => ({ displayPath: p }),
    readText: async () => "",
    writeText: async () => ({ size: 0 }),
    listDir: async () => [],
    moveFile: async (...args: any[]) => {
      seen.push(args);
      return { sourceBefore: null, destination: {}, sourceDeleted: true };
    },
    deleteFile: async (...args: any[]) => {
      seen.push(args);
      return { before: "" };
    },
  };
  const fs = new HostFs(raw, policy);
  const moved = await fs.rename("/a", "/b");
  assert.equal(moved.ok, true);
  assert.equal(seen[0].length >= 5, true, "moveFile 必须收到 5 个参数（options/signal/policy）");
  assert.deepEqual(seen[0][4], policy, "moveFile 第 5 参必须是 sandboxPolicy（漏传 ⇒ 删源被默认策略拒绝）");

  const removed = await fs.unlink("/a");
  assert.equal(removed.ok, true);
  assert.equal(seen[1].length >= 4, true, "deleteFile 必须收到 4 个参数（expected/signal/policy）");
  assert.deepEqual(seen[1][3], policy, "deleteFile 第 4 参必须是 sandboxPolicy（漏传 ⇒ 工作区外删不掉）");
}

// 8) **行为级**：模拟 rc.2 的默认策略——"没带 sandboxPolicy 就拒绝删除"。
// 这是 2026-12-15 "能写不能删" 的最小复现：带 policy 必成、不带必 PERMISSION。
// 比"参数位置"更硬：即使将来契约换来换去，这条也会在插件真的删不掉东西时红。
{
  const policy = { mode: "danger-full-access", workspaceRoot: "D:/project/dsh1" };
  const policyEnforcingHost = {
    resolve: async (p: string) => ({ displayPath: p }),
    readText: async () => "",
    writeText: async () => ({ size: 0 }),
    listDir: async () => [],
    deleteFile: async (_t: any, _e?: any, _s?: any, pol?: any) => {
      if (!pol) throw new Error("EACCES: permission denied");
      return { before: "" };
    },
  };
  const okWith = await new HostFs(policyEnforcingHost, policy).unlink("/outside/x.tmp");
  assert.equal(okWith.ok, true, "带 sandboxPolicy 的删除必须被宿主接受");
  const without = await new HostFs(policyEnforcingHost).unlink("/outside/x.tmp");
  assert.equal(without.ok, false, "不带 policy 时宿主拒绝（这正是 2026-12-15 的真实现象）");
  if (!without.ok) assert.equal(without.error.code, "PERMISSION");
}

console.log(
  "✔ host-fs：未就绪 UNAVAILABLE、stat=undefined→NOT_FOUND、惰性就绪、无 rename 时 copy+verify+unlink、" +
    "0.3.x moveFile/deleteFile 契约、部分成功不报成功、sandboxPolicy 位置正确、" +
    "无 policy 则删不掉（行为级复现）",
);
