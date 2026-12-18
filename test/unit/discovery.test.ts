import assert from "node:assert/strict";
import { discoverRoots, scanDshSessions, registerWorkspace } from "../../dist/engine/read/discover.js";
import { readRegistry, registryPath, rootFileKey } from "../../dist/store/registry.js";
import { normalizeConfig } from "../../dist/contract/config.js";
import { SignalStore } from "../../dist/engine/signals.js";
import { MemoryFs } from "../../dist/store/fs.js";
import type { ReadDeps } from "../../dist/engine/read/types.js";

// ADR-0040：跨工作区「自动发现」——自注册账本 + DSH 会话扫描 + 读时发现。
// 判据：能自己冒出来（不靠人写清单）；自己/太旧/被排除/没原子的根不参与；每条结论都可见。

const HOME = "/home";
const R = "/home/.dsh-shadow/registry.json";

const deps = (fs: MemoryFs, cfg: Record<string, unknown> = {}): ReadDeps => ({
  fs,
  ws: "/ws/me",
  config: normalizeConfig({ discovery: { registryHome: HOME, ...cfg } }),
  clock: { now: () => new Date("2026-12-10T00:00:00"), today: () => "2026-12-10" } as ReadDeps["clock"],
  signals: new SignalStore(),
});

const entry = (root: string, lastSeenAt: string, source: "self" | "dsh-scan" = "self") => ({
  root,
  label: root.split("/").pop(),
  lastSeenAt,
  source,
});

const regFile = (entries: unknown[], extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ version: 1, updatedAt: "2026-12-09T00:00:00.000Z", ...extra, entries });

/** 新布局（v2）：一个根一个文件；这里按同一形状铺进 MemoryFs。 */
const seed = (entries: { root: string; label?: string; lastSeenAt: string; source?: string }[], meta: { lastScanAt?: string } = {}): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const e of entries) {
    out[`/home/.dsh-shadow/roots/${rootFileKey(e.root)}.json`] = JSON.stringify({ version: 2, ...e });
  }
  if (meta.lastScanAt) out["/home/.dsh-shadow/_meta.json"] = JSON.stringify({ version: 2, lastScanAt: meta.lastScanAt });
  return out;
};

const atomMd = "# 任意\n\n> 完整线索\n> 坐标：locus(/x) · when(2026-11-09 10:00:00)\n";

