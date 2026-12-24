// fs-unlink-ok: 只删自己刚写的临时文件；删不掉不影响记忆正确性（最多留一个残骸，由 sweepLineTmp 清）
/**
 * v2 engine/write — 采集状态机：事件 → pending → flush 事务。
 *
 * 核心保证：
 * - 写失败时 pending **保留**（不先删后写），可见 Signal，可重试；
 * - 同秒/同入口不覆盖（writeAtom 唯一命名）；
 * - 纯动作批走 audit 流；含线索的批落 atoms；
 * - consent=true 且无显式「记住」时只进 audit，并留可见信号。
 */

import { AUDIT_DIR, SOUL_FILE } from "../../contract/paths.js";
import { err, ok, type Outcome } from "../../contract/outcome.js";
import type { Clock } from "../../contract/time.js";
import { fmtTime } from "../../contract/time.js";
import type { NormalizedConfig } from "../../contract/config.js";
import { classifyUser, extractMessage, extractReason, goalText, isExplicitRemember } from "../../domain/collect.js";
import { component, sanitizeText, under } from "../../domain/text.js";
import { writeAtom } from "../../store/atoms.js";
import { noteOrphanTmp } from "../../store/fs.js";
import type { FsPort } from "../../store/fs.js";
import type { SignalStore } from "../signals.js";
import { buildAtomText, primaryEntry, projectName, type Trace } from "./atom-text.js";
import { classifySegments, classifyTurn } from "../../domain/turn.js";
import { evidencePathsOf } from "../../domain/text.js";

const extractPaths = (t: string): string[] =>
  Array.from(new Set(evidencePathsOf(t).map((p) => p.replace(/\\/g, "/")).filter((p) => p.length >= 3 && !p.startsWith(".shadow")))).slice(0, 6);

/** 自然语言「材料提及」（非可解析路径）：进 信息(未核验)，绝不进 evidence/material 边（ADR-0039 D5）。 */
const MENTION_RES = [/《([^》]{2,40})》/g, /([\u4e00-\u9fa5A-Za-z0-9_\-]{2,24}(?:文档|规范|手册|说明书|README|ADR|PRD))/g];
const extractMentions = (t: string): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const re of MENTION_RES) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(t))) {
      const s = (m[1] ?? m[0]).replace(/\s+/g, " ").trim();
      if (!s || s.startsWith(".shadow") || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
  }
  return out.slice(0, 6);
};
import { lineIdFor, lineSlug, parseLine, parseLineHeader, renderLineHeader, renderPointLine, shouldExtend } from "../../domain/lines.js";

export interface CaptureDeps {
  fs: FsPort;
  /** 按 agent 取带会话 sandboxPolicy 的 fs；缺省用 fs。 */
  fsFor?: (agentId: string | undefined) => FsPort;
  config: NormalizedConfig;
  clock: Clock;
  signals: SignalStore;
  resolveWs: (agentId: string | undefined) => string | null;
  /** 成功写 atom 后的非阻塞钩子（用于跨日归档）；必须自己吞掉异步错误。 */
  afterFlush?: (ws: string) => void;
  getAgentById?: (id: string | undefined) => any;
  getInitiator?: () => any;
}

export interface FlushResult {
  written: number;
  audit: number;
  retained: number;
  rel?: string;
}

const UNKNOWN = "__unknown__";
const MAX_PENDING = 60;
const HARD_CAP = 500;

export class Capture {
  readonly cwdBySession = new Map<string, string>();
  /** agent id → 会话 cwd（session id 与 agent id 不一定相同）。 */
  readonly cwdByAgent = new Map<string, string>();
  /** agent id → session（用于按会话解析 sandboxPolicy）。 */
  readonly sessionByAgent = new Map<string, any>();
  private pending = new Map<string, Trace[]>();
  private goals = new Map<string, string>();
  private attempts = new Map<string, number>();
  private seq = 0;
  /** workspace → soul.json 的 identity name（写侧 soul 坐标）；undefined = 无/坏件。按 ws 缓存。 */
  private soulByWs = new Map<string, string | undefined>();
  /** line 落盘：session|entry → 当前打开的线（续接点用）。 */
  private openLines = new Map<string, { rel: string; lineId: string; lastAt: string; seq: number; header: { lineId: string; session: string; entry: string; startAt: string } }>();
  /** 同一 agent 串行 flush，避免 auto-flush 与 turn-stopping 并发重复写。 */
  private chains = new Map<string, Promise<Outcome<FlushResult>>>();

