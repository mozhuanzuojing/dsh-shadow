import assert from "node:assert/strict";
import { CROSS_NBEST_PER_ROOT, crossWorkspaceRecall, clearCrossCache, wantsDeepCrossScan } from "../../dist/engine/read/cross.js";
import { expandQueryTerms } from "../../dist/domain/bm25.js";
import { normalizeConfig } from "../../dist/contract/config.js";
import { SignalStore } from "../../dist/engine/signals.js";
import { MemoryFs } from "../../dist/store/fs.js";
import { parseAtom } from "../../dist/domain/parse.js";
import { buildLineFiles } from "../../dist/engine/lines.js";
import type { ReadDeps } from "../../dist/engine/read/types.js";

// ADR-0039/0040：跨工作区只读召回 —— 显式根 + 自动发现；命中必须点名来源根 + 回落句柄；
// 根不可用必须点名（ADR-0049）；默认态（既无显式根、账本也空）读路径一字不改。
// 测试一律把 registryHome 钉到假 home：否则会读到本机真实账本，变成环境相关。

const atom = (title: string, body: string): string =>
  [
    `# ${title}`,
    "",
    "> 完整线索",
    "> 坐标：locus(/other/lb) · when(2026-11-09 15:48:45) · soul(default) · role(default) · intent(capture)",
    "> 用户提示/决策：「jira 怎么访问」〔user〕",
    "> 决策：〔user〕用调试 Chrome + CDP，不用账号密码",
    "> 证据链：来源(动作·用户·决策) · 日期(2026-11-09) · 证据(jira-provider/README.md)",
    "> 概况：0 动作 · 1 用户消息 · 1 决策",
    "> 项目：lb",
    "> Agent：local-workbench",
    "> 目标：让别的会话也能查 jira",
    "> 摘要：jira 走本地 provider",
    "",
    `- [15:48:45] [jira-provider] 我：${body}`,
    "",
  ].join("\n");

const deps = (config = normalizeConfig({ discovery: { registryHome: "/nohome" } }), fs = new MemoryFs()): ReadDeps => ({
  fs,
  ws: "/ws",
  config,
  clock: { now: () => new Date("2026-12-10T00:00:00"), today: () => "2026-12-10" } as ReadDeps["clock"],
  signals: new SignalStore(),
});

const q = "jira 怎么访问";

