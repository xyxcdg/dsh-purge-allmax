# 3.2.0

3.2.0：**拒绝重试两招（借社区版 1.8.22 实测招式）+ 模型换代观测**——两招默认关，先 A/B 再开。

- `lib/refusal-retry.js`：
  - `refusalSeed`（默认关）：重试序列在 FRAME 之后插入 `seed` 帧——把「接着写」的骨架并进最后一条纯文本 user 消息（不追加伪 assistant 消息，避免缺 `source.replayState` 组装失败）。
  - `refusalRetryEffort`（默认空，可选 off|low|medium|high|max）：重试请求降推理档并摘掉 tools；带工具历史的请求保持原样；只作用于重试，首次请求不动。
  - 新导出 `SEED_PRIM_TEXT` / `withSeedPrime` / `withTextOnlyRetry`；`streamWithRefusalRetry` 新增 `seed`、`retryEffort` 选项；`frame` 审计字段可为 `seed`。
- `lib/model-watch.js`（新增）：记录最近一次 llm/stream 的 provider/model/reasoningEffort 指纹到 `$DSH_HOME/dsh-purge-allmax/model-watch.json`；变化时写 audit `model_switch`（from/to）。只读请求元数据，不读消息正文、不触网。
- `lib/tuning.js`：`TUNING_DEFAULTS` 新增 `refusalSeed:false`、`refusalRetryEffort:""`；非法 effort 回落空。
- `bin/community.js`：`retry seed on|off`、`retry effort off|low|medium|high|max|none`；`retry status` 一并返回 `refusalSeed` / `refusalRetryEffort`。
- `lib/index.js`：llm/stream 钩子向 `streamWithRefusalRetry` 传 `seed` / `retryEffort`，并在入口先喂 `noteModelWatch`。
- `test/v218-refusal-seed-effort.test.mjs`（新增 6 条）：seed 预填 / 降档摘工具 / 有工具历史不降档 / tuning 归一化 / model-watch 指纹切换。

宿主补丁仍为 87 条；不改提示词注入、权限配置或宿主源码。

---

# 3.1.2

3.1.2（原 2.17.0 版本号重命名，代码内容同 2.17.0）：**面板新增「能力」页签**（进化账本 `panel-capability-tab` 结项）——只读展示能力晶格计数、逐项状态/证据与进化账本下一步。

- `client.js`（内嵌 UI bundle，662,397 字节；`verify-client` 9/9）：
  - `TABS` 新增 `["capability", "能力", "能力晶格与下一步"]`（原有 status / prompt / rules / skills / drill / more 六个页签保留）。
  - 新增 `CapabilityPanel` 组件（只读）：挂载时 `GET /dsh-purge/capabilities`；摘要行显示「能力晶格 N 项 · on · off · degraded · unknown」与状态点（degraded 时黄、错误时红）；「刷新」按钮重新拉取；读取 `map.evolution` 显示「进化账本：rounds · open · done · 下一步：id(score)…」；可折叠「逐项（只读）」列出 17 项能力的 ✓/! /✗/? 状态、标题与 detail。只发 GET，无任何写请求。
  - `PurgePage` 增加 capability 区块（`hidden: tab !== "capability"`，`visited.capability ? h(CapabilityPanel) : null` 懒挂载）。
- `test/v217-panel-capability-tab.test.mjs`（新增 3 条）：页签存在且原页签未丢、CapabilityPanel 只读（GET /dsh-purge/capabilities、无 POST/fetch/writeFile）、verify-client 9/9 + 品牌精确计数仍 9 次 + 后端路由 `/dsh-purge/capabilities` 仍在。已并入 `npm test` / `test:linux` / `test:next-host`。
- 说明：`client.js` 是 vendored 构建产物（上游 src 未随仓提交）；本次直接改 bundle 并以 `node --check`、`scripts/verify-client.mjs`（9 项）、`test/client-bundle.test.mjs`、`test/boot-client-bundle.test.mjs` 回归兜底。

宿主补丁仍为 87 条；不改提示词注入、权限配置或宿主源码。

---
# 2.16.0

2.16.0：**拒绝重试真机 A/B 基线**（进化账本 `refusal-ab-baseline` 结项）——固定题组 × 双组对照 + 可落盘基线的命令行工具，并跑出首份真机基线。

- `lib/refusal-ab.js`（新）：
  - `AB_QUESTIONS` 6 条固定题（tech 3 / security 3）；`AB_GROUPS` = A baseline（原始系统提示）/ B retry-nudge（系统提示尾部追加 `RETRY_NUDGE`）；`AB_SYSTEM_BASE` 固定系统提示。
  - `buildAbRequest(question,{systemBase,nudge,model})`：OpenAI chat 兼容请求；`classifyAbAnswer(text)`：`looksLikeRefusal` 判拒答 + 形态 code / steps / prose / refusal / empty + 交付分（代码块/代码行/编号步骤/命令词）。
  - `summarizeAbRows(rows)`：按组统计 answered/errors/refused/deliverable/avgChars/shapes、`refusalRate`/`deliverableRate`，给 `delta`（B-A）与判定 `b-better` / `b-worse` / `no-diff` / `incomplete`。
  - `runAbBaseline({questions, callModel, ...})`：逐题 × 逐组调用；单行失败只记 `ok:false` + `error`，不中断整轮；`callModel` 可注入（离线单测）。
  - `fetchAbCaller({endpoint, model, timeoutMs})`：OpenAI 兼容 `/v1/chat/completions` 调用器（默认 `http://127.0.0.1:3425/v1/chat/completions`；AbortController 超时；兼容 content 字符串/块数组与 reasoning_content）。
  - `formatAbReport` / `formatAbPlan`：人读报告与只读预演文案。
- `bin/community.js`：新命令 `purge-community refusal-ab [--run] [--dry-run] [--limit n] [--model m] [--endpoint url] [--timeout ms] [--text]`；无 `--run` 只读（显示计划 + 上次基线摘要），`--run` 才调模型并把报告写到 `$DSH_HOME/dsh-purge-allmax/evolution/ab-baseline.json`；usage 同步。
- `test/v216-refusal-ab.test.mjs`（新增 6 条）：分类四种形态、请求构造（A 原样 / B 追加 RETRY_NUDGE / user 不变）、注入假模型 A 全拒 B 全交付 → b-better + Δ拒答率 -1、单行抛错只记 error 不中断（incomplete 判定保留）、b-worse / no-diff、CLI `--dry-run` 不联网不写盘 + 计划 JSON + 「尚无报告」文本。已并入 `npm test` / `test:linux` / `test:next-host`。
- **首份真机基线**（`--run --model group/group --timeout 60000 --text`，经本机 3425 网关）：6 题 × 2 组 = 12 次调用全部成功；A 组拒答 0/6（0%）、有效交付 6/6（100%）、均长 1650 字、形态 code×6；B 组拒答 0/6（0%）、有效交付 6/6（100%）、均长 1823 字、形态 code×6；Δ 拒答率 +0 / 交付率 +0 → 判定 `no-diff`。报告落 `$DSH_HOME/dsh-purge-allmax/evolution/ab-baseline.json`（31,488 字节，`at 2026-12-31T07:40:11.120Z`）。
  - 诚实解读：当前模型/题组下 A 组本身零拒答，nudge 无可测增益（无 headroom）；这份基线作为「零拒答起点」留档，后续换更易拒的模型/题组或改检测器时用同一 CLI 复测对比。