  constructor(private readonly deps: CaptureDeps) {}

  private note(capability: string, code: string, message: string, effect: string): void {
    this.deps.signals.note(capability, code, message, effect);
  }

  /**
   * 读 workspace 的 soul.json → identity name（写侧坐标 soul 轴）。
   * 缺件 → undefined（atom-text 回落 default，属正常）；坏件/读失败 → undefined + 可见信号（不静默吞错）。
   */
  private async soulAxis(ws: string, fs: FsPort): Promise<string | undefined> {
    if (this.soulByWs.has(ws)) return this.soulByWs.get(ws);
    const base = String(ws).replace(/\\/g, "/").replace(/\/+$/, "");
    const r = await fs.readText(`${base}/${SOUL_FILE}`);
    if (!r.ok) {
      if (r.error.code !== "NOT_FOUND") {
        this.note("capture.soul", r.error.code, r.error.message, "读取 soul.json 失败：soul 坐标退回 default（可见降级）。");
        return undefined; // 读失败不缓存，下次重试
      }
      this.deps.signals.clear("capture.soul");
      this.soulByWs.set(ws, undefined);
      return undefined;
    }
    try {
      const j = JSON.parse(r.value);
      const id = j?.identity && typeof j.identity === "object" ? j.identity.name || j.identity.role : j?.identity;
      const out = id ? String(id).slice(0, 60) : undefined;
      this.deps.signals.clear("capture.soul");
      this.soulByWs.set(ws, out);
      return out;
    } catch {
      this.note("capture.soul", "PARSE", "soul.json 解析失败", "soul 坐标退回 default（可见降级，不静默吞错）。");
      return undefined;
    }
  }

  push(agentId: string | undefined, rec: Omit<Trace, "at" | "date" | "seq"> & { date?: string }): void {
    const id = agentId || UNKNOWN;
    if (!agentId) this.note("capture.unattributed", "NO_AGENT", "事件没有可归属的 agent", "已落到 __unknown__ 桶；可能跨会话串线，请检查宿主归属。");
    const arr = this.pending.get(id) ?? [];
    arr.push({ at: this.deps.clock.stamp(), seq: ++this.seq, date: rec.date ?? this.deps.clock.today(), ...rec });
    if (agentId) this.deps.signals.clear("capture.unattributed");
    if (arr.length > HARD_CAP) {
      const dropped = arr.splice(0, arr.length - HARD_CAP);
      this.note("capture.pending", "OVERFLOW", `pending 超过硬上限，丢弃最旧 ${dropped.length} 条事件`, "这些事件不再进入 atoms；先修 flush 失败/consent 积压。");
    }
    this.pending.set(id, arr);
    if (arr.length >= MAX_PENDING) {
      void this.flush(id).catch((e) => this.note("capture.flush", "THROW", String(e), "自动 flush 抛错；pending 仍在，下一次 flush 可重试。"));
    }
  }

  onFsObserved(target: any, _observation: any, actor: any): void {
    const abs = target?.displayPath || target?.targetKey || "";
    if (!abs) return;
    const id = this.agentIdOf(actor) || this.initiatorId();
    const ws = this.deps.resolveWs(id);
    // 无 ws 不丢事件：先入 pending，flush 时再解析；解析不出来则可见失败、pending 保留。
    const rel = ws ? under(abs, ws) || abs : abs;
    const comp = ws ? component(abs, ws) : "";
    this.push(id, { kind: "action", text: `改/读 ${rel}`, comp, source: "fs" });
  }

  onToolsResult(exec: any): void {
    const id = exec?.agent?.id || this.initiatorId();
    const tool = String(exec?.name || "tool");
    this.push(id, { kind: "action", text: `调用 ${tool}`, comp: tool, source: "tool" });
  }

