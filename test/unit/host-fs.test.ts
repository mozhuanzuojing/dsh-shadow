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

console.log(
  "✔ host-fs：未就绪 UNAVAILABLE、stat=undefined→NOT_FOUND、惰性就绪、无 rename 时 copy+verify+unlink、" +
    "0.3.x moveFile/deleteFile 契约、部分成功不报成功",
);