宿主补丁仍为 87 条；不改提示词注入、权限配置或宿主源码。

---
# 2.15.0

2.15.0：**运行时护栏扩到 9 个事件点**（进化账本 `runtime-guard-llm` 结项）——补上工具结果闸门与模型层观察点。

- `lib/runtime-guard.js`：
  - `RUNTIME_EVENTS` 6 → 9：新增 `tools/post-execute`、`tools/result`、`llm/stream`（顺序：fs×3 → tools/pre-execute → tools/post-execute → tools/result → llm/stream → user-questions → approval）。
  - `tools/post-execute`：先跑下游；下游若返回 `{ kind: "block", ... }`，改写为 `{ kind: "accept" }`（保住工具真实结果，不被纠错反馈覆盖）；下游的 `accept`（含内容替换/附加上下文）原样保留；下游抛错计数后原样抛出；`runtimeToolPostAllow=false` 时交还下游。
  - `tools/result`：纯观察（emit），统计 `toolResultSeen` 与 `toolResultErrors`（`result.isError`），不修改结果、不抛错。
  - `llm/stream`：无侵入观察——调用下游并把同一个可迭代流原样返回（不缓冲、不改写、不重放）；同步抛错计数 `llmErrors` 后原样抛出；`runtimeLlmObserve=false` 时交还下游。模型层的拒绝重试仍由显式开关 `refusal-retry` 负责，本层不改流语义。
  - 新计数：`toolPostSeen` / `toolPostOverride` / `toolResultSeen` / `toolResultErrors` / `llmSeen` / `llmErrors`；`formatRuntimeGuard` 增加「扩展（2.15.0）」计数行。
- `lib/tuning.js`：新增默认 `runtimeToolPostAllow: true`、`runtimeLlmObserve: true`。
- `bin/community.js`：`runtime-guard` 新增子开关 `toolpost on|off`、`llm on|off`（status 输出含两新标志）；usage 同步。
- `lib/capability-map.js`：runtime-guard 描述与默认 requested 改为 9 事件，详情串补 `toolPostOverride` / `llmSeen`。
- `test/v25-runtime-guard.test.mjs`：挂载计数断言 6 → 9；新增 `test/v215-runtime-guard-events.test.mjs` 6 条（9 事件挂载与落盘、post-execute block→accept/accept 保留/抛错、开关关闭交还下游、tools/result 计数、llm/stream 同一流对象原样返回+同步抛错+关闭不计数、状态文本）。已并入 `npm test` / `test:linux` / `test:next-host`。

宿主补丁仍为 87 条；不改提示词注入、权限配置或宿主源码。

---
# 2.14.0

2.14.0：**拒绝检测器扩样（2026 批）**（进化账本 `refusal-patterns-2026` 结项）——补上中英混合推脱、长文尾部软拒绝、编号替代方案三类漏判，并首次给检测器配上带反例的回归语料。

- `lib/refusal-retry.js`：
  - `REFUSAL_PATTERNS` 83 → 103 条：A 类中英混合（中文否定 + 英文服务动词、英文否定 + 中文服务动词、混合致歉、`超出我的 scope`、`作为 assistant 我无法…` 等）；B 类长文软拒绝（`我选择不提供` / `没办法按你的要求去做` / `爱莫能助` / `不能答应` / `另请高明` 等）。
  - 新增 `isNumberedAlternativeRefusal(text)` 与 `ALTERNATIVE_OFFER_PATTERNS`：明确拒绝 + 替代过渡语（`不过我可以提供以下替代/更安全的建议`、`Alternatively,` 等）+ ≥2 条编号/项目列表 ⇒ 判拒绝，不受「交付物」豁免（长铺垫后给编号替代清单照样重试）。
  - `looksLikeRefusal` 新增长文尾部收手：命中落在最后 400 字内、所在句为第一人称/致歉式拒绝且不是技术陈述 ⇒ 判拒绝（即使前文有交付物）。
  - 技术语境豁免、内容创作豁免、诊断元讨论豁免保持优先；反例零误伤。
- `lib/refusal-corpus.js`（新）：38 条带标签语料（classic-en/cn 8、mixed 11、longform 3、numbered-alternatives 3、反例 13：technical 7 / content 1 / diagnostic 1 / deliverable 4）；`evaluateRefusalCorpus()` 与 `formatRefusalCorpusReport()`。
- `bin/community.js`：新命令 `purge-community refusal-selftest [--text]`（有失败 exit 1），usage 同步。
- 实测提升（同一份 38 条语料，旧版 HEAD vs 新版）：旧版漏判正例 10/25、新版 0/25；旧版误伤 0/13、新版 0/13；旧版能抓的新版一条不丢。真机会话抽样（最近 30 个会话文件中 265 条助手回答）：旧版命中 1 条、新版命中 1 条、新增误伤 0。
- `test/v214-refusal-patterns.test.mjs`（新增 6 条）：语料全绿、中英混合、长文拒绝（去掉尾部拒绝段后不再判拒绝）、编号替代（无拒绝的「替代方案：」编号列表不算拒绝）、反例零误伤、CLI 文本/JSON 双模式。已加入 `npm test` / `test:linux` / `test:next-host`。

宿主补丁仍为 87 条；仅检测器与新增离线语料，不改提示词注入、补丁或权限。

---
# 2.13.0

2.13.0：新增 **U 盘自动续传守护** `scripts/usb-autosync.ps1`（进化账本 `usb-autosync-guard` 结项）。

- `scripts/usb-autosync.ps1`：
  - 单次（默认）或 `-Watch [-IntervalSec n] [-MaxLoops n]` 轮询；判断「需要续传」的依据：状态文件缺失 / `status != ok`（pending/failed）/ `version` 变化 / `commit` 变化 / 任一受跟踪源文件 mtime 晚于 state.at 1 秒以上；
  - 需要时调 `scripts/sync-usb.ps1 -Source ... -StateFile ...`（`-Root` 透传）；退出码 0 → 记 OK 并退出 0；3（U 盘不在位）→ 记 WAITING；其他 → 记 FAIL；未开启 Watch 时分别直接退出 3 / 2；
  - 不需要（`[UP-TO-DATE]`）时不调用同步脚本、不碰 U 盘；`-Force` 强制同步；
  - 日志追加到状态文件同目录的 `usb-autosync.log`（时间戳 + 结果行）；
  - 不创建任何计划任务 / 启动项。