  onGoalChanged(payload: any): void {
    const id = payload?.agent?.id || this.initiatorId();
    const change = payload?.change;
    const obj = change?.goal?.objective || "";
    if (id && (change?.operation === "clear" || change?.goal === undefined)) this.goals.delete(String(id));
    else if (id && obj) this.goals.set(String(id), String(obj).slice(0, 160));
    const stmt = goalText(change);
    this.push(id, { kind: "decision", text: `决定 ${stmt}`, statement: stmt, comp: "", source: "goal" });
  }

  onSessionEvent(session: any, event: any): void {
    const sid = session?.id;
    const cwd = session?.header?.cwd;
    if (sid && cwd) this.cwdBySession.set(String(sid), String(cwd));
    const m = extractMessage(event);
    if (!m) return;
    const id = this.deps.getAgentById?.(sid)?.id || (sid ? String(sid) : undefined);
    if (id && cwd) this.cwdByAgent.set(String(id), String(cwd));
    if (id) this.sessionByAgent.set(String(id), session);
    const text = sanitizeText(m.text);
    if (m.kind === "assistant") {
      this.push(id, { kind: "assistant", text: `我：${text}`, comp: "", source: "assistant" });
      return;
    }
    const sub = classifyUser(text);
    const cls = classifyTurn(text);
    const mats = extractPaths(text);
    this.push(id, { kind: "user", text: `用户：${text}`, comp: "", source: "user" });
    if (cls === "noise") return;

    // ADR-0039：一条消息可同时含 决策 / 理由 / 背景 / 约束，分面抽取。
    // 分句只用于「找决策」；理由仍从整条原话取（跨小句的「因为/为了…」也能拿到）。
    const pushed = new Set<string>();
    const addDecision = (s: string): void => {
      const stmt = s.trim().slice(0, 160);
      if (!stmt || pushed.has(stmt)) return;
      pushed.add(stmt);
      this.push(id, { kind: "decision", text: `决定 ${stmt}`, statement: stmt, reason: extractReason(text), materials: mats, comp: "", source: "user" });
    };
    const addInfo = (s: string, prefix: string): void => {
      const t = s.trim();
      if (!t || pushed.has(`${prefix}${t}`)) return;
      pushed.add(`${prefix}${t}`);
      this.push(id, { kind: "info", text: `${prefix}${t}`, materials: mats, comp: "", source: "user" });
    };

    let decisions = 0;
    for (const seg of classifySegments(text)) {
      if (seg.cls === "decision") { addDecision(seg.text); decisions++; }
    }
    // 整条仍按原语义落「背景 / 约束」：不把长消息拆成碎信息刷屏。
    if (cls === "background") addInfo(text, "信息 ");
    else if (sub === "decision" && decisions === 0) addDecision(text);
    else if (sub === "reminder") addInfo(text, "约束 ");

    // 自然语言材料提及（非路径）：只进「信息(未核验)」，绝不进材料/证据（D5）。
    for (const men of extractMentions(text)) {
      if (mats.some((p) => p.includes(men) || men.includes(p))) continue;
      addInfo(men, "提及（未核验）：");
    }
  }

  private agentIdOf(thing: any): string | undefined {
    if (!thing || typeof thing !== "object") return undefined;
    const nested = thing.agent && typeof thing.agent === "object" ? thing.agent.id : undefined;
    const direct = typeof thing.id === "string" ? thing.id : undefined;
    return (typeof nested === "string" && nested) || direct || undefined;
  }

  private initiatorId(): string | undefined {
    try {
      const a = this.deps.getInitiator?.();
      return typeof a?.id === "string" ? a.id : undefined;
    } catch {
      return undefined;
    }
  }

  private isPureAction(arr: Trace[]): boolean {
    return arr.every((t) => t.kind === "action");
  }

  private explicitRemember(arr: Trace[]): boolean {
    return arr.some((t) => t.kind === "user" && isExplicitRemember(t.text));
  }

