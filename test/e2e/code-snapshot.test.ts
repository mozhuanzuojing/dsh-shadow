import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchCodeSnapshot, searchCodeIndexed } from "../../dist/engine/read/code-index.js";
import { realFs } from "../../dist/store/fs.js";

const dir = mkdtempSync(join(tmpdir(), "dsh-shadow-code-snap-"));
const ws = dir.replace(/\\/g, "/");
const indexPath = join(dir, ".shadow", "indexes", "code", "search-index.json");
try {
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "auth.ts"), "export function createSession(token) {\n  return token;\n}\n");
  writeFileSync(join(dir, "src", "labels.ts"), "// 认证模块的展示标签\nexport function authLabel() {\n  return \"认证\";\n}\n");
  const deps = { fs: realFs, ws };

  const before = await searchCodeSnapshot(deps, "createSession", 3);
  assert.equal(before.status, "unbuilt", "未建索引应显式 unbuilt");
  assert.equal(existsSync(indexPath), false, "只读快照不能创建索引文件");

  await searchCodeIndexed(deps, "createSession", { limit: 5 });
  assert.equal(existsSync(indexPath), true, "建索引后文件应存在");
  const ready = await searchCodeSnapshot(deps, "createSession", 3);
  assert.equal(ready.status, "ready");
  assert.ok(ready.hits.length > 0, "应返回命中");
  assert.ok(ready.hits[0]!.rel.includes("src/auth.ts"), ready.hits[0]!.rel);
  assert.ok(ready.hits[0]!.snippet.includes("createSession"), ready.hits[0]!.snippet);
  const weak = await searchCodeSnapshot(deps, "认证无关", 3);
  assert.equal(weak.status, "ready");
  assert.equal(weak.hits.length, 0, "只命中一个常见词不应返回（弱匹配过滤）");
  const strong = await searchCodeSnapshot(deps, "认证 return", 3);
  assert.ok(strong.hits.length > 0, "命中两个词的查询仍应返回");
  const oneIdentifier = await searchCodeSnapshot(deps, "authLabel", 3);
  assert.ok(oneIdentifier.hits.length > 0, "单个强 ASCII 标识符仍应返回");

  // 改文件但不刷新：快照不应看到新符号，也不应改索引 mtime
  const mtime = statSync(indexPath).mtimeMs;
  writeFileSync(join(dir, "src", "auth.ts"), "export function createSession(token) {\n  return token;\n}\nexport function rotateToken() { return 2; }\n");
  const stale = await searchCodeSnapshot(deps, "rotateToken", 3);
  assert.equal(stale.status, "ready");
  assert.equal(stale.hits.length, 0, "只读快照不刷新，不应看到未索引的新符号");
  assert.equal(statSync(indexPath).mtimeMs, mtime, "只读快照不应写索引文件");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log("✔ e2e code snapshot：未建 unbuilt 不落盘 / 已建可查 / 不刷新不写索引 / 弱匹配过滤");