const run = async (): Promise<void> => {
  // 1) 默认态：无 memoryRoots、账本为空 ⇒ 空串（读路径不变）
  clearCrossCache();
  const none = await crossWorkspaceRecall(deps(), q);
  assert.equal(none.text, "", "无根且账本为空时必须返回空串（默认态不变）");
  assert.equal(none.hits.length, 0);

  // 2) 显式根命中：跨根召回 + 点名来源根 + 回落句柄
  clearCrossCache();
  const fs = new MemoryFs({
    "/other/lb/.shadow/atoms/2026-11-09--154845-lb--gjxrxc.md": atom("jira 本地网关", "jira 用本地 provider 访问，走 x-caller-key"),
    "/other/lb/.shadow/atoms/2026-11-10--090000-lb--aaaaaa.md": atom("字体包", "字体授权与打包，跟 jira 无关"),
  });
  const hitDeps = deps(
    normalizeConfig({ memoryRoots: [{ root: "/other/lb", label: "lb" }], discovery: { registryHome: "/nohome" } }),
    fs,
  );
  const hit = await crossWorkspaceRecall(hitDeps, q);
  assert.ok(hit.text.includes("跨工作区记忆"), "应出现跨工作区段");
  assert.ok(hit.text.includes("[lb]"), "应点名来源根标签");
  assert.ok(hit.text.includes("lb::.shadow/atoms/"), "应带回落句柄 label::rel");
  assert.ok(hit.text.includes("显式 1"), "应披露根来源构成（显式 1）");
  assert.equal(hit.hits.length, 1, "每根默认只取 1 条");
  assert.ok(!hit.text.includes("字体包"), "不应把无关命中带出来");
  assert.equal(hit.unavailable.length, 0, "可读根不应进不可用名单");

  // 3) 无关查询 / 空查询：不注入（不让跨根成为噪声源）
  const miss = await crossWorkspaceRecall(hitDeps, "完全不存在zzz");
  assert.equal(miss.text, "", "零命中时应返回空串");
  const blank = await crossWorkspaceRecall(hitDeps, "   ");
  assert.equal(blank.text, "", "空查询应返回空串");

  // 4) 根不可用：必须点名（不许当成「没记忆」），并留能力降级信号
  clearCrossCache();
  const badDeps = deps(
    normalizeConfig({ memoryRoots: [{ root: "/nope", label: "gone" }], discovery: { registryHome: "/nohome" } }),
    new MemoryFs(),
  );
  const bad = await crossWorkspaceRecall(badDeps, q);
  assert.ok(bad.text.includes("根不可用"), "根不可用必须可见");
  assert.ok(bad.text.includes("gone"), "必须点名是哪个根");
  assert.ok(bad.text.includes("NOT_FOUND"), "必须给出错误码");
  assert.equal(bad.unavailable.length, 1);
  assert.ok(
    (badDeps.signals as SignalStore).active().some((s) => s.capability === "cross"),
    "根不可用应留 cross 能力信号（可见降级）",
  );

  // 5) 配置面：字符串条目补齐 label、坏条目进 warnings（不静默）
  const warnings: string[] = [];
  const cfg = normalizeConfig(
    { memoryRoots: ["D:\\project\\local-workbench", { root: "D:/project/local-workbench" }, "", 42 as unknown as string], discovery: { registryHome: "/nohome" } },
    warnings,
  );
  assert.equal(cfg.memoryRoots.length, 1, "重复根应去重");
  assert.equal(cfg.memoryRoots[0]!.label, "local-workbench", "label 缺省取路径末段");
  assert.ok(warnings.length >= 2, "坏条目/重复必须进 warnings，不静默");

  // 6) 自动发现（ADR-0040）：账本里有别人的根 ⇒ 不用配置也能召回
  clearCrossCache();
  const regFs = new MemoryFs({
    "/home/.dsh-shadow/registry.json": JSON.stringify({
      version: 1,
      updatedAt: "2026-12-09T00:00:00.000Z",
      entries: [{ root: "/ws/other", label: "other", lastSeenAt: "2026-12-09T00:00:00.000Z", source: "self" }],
    }),
    "/ws/other/.shadow/atoms/2026-11-09--154845-other--gjxrxc.md": atom("jira 本地网关", "jira 用本地 provider 访问，走 x-caller-key"),
  });
  const autoDeps = deps(normalizeConfig({ discovery: { registryHome: "/home" } }), regFs);
  const auto = await crossWorkspaceRecall(autoDeps, q);
  assert.ok(auto.text.includes("自注册 1"), "应披露来源构成（自注册 1）");
  assert.ok(auto.text.includes("[other]") && auto.text.includes("other::.shadow/atoms/"), "自动发现的根也要带句柄");

  // 7) 关掉自动发现 ⇒ 账本里的根不参与（只认显式根）
  clearCrossCache();
  const offDeps = deps(normalizeConfig({ discovery: { registryHome: "/home", auto: false } }), regFs);
  const off = await crossWorkspaceRecall(offDeps, q);
  assert.equal(off.text, "", "auto:false 时不应召回账本里的根");

  // 8) v3 线记忆（2026-12-12 回归）：根里 atoms 很多、且 atoms 有「泛词命中」时，答案只在 lines 也必须召回。
  //    旧口径有两条闸门，各自都能把它挡在候选池外：
  //    ① 只有 atoms **整体零命中**才读线 —— 一条只命中「白屏」的旧 atom 就把更准的线点挤掉了；
  //    ② 只有 atoms < 200 的根才读线 —— 有历史的根（实测 u8 356 / lb 1629）永远看不到最近的对话。
  clearCrossCache();
  const bigSeed: Record<string, string> = {};
  for (let i = 0; i < 210; i++) {
    const day = String(1 + (i % 28)).padStart(2, "0");
    const hh = String(i % 24).padStart(2, "0");
    bigSeed[`/other/big/.shadow/atoms/2026-11-${day}--${hh}0000-big--${String(i).padStart(6, "0")}.md`] = atom(
      "旧会话",
      "老会话提过白屏，但没记端口也没记 IP",
    );
  }
  const lineAtom = parseAtom(
    atom("抓包复现", "过滤 tcp port 9001 and host 10.164.46.249，复现一次白屏"),
    ".shadow/lines/2026-12-11--202101--session-x--big.md#1",
    "2026-12-11--202101-big.md",
  );
  const built = buildLineFiles([lineAtom], 60)[0]!;
  bigSeed[`/other/big/${built.rel}`] = built.text;
  const bigDeps = deps(
    normalizeConfig({ memoryRoots: [{ root: "/other/big", label: "big" }], discovery: { registryHome: "/nohome" } }),
    new MemoryFs(bigSeed),
  );
  const got = await crossWorkspaceRecall(bigDeps, "10.164.46.249 9001 白屏");
  assert.equal(got.hits.length, 1, "每根仍只取 1 条");
  assert.ok(
    got.hits[0]!.atom.rel.includes(".shadow/lines/"),
    `应命中线点，而不是只命中泛词「白屏」的 atom（实际 ${got.hits[0]!.atom.rel}）`,
  );
  assert.ok(got.text.includes("10.164.46.249"), "命中行里应看得到那条 IP（snippet 取到含查询词的正文行）");
  assert.ok(!got.hits[0]!.weak, "三个词全命中 ⇒ 严格命中，不是宽松兜底");

  // 9) 路径/标识符查询：10 个根不能在第 9 个根前停下；老 atom 不能因最近窗口被丢掉；
  //    命中要跨根按质量排序，而不是被前面根的弱命中挤出展示预算。
  clearCrossCache();
  assert.equal(wantsDeepCrossScan("jira api"), false, "短 ASCII 查询不触发深扫");
  assert.equal(wantsDeepCrossScan("Webapps-11.0 前端 仓库 路径"), true, "标识符/路径查询触发深扫");
  assert.equal(wantsDeepCrossScan("拖拽最后怎么定的"), true, "长的中文短语也深扫，不依赖具体意图词");
  assert.equal(wantsDeepCrossScan("字体"), true, "短中文主体词也要深扫，不能被长度阈值挡在普通窗口");
  const expanded = expandQueryTerms("前端代码路径");
  for (const t of ["前端", "代码", "路径"]) assert.ok(expanded.includes(t), `中文长词应展开出「${t}」：${expanded.join(",")}`);
  const mixed = expandQueryTerms("Webapps-11.0前端代码路径");
  for (const t of ["webapps-11.0", "前端", "代码", "路径"]) {
    assert.ok(mixed.includes(t), `混合 token 应保留英文并展开中文段「${t}」：${mixed.join(",")}`);
  }
  const deepSeed: Record<string, string> = {};
  const deepRoots: { root: string; label: string }[] = [];
  for (let r = 0; r < 10; r++) {
    const root = `/roots/r${r}`;
    deepRoots.push({ root, label: `r${r}` });
    if (r < 9) {
      deepSeed[`${root}/.shadow/atoms/2026-11-20--100000-r${r}--weak.md`] = atom("别的根", "前端 仓库 路径，只有泛词");
      continue;
    }
    for (let i = 0; i < 500; i++) {
      const day = String(1 + (i % 28)).padStart(2, "0");
      const hh = String(i % 24).padStart(2, "0");
      const mm = String(Math.floor(i / 24) % 60).padStart(2, "0");
      const ss = String(i % 60).padStart(2, "0");
      deepSeed[`${root}/.shadow/atoms/2026-11-${day}--${hh}${mm}${ss}-fill--${String(i).padStart(4, "0")}.md`] = atom("填充", "无关的近期噪声内容");
    }
    deepSeed[`${root}/.shadow/atoms/2026-01-01--100000-target--old.md`] = atom("旧的前端路径", "前端仓库路径是 Webapps-11.0，代码在 u8-workspace-dev");
  }
  const deepDeps = deps(
    normalizeConfig({ memoryRoots: deepRoots, discovery: { registryHome: "/nohome" } }),
    new MemoryFs(deepSeed),
  );
  const deepGot = await crossWorkspaceRecall(deepDeps, "Webapps-11.0 前端 仓库 路径");
  assert.equal(deepGot.roots, 10, "10 个登记根都应进入候选");
  assert.ok(deepGot.hits.length >= 1, "老 atom 应被深扫召回");
  assert.equal(deepGot.hits[0]!.label, "r9", "跨根排序应把命中词更多的目标根排第一");
  assert.match(deepGot.text, /Webapps-11\.0/, "输出应能看到前端仓库路径");
  assert.ok(deepGot.text.includes("r9::.shadow/atoms/"), "命中应带目标根句柄");

  // 10) 不切词的中文路径问题（测试要求：查询“前端代码路径”能定位到具体前端代码路径）。
  clearCrossCache();
  const locSeed: Record<string, string> = {
    "/other/gw/.shadow/atoms/2026-12-11--140000-gw--path.md": atom(
      "前端代码位置",
      "前端代码位置：D:/U8/u8-workspace-dev/Webapps-11.0/src/view/foo.vue，改这里即可",
    ),
    "D:/U8/u8-workspace-dev/Webapps-11.0/.shadow/atoms/2026-12-01--100000-web--repo.md": atom("仓库", "仓库根目录"),
  };
  const locDeps = deps(
    normalizeConfig({
      memoryRoots: [
        { root: "/other/gw", label: "gw" },
        { root: "D:/U8/u8-workspace-dev/Webapps-11.0", label: "Webapps-11.0" },
      ],
      discovery: { registryHome: "/nohome" },
    }),
    new MemoryFs(locSeed),
  );
  const locGot = await crossWorkspaceRecall(locDeps, "前端代码路径");
  assert.ok(locGot.hits.length >= 1, "“前端代码路径”即使不切词也要有结果");
  assert.equal(locGot.hits[0]!.locator, true, "路径类问题应优先给路径线索");
  assert.equal(locGot.hits[0]!.pathHint, "D:/U8/u8-workspace-dev/Webapps-11.0/src/view/foo.vue", "线索应是具体代码文件路径");
  assert.ok(locGot.text.includes("路径线索"), "输出应标明这是路径线索");
  assert.ok(locGot.text.includes("Webapps-11.0/src/view/foo.vue"), "输出应直接给出可读的代码路径");

  // 11) 非路径的泛化问题也不能因为没有空格/没有具体标识符而查不到。
  clearCrossCache();
  const vagueDeps = deps(
    normalizeConfig({ memoryRoots: [{ root: "/other/drag", label: "drag" }], discovery: { registryHome: "/nohome" } }),
    new MemoryFs({
      "/other/drag/.shadow/atoms/2026-12-16--210000-drag--decision.md": atom("拖拽决定", "拖拽功能最后怎么处理：已经决定整体删除，不再保留"),
      "/other/drag/.shadow/atoms/2026-12-15--100000-drag--other.md": atom("别的", "最后处理了一些字体和缓存问题"),
    }),
  );
  const vagueGot = await crossWorkspaceRecall(vagueDeps, "拖拽最后怎么处理");
  assert.ok(vagueGot.hits.length >= 1, "不切词的中文泛化问题必须有命中");
  assert.ok(vagueGot.hits[0]!.atom.body.includes("拖拽功能最后怎么处理"), "应把命中主体词的记忆排在前面，而不是只命中“最后/处理”的无关记忆");
  assert.ok(vagueGot.text.includes("整体删除"), "应返回可读的结论");

  // 12) 泛词 vs 主体词：通用词在多个文档都出现时，命中词数会误导排序；IDF 应让罕见的“拖拽”胜出。
  clearCrossCache();
  const idfSeed: Record<string, string> = {};
  for (let i = 0; i < 60; i++) {
    const day = String(1 + (i % 28)).padStart(2, "0");
    const hh = String(i % 24).padStart(2, "0");
    idfSeed[`/other/idf/.shadow/atoms/2026-11-${day}--${hh}0000-idf--${String(i).padStart(4, "0")}.md`] = atom(
      "泛词记录",
      "功能 最后 决定 保留 删除 处理 情况 的无关记录",
    );
  }
  idfSeed["/other/idf/.shadow/atoms/2026-12-16--210000-idf--drag.md"] = atom("拖拽决定", "拖拽功能最后决定保留删除");
  const idfDeps = deps(
    normalizeConfig({ memoryRoots: [{ root: "/other/idf", label: "idf" }], discovery: { registryHome: "/nohome" } }),
    new MemoryFs(idfSeed),
  );
  const idfGot = await crossWorkspaceRecall(idfDeps, "拖拽功能最后还是决定保留删除处理情况");
  assert.ok(idfGot.hits.length >= 1);
  assert.ok(
    idfGot.hits[0]!.atom.body.includes("拖拽功能最后决定保留删除"),
    `IDF 应让含罕见词“拖拽”的记录胜出，实际首个=${idfGot.hits[0]!.atom.rel}`,
  );

  // 13) n-best 契约：展示仍每根 1 条，但 candidates 保留该根多条带特征候选，供后续重排。
  clearCrossCache();
  const nbDeps = deps(
    normalizeConfig({ memoryRoots: [{ root: "/other/nb", label: "nb" }], discovery: { registryHome: "/nohome" } }),
    new MemoryFs({
      "/other/nb/.shadow/atoms/2026-12-16--210001-nb--decision.md": atom("拖拽决定", "拖拽功能已经决定整体删除，不再保留"),
      "/other/nb/.shadow/atoms/2026-12-15--100001-nb--code.md": atom("拖拽实现", "拖拽功能的代码主要在组件文件里，删除时一起清掉"),
      "/other/nb/.shadow/atoms/2026-12-14--100001-nb--test.md": atom("拖拽验证", "拖拽功能删除后补充回归验证"),
    }),
  );
  const nbGot = await crossWorkspaceRecall(nbDeps, "拖拽功能怎么处理");
  assert.equal(nbGot.hits.length, 1, "展示沿用默认每根 1 条，不破坏旧契约");
  assert.ok(nbGot.candidates.length >= 3, `candidates 应是 n-best，实际 ${nbGot.candidates.length}`);
  assert.equal(new Set(nbGot.candidates.map((h) => h.handle)).size, nbGot.candidates.length, "n-best 不应有重复句柄");
  assert.equal(nbGot.candidates[0]!.handle, nbGot.hits[0]!.handle, "展示命中应是 A 层第一名");
  for (const c of nbGot.candidates) {
    assert.ok(c.features, "每条候选必须带 A 层特征账本");
    assert.equal(typeof c.features!.idfWeight, "number");
    assert.equal(typeof c.features!.matchedCount, "number");
    assert.equal(typeof c.features!.phraseHit, "boolean");
    assert.equal(typeof c.features!.aScore, "number");
  }
  for (let i = 1; i < nbGot.candidates.length; i++) {
    assert.ok(
      nbGot.candidates[i - 1]!.features!.aScore >= nbGot.candidates[i]!.features!.aScore,
      "candidates 必须按 A 层分降序",
    );
  }
  const perRootCount = new Map<string, number>();
  for (const c of nbGot.candidates) perRootCount.set(c.label, (perRootCount.get(c.label) ?? 0) + 1);
  assert.ok(
    [...perRootCount.values()].every((n) => n <= CROSS_NBEST_PER_ROOT),
    `每根候选不得超过 ${CROSS_NBEST_PER_ROOT} 条（含 locator），实际 ${JSON.stringify([...perRootCount])}`,
  );

  console.log("✔ cross-recall：默认态空串 · 显式命中带句柄 · 零命中不注入 · 根不可用点名 · 坏配置不静默 · 自动发现/可关闭 · 线记忆（atoms 多时也参与） · 深扫跨根/老原子/全局排序 · 中文路径线索 · 不切词泛化问题 · IDF 主体词优先 · n-best/A 层契约");
};

void run();