  /** 同一 agent 串行：并发调用会排队，后一个能看到前一个之后的新事件。 */
  async flush(agentId: string | undefined): Promise<Outcome<FlushResult>> {
    const id = agentId || UNKNOWN;
    const prev = this.chains.get(id) ?? Promise.resolve<Outcome<FlushResult>>(ok({ written: 0, audit: 0, retained: 0 }));
    const next = prev.catch(() => ok({ written: 0, audit: 0, retained: 0 })).then(() => this.flushOnce(id));
    this.chains.set(id, next);
    try {
      return await next;
    } finally {
      if (this.chains.get(id) === next) this.chains.delete(id);
    }
  }

  /** 只消费调用开始时的快照；flush 期间新 push 的事件留在 pending。 */
  private async flushOnce(id: string): Promise<Outcome<FlushResult>> {
    try {
      const arr = [...(this.pending.get(id) ?? [])];
      if (!arr.length) return ok({ written: 0, audit: 0, retained: 0 });
      const lastSeq = arr[arr.length - 1]!.seq;
      const ws = this.deps.resolveWs(id);
      if (!ws) {
        this.note("capture.scope", "NO_WS", "flush 无法解析工作区", "pending 保留；配置 shadowRoot 或修复 session cwd 后再试。");
        return err("UNAVAILABLE", "无法解析工作区");
      }
      this.deps.signals.clear("capture.scope");
      const fs = this.deps.fsFor?.(id) ?? this.deps.fs;
      const consent = this.deps.config.capture.consent && !this.explicitRemember(arr);
      const pure = this.isPureAction(arr);
      const auditOnly = consent || (pure && this.deps.config.capture.echo === "audit");

      if (auditOnly) {
        const a = await this.appendAudit(ws, id, arr, fs);
        if (!a.ok) {
          this.note("capture.audit", a.error.code, a.error.message, "本批动作没有落盘；pending 保留可重试。");
          return a;
        }
        this.consume(id, lastSeq);
        this.attempts.delete(id);
        this.deps.signals.clear("capture.flush");
        this.deps.signals.clear("capture.audit");
        this.deps.signals.clear("capture.pending");
        this.deps.signals.clear("capture.scope");
        if (consent) this.note("capture.consent", "CONSENT", "capture.consent=true 且本批无显式「记住」", "只写 audit 流，不写 atoms；要落记忆请显式说「记住」。");
        return ok({ written: 0, audit: arr.length, retained: this.pending.get(id)?.length ?? 0 });
      }

      const last = arr[arr.length - 1]!;
      const date = last.date || this.deps.clock.today();
      const project = projectName(ws);
      const entry = primaryEntry(arr, ws);
      const soul = await this.soulAxis(ws, fs);
      const text = buildAtomText(arr, {
        ws,
        entry,
        date,
        time: last.at.replace(/:/g, ""),
        agentId: id === UNKNOWN ? "" : id,
        project,
        goal: this.goals.get(id) ?? "",
        soul,
        summary: this.deps.config.capture.summary,
      });
      const unit = this.deps.config.capture.unit;
      let rel: string;
      if (unit === "line") {
        const r = await this.appendAtomToLine(fs, ws, id, entry, date, last.at, text);
        if (!r.ok) {
          const n = (this.attempts.get(id) ?? 0) + 1;
          this.attempts.set(id, n);
          this.note("capture.flush", r.error.code, r.error.message, `本批 ${arr.length} 条事件保留在 pending（第 ${n} 次失败）；线未写入。`);
          return r;
        }
        rel = r.value.rel;
      } else {
        const w = await writeAtom(fs, ws, { entry, text, date, time: last.at.replace(/:/g, "") }, this.deps.clock);
        if (!w.ok) {
          const n = (this.attempts.get(id) ?? 0) + 1;
          this.attempts.set(id, n);
          this.note("capture.flush", w.error.code, w.error.message, `本批 ${arr.length} 条事件保留在 pending（第 ${n} 次失败）；atoms 未写入。`);
          return w;
        }
        rel = w.value.rel;
      }
      this.consume(id, lastSeq);
      this.attempts.delete(id);
      this.deps.signals.clear("capture.flush");
      this.deps.signals.clear("capture.audit");
      this.deps.signals.clear("capture.pending");
      this.deps.signals.clear("capture.scope");
      this.deps.signals.clear("capture.consent");
      try {
        this.deps.afterFlush?.(ws);
      } catch (e) {
        this.note("capture.afterFlush", "THROW", e instanceof Error ? e.message : String(e), "已写入；跨日归档未触发，下次读/写再试。");
      }
      return ok({ written: 1, audit: 0, retained: this.pending.get(id)?.length ?? 0, rel });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.note("capture.flush", "THROW", message, "flush 抛错；pending 保留，下一次 flush 可重试。");
      return err("INTERNAL", `flush 抛错：${message}`);
    }
  }

