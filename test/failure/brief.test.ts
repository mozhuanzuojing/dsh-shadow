import assert from "node:assert/strict";
import { err } from "../../dist/contract/outcome.js";
import { normalizeConfig } from "../../dist/contract/config.js";
import { MemoryFs } from "../../dist/store/fs.js";
import { loadBriefSnapshotLight } from "../../dist/engine/brief/snapshot.js";
import { runBriefTool } from "../../dist/engine/brief/run.js";
import { makeDeps, seedCorpus, WS } from "../helpers.ts";

class NoAtomsFs extends MemoryFs {
  override async listDir(p: string) {
    if (p.includes(".shadow/atoms")) return err("PERMISSION", "denied", { path: p }) as never;
    return super.listDir(p);
  }
}

const denied = await loadBriefSnapshotLight({
  fs: new NoAtomsFs(seedCorpus()),
  ws: WS,
  config: normalizeConfig({ shadowRoot: WS }),
  now: new Date("2026-09-06T12:00:00"),
});
assert.equal(denied.ok, false, "atoms 目录读失败必须显式失败，不是空快照");
if (!denied.ok) assert.equal(denied.error.code, "PERMISSION");

const deps = makeDeps();
deps.loadAtoms = async () => err("PERMISSION", "read denied", { path: ".shadow/atoms" });
const tool = await runBriefTool(deps, { query: "alpha" });
assert.equal(tool.ok, false, "快照载入失败时工具必须失败，不冒充无记忆");
if (!tool.ok) assert.equal(tool.error.code, "PERMISSION");

const empty = await runBriefTool(makeDeps(), { query: "   " });
assert.equal(empty.ok, false, "空 query 应显式参数错误");

console.log("✔ failure brief：atoms 读失败显式 / 工具不冒充无记忆 / 空 query 校验");
