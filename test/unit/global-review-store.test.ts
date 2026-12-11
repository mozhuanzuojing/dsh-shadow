import assert from "node:assert/strict";
import { promoteGlobal, reviewGlobal, readGlobalEntries, visibleGlobalEntries } from "../../dist/store/global-memory.js";
import { MemoryFs } from "../../dist/store/fs.js";

// ADR-0045 store 层：写入即可见（0 票）→ 延迟评审 → 全部低分剔除 / 2 高分锁定。
// 关键断言都是「反向」的：错实现必须失败（自评被收、锁后还能改判、全低仍可见…）。

const HOME = "/home";
const deps = (fs: MemoryFs, nowIso = "2026-12-12T00:00:00.000Z") => ({ fs, home: HOME, now: () => new Date(nowIso) });
const author = { provider: "deepseek", model: "v4.1-flash" };
const other = (model: string) => ({ provider: "deepseek", model });
const base = {
  entry: "jira 能力入口",
  // verify 里的绝对路径必须放行：它是可执行入口（P1 修复）
  text: "jira 走本机 provider：providers.mts ensure jira（exit 0 即可用），查询用 jira-bridge",
  kind: "capability" as const,
  verify: "node D:\\project\\local-workbench\\scripts\\providers.mts ensure jira",
  reason: "入口命令跨工作区恒真；参数差异留各工作区",
  source: { workspace: "/ws/a" },
  author,
};