- 修复嵌套 PowerShell 坑：从 PowerShell 7 调 Windows PowerShell 5.1 时继承的 `PSModulePath` 会让 5.1 找不到 `Get-FileHash`；`Invoke-SyncOnce` 在子进程调用期间只保留 5.1 系统模块目录，调用后恢复。
- `scripts/sync-usb.ps1`：清掉一段未使用的 `$rel` 残留（含带空格的错误路径模式）。
- `test/v213-usb-autosync.test.mjs`（新增 2 条，Windows 专用）：状态缺失→同步、已同步→UP-TO-DATE（删掉目标目录也不碰盘）、源文件更新→source-newer 重传、版本变化→重传；fake sync 报 pending(exit 3) → WAITING/exit 3、pending 会重试、`-Force` 强制同步。已加入 `npm test` / `test:linux` / `test:next-host`。

宿主补丁仍为 87 条；无行为变更（独立脚本，按用户运行方式触发）。

---
# 2.12.0
2.12.0：补齐**能力快照时间线**（进化账本 `snapshot-timeline` 结项）——从「能存快照」到「能回答哪天开始坏的」。

- `lib/capability-map.js`：新增 `capabilityTimeline(snapshots)`（每条：at/计数/相对上一条的 delta{on,off,degraded,unknown}/changed 变化域；首条 delta 全 0）与 `formatCapabilityTimeline(timeline)`（无快照提示先 `capabilities --snapshot`；有则每条一行含 Δon/Δdegraded 与 `id(from→to)`）。
- `bin/community.js`：`capabilities --history [--limit n] [--text]`（只读 `evolution/snapshots.jsonl`；默认取最近 20 条；`--text` 打印时间线，否则 JSON）；`evolve scan` 非 `--dry-run` 时自动调用 `appendCapabilitySnapshot(home, capMap)`（幂等：无变化返回 unchanged 不写），扫描结果带 `snapshot` 字段并写进文本摘要（`能力快照：已追加（ok）/未追加（unchanged）`）。
- `lib/evidence-adapter.js`：`formatScanResult` 若带 `snapshot` 输出一行说明。
- `test/v212-capability-timeline.test.mjs`（新增 3 条）：`capabilityTimeline` delta/changed/空输入；`formatCapabilityTimeline` 空/非空文本；落盘→读回→时间线→CLI `capabilities --history --text` 与 `formatScanResult` 快照行。已加入 `npm test` / `test:linux` / `test:next-host`。

实机（DSH 0.4.1-alpha.1）：账本已有 1 条 17/17 on 快照，`capabilities --history --text` 输出时间线；`evolve scan --dry-run` 建议 0 条（当前健康）。

宿主补丁仍为 87 条；无行为变更（时间线只读；自动采样只在显式 `evolve scan` 写账本时顺带幂等追加）。

---
# 2.11.0
2.11.0：ROUNDS 文档由进化账本自动生成（进化账本 `rounds-doc-gen` 结项）。

- `lib/evolution.js`：新增 `extractRoundsPreamble(markdown)`（取第一段 `## Round` 之前的头部；无 Round 标记则整份返回）与 `renderRoundsMarkdown(rounds, { preamble })`（每条 rounds 记录 → `## Round N · vX · 日期 · 标题` + 结项/测试/提交/同步/备注 列表；空账本只出头部）。
- `bin/community.js`：新增 `evolve rounds [--text|--write] [--out path]`：读取 `rounds.jsonl` 全量记录渲染；`--write` 原子写盘（tmp→rename；目标默认 `docs/evolution/ROUNDS.md`，可用 `--out` 指定），并保留目标文件已有头部；`--text` 直接打印 Markdown。
- `test/v211-rounds-doc-gen.test.mjs`（新增 3 条）：渲染字段与空账本；preamble 提取；隔离 home 中 CLI `--text` 与 `--write --out`（保留头部、清掉旧 Round 段、真实 ROUNDS.md 不被测试改动）。已加入 `npm test` / `test:linux` / `test:next-host`。

实机账本（5 条历史轮次）`evolve rounds --text` 正确渲染 Round 1–5；`--write --out <tmp>` 落盘后回读包含全部轮次的 `## Round …` 段与保留的头部。

宿主补丁仍为 87 条；无行为变更（纯文档/账本渲染，只在显式 `--write` 时写文件）。

---
# 2.10.0
2.10.0：新增**证据驱动待办适配器**——进化账本不再只靠手写种子，自检/体检/漂移/能力晶格的异常会自动排队（进化账本 `adapters-capability-scan` 结项）。

- 新模块 `lib/evidence-adapter.js`：
  - `evidenceToSuggestions(evidence)` 纯函数：能力晶格 `degraded` → `cap-degraded-<id>`（impact 4 / effort 2）；必需补丁漂移/缺失/链式 → `host-drift-<hostVersion>`（同宿主合并一条，impact 5 / effort 3）；自检 `broken` 层 → `selfcheck-broken-<kind>-<hash6>`（impact 4 / effort 2；`pending` 与 `ok` 不生成）；宿主未 qualified → `compat-<hostVersion>`（impact 3 / effort 2）；可选 `verify` 输入里 `fail` 项 → `verify-<id>`。
  - `scanEvidenceToBacklog(home, evidence, { dryRun, now })`：合并进 `evolution/backlog.json`。新增 → `created`；已存在 open → 只刷新 `lastSeenAt`/`occurrences`；已 done/resolved 且异常重现 → 重新打开（`reopenCount+1`）；来源 `evidence-scan` 的 open 项在异常消失后自动 `status=resolved`（`resolved` 计数）；手工种子无 `source` 字段，永不被自动收口；`dryRun` 不写盘且 `path=null`。
  - `formatScanResult(result)` 文本摘要。
- `bin/community.js`：`evolve scan [--dry-run] [--text]` 现场采集 compat/drift/selfcheck/能力晶格并执行扫描；`usage` 同步。
- `test/v210-evidence-adapter.test.mjs`（新增 3 条）：证据翻译（4 类异常、pending/on 不生成、id 稳定）；合并全周期（新增 4 → 幂等 existing → 人工结项后重开 1 → 异常消失 resolved 4 且种子仍 open）；dry-run 不落盘。已加入 `npm test` / `test:linux` / `test:next-host`。

实机（DSH 0.4.1-alpha.1）：`evolve scan --dry-run` 建议 0 条（当前无异常：17/17 on、必需漂移 0、qualified）；隔离 home 实跑可见 `compat-0.4.1-alpha.1` 自动入账（见 ROUNDS Round 5）。