  /** 只移除 seq ≤ lastSeq 的事件；flush 期间新增/溢出重排都不会误删。 */
  private consume(id: string, lastSeq: number): void {
    const cur = this.pending.get(id) ?? [];
    if (!cur.length) return;
    const rest = cur.filter((t) => t.seq > lastSeq);
    if (rest.length) this.pending.set(id, rest);
    else this.pending.delete(id);
  }

  /** 重启后续接：在磁盘 `.shadow/lines` 里找同 session+entry、且最后点距 now 在 gap 内的最近一条线。 */
  private async findOpenLineOnDisk(
    fs: FsPort,
    ws: string,
    session: string,
    entry: string,
    nowIso: string,
    gap: number,
  ): Promise<{ rel: string; lineId: string; lastAt: string; seq: number; header: { lineId: string; session: string; entry: string; startAt: string } } | undefined> {
    const dir = `${String(ws).replace(/\\/g, "/").replace(/\/+$/, "")}/.shadow/lines`;
    const ls = await fs.listDir(dir);
    if (!ls.ok) return undefined;
    let best: { rel: string; lineId: string; lastAt: string; seq: number; header: { lineId: string; session: string; entry: string; startAt: string } } | undefined;
    // 线文件名固定以 `--<lineSlug(session)>--<lineSlug(entry)>.md` 结尾（lineIdFor 的唯一写法）。
    // 先按名字筛掉其它会话/入口，避免在 WSL/9P 上为找一条线把目录里几百个线文件全读一遍（每文件几十 ms）。
    const suffix = `--${lineSlug(session)}--${lineSlug(entry)}.md`;
    for (const f of ls.value) {
      if (!f.name.endsWith(suffix)) continue;
      const r = await fs.readText(`${dir}/${f.name}`);
      if (!r.ok) continue;
      const h = parseLineHeader(r.value);
      if (!h || h.session !== session || h.entry !== entry) continue;
      const pts = parseLine(r.value).points;
      if (!pts.length) continue;
      const last = pts[pts.length - 1]!;
      const wm = /when\((\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d{2}):(\d{2})\)/.exec(last.body ?? "");
      const lastIso = wm ? `${wm[1]}T${wm[2]}:${wm[3]}:${wm[4]}` : `${h.startAt.slice(0, 10)}T${last.at}`;
      if (!shouldExtend(lastIso, nowIso, gap)) continue;
      if (!best || lastIso > best.lastAt) {
        const maxSeq = pts.reduce((m, p) => Math.max(m, p.seq), 0);
        best = { rel: `.shadow/lines/${f.name}`, lineId: h.lineId, lastAt: lastIso, seq: maxSeq, header: { lineId: h.lineId, session, entry, startAt: h.startAt } };
      }
    }
    return best;
  }

