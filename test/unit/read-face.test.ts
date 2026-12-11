import assert from "node:assert/strict";
import { loadMemoryFace, withLines } from "../../dist/engine/read/face.js";
import { runRead } from "../../dist/engine/read/route.js";
import { buildLineFiles } from "../../dist/engine/lines.js";
import { parseAtom } from "../../dist/domain/parse.js";
import { fixedClock } from "../../dist/contract/time.js";
import { normalizeConfig } from "../../dist/contract/config.js";
import { SignalStore } from "../../dist/engine/signals.js";
import { MemoryFs } from "../../dist/store/fs.js";
import type { ParsedAtom } from "../../dist/contract/types.js";
import type { ReadDeps } from "../../dist/engine/read/types.js";

// engine/read/face.ts：读面唯一实现（atoms ∪ lines）。
// 之前这条口径散在三处各写一遍（index.ts 手并 / cross.ts 自算 / route.ts 兜底只读 atoms），
// 于每新增一条读路径就重犯一次。这里锁三件事：并集、预算、以及「兜底路径也看得见线」。

const WS = "/ws";

const doc = (entry: string, date: string, hhmmss: string, user: string): string =>
  [
    `# ${entry}`,
    "",
    "> 完整线索",
    `> 坐标：locus(${WS}) · when(${date} ${hhmmss.slice(0, 2)}:${hhmmss.slice(2, 4)}:${hhmmss.slice(4, 6)}) · soul(default) · role(default) · intent(capture)`,
    "> 摘要：测试点",
    "> 项目：ws",
    "> Agent：session-x",
    "",
    `- [${hhmmss.slice(0, 2)}:${hhmmss.slice(2, 4)}:${hhmmss.slice(4, 6)}] [${entry}] 用户：${user}`,
    "",
  ].join("\n");

const atomOf = (entry: string, date: string, hhmmss: string, user: string): ParsedAtom =>
  parseAtom(doc(entry, date, hhmmss, user), `.shadow/atoms/${date}--${hhmmss}-${entry}.md`, `${date}--${hhmmss}-${entry}.md`);

const lineOf = (a: ParsedAtom): { rel: string; text: string } => buildLineFiles([a], 60)[0]!;

const deps = (fs: MemoryFs): ReadDeps => ({
  fs,
  ws: WS,
  config: normalizeConfig({ shadowRoot: WS }),
  clock: fixedClock("2026-12-12T12:00:00"),
  signals: new SignalStore(),
});

const run = async (): Promise<void> => {
  // 1) 并集：atoms ∪ lines；同正文的线点不与 atom 双计（unionByRel 的去重口径）
  const a1 = atomOf("src/alpha", "2026-12-01", "090000", "把 alpha 入口改成 A");
  const a2 = atomOf("docs/todo", "2026-12-02", "100000", "整理 todo 清单");
  const l1 = lineOf(a1); // 与 a1 同正文的派生线
  const l2 = lineOf(a2); // 只在线上（v3 只写线的根）
  const fs1 = new MemoryFs({
    [`${WS}/.shadow/atoms/2026-12-01--090000-src-alpha.md`]: a1.body,
    [`${WS}/${l1.rel}`]: l1.text,
  });
  const face1 = await withLines(fs1, WS, [a1]);
  assert.equal(face1.fromAtoms, 1);
  assert.equal(face1.fromLines, 1);
  assert.equal(face1.atoms.length, 1, "同正文的线点不得与 atom 双计");
  assert.deepEqual(face1.lineErrors, [], "健康线不应报错");

  const fsUnion = new MemoryFs({
    [`${WS}/${l1.rel}`]: l1.text,
    [`${WS}/${l2.rel}`]: l2.text,
  });
  const faceAll = await loadMemoryFace(fsUnion, WS);
  assert.equal(faceAll.ok, true);
  if (faceAll.ok) {
    assert.equal(faceAll.value.fromAtoms, 0, "只写线的根（v3 默认）没有 atoms");
    assert.equal(faceAll.value.atoms.length, 2, "两条线点都应在读面里");
  }

  // 2) 预算：atomCap 只取最近 N 个 atom；lineTailFiles 只读最近 N 个线文件
  const aOld = atomOf("old", "2026-11-01", "090000", "旧记忆");
  const aNew = atomOf("new", "2026-12-03", "090000", "新记忆");
  const lineOld = lineOf(atomOf("line-old", "2026-12-01", "090000", "12-01 的线"));
  const lineNew = lineOf(atomOf("line-new", "2026-12-03", "110000", "12-03 的线"));
  const fs2 = new MemoryFs({
    [`${WS}/.shadow/atoms/2026-11-01--090000-old.md`]: aOld.body,
    [`${WS}/.shadow/atoms/2026-12-03--090000-new.md`]: aNew.body,
    [`${WS}/${lineOld.rel}`]: lineOld.text,
    [`${WS}/${lineNew.rel}`]: lineNew.text,
  });
  const capped = await loadMemoryFace(fs2, WS, { atomCap: 1 });
  assert.equal(capped.ok, true);
  if (capped.ok) {
    assert.equal(capped.value.fromAtoms, 1, "atomCap 应只取最近 1 个 atom");
    assert.ok(capped.value.atoms.some((x) => x.body.includes("新记忆")), "应取最近的 atom");
    assert.ok(!capped.value.atoms.some((x) => x.body.includes("旧记忆")), "更老的 atom 应被窗口裁掉");
  }
  const tailed = await loadMemoryFace(fs2, WS, { lineTailFiles: 1 });
  assert.equal(tailed.ok, true);
  if (tailed.ok) {
    assert.equal(tailed.value.fromLines, 1, "lineTailFiles=1 只读最近 1 个线文件");
    assert.ok(tailed.value.atoms.some((x) => x.body.includes("12-03 的线")), "应读最新的那个线文件");
    assert.ok(!tailed.value.atoms.some((x) => x.body.includes("12-01 的线")), "更老的线文件应被窗口裁掉");
  }

  // 3) 兜底入口（没有注入 loadAtoms：测试/CLI）：runRead 也必须看得见只在线里的记录。
  //    修复前 route 的这条路径只读 atoms ⇒ 同一工作区在两条入口上有两套「记忆」。
  const onlyLine = lineOf(atomOf("u8", "2026-12-11", "225340", "过滤 tcp port 9001 and host 10.164.46.249，复现一次白屏"));
  const fs3 = new MemoryFs({ [`${WS}/${onlyLine.rel}`]: onlyLine.text });
  const r = await runRead(deps(fs3), { topic: "9001 端口" });
  assert.equal(r.ok, true, r.ok ? "" : r.error.message);
  if (r.ok) {
    assert.ok(r.value.matched >= 1, `兜底路径应命中线里的记录（matched=${r.value.matched}）`);
    assert.ok(r.value.text.includes("9001"), "命中内容应看到端口号");
  }

  console.log("✔ read-face：atoms ∪ lines 唯一实现 · 同正文不双计 · atomCap/lineTailFiles 生效 · 兜底路径也读线");
};

void run();
