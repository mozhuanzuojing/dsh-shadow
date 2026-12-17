import assert from "node:assert/strict";
import { ALL_MODES, CORE_MODES, LAB_MODES, nearestModes } from "../../dist/contract/modes.js";
import { makeCoreTools } from "../../dist/surface/tools.js";
import { schemaChars } from "../../dist/contract/schema.js";

const tools = makeCoreTools(async () => {
  throw new Error("schema test must not execute");
});

const read = tools.find((t) => t.name === "read_shadow")!;
const recall = tools.find((t) => t.name === "recall_shadow")!;
const query = tools.find((t) => t.name === "shadow_query")!;
const toolset = tools.find((t) => t.name === "shadow_toolset")!;
const similar = tools.find((t) => t.name === "recall_similar")!;
const code = tools.find((t) => t.name === "search_code")!;
const promote = tools.find((t) => t.name === "shadow_promote")!;
const review = tools.find((t) => t.name === "shadow_review")!;
const brief = tools.find((t) => t.name === "shadow_brief")!;

assert.equal(Object.keys(read.parameters.properties).length, 19);
assert.equal(Object.keys(recall.parameters.properties).length, 2);
assert.equal(Object.keys(query.parameters.properties).length, 3);
assert.equal(Object.keys(toolset.parameters.properties).length, 4);
assert.ok(promote, "应注册 shadow_promote");
assert.equal(Object.keys(promote.parameters.properties).length, 7);
assert.ok(review, "应注册 shadow_review");
assert.equal(Object.keys(review.parameters.properties).length, 7);
assert.ok(similar, "应注册 recall_similar");
assert.equal(Object.keys(similar.parameters.properties).length, 2);
assert.ok(code, "应注册 search_code");
assert.equal(Object.keys(code.parameters.properties).length, 2);
assert.ok(brief, "应注册 shadow_brief");
assert.equal(Object.keys(brief.parameters.properties).length, 3);

for (const k of ["topic", "entry", "mode", "limit", "max_tokens", "debug", "raw", "soul", "taste", "experience", "judgment", "verifyEvidence", "facts", "project", "dim"]) {
  assert.ok(k in read.parameters.properties, `missing read param ${k}`);
}
for (const k of ["asOf", "observer", "kg", "identity", "context", "claim"]) {
  assert.ok(!(k in read.parameters.properties), `${k} 应移入 lab`);
}

assert.equal(CORE_MODES.length, 10);
assert.equal(LAB_MODES.length, 51);
assert.equal(ALL_MODES.length, 62);

const total = tools.reduce((n, t) => n + schemaChars(t), 0);
// 预算随能力增长：ADR-0044 新增 shadow_promote（+5 参数）后从 6000 抬到 6600；不得再无声抬高。
// 预算随能力增长：ADR-0045 新增 shadow_review、promote 增 provider/model（+2）后从 6600 抬到 7200；不得再无声抬高。
// 预算随能力增长：冷启动简报方案新增 shadow_brief（3 参数）后从 7200 抬到 7800；不得再无声抬高。
assert.ok(total <= 7800, `core schema 应 ≤7800 字符，实际 ${total}`);

const near = nearestModes("recovry");
assert.ok(near.includes("recovery"), `nearest 应含 recovery：${near.join(",")}`);

console.log(`✔ schema：read=15 recall=2 query=3 toolset=4 similar=2 search_code=2 brief=3 · core schema ${total} 字符 · modes 62 (10+1+51)`);



