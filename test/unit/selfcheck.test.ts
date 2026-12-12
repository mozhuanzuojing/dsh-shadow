import assert from "node:assert/strict";
import { MemoryFs } from "../../dist/store/fs.js";
import { buildSelfCheck, renderSelfCheckLine } from "../../dist/engine/selfcheck.js";
import { noteOrphanTmp, resetOrphanTmpWrites } from "../../dist/store/fs.js";

// ADR-0047：自检把「记忆有没有在工作」变成可读数据，事故判据必须是**机器可判**的：
// 残骸在涨 / 落盘全失败 / 目录臃肿 / 宿主能力位不支持 —— 任一命中就不能是 ok。

const ws = "/ws/x";
const dir = `${ws}/.shadow/lines`;
const now = new Date("2026-12-12T12:00:00Z");

const mk = async (files: Record<string, string>, caps: { atomicRename?: boolean; canUnlink?: boolean } = {}) => {
  const mem = new MemoryFs();
  await mem.mkdirp(dir);
  for (const [name, text] of Object.entries(files)) await mem.writeText(`${dir}/${name}`, text);
  const fs: any = Object.create(mem);
  if (caps.atomicRename === false) Object.defineProperty(fs, "atomicRename", { value: false });
  if (caps.canUnlink === false) Object.defineProperty(fs, "canUnlink", { value: false });
  return fs;
};

const run = async (): Promise<void> => {
  // 1) 健康：有线、无残骸 ⇒ ok
  {
    const fs = await mk({ "a.md": "# 线\n", "b.md": "# 线\n" });
    const r = await buildSelfCheck({ fs, ws, now, flush: { ok: 5, fail: 0 } });
    assert.ok(r.ok);
    assert.equal(r.value.verdict, "ok", `应 ok：${r.value.reasons.join("；")}`);
    assert.equal(r.value.lines.md, 2);
    assert.equal(r.value.lines.tmp, 0);
    assert.ok(renderSelfCheckLine(r.value).includes("tmp=0"));
  }

  // 2) 有 .tmp 残骸 ⇒ fail（这是「写失败但没人知道」的直接指纹）
  {
    const fs = await mk({ "a.md": "# 线\n", "a.md.tmp-1-abc": "x", "a.md.tmp-2-def": "x" });
    const r = await buildSelfCheck({ fs, ws, now });
    assert.ok(r.ok);
    assert.equal(r.value.verdict, "fail");
    assert.equal(r.value.lines.tmp, 2);
    assert.ok(r.value.reasons.some((x) => x.includes("残骸")), "要说清是残骸");
  }

  // 3) 本进程落盘 0 成功 / N 失败 ⇒ fail（比残骸更早的信号）
  {
    const fs = await mk({ "a.md": "# 线\n" });
    const r = await buildSelfCheck({ fs, ws, now, flush: { ok: 0, fail: 3, lastError: "UNAVAILABLE: fs 服务未就绪" } });
    assert.ok(r.ok);
    assert.equal(r.value.verdict, "fail");
    assert.ok(r.value.reasons.some((x) => x.includes("落盘 0 成功")), "要点名落盘失败");
  }

  // 4) 宿主没有 unlink ⇒ warn（删除类能力降级，但写入可能正常）
  {
    const fs = await mk({ "a.md": "# 线\n" }, { canUnlink: false });
    const r = await buildSelfCheck({ fs, ws, now, flush: { ok: 1, fail: 0 } });
    assert.ok(r.ok);
    assert.equal(r.value.verdict, "warn");
    assert.equal(r.value.capabilities.canUnlink, false);
    assert.ok(r.value.reasons.some((x) => x.includes("unlink")));
  }

  // 5) 目录 >2000 条目 ⇒ warn（变慢的结构性原因）
  {
    const files: Record<string, string> = {};
    for (let i = 0; i < 2005; i++) files[`l${i}.md`] = "# 线\n";
    const fs = await mk(files);
    const r = await buildSelfCheck({ fs, ws, now, flush: { ok: 1, fail: 0 } });
    assert.ok(r.ok);
    assert.equal(r.value.verdict, "warn");
    assert.ok(r.value.reasons.some((x) => x.includes("条目")), "要点名目录规模");
  }

  // 6) 自检单要落盘（可离线看，不依赖内存 signals）
  {
    const fs = await mk({ "a.md": "# 线\n" });
    const r = await buildSelfCheck({ fs, ws, now, flush: { ok: 1, fail: 0 } });
    assert.ok(r.ok);
    const saved = await fs.readText(`${ws}/.shadow/indexes/selfcheck.json`);
    assert.ok(saved.ok, "自检单应写到 .shadow/indexes/selfcheck.json");
    assert.ok(saved.value.includes('"verdict"'));
  }

  // 7) 空 ws ⇒ 明确报错（不假装成功）
  {
    const fs = new MemoryFs();
    const r = await buildSelfCheck({ fs, ws: "  ", now });
    assert.equal(r.ok, false);
  }

  // 8) 本进程说写成功、目录里却没有线 ⇒ warn（写到了别处）
  {
    const mem = new MemoryFs();
    const fs: any = Object.create(mem);
    const r = await buildSelfCheck({ fs, ws: "/ws/empty", now, flush: { ok: 2, fail: 0 } });
    assert.ok(r.ok);
    assert.equal(r.value.verdict, "warn");
    assert.ok(r.value.reasons.some((x) => x.includes("没有任何线文件")));
  }

  // 9) 临时文件回收失败计数 >0 ⇒ warn（宿主 unlink/deleteFile 未生效的指纹）
  {
    const fs = await mk({ "a.md": "# 线\n" });
    resetOrphanTmpWrites();
    noteOrphanTmp();
    const r = await buildSelfCheck({ fs, ws, now });
    assert.ok(r.ok);
    assert.equal(r.value.orphans, 1);
    assert.equal(r.value.verdict, "warn");
    assert.ok(r.value.reasons.some((x) => x.includes("回收失败")));
    resetOrphanTmpWrites();
  }

  console.log("✔ selfcheck：健康 / 残骸⇒fail / 落盘全失败⇒fail / 无 unlink⇒warn / 目录臃肿⇒warn / 落盘自检单 / 空 ws 报错 / 写过却无线⇒warn / 回收失败⇒warn");
};

void run();
