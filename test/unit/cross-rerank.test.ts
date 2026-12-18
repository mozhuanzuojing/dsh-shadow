import assert from "node:assert/strict";
import { crossWorkspaceRecall, clearCrossCache } from "../../dist/engine/read/cross.js";
import { clearRerankCache } from "../../dist/engine/read/cross-rerank.js";
import { normalizeConfig } from "../../dist/contract/config.js";
import { SignalStore } from "../../dist/engine/signals.js";
import { MemoryFs } from "../../dist/store/fs.js";
import type { ReadDeps } from "../../dist/engine/read/types.js";

const atom = (title: string, body: string): string =>
  [
    `# ${title}`,
    "",
    "> 完整线索",
    "> 坐标：locus(/other/lb) · when(2026-12-11 14:10:33) · soul(default) · role(default) · intent(capture)",
    "> 项目：lb",
    "",
    `- [14:10:33] [lb] 我：${body}`,
    "",
  ].join("\n");

const deps = (seed: Record<string, string>): ReadDeps => ({
  fs: new MemoryFs(seed),
  ws: "/ws",
  config: normalizeConfig({
    memoryRoots: [{ root: "/other/rerank", label: "r" }],
    discovery: { registryHome: "/nohome" },
  }),
  clock: { now: () => new Date("2026-12-18T12:00:00"), today: () => "2026-12-18" } as ReadDeps["clock"],
  signals: new SignalStore(),
});

const seed: Record<string, string> = {
  "/other/rerank/.shadow/atoms/2026-12-01--100000-rerank--semantic.md": atom(
    "前端工作区",
    "Webapps-11.0 前端工作区，Vue2 组件与页面代码在这里",
  ),
  "/other/rerank/.shadow/atoms/2026-12-02--100000-rerank--lexical.md": atom(
    "旧项目",
    "旧项目 看板页面代码，和当前工作无关",
  ),
  "/other/rerank/.shadow/atoms/2026-12-03--100000-rerank--middle.md": atom(
    "中间记录",
    "看板页面的一些中间说明材料",
  ),
};

