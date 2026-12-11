# ADR-0046: 读面单一事实源——`atoms ∪ lines` 只许有一个构造函数

- 状态：**accepted**（2026-12-12；实现 `src/engine/read/face.ts`）
- 决定日期：2026-12-12
- 关联：**ADR-0026**（点→线→面：线是一等源）· **ADR-0039 §8**（跨根读面把线并进候选池的修正）·
  **ADR-0043**（单一事实源审计：同一判据不许有两处实现）· **ADR-0049**（缺件不静默）
- 定位：回答「一个工作区的『记忆』到底是什么、谁能定义它」——防止每新增一条读路径就重新发明一次读面。

## 1. Context

- v3 起 `capture.unit=line`（默认）把新记忆只写进 `.shadow/lines/`，atoms 退为历史账本与证据源。
  「读 = atoms ∪ lines」于是成为**读侧的基本不变量**，README/ARCHITECTURE 都这么写。
- 但这条口径在代码里有**三处各自实现**：
  | 位置 | 实现 | 结论 |
  |---|---|---|
  | `src/index.ts` 的 `loadAtoms` | atoms（DB/fs）→ 并 lines | 对 |
  | `src/engine/read/cross.ts` 的 `loadRootAtoms` | 自算：`atoms 零命中` 且 `atoms<200` 才并线 | **错**（ADR-0039 §8 的故障） |
  | `src/engine/read/route.ts` 的兜底 | `!deps.loadAtoms` 时只读 atoms（测试/CLI 走这条） | **错** |
- 后果可复现（2026-12-12）：跨根问 u8 的「10.164.46.249 9001 白屏」零召回；同一工作区在「注入 loadAtoms」与
  「没注入」两条入口上看到两套记忆。修完两处之后，**同一个错还会在第三条读路径上再犯**——因为没有「读面」这个构件。

## 2. Decision

新增 `src/engine/read/face.ts`，把读面收成一个构件、一条口径：

1. **`withLines(fs, ws, atoms, opts)`**：唯一的「并线」实现（atoms 来源可以是 fs / SQLite 索引，由调用方给）。
   线读不出来**不**让 atoms 失效，错误进 `lineErrors`（可见、不静默）。
2. **`loadMemoryFace(fs, ws, opts)`**：从磁盘读整张读面——最近 N 个 atom ∪ 最近 M 个线文件；
   根不可用返回错误码（点名交给调用方，ADR-0049）。
3. **预算属于读面**：`atomCap` / `lineTailFiles` 是 `FaceOpts` 的字段，不再由各调用方自己写 `slice(-cap)` 或门槛。
4. **存在性口径也收口**：`contract/paths.ts` 的 `MEMORY_DIRS = [atoms, lines]`，发现面（`hasMemory`）用它判断
   「这个根有没有记忆」，不再只看 `atoms`。
5. **接线**（三处，全部改走构件）：`index.ts` 的 `loadAtoms` → `withLines`；`route.ts` 的兜底 → `faceOfFallback`
   （`degraded` 等字段原样透传）；`cross.ts` 的 `loadRootAtoms` → `loadMemoryFace({atomCap, lineTailFiles})`。

## 3. 备选与代价

| 备选 | 为什么不选 |
|---|---|
| 只修 `cross.ts`（ADR-0039 §8 已做） | 治一次症状；`route.ts` 的兜底仍是第二套读面，下一次新增读路径照样重犯 |
| 给 `lines` 建倒排索引再统一读 | 索引解决的是「快」，不解决「谁是权威口径」；当前 5 个根全量解析 ≈ 0.7 s，尾部读 2–9 ms/根，索引收益不足 |
| 让 `MemoryFace` 直接返回 `Outcome` 并抛出线错误 | 线坏不该让整次召回失败（atoms 仍可用）；错误用 `lineErrors` 并列可见即可 |

## 4. 后果

- **正**：读面只有一处实现；新读路径只要拿候选池就必须经过它；预算旋钮集中；线错误统一映射（`lineLoadError`）。
- **负 / 约束**：
  1. `index.ts` 的 `loadAtoms` 仍负责 atoms 的 DB 优先加载（那是「atoms 从哪来」，不是「读面是什么」），
     两件事必须分开放，否则又会把索引语义混进读面。
  2. 每次读会多一次 `loadAtomsFromLinesCached`（签名命中时只 stat 少量文件）。这是口径统一的代价，不是回归。
- **测试**：`test/unit/read-face.test.ts`（并集/去重/预算/兜底入口），其中「兜底看得见线」做了反向验证
  （把 `faceOfFallback` 换回 `base` 即红）。

## 5. 未做（明确留口）

- **反向断言还没上闸**：`audit:layers` 目前不禁止 `engine/read/*` 直接 `listAtomFiles`。加一条门
  （读路径只能经 `loadMemoryFace`/`withLines` 取候选池）即可让下一次重犯在 CI 里变红——本条只落地构件，没落地禁令。
- `MEMORY_DIRS` 只用于「存在性」；读面不按目录存在性分支（空工作区照样返回空面）。