const run = async (): Promise<void> => {
  // 1) 账本：两次 upsert 合并成一条；空 label 取路径末段；坏件不静默
  const fs1 = new MemoryFs();
  await registerWorkspace(fs1, HOME, { root: "/ws/a" });
  await registerWorkspace(fs1, HOME, { root: "/ws/a", atoms: 7 });
  const reg = await readRegistry({ fs: fs1, home: HOME });
  assert.ok(reg.ok);
  assert.equal(reg.value.entries.length, 1, "同一根两次注册应合并为一条");
  assert.equal(reg.value.entries[0]!.label, "a", "label 缺省取路径末段");
  assert.equal(reg.value.entries[0]!.atoms, 7, "后写的 atoms 应保留");
  assert.equal(registryPath(HOME), R, "账本路径 = <home>/.dsh-shadow/registry.json");

  const badFs = new MemoryFs({ "/home/.dsh-shadow/roots/badentry.json": "{ 不是 json" });
  const bad = await readRegistry({ fs: badFs, home: HOME });
  assert.equal(bad.ok, true, "单条坏文件不应让整本账作废（一文件一写者布局）");
  assert.ok(
    bad.value.errors?.some((e) => e.startsWith("badentry.json")),
    "坏条目必须计入 errors（不静默）",
  );

  // 2) discoverRoots：自己、太旧、被排除、没 atoms 都不参与；命中的带来源
  const mk = (entries: unknown[]): MemoryFs =>
    new MemoryFs({
      ...seed(entries as any, { lastScanAt: "2026-12-09T00:00:00.000Z" }),
      "/ws/me/.shadow/atoms/2026-12-01--000000-me--aaaaaa.md": atomMd,
      "/ws/fresh/.shadow/atoms/2026-12-01--000000-f--aaaaaa.md": atomMd,
      "/ws/stale/.shadow/atoms/2026-09-01--000000-s--aaaaaa.md": atomMd,
      "/ws/excluded/.shadow/atoms/2026-12-01--000000-e--aaaaaa.md": atomMd,
    });
  const fs2 = mk([
    entry("/ws/me", "2026-12-09T00:00:00.000Z"), // 自己
    entry("/ws/fresh", "2026-12-09T00:00:00.000Z"),
    entry("/ws/stale", "2026-09-01T00:00:00.000Z"), // >30 天
    entry("/ws/excluded", "2026-12-09T00:00:00.000Z"),
    entry("/ws/gone", "2026-12-09T00:00:00.000Z"), // 没有 atoms 目录
  ]);
  const d2 = await discoverRoots(deps(fs2, { exclude: ["/ws/excluded"] }), normalizeConfig({ discovery: { registryHome: HOME, exclude: ["/ws/excluded"] } }).discovery);
  const roots2 = d2.roots.map((r) => r.root);
  assert.deepEqual(roots2, ["/ws/fresh"], "只应自动发现新鲜、未被排除、有记忆（atoms 或 lines）的别人的根");
  assert.ok(d2.notes.some((n) => n.includes("30 天")), "太旧的根要说明是被新鲜度过滤的");
  assert.ok(d2.notes.some((n) => n.includes("exclude")), "被排除的根要说明原因");

  // 2b) v3 只写线的根（没有 `.shadow/atoms`）也算「有记忆」：必须参与发现，且不得被当成死根摘除。
  //     2026-12-12 实测：U8GRM / 2026年终 两个根（各 19 / 5 个线点）在会话启动时因「.shadow/atoms 不存在」被删账本。
  const fsLineOnly = new MemoryFs({
    ...seed([entry("/ws/lines-only", "2026-12-09T00:00:00.000Z")], { lastScanAt: "2026-12-09T00:00:00.000Z" }),
    "/ws/lines-only/.shadow/lines/2026-12-08--090000--session-x--lines-only.md": "# 线 x\n\n- [点#1 09:00:00 turn] 只写线的根 {{rel=.shadow/lines/x.md#1}} {{b64=e30=}}\n",
  });
  const dLineOnly = await discoverRoots(deps(fsLineOnly), normalizeConfig({ discovery: { registryHome: HOME } }).discovery);
  assert.deepEqual(dLineOnly.roots.map((r) => r.root), ["/ws/lines-only"], "只有 lines 的根也要参与（v3 新记忆只落线）");
  assert.ok(!dLineOnly.notes.some((n) => n.includes("摘除")), "只写线的根不是死根，不得摘除");
  const regLineOnly = await readRegistry({ fs: fsLineOnly, home: HOME });
  assert.ok(
    regLineOnly.ok && regLineOnly.value.entries.some((e) => e.root === "/ws/lines-only"),
    "只写线的根必须留在账本里（否则它的记忆永远不可召回）",
  );

  // 3) 上限：默认要能展开所有已登记的新鲜根（旧默认 5 会把 OpenAPI-Gateway 等历史根挡掉）
  assert.equal(normalizeConfig({}).discovery.maxRoots, 50, "默认 maxRoots 应为 50，不能再只展开少量根");
  const fsMany = new MemoryFs({
    ...seed(
      Array.from({ length: 6 }, (_, i) => entry(`/ws/many${i}`, "2026-12-09T00:00:00.000Z")),
      { lastScanAt: "2026-12-09T00:00:00.000Z" },
    ),
    ...Object.fromEntries(
      Array.from({ length: 6 }, (_, i) => [`/ws/many${i}/.shadow/atoms/2026-12-01--000000-x--aaaaaa.md`, atomMd]),
    ),
  });
  const dMany = await discoverRoots(deps(fsMany), normalizeConfig({ discovery: { registryHome: HOME } }).discovery);
  assert.equal(dMany.roots.length, 6, "默认应展开超过 5 个已登记的新鲜根");
  assert.ok(!dMany.notes.some((n) => n.includes("上限")), "6 个根不应触发上限");

  // 上限仍可显式收紧，且必须披露
  const fs3 = new MemoryFs({
    ...seed(
      Array.from({ length: 5 }, (_, i) => entry(`/ws/r${i}`, "2026-12-09T00:00:00.000Z")),
      { lastScanAt: "2026-12-09T00:00:00.000Z" },
    ),
    ...Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`/ws/r${i}/.shadow/atoms/2026-12-01--000000-x--aaaaaa.md`, atomMd]),
    ),
  });
  const d3 = await discoverRoots(deps(fs3, { maxRoots: 2 }), normalizeConfig({ discovery: { registryHome: HOME, maxRoots: 2 } }).discovery);
  assert.equal(d3.roots.length, 2, "maxRoots 应生效");
  assert.ok(d3.notes.some((n) => n.includes("上限")), "被上限挡掉的根要披露");

  // 4) DSH 协助发现：账本空 → 从 DSH 自己的会话存储里扫出工作区并补登（这是「历史工作区」的空窗）
  const fs4 = new MemoryFs({
    "/home/.dsh/storages/session_projcache/sessions/s1.json": JSON.stringify({ record: { identity: { cwd: "/ws/from-dsh", createdAt: 1796000000000 } } }),
    "/home/.dsh/storages/session_projcache/sessions/s2.json": JSON.stringify({ record: { identity: { cwd: "/ws/me" } } }),
    "/home/.dsh/storages/session_projcache/sessions/bad.json": "{ 坏文件",
    "/ws/from-dsh/.shadow/atoms/2026-12-01--000000-d--aaaaaa.md": atomMd,
  });
  const scanned = await scanDshSessions(fs4, HOME);
  assert.ok(scanned.ok);
  assert.equal(scanned.value.cwds.length, 2, "应扫出两个不同 cwd");
  assert.equal(scanned.value.errors, 1, "坏会话文件要计数，不静默");
  const d4 = await discoverRoots(deps(fs4), normalizeConfig({ discovery: { registryHome: HOME } }).discovery);
  assert.deepEqual(d4.roots.map((r) => r.root), ["/ws/from-dsh"], "DSH 扫出来的根应参与发现（自己的排除）");
  assert.ok(d4.notes.some((n) => n.includes("补登")), "补登要可见");
  const afterScan = await readRegistry({ fs: fs4, home: HOME });
  assert.ok(afterScan.ok && afterScan.value.lastScanAt, "扫描后应记录 lastScanAt（节流用）");
  const again = await discoverRoots(deps(fs4), normalizeConfig({ discovery: { registryHome: HOME } }).discovery);
  assert.ok(!again.notes.some((n) => n.includes("补登")), "1 天内不重复扫描（节流生效）");

  // 5) 关掉自动发现：账本里的根不参与
  const d5 = await discoverRoots(deps(fs2, { auto: false }), normalizeConfig({ discovery: { registryHome: HOME, auto: false } }).discovery);
  assert.equal(d5.roots.length, 0, "auto:false 时不应自动发现");

  // 6) 账本卫生：已不存在的根在读时摘除；OS 临时目录不登记
  const fs6 = new MemoryFs({
    ...seed([entry("/ws/dead", "2026-12-09T00:00:00.000Z"), entry("/ws/fresh", "2026-12-09T00:00:00.000Z")], {
      lastScanAt: "2026-12-09T00:00:00.000Z",
    }),
    "/ws/fresh/.shadow/atoms/2026-12-01--000000-f--aaaaaa.md": atomMd,
  });
  const d6 = await discoverRoots(deps(fs6), normalizeConfig({ discovery: { registryHome: HOME } }).discovery);
  assert.deepEqual(d6.roots.map((r) => r.root), ["/ws/fresh"], "死根不参与");
  assert.ok(d6.notes.some((n) => n.includes("摘除 1 个")), "摘除死根要可见");
  const after6 = await readRegistry({ fs: fs6, home: HOME });
  assert.ok(after6.ok && !after6.value.entries.some((e) => e.root === "/ws/dead"), "死根应从账本里摘掉");

  const { tmpdir } = await import("node:os");
  const fs7 = new MemoryFs();
  const skip = await registerWorkspace(fs7, HOME, { root: `${tmpdir()}/dsh-shadow-v2-abc` });
  assert.ok(skip.ok && (skip.value as { skipped?: string }).skipped === "ephemeral", "临时工作区不登记（测试不该污染真账本）");
  const reg7 = await readRegistry({ fs: fs7, home: HOME });
  assert.ok(reg7.ok && reg7.value.entries.length === 0, "临时目录不落账本");

  // 7) 一文件一写者：注册只写自己的文件；旧布局（单文件 registry.json）读时迁移并提示
  const fs8 = new MemoryFs();
  await registerWorkspace(fs8, HOME, { root: "/ws/one" });
  const roots8 = await fs8.listDir("/home/.dsh-shadow/roots");
  assert.ok(roots8.ok && roots8.value.length === 1, "一个根一个文件（不再共用一本大 JSON）");
  const mig = await readRegistry({
    fs: new MemoryFs({ [R]: regFile([entry("/ws/legacy", "2026-12-09T00:00:00.000Z")], { lastScanAt: "2026-12-09T00:00:00.000Z" }) }),
    home: HOME,
  });
  assert.ok(mig.ok && mig.value.entries.some((e) => e.root === "/ws/legacy"), "旧布局条目应被迁入");
  assert.ok(mig.value.errors?.some((e) => e.includes("迁入")), "迁移必须可见");

  // 8) 并发注册：一文件一写者 ⇒ 不再有「读→改→写」互相覆盖（不需要锁）
  const fs9 = new MemoryFs();
  await Promise.all(Array.from({ length: 6 }, (_, i) => registerWorkspace(fs9, HOME, { root: `/ws/c${i}` })));
  const reg9 = await readRegistry({ fs: fs9, home: HOME });
  assert.ok(reg9.ok && reg9.value.entries.length === 6, `并发注册不应丢条目（实际 ${reg9.ok ? reg9.value.entries.length : "?"}）`);

  // 8b) 注册时顺带记 atoms 计数（只列文件名，不读正文）
  const fs9b = new MemoryFs({
    "/ws/topic/.shadow/atoms/2026-12-01--000000-jira-provider--aaaaaa.md": atomMd,
    "/ws/topic/.shadow/atoms/2026-12-02--000000-caller-key--bbbbbb.md": atomMd,
  });
  await registerWorkspace(fs9b, HOME, { root: "/ws/topic" });
  const reg9b = await readRegistry({ fs: fs9b, home: HOME });
  const e9b = reg9b.ok ? reg9b.value.entries.find((e) => e.root === "/ws/topic") : undefined;
  assert.equal(e9b?.atoms, 2, "atoms 计数应只靠列文件名写对");

  // 9) DSH 扫描的时间兜底：会话文件没有 createdAt 时用「现在」，绝不能拿文件大小当时间（会变 1970 ⇒ 被误判过期）
  const fs10 = new MemoryFs({
    "/home/.dsh/storages/session_projcache/sessions/no-ts.json": JSON.stringify({ record: { identity: { cwd: "/ws/no-ts" } } }),
    "/ws/no-ts/.shadow/atoms/2026-12-01--000000-n--aaaaaa.md": atomMd,
  });
  await discoverRoots(deps(fs10), normalizeConfig({ discovery: { registryHome: HOME } }).discovery);
  const reg10 = await readRegistry({ fs: fs10, home: HOME });
  const e10 = reg10.ok ? reg10.value.entries.find((e) => e.root === "/ws/no-ts") : undefined;
  assert.ok(e10, "无 createdAt 的会话也应补登");
  assert.ok(Date.parse(e10!.lastSeenAt) > Date.parse("2026-01-01"), "时间兜底不能是文件大小/1970");

  // 10) 宿主工作区清单（首选源）：给了就不再扫会话文件；自己的根排除；标题当标签
  const fs11 = new MemoryFs({
    "/ws/me/.shadow/atoms/2026-12-01--000000-me--aaaaaa.md": atomMd,
    "/ws/hosted/.shadow/atoms/2026-12-01--000000-h--aaaaaa.md": atomMd,
    "/home/.dsh/storages/session_projcache/sessions/s.json": JSON.stringify({ record: { identity: { cwd: "/ws/scanned" } } }),
    "/ws/scanned/.shadow/atoms/2026-12-01--000000-s--aaaaaa.md": atomMd,
  });
  const hostDeps = { ...deps(fs11), hostWorkspaces: () => [{ path: "/ws/hosted", title: "宿主标题", updatedAt: 1796890000000 }, { path: "/ws/me", title: "自己" }] };
  const d11 = await discoverRoots(hostDeps as ReadDeps, normalizeConfig({ discovery: { registryHome: HOME } }).discovery);
  assert.deepEqual(d11.roots.map((r) => r.root), ["/ws/hosted"], "宿主清单里的别人的根应被采用（自己的排除）");
  assert.equal(d11.roots[0]!.source, "workspace-registry", "来源要标 workspace-registry");
  assert.equal(d11.roots[0]!.label, "宿主标题", "标签用宿主给的 title");
  assert.ok(!d11.notes.some((n) => n.includes("补登")), "宿主已给出清单时不应再扫会话文件");

  // 11) 宿主清单抛错：不静默，退化为账本 + 会话扫描
  const broken = { ...deps(fs11), hostWorkspaces: () => { throw new Error("no such service"); } };
  const d12 = await discoverRoots(broken as ReadDeps, normalizeConfig({ discovery: { registryHome: HOME } }).discovery);
  assert.ok(d12.notes.some((n) => n.includes("宿主工作区清单不可用")), "宿主清单失败要可见");
  assert.ok(d12.notes.some((n) => n.includes("补登")), "失败后应回落到会话扫描");

  console.log(
    "✔ discovery：账本合并/单条坏件只丢一条 · 自己/太旧/排除/无原子均不参与 · 上限披露 · DSH 扫描补登 + 节流 · 可关闭 · 死根摘除 · 临时目录不登记 · 并发不丢条目 · 时间兜底 · 宿主清单优先/失败回落",
  );
};

void run();

