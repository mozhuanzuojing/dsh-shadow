import assert from "node:assert/strict";
import { cwdOf } from "../../dist/domain/session-cwd.js";

// ADR-0043：会话 cwd 的唯一口径 —— 活会话 > agent 缓存 > session 缓存。
// 这条判据存在的理由：读侧用活会话、写侧用缓存，两边不一致时会出现「记到 A、从 B 读」。

// 1) 活会话优先（宿主当前认定的值）
assert.equal(cwdOf("/ws/live", "/ws/agent", "/ws/session"), "/ws/live");

// 2) 没有活会话 ⇒ 用 agent 缓存（事件到达时的快照）
assert.equal(cwdOf(undefined, "/ws/agent", "/ws/session"), "/ws/agent");

// 3) 只有 session 缓存 ⇒ 用它
assert.equal(cwdOf(undefined, undefined, "/ws/session"), "/ws/session");

// 4) 空串/空白按「没有」处理（不把 "" 当合法 cwd）
assert.equal(cwdOf("", "  ", "/ws/session"), "/ws/session");
assert.equal(cwdOf("", "", ""), undefined);
assert.equal(cwdOf(undefined, undefined, undefined), undefined);

// 5) 非字符串一律忽略（宿主字段可能被别的东西占过）
assert.equal(cwdOf(42 as unknown as string, { x: 1 } as unknown as string, "/ws/ok"), "/ws/ok");

// 6) 前后空白被裁掉（同一路径的不同写法不该算两个工作区）
assert.equal(cwdOf(" D:\\project\\x "), "D:\\project\\x");

console.log("✔ session-cwd：活会话优先 / 缓存回落 / 空值按无 / 非字符串忽略 / 裁空白");