const run = async (): Promise<void> => {
  const query = "看板页面代码";
  clearCrossCache();
  clearRerankCache();
  const lexical = await crossWorkspaceRecall(deps(seed), query);
  assert.equal(lexical.rerank, undefined, "未传 embedder 时不应声称语义重排");
  assert.ok(lexical.hits[0]!.atom.rel.includes("--lexical.md"), "词面基线应由字面命中的旧项目胜出");

  // 假语义 embedder：query 与 Webapps-11.0 同向；旧项目故意不同向（模型“只看概念”，不看字面词）。
  const fake = {
    id: "neural:fake-semantic",
    queryPrefix: "query: ",
    docPrefix: "passage: ",
    async embed(texts: string[]): Promise<number[][]> {
      return texts.map((t) => {
        if (t.includes("中间说明")) return [0, 0, 1];
        if (t.includes("旧项目")) return [0, 1, 0];
        if (t.includes("Webapps-11.0")) return [1, 0, 0];
        if (t.includes("看板")) return [1, 0, 0];
        return [0, 0, 1];
      });
    },
  };
  clearCrossCache();
  clearRerankCache();
  const semantic = await crossWorkspaceRecall(deps(seed), query, { embedders: [fake], perRoot: 3 });
  assert.equal(semantic.rerank?.used, true, "真语义 embedder 应启用第二路重排");
  assert.equal(semantic.rerank?.model, "neural:fake-semantic");
  assert.equal(semantic.rerank?.topN, 3);
  assert.equal(semantic.rerank?.guard, "top1", "语义重排必须有 top1 下限守卫");
  assert.equal(semantic.hits[0]!.atom.rel, lexical.hits[0]!.atom.rel, "top1 守卫：不得把 A 层 top1 挤下去");
  assert.equal(semantic.candidates[0]!.atom.rel, lexical.hits[0]!.atom.rel);
  assert.ok(
    semantic.hits.findIndex((h) => h.atom.rel.includes("--semantic.md")) <
      (await crossWorkspaceRecall(deps(seed), query, { perRoot: 3 })).hits.findIndex((h) => h.atom.rel.includes("--semantic.md")),
    "语义重排应把概念相符的 Webapps 记录在 top1 之外提前",
  );
  assert.equal(semantic.candidates[0]!.handle, semantic.hits[0]!.handle);
  assert.equal(semantic.candidates[0]!.semantic?.model, "neural:fake-semantic");
  assert.equal(typeof semantic.candidates[0]!.semantic?.cosine, "number");
  assert.ok(semantic.text.includes("重排：A 层词面 + 语义"), "输出应披露语义重排");
  assert.ok(semantic.text.includes("原文、句柄未改"), "guard 说明原文/句柄未改");
  assert.ok(semantic.text.includes("Webapps-11.0"), "仍输出原始记录内容/句柄");

  // 语义失败：必须回退 A 层词面顺序，且显式披露，不能静默变成“无重排”。
  const failing = {
    id: "neural:fake-fail",
    async embed(): Promise<number[][]> {
      throw new Error("fake boom");
    },
  };
  clearCrossCache();
  clearRerankCache();
  const fallback = await crossWorkspaceRecall(deps(seed), query, { embedders: [failing] });
  assert.equal(fallback.rerank?.used, false);
  assert.equal(fallback.rerank?.attempted, true);
  assert.match(fallback.rerank?.reason ?? "", /fake boom/);
  assert.equal(fallback.hits[0]!.atom.rel, lexical.hits[0]!.atom.rel, "失败时保持词面排序");
  assert.ok(fallback.text.includes("已回退 A 层词面排序"), "失败要显式披露回退");
  assert.ok(fallback.text.includes("原文、句柄未改"), "失败回退也要说明原文/句柄未改");
  assert.equal(fallback.candidates[0]!.semantic, undefined, "失败时不能挂语义分数");

  // 哈希向量不是语义：即使传进来也不能启用/标注成语义重排。
  const hash = {
    id: "local:hash-512",
    async embed(texts: string[]): Promise<number[][]> {
      return texts.map(() => [1, 0, 0]);
    },
  };
  clearCrossCache();
  clearRerankCache();
  const hashed = await crossWorkspaceRecall(deps(seed), query, { embedders: [hash] });
  assert.equal(hashed.rerank?.used, false, "hash 不得冒充语义重排");
  assert.equal(hashed.rerank?.attempted, false);
  assert.equal(hashed.hits[0]!.atom.rel, lexical.hits[0]!.atom.rel);

  // 超时守卫：慢模型不能拖住召回；到点立即回退 A 层，后台留下的向量供以后命中缓存。
  const slow = {
    id: "neural:fake-slow",
    async embed(texts: string[]): Promise<number[][]> {
      await new Promise((resolve) => setTimeout(resolve, 180));
      return texts.map(() => [1, 0, 0]);
    },
  };
  clearCrossCache();
  clearRerankCache();
  const t0 = Date.now();
  const timed = await crossWorkspaceRecall(deps(seed), query, { embedders: [slow], rerankTimeoutMs: 30 });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 150, `超时后应立即返回，实际 ${elapsed}ms`);
  assert.equal(timed.rerank?.used, false, "超时不能算语义成功");
  assert.equal(timed.rerank?.attempted, true);
  assert.equal(timed.rerank?.timedOut, true);
  assert.match(timed.rerank?.reason ?? "", /超时/);
  assert.equal(timed.hits[0]!.atom.rel, lexical.hits[0]!.atom.rel, "超时必须回退 A 层顺序");
  assert.ok(timed.text.includes("已回退 A 层词面排序"), "超时要显式披露回退");

  console.log("✔ cross-rerank：词面基线 · 语义第二路 RRF 重排 · 哈希拒绝 · 超时/失败回退 A 层并披露");
};

run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