  /** line 落盘：把本回合的点追加到当前线（同 session+entry+连续段）；不再写 atom 文件。 */
  private async appendAtomToLine(
    fs: FsPort,
    ws: string,
    id: string,
    entry: string,
    date: string,
    at: string,
    body: string,
  ): Promise<Outcome<{ rel: string }>> {
    const base = String(ws).replace(/\\/g, "/").replace(/\/+$/, "");
    const session = id === UNKNOWN ? "" : id;
    const nowIso = `${date}T${at}`;
    const key = `${session}|${entry}`;
    const gap = this.deps.config.compact.gapMinutes;
    const sum = (/^> 摘要：(.+)$/m.exec(body)?.[1] ?? entry).trim();

    let open = this.openLines.get(key);
    if (open && !shouldExtend(open.lastAt, nowIso, gap)) open = undefined;
    if (!open) {
      const disk = await this.findOpenLineOnDisk(fs, ws, session, entry, nowIso, gap);
      if (disk) open = { rel: disk.rel, lineId: disk.lineId, lastAt: disk.lastAt, seq: disk.seq, header: disk.header };
    }

    if (open) {
      // 原子追加：只 append 本点一行到已有线（O(1)、不重写整条线；避免 read-modify-write 丢更新）。
      const seq = open.seq + 1;
      const pt = { seq, at, kind: "turn", rel: `${open.rel}#${seq}`, text: sum, body };
      const w = await fs.appendText(`${base}/${open.rel}`, `${renderPointLine(pt)}\n`);
      if (!w.ok) return w;
      this.openLines.set(key, { rel: open.rel, lineId: open.lineId, lastAt: nowIso, seq, header: open.header });
      return ok({ rel: pt.rel });
    }

    const lineId = lineIdFor(session, entry, nowIso);
    const rel = `.shadow/lines/${lineId}.md`;
    const header = { lineId, session, entry, startAt: nowIso };
    const pt = { seq: 1, at, kind: "turn", rel: `${rel}#1`, text: sum, body };
    const text = `${renderLineHeader(header)}${renderPointLine(pt)}\n`;
    // 新建线：**先看 fs 有没有原子 rename**（ADR-0046）。
    // 宿主 fs 只有 moveFile、rename 失败时，写临时文件再 rename 会留下 .tmp 残骸——
    // 2026-12-12 实测：DSH 升到 0.3.x 后一天内留下 46,210 个 .tmp（~475MB），写线全部静默失败。
    // 口径：atomicRename=false 直接写目标（写完靠 readText 回读校验）；有 rename 但失败时**必须清理**临时文件再报错。
    if (fs.atomicRename === false) {
      const direct = await fs.writeText(`${base}/${rel}`, text);
      if (!direct.ok) return direct;
      const back = await fs.readText(`${base}/${rel}`);
      if (!back.ok || back.value !== text) {
        return err("IO", `写线回读不一致：${rel}（宿主无原子 rename，已直写并校验）`, { path: rel }, true);
      }
    } else {
      const tmp = `${base}/${rel}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`; // wall-clock-ok: 临时文件名唯一性
      const w0 = await fs.writeText(tmp, text);
      if (!w0.ok) return w0;
      const mv = await fs.rename(tmp, `${base}/${rel}`);
      if (!mv.ok) {
        // rename 失败也要收尸（否则每回合残留一个 4KB tmp，真机实测 46,210 个），
        // 然后**回退直写 + 回读校验**：宁可少一次原子性，也不能把这一回合的记忆丢掉。
        await fs.unlink(tmp);
        const direct = await fs.writeText(`${base}/${rel}`, text);
        if (!direct.ok) return mv;
        const back = await fs.readText(`${base}/${rel}`);
        if (!back.ok || back.value !== text) return err("IO", `写线回读不一致：${rel}`, { path: rel }, true);
      }
    }
    this.openLines.set(key, { rel, lineId, lastAt: nowIso, seq: 1, header });
    return ok({ rel: pt.rel });
  }

  private async appendAudit(ws: string, agentId: string, arr: Trace[], fs: FsPort): Promise<Outcome<void>> {
    const date = arr[0]?.date || this.deps.clock.today();
    const rel = `${AUDIT_DIR}/${date}.jsonl`;
    const line = JSON.stringify({
      at: `${date}T${fmtTime(arr[0]?.at?.replace(/:/g, "") ?? "000000")}`,
      agent: agentId,
      events: arr,
    }) + "\n";
    return fs.appendText(`${String(ws).replace(/\\/g, "/").replace(/\/+$/, "")}/${rel}`, line);
  }

  async flushAll(): Promise<void> {
    for (const id of [...this.pending.keys()]) await this.flush(id);
  }

  cleanup(): void {
    this.pending.clear();
    this.goals.clear();
    this.attempts.clear();
  }

  pendingCount(): number {
    let n = 0;
    for (const arr of this.pending.values()) n += arr.length;
    return n;
  }
}