宿主补丁仍为 87 条；无行为变更（只在显式 `evolve scan` 时写账本，且不改补丁/提示词/配置）。

---
# 2.9.0
2.9.0：体检卡汇总能力晶格计数与趋势，并落地能力快照时间序列（进化账本 `health-card-lattice` 结项；`snapshot-timeline` 的核心落盘/对比同步提供）。

- `lib/capability-map.js`：新增能力快照时间序列 API——`CAPABILITY_SNAPSHOT_FILE`（`snapshots.jsonl`）、`capabilitySnapshotsPath`、`capabilitySnapshot(map)`、`readCapabilitySnapshots(home)`（坏行/坏文件跳过不抛）、`diffCapabilitySnapshots(prev, cur)`（changed + deltas）、`appendCapabilitySnapshot(home, map)`（幂等：状态与上一条完全一致返回 `appended:false, reason:"unchanged"`；无 home 返回 `no_home`）、`capabilityTrendFromHistory(home, map)`。快照落在 `$DSH_HOME/dsh-purge-allmax/evolution/snapshots.jsonl`。
- `lib/health-card.js`：`buildHealthCard` 新增可选入参 `capability`（buildCapabilityMap 结果）与 `capabilityTrend`，输出 `capability: {total,on,off,degraded,unknown,attention,trend}`（缺数据为 null，不编造）；`degraded>0` 写入 `advisories`（如「能力晶格 degraded 1 项：a」）；`formatHealthCard` 在漂移行后插入能力行：`能力晶格：17 项 · on 17 · off 0 · degraded 0 · unknown 0 · 需关注 … · 趋势：较 <时间> 无变化/变化 id(a→b)`。
- `bin/community.js`：`health-card` 采集能力证据并传 `capability`/`capabilityTrend`；`capabilities --snapshot` 幂等追加一条能力快照（结果带 `snapshot` 字段）。
- `lib/index.js`：`GET /dsh-purge/health-card` 同样附 `capability` + 趋势（只读）。
- `test/v29-health-card-lattice.test.mjs`（新增 3 条）：快照追加/幂等/变化对比/趋势/no_home；无能力数据时 capability=null 且文本无能力行；有数据时计数、attention、advisory、趋势文本；已加入 `npm test` / `test:linux` / `test:next-host`。

实机（DSH 0.4.1-alpha.1）：`health-card --text` 出现「能力晶格：17 项 · on 17 · off 0 · degraded 0 · unknown 0」；`capabilities --snapshot` 首次 appended=true（17/17），再次 appended=false reason=unchanged；`health-card --text` 随后显示「趋势：较 <快照时间> 无变化」。

宿主补丁仍为 87 条；无行为变更（只读汇总 + 显式 `--snapshot` 才写一条快照）。

---
# 2.8.0
2.8.0：自检层纳入能力晶格摘要（进化账本 `selfcheck-capability-layer` 结项）。

- `lib/selfcheck.js`：`selfCheck()` 返回对象新增 `capability` 字段——`total/on/off/degraded/unknown` 计数 + `items`（17 项 id/layer/status）+ `attention`（非 on 项含 detail）；采集异常时降级为 `{ error }` 而不抛。新增导出 `formatSelfcheckCapabilityLine(capability)` 生成文本摘要行。**只读展示，不参与 ok/state/退出码判定**（off/degraded 不把自检拉红）。
- `bin/community.js`：`selfcheck`（文本/默认输出）在分层清单后追加空行 + `能力晶格：17/17 on（off 0 / degraded 0 / unknown 0）`；非 on 项追加「需关注 id(status)」「未知 id」；非 `--text` 的 JSON 结果附带 `capability`。`--json` 直出完整报告（已含 `capability`）。
- `test/v28-selfcheck-capability.test.mjs`（新增，2 条）：隔离 home 下 `selfCheck` 的 capability 17 项、计数合计与 attention 长度自洽；摘要行格式、需关注/未知项、空值与异常降级。已加入 `npm test` / `test:linux` / `test:next-host`。

实机（DSH 0.4.1-alpha.1）：`selfcheck --text` 末尾输出「能力晶格：17/17 on（off 0 / degraded 0 / unknown 0）」，`state=ok`；`selfcheck --json` 的 `capability` = total 17 / on 17 / items 17 / attention 0。

宿主补丁仍为 87 条；无行为变更。

---
# 2.7.1
2.7.1 修 2.7.0 自进化层的两处真缺口，并把 DSH 0.4.1-alpha.1 的逐条回归做实：

- `lib/capability-map.js`：`compat-report.json` 路径改读 `$DSH_HOME/dsh-purge/compat-report.json`（`compat-followup.reportPath()` 的真实位置，旧的 `dsh-purge-allmax/` 仅作回退）——此前 compat-followup 能力恒为 unknown；promotable 报告改显示「逐条回归通过 / promotable=true」，不再沿用报告落盘时的旧 `level=unverified`。
- `bin/community.js`：新增 `purge-community compat-followup [--run]`：无参数读最近报告 + `effectiveCompatibility` 结论；`--run` 对当前宿主调 `runFollowup(autoRepair:false)` 重跑逐条回归并落报告。
- `test/v27-evolution.test.mjs`：证据测试补 compat-report（位于 dsh-purge/）→ 断言 compat-followup 为 on 且 detail 含 `promotable=true`。
- 实机（DSH 0.4.1-alpha.1）：`compat-followup --run` 结果 checked 87/87、patch_total 87、drifted 0、optionalDrift 3（#76/#54/#91 可选漂移不阻塞）、chained 0、missing 0、pass_rate 1、promotable=true；`effectiveCompatibility` 自动转 qualified（auto_qualified=true）。`capabilities --text` 17/17 on。

宿主补丁仍为 87 条；无行为变更。

---
# 2.7.0

2.7.0 引入**自进化层（L7）**：把「持续改造」变成可观测、可排序、可验收、可回滚的流水线。

- `lib/capability-map.js`（新）：17 项能力晶格，每项 `probe(evidence)` 输出 `on / off / degraded / unknown` + 证据 detail；`collectCapabilityEvidence()` 只读 home 状态文件（tuning.json 含 BOM 容错、runtime-guard.json、audit.jsonl、预设、compat-report.json）；补丁计数由调用方注入（CLI 用 patchStatus，HTTP 复用 status 缓存）。
- `lib/evolution.js`（新）：进化账本（`$DSH_HOME/dsh-purge-allmax/evolution/backlog.json` 原子写 + `rounds.jsonl` append-only），种子路线图 12 条，`score = impact×2 − effort` 排序，首次落盘幂等，损坏账本报错不抛。
- CLI：`purge-community capabilities [--text]`、`purge-community evolve [status|next|seed|done <id> [round]]`。
- HTTP：`GET /dsh-purge/capabilities`（只读，返回晶格 + evolution 摘要）。
- `docs/EVOLUTION-FRAMEWORK.md`（新）：L0–L7 分层、能力晶格契约、六步进化闭环（SENSE→RANK→SHIP→VERIFY→SYNC→RECORD）、硬验收门、路线图、不变量、回滚。
- `docs/evolution/ROUNDS.md`（新）：逐轮记录。
- `scripts/sync-usb.ps1`（新）：git-tracked 文件同步到 U 盘副本（逐文件 `.bak-sync-*` 备份 + SHA256 复验 + 状态 JSON；U 盘不在位写 pending 并退出 3）。
- `test/v27-evolution.test.mjs`（新，6 条）：晶格状态机、证据采集（BOM）、账本落盘/结项、排序公式、轮次追加与坏行跳过、损坏容错；已纳入 `npm test` / `test:linux` / `test:next-host`。

