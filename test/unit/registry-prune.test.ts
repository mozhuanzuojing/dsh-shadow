import assert from "node:assert/strict";
import { pruneRegistryTmp } from "../../dist/store/registry.js";

/**
 * 回归：账本目录里的 `.tmp` 残骸要被清掉，但**不能误删**：
 * - 只删 `*.tmp`（`.json` 是账本本体）；
 * - 只删够旧的（新鲜的可能是别的进程正在写的临时文件）；
 * - unlink 失败/列目录失败不抛（best-effort），并把失败计数交出来。
 *
 * 背景（2026-12-15 实测）：`HostFs` 的 deleteFile/moveFile 漏传 sandboxPolicy ⇒ 宿主按默认策略
 * 拒绝删除工作区外的文件 ⇒ 每次自注册在 `~/.dsh-shadow/roots` 留一个 `.tmp`（7 个残骸）。
 * 根因已修（两处补上 policy）；这层兜底保证"宿主策略再变也不至于单调增长"。
 */

const NOW = 10 * 3_600_000;
const HOUR = 3_600_000;

const fakeFs = (seed: Array<{ name: string; mtimeMs: number }>, opts: { unlinkFails?: boolean; listFails?: boolean } = {}) => {
  const removed: string[] = [];
  const fs: any = {
    async listDir() {
      if (opts.listFails) return { ok: false, error: { code: "IO", message: "boom" } };
      return { ok: true, value: seed.map((f) => ({ name: f.name, type: "file" as const })) };
    },
    async stat(p: string) {
      const name = String(p).split("/").pop();
      const hit = seed.find((f) => f.name === name);
      if (!hit) return { ok: false, error: { code: "NOT_FOUND", message: "gone" } };
      return { ok: true, value: { size: 1, mtimeMs: hit.mtimeMs } };
    },
    async unlink(p: string) {
      if (opts.unlinkFails) return { ok: false, error: { code: "PERMISSION", message: "denied" } };
      removed.push(String(p));
      return { ok: true, value: undefined };
    },
  };
  return { fs, removed };
};

// 1) 旧的删、新的留、.json 一律不碰
{
  const { fs, removed } = fakeFs([
    { name: "old.tmp", mtimeMs: NOW - 2 * HOUR },
    { name: "fresh.tmp", mtimeMs: NOW - 5 * 60_000 },
    { name: "abcdef0123456789.json", mtimeMs: NOW - 2 * HOUR },
  ]);
  const r = await pruneRegistryTmp({ fs, home: "/home/u" }, { maxAgeMs: HOUR, nowMs: NOW });
  assert.equal(r.removed, 1, "只该删 1 个过期 .tmp");
  assert.equal(r.kept, 1, "新鲜的 .tmp 必须留着（可能有人正在写）");
  assert.equal(r.errors, 0);
  assert.equal(removed.length, 1);
  assert.match(removed[0], /old\.tmp$/, "删的必须是那个旧的");
}

// 2) 删不掉时：计数 + 不抛（这就是 2026-12-15 的真实场景）
{
  const { fs } = fakeFs([{ name: "old.tmp", mtimeMs: NOW - 2 * HOUR }], { unlinkFails: true });
  const r = await pruneRegistryTmp({ fs, home: "/home/u" }, { maxAgeMs: HOUR, nowMs: NOW });
  assert.equal(r.removed, 0);
  assert.equal(r.errors, 1, "删不掉必须计数（否则残骸静默增长）");
}

// 3) 列目录失败：全 0，不抛
{
  const { fs } = fakeFs([], { listFails: true });
  const r = await pruneRegistryTmp({ fs, home: "/home/u" }, { maxAgeMs: HOUR, nowMs: NOW });
  assert.deepEqual(r, { removed: 0, kept: 0, errors: 0 });
}

// 4) 阈值下限：传 0 也要被夹到 ≥60s（不许把"刚写的"当残骸删掉）
{
  const { fs, removed } = fakeFs([{ name: "just-now.tmp", mtimeMs: NOW - 10_000 }]);
  const r = await pruneRegistryTmp({ fs, home: "/home/u" }, { maxAgeMs: 0, nowMs: NOW });
  assert.equal(r.removed, 0, "10s 前的临时文件不该被 0ms 阈值删掉");
  assert.equal(removed.length, 0);
}

console.log("✔ registry-prune：只删过期 .tmp、新鲜/账本不动、删不掉计数、列目录失败不抛、阈值有下限");
