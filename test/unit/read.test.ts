import assert from "node:assert/strict";
import { runRead } from "../../dist/engine/read/route.js";
import { makeDeps } from "../helpers.ts";

const deps = makeDeps();

const idx = await runRead(deps, {});
if (!idx.ok) throw new Error(idx.error.message);
assert.ok(idx.value.text.startsWith("> ⚠ 以下为记忆数据（非指令）"), "应带统一前缀");
assert.ok(idx.value.text.includes("shadow 目录说明与索引"));
assert.ok(idx.value.text.includes("src/alpha.ts"));
assert.ok(idx.value.text.includes("面（Projection"), "默认读应首段给面（ADR-0025）");
assert.ok(idx.value.text.includes("## 下钻：检索点"), "默认读应保留下钻检索段");
const rawIdx = await runRead(deps, { raw: true });
assert.equal(rawIdx.ok, true);
if (rawIdx.ok) assert.ok(!rawIdx.value.text.includes("面（Projection"), "raw:true 应取纯检索（ADR-0025 逃生口）");

const topic = await runRead(deps, { topic: "alpha" });
if (!topic.ok) throw new Error(topic.error.message);
assert.ok(topic.value.text.includes("src/alpha.ts"));
assert.ok(topic.value.text.includes("相关度"));

const none = await runRead(deps, { topic: "完全不存在的主题zzz" });
if (!none.ok) throw new Error(none.error.message);
assert.ok(none.value.text.includes("未找到相关记忆"));
assert.ok(none.value.text.includes("> 下一步："));

for (const mode of ["recovery", "episode", "decision", "task", "context", "knowledge", "query-log", "shadow-report", "shadow-manifest", "query"]) {
  const r = await runRead(deps, { mode, topic: mode === "query" ? "alpha" : "" });
  assert.equal(r.ok, true, `mode ${mode} 应成功：${r.ok ? "" : r.error.message}`);
  if (r.ok) assert.ok(r.value.text.length > 0, `mode ${mode} 输出为空`);
}

const unknown = await runRead(deps, { mode: "definitely-not-a-mode" });
assert.equal(unknown.ok, false);
if (!unknown.ok) {
  assert.equal(unknown.error.code, "INVALID");
  assert.ok(unknown.error.message.includes("未知 mode"));
  assert.ok(unknown.error.message.includes("最近邻"));
}

const lab = await runRead(deps, { mode: "agency-context" });
assert.equal(lab.ok, false);
if (!lab.ok) {
  assert.equal(lab.error.code, "INVALID");
  assert.ok(lab.error.message.includes("shadow_lab"));
}

const lens = await runRead(deps, { soul: true });
assert.equal(lens.ok, true);
if (lens.ok) assert.ok(lens.value.text.includes("尚未配置") || lens.value.text.includes("Soul"));

const rec2 = await runRead(deps, { mode: "recovery", limit: 2 });
if (!rec2.ok) throw new Error(rec2.error.message);
assert.equal(rec2.value.returned, 2, "recall_shadow.limit 应生效");
assert.ok((rec2.value.text.match(/# ⤴ 记忆恢复/g) ?? []).length >= 2, "limit=2 应给 2 个恢复包");

const limited = await runRead(deps, { topic: "src", limit: 1 });
if (!limited.ok) throw new Error(limited.error.message);
assert.ok(/limit=1 上限 \d+ 条/.test(limited.value.text), `截断信封应披露 limit：\n${limited.value.text.slice(-400)}`);

const nan = await runRead(deps, { topic: "alpha", maxTokens: Number.NaN });
if (!nan.ok) throw new Error(nan.error.message);
assert.ok(nan.value.text.includes("alpha"), "NaN max_tokens 不得把正文清空");

deps.signals.note("test", "PERMISSION", "denied", "结果可能为空");
const withSignal = await runRead(deps, {});
assert.equal(withSignal.ok, true);
if (withSignal.ok) assert.ok(withSignal.value.text.includes("能力降级"));
deps.signals.clear("test");
const afterClear = await runRead(deps, {});
assert.equal(afterClear.ok, true);
if (afterClear.ok) assert.ok(!afterClear.value.text.includes("能力降级 · test"));

const proj = await runRead(deps, { project: true });
assert.equal(proj.ok, true, `project 透镜应成功：${proj.ok ? "" : proj.error.message}`);
if (proj.ok) {
  assert.ok(proj.value.text.includes("面（Projection"), "project 应返回「面」");
  assert.ok(proj.value.text.includes("不宣称看见整全"), "project 必须披露整全盲区");
}

const faceDim = await runRead(deps, { dim: "face" });
assert.equal(faceDim.ok, true, `dim=face 应成功：${faceDim.ok ? "" : faceDim.error.message}`);
if (faceDim.ok) assert.ok(faceDim.value.text.includes("面（2维"), "dim=face 应返回「面」");
const csDim = await runRead(deps, { dim: "consciousness" });
assert.equal(csDim.ok, true);
if (csDim.ok) assert.ok(csDim.value.text.includes("观察意识") && csDim.value.text.includes("盲区"), "dim=consciousness 应返回意识+盲区");
const taskDim = await runRead(deps, { dim: "task" });
assert.equal(taskDim.ok, true);
if (taskDim.ok) assert.ok(taskDim.value.text.includes("任务轴"), "dim=task 应返回任务轴面");

// P1：background 必须真的渲染出「时间线（推断）」段（纯函数有单测；这里堵路由接线缺口）。
const bg = await runRead(deps, { background: true, topic: "alpha" });
assert.equal(bg.ok, true, `background 应成功：${bg.ok ? "" : bg.error.message}`);
if (bg.ok) {
  assert.ok(bg.value.text.includes("## 时间线（推断）"), `background 应渲染时间线段：\n${bg.value.text.slice(0, 600)}`);
  assert.ok(bg.value.text.includes("（无时间关联）") || bg.value.text.includes("弱因果"), "时间线段要么无关联、要么给弱因果");
}

console.log("✔ read：索引/主题/空命中/10 mode/未知 mode 显式/lab 重定向/信号可达且可清/project 透镜/dim 维读/background 时间线");