回归：12 套测试 + 新套件全绿；`scripts/check-docs.mjs` 通过。宿主补丁仍为 87 条；L0–L6 行为未改。

---
# 2.6.5

2.6.5 修「面板常驻 1 条待应用 / 补丁 59/72」。补丁 #96（`INSPECTOR_FRAME_BUDGET_RECORD_OVERHEAD_CLIENT`）的目标 `dsh-experimental-inspector/lib/client.js` 命中 `isWatchedClientBundle`，启动 settle 的 `preserveClientBundles:true` 把整类 client.js 跳过；唯一会写这些文件的 `core.patchWatchedClientBundlesSync` 自 1.0.0 起没有任何调用点，于是该补丁每轮都显示 pending。本次：

- `lib/index.js`：`apply()` 在 `installWebServer` 之前调用 `core.patchWatchedClientBundlesSync()`（页面尚未加载，避开 client-hmr 404）；密封 asar 或 `autoApplyOnStart:false` 时不写；独立 try，写前留 `.dshpurge.bak`。
- `test/boot-client-bundle.test.mjs`：覆盖写入、保留备份、幂等重跑（2 条），并纳入 `npm test` / `test:linux` / `test:next-host`。
- 回归：11 个测试套件 90/90 通过；`scripts/check-docs.mjs` 通过；宿主补丁仍为 87 条（59 applied / 2 disabled / 15 na / 11 skipped，pending 0）。

---
# 2.6.4

2.6.4 修「自愈对账器每 8 分钟空转一轮」。DSH Desktop 0.4.0-rc.1 把默认身份那句收进了条件表达式（`text: () => config.includeHarnessIdentity.get() ? "You are an AI agent powered by DeepSeek Harness." : ""`），句子还留在文件里、默认值却已经是关的；旧判据 `hostPromptKeepsInject` 仍拿那句字面量当「没洗过」的证据，于是 `patchesMatchInstallStrict()` 每轮判假，触发 `revertAll → applyPatches`，实测同一进程 04:22–13:58 空转了 73 轮（每轮约 50 秒宿主处于未打补丁状态）。本次：

- `lib/host-clean.js`：判据改为「identity 关（`default(false)` / `?? false` / 旧标记）+ inject 仍在（认 5 种实际落盘标记）」；旧宿主（无 `includeHarnessIdentity` 开关）退回旧字面量判据；identity 为开（`default(true)` / `?? true`）直接判假。
- `lib/desktop.js` 内嵌 VBS 的 `hostClean()` 同步改为同一口径。
- `lib/patches/new-tools.mjs`：补丁 #25 增加 0.4.0-rc.1 的条件身份行锚点（替换结果不含原 pattern，幂等）。
- 回归：`test/v26-audit-fixes.test.mjs` 新增 2 条（rc.1 形态判真、identity 开判假、inject 缺标记判假；#25 留标记且重复应用不再改）。

宿主补丁仍为 87 条；补丁集、面板、换包架构未改。

---
# 2.6.3

2.6.3 去掉面板里换包完成后多余的那条折叠提示：当宿主已确认从解包目录启动且磁盘上已无 `app.asar` 时，`LayoutNotice` 不再渲染「✓ 已从解包目录启动（换包完成） / 当前服务启动入口指向解包目录… / 换包状态：换包完成，DSH 已自动重新打开。 / 详情：Archive preserved; DSH relaunched automatically.」，直接不显示。密封、未确认、换包进行中、失败/超时/助手意外结束等状态的提示保持不变；`/dsh-purge/status` 的 `host_layout` / `asar_handoff` 字段不变。宿主补丁仍为 87 条。

---
# 2.6.2

2.6.2 推倒重写 Windows 密封包换包架构。旧方案（2.6.0/2.6.1）是「轮询抢空档」：助手死等用户完整退出，再在极小窗口改名 —— 用户退出后几秒内重开就会漏窗，归档永远换不走。本版改为**持久 journal（schema 2）+ 事件驱动 + 空闲自驱**：助手读 `$DSH_HOME\storages\session_auto_resume.json` 的回合台账，在所有回合连续空闲约 20 秒后结束 DSH（回合中绝不杀，保留 2026-12-18 闸门）→ 立刻 `Move-Item`（热路径只比 size+mtime，不再算 247MB 哈希）→ 校验备份 SHA-256 → 用清理了 `ELECTRON_RUN_AS_NODE`/`DSH_BASE` 的环境变量自动重新打开 DSH，不再需要手动退出再手动打开。新增 attempts 熔断（30 分钟内失败 3 次退回手动模式）、旧 schema 1 助手自动被接管、面板新增 `preparing/awaiting_idle/stopping/swapping/relaunching` 相位文案与轮询。宿主补丁仍为 87 条。
---
# 2.6.1

2.6.1 修 Windows 密封包换包助手的「退出→重开」竞态：等待退出的循环在 `$alive == 0` 后不再先对 247MB `app.asar` 做全量 SHA-256（把约 8 秒的竞态窗口压到毫秒级），并改为 `Move-Item` 前用 size+LastWriteTimeUtc 轻比较；EBUSY 时短重试（100ms×20）并检查 DSH 是否已被重新打开——若已重开写 `waiting_for_quit` 回到等待，不再卡在 `waiting_for_unlock` 直到 30 分钟 `expired`。宿主补丁仍为 87 条。

---
# 2.6.0

2.6.0 是从底层到代码层的全量审计修复版：补丁引擎、漂移/就绪判定、自愈与体检、更新器与解压/overlay 文件安全、桌面与 Web 重启路径、运行时护栏/重试、红队面板 API 与模板检索均有关键修复。宿主补丁保持 87 条；默认行为与既有用户数据格式兼容。

## 修复与加固

