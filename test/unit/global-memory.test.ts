import assert from "node:assert/strict";
import {
  promoteGlobal,
  readGlobalEntries,
  renderGlobalHit,
  validatePromotion,
  slugKey,
  MAX_ENTRIES,
} from "../../dist/store/global-memory.js";
import { MemoryFs } from "../../dist/store/fs.js";

// ADR-0044：L0 全局记忆 —— 模型判断后写入（不设人工闸），但机械护栏必须挡住最坏情况。
// 判据：① 不得含工作区绝对路径 ② capability 必须带 verify ③ 同 key 合并不追加 ④ 有界淘汰 ⑤ 拒收要可见

const HOME = "/home";
const deps = (fs: MemoryFs, nowIso = "2026-12-12T00:00:00.000Z") => ({ fs, home: HOME, now: () => new Date(nowIso) });
const base = {
  entry: "jira 能力入口",
  text: "jira 走本机 provider：providers.mts ensure jira（exit 0 即可用），查询用 jira-bridge",
  kind: "capability" as const,
  verify: "node scripts/providers.mts ensure jira",
  reason: "入口与端口跨工作区恒真，且不依赖任何具体仓库路径",
  source: { workspace: "/ws/a" },
};

const run = async (): Promise<void> => {
  // 1) 正常写入：capability + verify
  const fs = new MemoryFs();
  const w = await promoteGlobal(deps(fs), base);
  assert.ok(w.ok, "合法条目应写入");
  assert.equal(w.value.action, "created");
  assert.ok(w.value.entry.key.length > 0);
  const listed = await readGlobalEntries(deps(fs));
  assert.ok(listed.ok && listed.value.entries.length === 1);
  assert.equal(listed.value.entries[0]!.decidedBy, "model", "授权口径=模型判断（记录在案）");

  // 2) 同 entry 再写 = 合并更新，不产生副本
  const w2 = await promoteGlobal(deps(fs, "2026-12-12T01:00:00.000Z"), { ...base, text: `${base.text}；端口 3435` });
  assert.ok(w2.ok && w2.value.action === "merged");
  const listed2 = await readGlobalEntries(deps(fs));
  assert.ok(listed2.ok && listed2.value.entries.length === 1, "同 key 不得追加副本");
  assert.ok(listed2.value.entries[0]!.text.includes("3435"), "合并后取新内容");

  // 3) 护栏：工作区绝对路径拒收（L0 离开工作区就失真）
  const badPath = validatePromotion({ ...base, entry: "补丁盘", text: "补丁盘在 D:\\U8\\u8-20260630\\补丁-2026", kind: "convention" });
  assert.ok(badPath.some((p) => p.includes("绝对路径")), `应拒绝绝对路径：${badPath.join("；")}`);
  const badWsl = validatePromotion({ ...base, entry: "wsl 路径", text: "记忆在 /home/g/project/x/.shadow", kind: "convention" });
  assert.ok(badWsl.some((p) => p.includes("绝对路径")));
  const rejected = await promoteGlobal(deps(new MemoryFs()), { ...base, entry: "带路径", text: "见 D:\\project\\x", kind: "convention" });
  assert.equal(rejected.ok, false, "拒收必须失败（不静默写）");

  // 4) 护栏：capability 缺 verify 拒收（否则会腐烂成传说）
  const noVerify = validatePromotion({ ...base, verify: undefined });
  assert.ok(noVerify.some((p) => p.includes("verify")), "capability 缺 verify 应拒收");
  const conventionOk = validatePromotion({ ...base, kind: "convention", verify: undefined });
  assert.equal(conventionOk.length, 0, "convention 不强制 verify");

  // 5) 空字段一律拒收（数据不完整就该报错）
  assert.ok(validatePromotion({ ...base, entry: "" }).some((p) => p.includes("entry")));
  assert.ok(validatePromotion({ ...base, text: "  " }).some((p) => p.includes("text")));
  assert.ok(validatePromotion({ ...base, reason: "" }).some((p) => p.includes("reason")));

  // 6) 有界：超过 MAX_ENTRIES 时按 updatedAt 淘汰最旧
  const fsBulk = new MemoryFs();
  for (let i = 0; i < MAX_ENTRIES + 3; i++) {
    const at = new Date(Date.UTC(2026, 11, 12, 0, 0, i)).toISOString();
    await promoteGlobal(deps(fsBulk, at), {
      ...base,
      entry: `批量条目 ${i}`,
      text: `批量条目 ${i} 的内容`,
      kind: "convention",
      verify: undefined,
    });
  }
  const bulk = await readGlobalEntries(deps(fsBulk));
  assert.ok(bulk.ok && bulk.value.entries.length <= MAX_ENTRIES, `应被容量约束（实际 ${bulk.ok ? bulk.value.entries.length : "?"}）`);

  // 7) 渲染：带 kind 与 verify，便于当场复核
  const line = renderGlobalHit(w.ok ? w.value.entry : ({} as never));
  assert.ok(line.includes("[L0 全局·capability·未复核]") && line.includes("验证："), `渲染应带评审状态与 verify：${line}`);

  console.log("✔ global-memory：模型判断可写 / 同key合并 / 拒收绝对路径与缺verify / 空字段报错 / 有界淘汰 / 渲染带verify");
  void slugKey;
};

void run();

