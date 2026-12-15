# dsh-shadow v2 · ADR 索引

> 当前态决策记录（38 条）。v1 的 124 条 ADR 冻结在 [`../v1/adr/`](../v1/adr/)，不改正文。

| ID | 标题 | 状态 |
|---|---|---|
| [0001](./0001-v2-scope-and-compat.md) | v2 范围与兼容边界 | accepted |
| [0002](./0002-atoms-source-single-derived-index.md) | atoms 唯一权威 + 单一派生索引 | accepted |
| [0003](./0003-transactional-flush-and-atom-identity.md) | 事务化 flush 与原子身份 | accepted |
| [0004](./0004-outcome-reads-and-visible-degradation.md) | Outcome 读模型与可见降级 | accepted |
| [0005](./0005-core-lab-boundary.md) | core / lab 边界与 shadow_lab | accepted |
| [0006](./0006-mode-registry-and-schema-generation.md) | mode registry 与 schema 生成 | accepted |
| [0007](./0007-budget-and-envelope.md) | 预算/信封不变量 | accepted |
| [0008](./0008-capture-quality-and-decisions.md) | 采集质量与决策抽取 | accepted |
| [0009](./0009-data-migration-and-legacy-stores.md) | 数据迁移与旧存储 | accepted |
| [0010](./0010-docs-and-governance-reset.md) | 文档/治理重置与 verify 分层 | accepted |
| [0011](./0011-test-strategy.md) | 测试策略（oracle/parity/failure/perf） | accepted |
| [0012](./0012-release-and-versioning.md) | 发版与版本策略 | accepted |
| [0013](./0013-lab-package-split.md) | 拆分 dsh-shadow-lab 独立包（设计，未执行） | proposal |
| [0014](./0014-cjk-bigram-fuzzy-recall.md) | 中文查询的宽松兜底召回（CJK 2-gram / BM25） | accepted |
| [0015](./0015-project-facts-evidence.md) | 项目事实（facts）：从用户原话抽可核验的 X=路径 | accepted |
| [0016](./0016-similar-task-recall.md) | 相似过往任务召回（任务卡+经验，新增 recall_similar） | accepted |
| [0017](./0017-task-to-skill-export.md) | 任务卡 → 可审 SKILL.md（技能卡物化） | accepted |
| [0018](./0018-auto-recall-spike.md) | 自动召回（auto-recall）spike 结论与设计（已实现、无开关） | accepted |
| [0019](./0019-code-index-plan.md) | 代码检索（忆起代码）方案与取舍（阶段1 已实现） | accepted |
| [0020](./0020-tree-sitter-dependency-eval.md) | tree-sitter 依赖评估与阶段 2 建议（已引入实现） | accepted |
| [0021](./0021-cursor-style-code-index.md) | Cursor 式代码索引：语法块 + 增量 + trigram 候选 + BM25 | accepted |
| [0022](./0022-builtin-local-embedder.md) | 内置本地向量（无 provider 也能向量检索） | accepted |
| [0023](./0023-remove-feature-switches.md) | 去掉功能开关——所有功能始终启用 | accepted |
| [0024](./0024-observer-projection-core.md) | Observer 为中心的投影核心（路 B）：从「检索点」到「整全→面→点」 | accepted |
| [0025](./0025-projection-as-default.md) | 投影提为默认：无参/主题读以「面」为第一入口，检索点下钻 | accepted |
| [0026](./0026-point-line-face-consciousness.md) | 点→线→面→观察意识：升降维双锚记忆（A+B） | accepted |
| [0027](./0027-task-axis-optional-default.md) | 任务面提为「可选默认轴」（`face.axis`，默认仍会话） | accepted |
| [0028](./0028-scope-dimension.md) | scope 轴升维：会话 → 工作区 → 用户态（多层根 + scope 坐标） | accepted |
| [0029](./0029-intent-direction.md) | 隐式偏好→最小偏移方向：规则信号+稀疏 TF-IDF 质心，`read_shadow({direction})` 只排序不裁决 | accepted |
| [0030](./0030-ai-inquiry-multidim.md) | 对 AI 的多维背景问询：`read_shadow({inquiry})` 组装面/决策/口味/灵魂/证据 + 提问，**供 AI 依背景纠偏（目标 0 偏移）** | accepted |
| [0031](./0031-direction-hardening.md) | 方向/问询加固：topic 严格采样 · 样本不足 fast-fail · 最近会话去噪 · 纠偏/性能基准门 | accepted |
| [0032](./0032-direction-semantics-and-real-eval.md) | 方向语义修正（删除≠排除）· inquiry 纳入否决指令 · 真实标注评测 `--labeled`（仓外 JSONL） | accepted |
| [0033](./0033-direction-p0-fixes.md) | 方向/问询 P0 修正：不可判不显偏移(fail-closed) · "别"误抽 · 泛词误杀 | accepted |
| [0034](./0034-inquiry-wording-clarification.md) | 术语澄清：inquiry 是"供 AI 纠偏的多维背景（目标 0 偏移）"，非插件推出 0 偏移；真实标注集 n 小非统计 | accepted |
| [0035](./0035-bundled-routing-skill.md) | 内置 bundled skill provider：`dsh-shadow-routing` 随插件走（不落 ~/.dsh/skills），装即出现、卸载即消失 | accepted |
| [0036](./0036-dimension-wording.md) | 维度口径澄清：**四层投影（点→线→面→观察意识）+ 时间轴**；意识=全局单层聚合；面 task/project 实质、session/day 聚合 | accepted |
| [0037](./0037-background-recall.md) | 频率相近的「大背景」召回：`read_shadow({background})` 去噪+用户行打分+2gram/罕见字 + 组装线/决策/口味/句柄；bench-recall 16/16、假阳0/15 | accepted |
| [0038](./0038-npm-publish-and-dsh-compat.md) | npm 发布（staged publishing）与 DSH 兼容口径：`engines.dsh` 是唯一被校验字段，`dsh.compatibility.dshReleases` 不被读取 | accepted |
| [0039](./0039-cross-workspace-memory-roots.md) | 跨工作区只读召回（`memoryRoots`）：人登记的别的根并入「按主题找」的读路径，命中点名来源根 + 回落句柄，根不可用必须点名 | accepted |
| [0040](./0040-auto-discovery-registry.md) | 跨工作区「自动发现」：用户级注册表自注册 + 借 DSH 会话记录（`record.identity.cwd`）补扫历史工作区 + 读时按新鲜度发现；默认开、有界、可关可剪枝 | accepted |
| [0041](./0041-injection-telemetry.md) | 注入点消耗读数：每会话一行（注入次数/字符、主题读次数、消费前灌入量），CLI 汇总 + 「100+ 次注入 / 0 消费」告警 | accepted |
| [0042](./0042-clock-authority-gate.md) | 时钟权威门：同一判据不许有两个时间源；注入时钟参与判定，墙钟必须 `wall-clock-ok` 标注；`npm run audit:clock` 进 verify | accepted |
| [0043](./0043-single-source-of-truth-audit.md) | 单一事实源审计：会话 cwd 统一为 `cwdOf`（活会话 > 缓存）；活跃记忆集确认单源（`computeForgetting`）；技能来源冲突列为未决 | accepted |
| [0044](./0044-global-memory-model-judged.md) | L0 全局记忆：准入由**模型判断**（`shadow_promote`），护栏由机器执行（禁绝对路径/必须 verify/同 key 合并/200 条有界）；读路径带标签追加 | accepted |
| [0045](./0045-l0-delayed-peer-review.md) | L0 延迟评审：先写先可见；评语必填；**全部低分才剔除**（求同存异）、**2 个高分即锁定**；作者不得自评、同模型只算一票 | accepted |
| [0046](./0046-line-write-degrade-and-tmp-sweep.md) | 写线降级与残骸收尸：`atomicRename=false` 直写+回读校验、rename 失败必清 tmp、moveFile 失败回退 copy、启动清扫旧 `.tmp-*`、flush 失败可见 | accepted |
| [0047](./0047-plugin-selfcheck.md) | 插件自检：每 10 分钟把能力位/写路径/残骸/目录规模打成 `.shadow/indexes/selfcheck.json`（ok/warn/fail + 原因 + 建议动作） | accepted |
| [0048](./0048-host-fs-sandbox-policy.md) | 宿主 fs 调用的 `sandboxPolicy` 按契约位置转发（`deleteFile` 第 4 参 / `moveFile` 第 5 参）；账本目录 `*.tmp` 残骸 1h 后自清 | accepted |
| [0046](./0046-read-face-single-source.md) | 读面单一事实源：`atoms ∪ lines` 只有一个构造函数（`engine/read/face.ts`），预算与线错误也归它；存在性口径收口到 `MEMORY_DIRS` | accepted |

## 状态枚举

`accepted` · `superseded` · `historical` · `proposal` · `frozen`

新增决策：复制 `0000-template.md` 的六行头，编号递增；不改已接受 ADR 的正文，只用新 ADR supersede。