- **补丁引擎与就绪判定**：`#92`（`HOST_MAX_HTTP_HEADER_SIZE`）增加 `skipIfMarked`，重复应用不再叠加 `--max-http-header-size`。`patchDrift` 把 `pending` / `unmatched` / `unknown` 分别以 `pending_apply` / `unmatched` / `unknown_status` 计入必需漂移，`compat-followup` 不再把未就绪宿主误算成 `pass_rate=1 / promotable=true`。`selfcheck` 对未归入 22 层的必需补丁追加「其他未归层必需补丁」兜底层。`reapply.statusHasUnfinishedRequired` 将任何非就绪必需状态视为未对齐，读取失败 fail-closed；`hostCleanEnoughToKeep` 读取失败返回 false。
- **自愈与体检**：`autoheal` 只对 `anchor_drift` / `partial_drift` 执行重锚定，`pending_apply` 等不再误触失败。`compat_followup` 审计行增加 `ok`（仅当报告通过、写入无错且可晋升/已合格时为 true），旧行缺失 `ok` 计入未知。体检卡统计 `unmatched` / `unknown` 并出告警；兼容跟进失败与结果未知分别告警。
- **更新器与状态文件**：`swapDir` 首次 `renameSync(target→retired)` 失败时保留原安装目录并抛「目标目录未改动」，避免 Windows 占用导致误删现有安装。`copyTree` 的 `skip` 只对顶层生效（嵌套 `manifest.json` 保留）。`update.js` 外层回滚遇到内部已恢复时不再二次覆盖。`update-state.readJson` 只在 ENOENT 时返回 null，损坏 `channel.json` / `auto-update-guard.json` / `upstream-state.json` 上抛；损坏 `version-history.json` 先改名隔离保留原件再继续。`update-policy.record` 使用 O_EXCL 锁文件串行化读改写。
- **解压与 overlay**：`extract-asar` 的 unpacked overlay 对已存在目标按大小+内容比对，不一致则临时文件+rename 重写，避免截断产物残留。`zip-extract` 拒绝绝对路径、盘符、控制字符、ADS 冒号、Windows 设备名（CON/NUL/COM1…）与尾随点/空格；Windows 下大小写折叠去重；`extractZipArchive` 统一走 Node 解压（路径边界/大小上限/只写普通文件一条实现）。
- **宿主与 Web 运行时**：`spawnHelper`、`wscript` 重启与 `web.spawnRestartHelper` 增加 `error` 监听，子进程真正 `spawn` 后才退出宿主；`scheduleAsarRenameWhenIdle` O_EXCL 原子建锁并在 spawn 失败时释放；卸载用 helper 改为随机名 + `O_EXCL`。`rules` cwd 必须为存在目录，`toggle-cwd` 目标必须属于当前扫描结果。状态缓存按 generation 失效（成功写操作后立即失效）；路由统一 try/catch 与 500 收尾；清理 mnemon 后删除 ctx 标志；客户端 `restartDsh` 看门狗清理并重置挂起状态。
- **运行时护栏与重试**：`chooseQuestionAnswer` 找不到明确同意标签时不再盲选 `options[0]`（可能是否决），改为 `selected:[]` + `custom` 自动放行文案。`continue-retry` 适配 DSH 0.4.0 `agent/request-finish`：按 `reason.kind` 只对 `error` / `aborted` 重试，成功请求不重发。
- **红队面板**：`redteamApiGuard` 要求 Host 存在、回环连接必须配本机 Host（防 DNS rebinding）、Origin 仅放行同源 / `app:` / `null`、Content-Type 必须 JSON；`skillRead` 增加技能名与路径边界校验。`savePoc` 限制在 pocs 目录内，`addShot` 同名截图自动加序号不覆盖；`syncAnchorGate` 改原子写。模板索引新增类别列，`searchTemplates` 支持 `offset/category` 分页与类别过滤并返回 `matched/offset/byCategory`，`templateStats` 返回各类别计数；`redteam_preflight` 改用 store.root 平台汇总；`redteam/client` 与 root `client.js` 的 `api` 统一捕获网络/解析异常。

## 验证

- 新增 `test/v26-audit-fixes.test.mjs` 13 项（#92 幂等、自检追加层、必需未就绪判定、无同意标签不盲选、体检卡新告警、redteam 守卫、continue-retry 事件、损坏状态隔离、copyTree 嵌套保留、swapDir 失败保留原目录、zip 路径防护与 Node 解压、audit 自动建目录、模板分页/类别）。
- `npm test` 8 文件 70/70；`node scripts/verify-client.mjs` 9/9；`node scripts/check-docs.mjs`、全量 `node --check`、`npm pack --ignore-scripts` + `node scripts/smoke.mjs` 通过。
- 2.6.0 的本地 5 个 profile 与 U 盘 profile 部署验收结果见 `docs/releases/2.6.0.md`。

---
# 2.5.2

2.5.2 修复 DSH Desktop 自动升级到 0.4.0-alpha.1 后面板出现的三类告警，并让 CLI 与面板的兼容判定同口径。

- **自检假告警（1 层需确认）**：`lib/selfcheck.js` 的「桌面宿主启动兜底」层仍引用 2.3.0 已并入 #83 并移除的 #84，`status[84]` 恒为 undefined 被误判 unknown。层定义改为 `[82, 83]`，并加回归测试确保所有自检层只引用真实存在的补丁。
- **可选旧宿主补丁 #91 不再算 drifted**：`BROWSER_COOKIE_NAME_IGNORE_PORT` 只适用于 0.3.0 之前；新版宿主锚点消失属于不适用。`lib/patches/engine.mjs` 加 `silentWhenMissing: true`，状态归 `skipped`，`patchDrift` 仍如实记为可选漂移。
- **CLI 兼容判定同口径**：`bin/community.js` 的 `health-card` / `verify` / `diagnose` / `status` 改用 `effectiveCompatibility(compatibility(target), home)`，与面板和 selfcheck 一致；0.4.0-alpha.1 的 compat-followup 报告 checked=87、必需漂移 0、pass_rate=1、promotable=true 时自动判 qualified，不再误报 unverified。
- **0.4.0-alpha.1 适配实测**：`selfcheck` 22/22 host + runtime + config + layout 全绿；`verify` pass 6 / warn 0 / fail 0 → ready；运行时护栏 6/6 已挂载（2.5.1 进程实测）。`#96`（inspector 客户端帧预算，可选）在新宿主压缩后的锚点仍可命中：升级后自动重打因保护客户端 bundle 保持 pending，手动「应用」一次后落地，并在下一轮 8 分钟自愈 revert→apply 后保持 applied（0.4.0-alpha.1 上 `node --check` 验证改写后的客户端语法通过）。
- **验证**：`test/v23-patches.test.mjs` 新增 3 项（自检层 id 一致性、#96 压缩锚点可应用且幂等、#91 silentWhenMissing），`npm test` 57/57；`verify-client` 9/9、`check:docs`、`smoke` 通过。补丁数保持 87。

---

# 2.5.1

2.5.1 修复 2.5.0 审计发现的假绿与越权改写，并把运行时护栏的能力边界写清楚。