const run = async (): Promise<void> => {
  const fs = new MemoryFs();
  const w = await promoteGlobal(deps(fs), base);
  assert.ok(w.ok, `写入应成功：${w.ok ? "" : w.error.message}`);
  assert.equal(w.value.entry.verdict?.status, "unreviewed", "新条目 0 票 = unreviewed（先写先可见）");
  assert.equal(w.value.entry.verify?.includes("D:\\project"), true, "verify 允许绝对路径");
  const listed0 = await readGlobalEntries(deps(fs));
  const vis0 = visibleGlobalEntries(listed0.ok ? listed0.value.entries : []);
  assert.equal(vis0.length, 1, "0 票也可见（延迟判断，不设 pending）");

  // 作者自评：拒收（PERMISSION），且不落票
  const self = await reviewGlobal(deps(fs), { key: w.value.entry.key, by: author, score: 5, note: "我写的当然好" });
  assert.equal(self.ok, false, "作者自评必须失败");
  assert.equal(self.ok ? "" : self.error.code, "PERMISSION");

  // 无评语：拒收（INVALID）
  const noNote = await reviewGlobal(deps(fs), { key: w.value.entry.key, by: other("m1"), score: 5, note: " " });
  assert.equal(noNote.ok, false);
  assert.equal(noNote.ok ? "" : noNote.error.code, "INVALID");

  // 唯一一票是低分 ⇒ **全部低分** ⇒ retracted（口径按字面：全部已收票都低就剔除，不设"最低票数"）
  const low1 = await reviewGlobal(deps(fs), { key: w.value.entry.key, by: other("m1"), score: 1, note: "本机特有，别的工作区没有这个脚本" });
  assert.ok(low1.ok);
  assert.equal(low1.value.verdict.status, "retracted");
  assert.ok(low1.value.entry.retractedAt, "撤回时间要留证");
  assert.equal(visibleGlobalEntries([low1.value.entry]).length, 0, "全部低分才不可见");

  // 同模型再评：覆盖而非累加（仍是 1 票）
  const low1b = await reviewGlobal(deps(fs), { key: w.value.entry.key, by: other("m1"), score: 2, note: "改判：确实不通用" });
  assert.ok(low1b.ok);
  assert.equal(low1b.value.entry.scores?.length, 1, "同一 provider+model 只算一票");
  assert.equal(low1b.value.verdict.status, "retracted", "仍全低");

  // 有区域支持（≥T_LOW）⇒ 重新可见（求同存异：一个区域反对不算否决，一票支持即保留）
  const back = await reviewGlobal(deps(fs), { key: w.value.entry.key, by: other("m2"), score: 3, note: "我们确实这么用，只是参数不同" });
  assert.ok(back.ok);
  assert.equal(back.value.verdict.status, "tentative", "有非低分票 ⇒ 不再全低");
  assert.equal(visibleGlobalEntries([back.value.entry]).length, 1, "有支持票即保留可见");

  // 高分翻案：另一条的路径 —— 1 高 + 1 高 ⇒ 锁定，之后不再接受评审
  const fs2 = new MemoryFs();
  const w2 = await promoteGlobal(deps(fs2), { ...base, entry: "9222 调试 Chrome" });
  assert.ok(w2.ok);
  const h1 = await reviewGlobal(deps(fs2), { key: w2.value.entry.key, by: other("m1"), score: 4, note: "我们也这么用" });
  assert.ok(h1.ok);
  assert.equal(h1.value.verdict.status, "tentative", "一票高分不够锁");
  const h2 = await reviewGlobal(deps(fs2), { key: w2.value.entry.key, by: other("m2"), score: 5, note: "跨区一致" });
  assert.ok(h2.ok);
  assert.equal(h2.value.verdict.status, "locked", "2 个高分即锁定");
  assert.equal(h2.value.verdict.lockedBy?.length, 2, "锁定要留证是哪两票");
  const after = await reviewGlobal(deps(fs2), { key: w2.value.entry.key, by: other("m3"), score: 1, note: "后到的反对" });
  assert.equal(after.ok, false, "锁定后不再接受评审");
  assert.equal(after.ok ? "" : after.error.code, "CONFLICT");

  // 「低分被判不合理 ⇒ 标记为通过」（终局）
  const fs3 = new MemoryFs();
  const w3 = await promoteGlobal(deps(fs3), { ...base, entry: "低分驳回测试", kind: "convention", verify: undefined });
  assert.ok(w3.ok);
  const bad = await reviewGlobal(deps(fs3), { key: w3.value.entry.key, by: other("m1"), score: 1, note: "这机器上没见过" });
  assert.ok(bad.ok);
  assert.equal(bad.value.verdict.status, "retracted", "唯一一票是低分 ⇒ 全低 ⇒ 剔除");
  const dismissBad = await reviewGlobal(deps(fs3), { key: w3.value.entry.key, by: other("m2"), score: 0, action: "dismiss", target: "deepseek/m1", note: "他在另一台机器，这条对本机成立" });
  assert.ok(dismissBad.ok, `判不合理应成功：${dismissBad.ok ? "" : dismissBad.error.message}`);
  assert.equal(dismissBad.value.verdict.status, "passed", "低分被判不合理 ⇒ 标记为通过");
  assert.equal(visibleGlobalEntries([dismissBad.value.entry]).length, 1, "通过后必须可见");
  const afterPass = await reviewGlobal(deps(fs3), { key: w3.value.entry.key, by: other("m9"), score: 1, note: "我还是反对" });
  assert.equal(afterPass.ok, false, "通过=终局，不再接受评审");
  // 自判自己的票：拒收
  const fs4 = new MemoryFs();
  const w4 = await promoteGlobal(deps(fs4), { ...base, entry: "自判测试", kind: "convention", verify: undefined });
  assert.ok(w4.ok);
  await reviewGlobal(deps(fs4), { key: w4.value.entry.key, by: other("m1"), score: 2, note: "低" });
  const selfDismiss = await reviewGlobal(deps(fs4), { key: w4.value.entry.key, by: other("m1"), score: 0, action: "dismiss", target: "deepseek/m1", note: "我撤回" });
  assert.equal(selfDismiss.ok, false, "不能自己判定自己的票不合理");

  console.log("✔ global-review-store：先写先可见 / verify 放行绝对路径 / 自评与无评语拒收 / 同模型只算一票 / 全低才剔除 / 2 高锁定后不再改判 / 低分可判不合理⇒通过");
};

void run();



