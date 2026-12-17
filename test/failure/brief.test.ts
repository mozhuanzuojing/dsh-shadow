import assert from "node:assert/strict";
import { err } from "../../dist/contract/outcome.js";
import { normalizeConfig } from "../../dist/contract/config.js";
import { MemoryFs } from "../../dist/store/fs.js";
import { loadBriefSnapshotLight } from "../../dist/engine/brief/snapshot.js";
import { runBriefTool } from "../../dist/engine/brief/run.js";
import { BriefTracker, flushBriefTracker } from "../../dist/engine/telemetry/brief.js";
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
assert.equal(tool.ok, true, "工具必须按节降级：记忆节失败仍返回代码/证据，不得整次空/假成功");
if (tool.ok) {
  assert.match(tool.value.text, /记忆读取失败（PERMISSION）/, "记忆读失败必须显式标在输出里");
  assert.match(tool.value.text, /## 3\. 代码定位/, "代码节仍应返回");
  assert.match(tool.value.text, /## 4\. 证据与缺口/, "证据节仍应返回");
}

// 索引存在但读不到 meta：预载必须失败（不把未知 meta 当全 active）。
const localWs = "C:/ws";
const badIndex = new MemoryFs({
  ...Object.fromEntries(Object.entries(seedCorpus()).map(([k, v]) => [k.replace(/^\/ws/, localWs), v])),
  [`${localWs}/.shadow/indexes/index.sqlite`]: "not a sqlite database",
});
const metaBad = await loadBriefSnapshotLight({
  fs: badIndex,
  ws: localWs,
  config: normalizeConfig({ shadowRoot: localWs }),
  now: new Date("2026-09-06T12:00:00"),
});
assert.equal(metaBad.ok, false, "索引存在但 meta 不可读时必须显式失败，不能按空 meta 出简报");

// 遥测写失败必须由 helper 返回给组合根，不得空 catch 吞掉。
class DenyTelemetryFs extends MemoryFs {
  override async appendText(p: string, text: string) {
    if (p.includes(".shadow/telemetry")) return err("PERMISSION", "telemetry denied", { path: p }) as never;
    return super.appendText(p, text);
  }
}
const tr = new BriefTracker();
tr.noteColdAttempt("s1", WS, "new");
tr.noteTool("s1", WS, true, 100);
const failFs = new DenyTelemetryFs(seedCorpus());
const failures = await flushBriefTracker(tr, new Map([["s1", failFs]]), "2026-12-17");
assert.equal(failures.length, 1, "遥测写失败应返回失败项");
assert.equal(failures[0]!.code, "PERMISSION");

const empty = await runBriefTool(makeDeps(), { query: "   " });
assert.equal(empty.ok, false, "空 query 应显式参数错误");

console.log("✔ failure brief：atoms 读失败显式 / 工具按节降级 / meta 不可读失败 / 遥测失败可见 / 空 query 校验");