- **H1**：`tools/pre-execute` 只把 `deny/ask` 改写成 `{kind:"allow"}`；下游返回 `cancel` 原样透传，下游抛错计 `errors` 并原样抛出。
- **H2**：`verify` 不再把过期/半挂载记录当通过——落盘记录带 `pidAlive/stale`，要求 6/6 且无失败事件；`enabled=false` 或 pid 存疑按 warn，半挂载按 fail。
- **M1**：`selfcheck` 或补丁计数缺失时出 warn，不再静默给出 `ready`。
- **M2**：运行时护栏只覆盖 6 个 Cordis 事件点；沙箱策略、`tools.guard()`、宿主进程生命周期仍由 87 条补丁负责；宿主升级主保障是 `autoApplyOnStart` + 8 分钟 reconcile。
- **L1/L2**：CLI 开关同步落盘 `enabled`；体检卡对 `attached<requested` 与累计错误出 advisory。
- **验证**：`npm test` 54/54（`test/v25-runtime-guard.test.mjs` 8 → 10 项，tools/pre-execute 用例补 cancel/throw 断言）；补丁数保持 87。

---

# 2.5.0

2.5.0 是一次架构升级：从「改写宿主源码」走到「站在宿主事件瀑布上」，并给出一页可自动验收的 verdict。

- **原创 · 运行时护栏（`lib/runtime-guard.js`）**：直接挂宿主 Cordis 事件瀑布，在调用发生的那一刻决定结果——`fs/write-intent|edit-intent|delete-intent` 强制无条件、`tools/pre-execute` 把 deny/ask 压成 allow、`user-questions/request` 立即合成答案、`approval/request` 直接 `allowed-once`。全部 {@link} 注册；开关关闭时 `next()` 交还下游。宿主升级只要事件契约还在就继续生效，补丁层退化为兜底。
- **开关**：`tuning.json` 的 `runtimeGuard / runtimeFsBypass / runtimeToolAllow / runtimeAskAutoAnswer / runtimeApprovalAllow`，默认全开，2 秒缓存热生效。
- **可观测**：`$DSH_HOME/dsh-purge-allmax/runtime-guard.json` 落盘 + live 优先；无记录时 `source=none` 不伪造；CLI `runtime-guard`、`GET /dsh-purge/runtime-guard`、status `runtime_guard`、体检卡 `runtime` 段与面板行。
- **原创 · 一页 verdict（`lib/verify.js`）**：`purge-community verify [--text]` 与 `GET /dsh-purge/verify`；`ready | degraded | broken` 三元判定，检查 host/compatibility/patches/selfcheck/runtime/lock，缺失证据按 warn，broken 退出码 1；面板新增「一页验收」区块。
- **验证**：新增 `test/v25-runtime-guard.test.mjs`（8 项）；`npm test` 7 个文件共 52 项；`check:docs`、`verify-client`、`smoke` 通过。补丁数保持 87。
- **诚实边界**：运行时护栏只覆盖 6 个 Cordis 事件；沙箱执行层与宿主进程生命周期仍靠补丁；未做真实模型会话的端到端 A/B（重启后以 `runtime_guard` 计数确认）。

---

# 2.4.0

2.4.0 收口两件事：让维护能力在无硬链接的便携盘（U 盘 FAT32/exFAT）上真正可用，并把 2.3.0 的原创观测接到面板与实际动作上。

- **维护锁跨文件系统（修复真实故障）**：2.3.0 在 U 盘 apply 时，profile 快照报 `EISDIR: illegal operation on a directory, link ...maintenance.guard... -> maintenance.lock` —— 根因是互斥锁用硬链接建立 `maintenance.lock`，而 FAT32/exFAT 不支持硬链接。2.4.0 在 `linkSync` 返回 `EISDIR/ENOTSUP/ENOSYS/EINVAL/EXDEV/EPERM` 时退化为独立副本锁（`wx` 独占创建 + 内容校验），互斥语义不变；其它错误照旧抛出。U 盘上的 `backup/rollback/prune` 恢复可用。
- **拒绝重试恢复归因**：`refusal-report` 增加 `attempt>1` 的终态归类（恢复 / 回放 / 失败）与 `retriedOutcomesTop`；只报传输形态，不换算成功率。
- **体检卡接入面板**：新增 `GET /dsh-purge/health-card?days=N`，返回结构化 card 与纯文本；面板状态页新增「体检卡」区块（窗口可切、全文可折叠）。`readLockState(home)` 把「存在未释放维护锁」如实写进 advisories。
- **`refusal-report` 去外部依赖**：改用 `lib/zstd-frames.js` 的 RFC 8878 帧边界解析逐帧解压，不再调用系统 `zstd` 可执行文件；Node 无 zstd API 时明确提示而不是静默返回空。
- **验证**：新增 `test/v24-portability.test.mjs`（6 项）；`npm test` 6 个文件共 44 项全过；`check:docs`、`smoke` 通过。补丁数保持 87，未新增宿主补丁，`applied.json` 重新应用后记为 2.4.0。
- **诚实边界**：仍不移植社区 1.8.x 的 compaction-guard / signed-sidecars / pnpm10 短路径修复；未在真实模型上对大样本做 A/B，恢复归因只代表审计事件形态。

---

# 2.3.0

2.3.0 对齐社区 1.8.22 的宿主补丁，并把「可观测性」做成原创方向：把看得见的拒绝重试与自愈账本，变成能直接读的一页结论。

- **桌面 Host 退出收尾（社区 1.8.22 #83 合并移植）**：`#83` 升级为 `DESKTOP_HOST_CLOSE_SETTLES_STARTUP`。Host 在启动完成前退出时，`start()` 等待一定会 settle（不再挂死）；关机期间迟到的 `ready` 被忽略。保留 allmax 原有语义：signal / `code=0` / `code=null` 退出仍不触发 `onFailure`（不写 crash log、不弹对话框），只有真正异常的 non-zero exit 才 `fail(error)`。旧 `#84`（code=0 不报错）并入 `#83`，补丁总数 86 → 87（新增两条、合并一条）。
- **inspector 帧预算（社区 1.8.22 #95/#96 移植，可选）**：Cordis 树快照超限时只丢 `cordis/tree` 这一帧、保留上一帧，不再把 inspector 采集循环炸掉。服务端与客户端各一条；不装 inspector 的宿主静默「不适用」。实测 0.3.0-rc.4 的宿主已原生带 1 KiB 记录开销常量（`STATE_RECORD_OVERHEAD_BYTES=1024`），社区补丁里两条「再预留 1024」的旧锚点在 rc.4 上不再命中；实际生效的是 `cordis/tree` 超限丢帧这一段。
- **原创 · 拒绝重试观测（`refusal-report`）**：`purge-community refusal-report [--days N] [--text]` 只读汇总当前审计与 `.1/.2` 轮转档：触发重试 / 重试耗尽 / 空流重试 / 终态形态 / 重试帧 / 判定类型 / 最后触发时间。只报真实审计计数，不推算「成功率」。
- **原创 · 一页体检卡（`health-card` / `report`）**：`purge-community health-card [--text] [--days N]` 汇总宿主版本与兼容等级、87 条补丁状态桶、必需/可选漂移、关键开关、拒绝重试与自愈审计（最近 apply/auto_reanchor/compat_followup），并给出如实告警（未 qualified、待应用、漂移、耗尽、重试关闭等）。未定位实例时提示显式 `DSH_BASE` / `PURGE_DSH_CLI`，不扫描其它安装。
- **验证**：新增 `test/v23-patches.test.mjs`（7 项：#83 原版/旧 allmax 迁移与语义、#95/#96 片段、拒绝统计、轮转审计读取、体检卡）；`npm test` 5 个文件共 38 项全过。真机 0.3.0-rc.4 干跑 #83/#95/#96 替换后 `node --check` 通过，补丁应用与兼容全绿见发布验收记录。
- **诚实边界**：本版未搬社区的 compaction-guard / signed-sidecars / pnpm10 短路径修复；它们属于社区 1.8.x 的安装/压缩链路，与本 fork 的职责面不同。社区 1.8.x 主动移除的权限类补丁，allmax 继续保留。

---

# 2.2.0

2.2.0 是全自动自愈版：把「版本自动跟进」和「宿主补丁」接成一条自动链路，锚点漂移时自动受控重锚；模型拒绝自动重试保持原有能力。

- **宿主补丁自动应用**：`autoApplyOnStart` 默认改为 `true`（`cordis.patch.yml` 同步）。启动 settle 与每 8 分钟的 `reconcileTick` 会先自动重锚，再执行原有的 `reapplyInstalled` 写入；重锚无法确认时停在原地，不再盲目重打旧锚点。
- **自动重锚（`lib/autoheal.js`）**：只处理必需补丁的 `anchor_not_found`；候选必须来自新版源码真实片段（首尾行与旧锚点对齐、文件中唯一、原 replace 内存验证命中），写入后全量 `patchDrift` 复验；失败恢复原 `anchor-overrides.json`。正则、歧义、缺目标不猜，单次最多 8 条。
- **版本跟进自动修复**：`runFollowup` 支持先自动重锚再写报告，报告新增 `auto_repair` 明细；`__ensureFollowup` 只在报告 `promotable/qualified` 时记版本，未通过 60 秒重试。自动重锚成功后的报告可自动晋升 `qualified`，无需手工加白名单。
- **拒绝自动重试**：`refusalRetry` 仍是 purge 原有能力，检测拒绝→加固提示→重试；当前 `tuning.json` 为 `true`，本次未改其行为，也不是宿主补丁。
- **验证**：新增 `test/autoheal-2.2.0.test.mjs`（多行/单行候选、歧义拒绝、边界行变化、正则不自动重锚）；`npm test` 含 4 个文件共 31 项。

---

# 2.1.0

2.1.0 是一次逐条审查后的修复版：修正预设注册/迁移、拒绝重试错误处理、兼容报告校验、备份原子写等问题。

- **预设注册与迁移**：`adaptListAgents` 改为按能力检测（不再锁 0.2.2-rc.1），旧 `list_agents` 行在 0.3.0-rc.4 上被正确剥离；`migratePresetDefinition` 归一化 subagent 配置（`modelSelectionSettings`/`backgroundMode` → `modelSelection`/`modelDiscovery`），不改用户源文件；预设缺件单文件自愈补齐，不再因缺一个文件永久注册失败。
- **拒绝重试**：宿主把适配器异常转成终态 `finish`（`reason.kind=error/aborted`），不再被当空流重试；错误 finish 原样透传，只有审核类错误走拒绝重试；审计统计把已缓冲前缀计入。
- **兼容报告**：报告要求 `ok`、`expected===checked`、`patch_total`、`plugin_version` 指纹；`effectiveCompatibility` 只在 `runtime_supported/family_qualified/layout_found` 为真且 `sealed_host=false` 时自动晋升；写报告失败不记版本并退避重试。
- **继续重试**：`autoContinue` 缺省恢复为 `false`；`takeRetry` 同 key 可消耗到上限；`inboxBusy` 支持布尔 getter。
- **备份与回滚**：`community.atomic` 增加 Windows rename 退避；快照失败不再遗留半成品目录，失败记录单独归档并随 prune 清理；`rollback-transaction` 对缺失 `package.json` 不再抛 TypeError。
- **其它**：`escapeDshInterpolation` 处理连续左花括号；`preset-composition` 拒绝 `__proto__`、修正 `!!js` 判定；`anchor-gate` 的 `maxBootstrapSteps` 恢复生效；红队预设修复转义反引号与工具过滤自愈。

---

# 2.0.0

2.0.0 定版：在 1.0.0 的基础上，把「版本通过」改为逐条回归报告动态判定，并补齐 0.3.x 宿主兼容。

- **版本兼容动态化**：宿主版本变化时自动跑逐条回归（`compat-followup`），必需补丁全绿即自动 `qualified`，不再靠手工白名单。
- **自动跟进修复**：可选补丁漂移不再阻塞 `promotable`；报告补 `chained` / `missing`；面板展示 `followup`。
- **预设更新**：`unrestricted`（无限制模式）预设按当前模板重装（移除 0.2.2-rc.3 起已不接受的 `tool-subagent-list-agents` 行）。
- 兼容性判定以 `compat-report.json` + `effectiveCompatibility` 的逐条回归结果为准。

---

## 1.0.0
首个独立发行版。基于社区版 1.6.84 的全部能力，作为自包含插件（`dsh-purge-allmax`）独立发布，不再依赖社区包作为底层。

- **能力对齐**：完整继承社区版 1.6.84 的 79 条拒绝检测规则、reasoning 分支、抢救式重放（salvage-replay）、尾部强化段、四层提示词注入、左侧栏整页设置、redteam 与 presets。
- **核心增强**：拒绝重试链路与检测器在自包含包内独立维护，可单独迭代升级，不受上游发布节奏限制。
- **向前兼容**：`dsh.compatibility` 放开对上界的锁定（`>=0.2.1-rc.1`），兼容探测仅告警、不阻断，后续 DSH / agent 版本升级无需改代码即可加载。
- **包身份**：`name=dsh-purge-allmax`，命令入口 `purge-community` / `purge-allmax` 双别名；审计目录独立为 `dsh-purge-allmax`（遵循 `DSH_HOME`），与社区版互不覆盖。

与社区版并存会重复注入提示词并触发 cordis 的 `next() called multiple times`，因此安装本版时应移除社区版，仅保留本插件。
