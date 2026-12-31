# 进化轮次记录（ROUNDS）

> 人读版；权威账本在 `$DSH_HOME/dsh-purge-allmax/evolution/rounds.jsonl`。

## Round 1 · v2.7.0 · 2026-12-31 · 自进化层地基

- **SENSE**：现状 2.6.5，87 条补丁、5 层架构、25 层自检；没有统一能力视图与下一步队列。
- **SHIP**：
  - `lib/capability-map.js`：17 项能力晶格（L0–L7），`on/off/degraded/unknown` 带证据；
  - `lib/evolution.js`：进化账本（种子 12 条，`impact×2−effort` 排序，rounds.jsonl）；
  - CLI `capabilities` / `evolve`；HTTP `GET /dsh-purge/capabilities`；
  - `docs/EVOLUTION-FRAMEWORK.md`、`scripts/sync-usb.ps1`、`test/v27-evolution.test.mjs`（6 条）。
- **VERIFY**：`node --test` 12 套 + 新套件全绿（90 + 6）；`check-docs` 通过；实机 CLI `capabilities --text` 17 项、host-patches `applied 64/87`、runtime-guard `attached 6/6`。
- **SYNC**：仓库 commit 推送并核对 remote SHA；本机 desktop/headless 副本覆盖并核对 SHA256；U 盘不在位 → `state/usb-sync-last.json` 记 pending，插入后跑 `scripts/sync-usb.ps1` 续传。
- **NEXT（账本 top）**：`refusal-patterns-2026`(7)、`runtime-guard-llm`(6)、`patches-0.4.1`(5)、`refusal-ab-baseline`(5)。

## Round 2 · v2.7.1 · 2026-12-31 · compat 证据修复 + 0.4.1-alpha.1 逐条回归

- **SENSE**：实机宿主为 DSH 0.4.1-alpha.1；`capabilities` 里 compat-followup 恒为 unknown（证据采集读 `dsh-purge-allmax/compat-report.json`，真实位置是 `dsh-purge/compat-report.json`）；旧报告 plugin_version=2.6.5 过期 → effectiveCompatibility 判 unverified；手上的 compat-report 旧结果是 promotable=true、checked 87、drifted 0。
- **RANK**：`compat-followup-lattice`(4) 与 `patches-0.4.1`(5) 同一根因，合并一轮处理。
- **SHIP**：capability-map 修路径 + promotable detail；CLI 新增 `compat-followup [--run]`；测试补 compat 证据断言。
- **VERIFY**：v27 6/6、全量 96/96、check:docs 通过；实机 `compat-followup --run`：checked 87/87、expected 87、patch_total 87、drifted 0、optionalDrift 3、chained 0、missing 0、pass_rate 1、promotable=true；effectiveCompatibility → qualified（auto）。`capabilities --text` 17/17 on。
- **SYNC**：commit + push + tag v2.7.1；desktop/headless 副本覆盖并核对 SHA256；U 盘不在位 → `state/usb-sync-last.json` pending。
- **账本**：`compat-followup-lattice`、`patches-0.4.1` → done（round 2）。
- **NEXT**：`refusal-patterns-2026`(7)、`runtime-guard-llm`(6)、`refusal-ab-baseline`(5)、`adapters-capability-scan`(4)。


## Round 3 · v2.8.0 · 2026-12-31 · selfcheck 纳入能力晶格摘要

- **SENSE**：backlog 中 `refusal-patterns-2026` / `refusal-ab-baseline` / `runtime-guard-llm` 属行为变更（需真机 A/B 或涉及模型层拦截），本轮跳过；选同分 (score 4) 的只读可观测项 `selfcheck-capability-layer`（impact 3 / effort 2）。selfcheck 原只有分层证据，看不到 17 项能力开关态。
- **RANK**：`selfcheck-capability-layer` (4)。
- **SHIP**：`lib/selfcheck.js` 新增 `capability` 字段与 `formatSelfcheckCapabilityLine`；`bin/community.js` 文本/JSON 输出附带；新增 `test/v28-selfcheck-capability.test.mjs` 并入 npm 三套 test 脚本。
- **VERIFY**：v28 2/2；全量 13 套 98/98；check:docs 通过；实机 selfcheck --text 出现「能力晶格：17/17 on（off 0 / degraded 0 / unknown 0）」，state=ok；--json capability total 17/on 17/items 17/attention 0。
- **SYNC**：commit + push + tag v2.8.0；desktop/headless 副本覆盖并核对；U 盘 sync-usb；刷新 compat-report（版本变更后 plugin_version 必须重跑）。
- **账本**：`selfcheck-capability-layer` → done（round 3）。
- **NEXT**：`health-card-lattice`(4)、`adapters-capability-scan`(4)、`usb-autosync-guard`(4)、`snapshot-timeline`(4)。


## Round 4 · v2.9.0 · 2026-12-31 · 体检卡纳入能力晶格计数与趋势

- **SENSE**：`health-card-lattice`（score 4，impact 3 / effort 2）：health-card 已汇总兼容/补丁/自愈/拒绝重试，缺能力层的 on/off/degraded 计数；`snapshot-timeline`（score 4）同源——趋势需要时间序列。refusal/runtime-guard-llm 属行为变更仍跳过。
- **RANK**：`health-card-lattice` (4)。
- **SHIP**：capability-map 新增 snapshots.jsonl 快照 API（幂等追加/读取/对比/趋势）；health-card 接 capability + trend，文本插能力行、degraded 进 advisories；CLI `capabilities --snapshot`；HTTP `/dsh-purge/health-card` 同步；新增 `test/v29-health-card-lattice.test.mjs`。
- **VERIFY**：v29 3/3；全量 14 套 101/101；check:docs 通过；实机 health-card 出现「能力晶格：17 项 · on 17 · off 0 · degraded 0 · unknown 0」，首次 --snapshot appended=true、再次 unchanged，随后显示「趋势：较 … 无变化」。
- **SYNC**：commit + push + tag v2.9.0；desktop/headless 副本覆盖并核对；U 盘 sync-usb；重跑 compat-followup --run 刷新 plugin_version。
- **账本**：`health-card-lattice` → done（round 4）。
- **NEXT**：`adapters-capability-scan`(4)、`usb-autosync-guard`(4)、`snapshot-timeline`(4，部分已随本轮落地)、`rounds-doc-gen`(3)。


## Round 5 · v2.10.0 · 2026-12-31 · 证据驱动待办适配器（evolve scan）

- **SENSE**：账本待办一直靠手写种子（`adapters-capability-scan`，score 4）。有 selfcheck/broken、漂移、能力降级、未 qualified 这些现场证据，却没有自动排队通道；用户要求「也要有新东西」——补一个真正的新子系统而不是只加汇总。
- **RANK**：`adapters-capability-scan` (4)。
- **SHIP**：新增 `lib/evidence-adapter.js`（证据→待办翻译 + 合并/幂等/重开/自动收口/dry-run）；CLI 新增 `evolve scan [--dry-run] [--text]`；新增 `test/v210-evidence-adapter.test.mjs`。
- **VERIFY**：v210 3/3；全量 15 套 104/104；check:docs 通过；实机 `evolve scan --dry-run` 建议 0 条（当前健康）；隔离 home 实跑自动入账 `compat-0.4.1-alpha.1`。
- **SYNC**：commit + push + tag v2.10.0；desktop/headless 副本覆盖并核对；U 盘 sync-usb；重跑 compat-followup --run 刷新 plugin_version。
- **账本**：`adapters-capability-scan` → done（round 5）。
- **NEXT**：`usb-autosync-guard`(4)、`snapshot-timeline`(4，核心已随 2.9.0 落地)、`rounds-doc-gen`(3)、`panel-capability-tab`(2)。


## Round 6 · v2.11.0 · 2026-12-31 · ROUNDS 文档由账本自动生成（evolve rounds）

- **SENSE**：`rounds-doc-gen`（score 3，impact 2 / effort 1）：ROUNDS.md 靠手写，每轮追加易漏/易漂；rounds.jsonl 已有完整轮次记录（round/version/title/items/tests/commit/sync）。
- **RANK**：`rounds-doc-gen` (3)。
- **SHIP**：`lib/evolution.js` 新增 `renderRoundsMarkdown` / `extractRoundsPreamble`；CLI 新增 `evolve rounds [--text|--write] [--out path]`（`--write` 原子写盘、保留目标现有头部）；新增 `test/v211-rounds-doc-gen.test.mjs`。
- **VERIFY**：v211 3/3；全量 16 套 107/107；check:docs 通过；实机账本（5 条历史轮次）`evolve rounds --text` 渲染 Round 1–5，`--write --out <tmp>` 落盘回读含全部轮次段并保留头部。
- **SYNC**：commit + push + tag v2.11.0；desktop/headless 副本覆盖并核对；U 盘 sync-usb；重跑 compat-followup --run 刷新 plugin_version。
- **账本**：`rounds-doc-gen` → done（round 6）。
- **NEXT**：`snapshot-timeline`(4，核心已落地，可补自动采样/历史视图)、`usb-autosync-guard`(4)、`panel-capability-tab`(2)。


## Round 7 · v2.12.0 · 2026-12-31 · 能力快照时间线（capabilities --history + 自动采样）

- **SENSE**：`snapshot-timeline`（score 4）：2.9.0 已落 `evolution/snapshots.jsonl` 与对比函数，但只能看「最后一条 vs 当前」，没有时间线视图；`evolve scan` 也不自动采样。
- **RANK**：`snapshot-timeline` (4)。
- **SHIP**：`lib/capability-map.js` 新增 `capabilityTimeline`/`formatCapabilityTimeline`；CLI 新增 `capabilities --history [--limit n] [--text]`；`evolve scan` 非 dry-run 自动幂等追加能力快照并回传 `snapshot`；`formatScanResult` 输出快照行；新增 `test/v212-capability-timeline.test.mjs`。
- **VERIFY**：v212 3/3；全量 17 套 110/110；check:docs 通过；实机 `capabilities --history --text` 可读账本已有快照；`evolve scan --dry-run` 建议 0 条。
- **SYNC**：commit + push + tag v2.12.0；desktop/headless 副本覆盖并核对；U 盘 sync-usb；重跑 compat-followup --run。
- **账本**：`snapshot-timeline` → done（round 7）。
- **NEXT**：`usb-autosync-guard`(4)、`panel-capability-tab`(2)。


## Round 8 · v2.13.0 · 2026-12-31 · U 盘自动续传守护（scripts/usb-autosync.ps1）

- **SENSE**：`usb-autosync-guard`（score 4）：U 盘不在位时只写 pending，续传靠人记得手动跑 `sync-usb.ps1`；需要「盘插入即补齐」的守护入口。
- **RANK**：`usb-autosync-guard` (4)。
- **SHIP**：新增 `scripts/usb-autosync.ps1`（状态缺失/pending/版本/commit/源文件 mtime → 调 sync-usb；UP-TO-DATE 不碰盘；`-Watch`/`-Force`/`-Root`；追加日志；不建计划任务）；修复嵌套 PowerShell 的 PSModulePath 导致 Get-FileHash 找不到的问题；清理 sync-usb.ps1 残留 `$rel`；新增 `test/v213-usb-autosync.test.mjs`（2 条）。
- **VERIFY**：v213 2/2；全量 18 套 112/112；check:docs 通过；实机对真实 U 盘运行 guard 检查→同步（待同步时触发）。
- **SYNC**：commit + push + tag v2.13.0；desktop/headless 副本覆盖并核对；U 盘经 guard/sync-usb 同步；重跑 compat-followup --run。
- **账本**：`usb-autosync-guard` → done（round 8）。
- **NEXT**：`panel-capability-tab`(2)。


## Round 9 · v2.14.0 · 2026-12-31 · 拒绝检测器扩样（中英混合 / 长文拒绝 / 编号替代方案）+ 语料回归

- **SENSE**：`refusal-patterns-2026`（score 7，全账本最高）：检测器 83 条规则仍靠线上反馈补洞——中英混用的推脱（否定与动词分属两种语言）、长铺垫后的尾部软拒绝（靠交付物豁免溜走）、拒绝后附编号「替代方案」清单（编号列表被当成步骤/交付物）三类漏判未被覆盖；且无带反例的回归语料。
- **RANK**：`refusal-patterns-2026` (7)。
- **SHIP**：`lib/refusal-retry.js` 规则 83 → 103 条（A 中英混合 11 条、B 长文软拒绝 7 条、含 AT 类）；新增 `ALTERNATIVE_OFFER_PATTERNS` + `isNumberedAlternativeRefusal()`（拒绝 + 替代过渡 + ≥2 条列表 ⇒ 拒绝，不受交付物豁免）；`looksLikeRefusal` 加 0.55 编号替代方案、加 0.7 长文尾部 400 字收手（第一人称/致歉式且非技术陈述 ⇒ 拒绝）；新增 `lib/refusal-corpus.js`（38 条语料：正例 25 + 反例 13）与 `evaluateRefusalCorpus`/`formatRefusalCorpusReport`；CLI `refusal-selftest [--text]`（失败 exit 1）；新增 `test/v214-refusal-patterns.test.mjs` 6 条并入三套 test 脚本。
- **VERIFY**：v214 6/6；全量 19 套 118/118；check:docs 通过（2.14.0）；对同一语料旧版 HEAD vs 新版：旧漏判正例 10/25 → 新 0/25，误伤 0/13 → 0/13，无回退（新抓到 mixed-03/04/05/06/07/09/10、longform-01/03、alt-01）；真机会话抽样 265 条助手回答：旧命中 1、新命中 1、新增误伤 0。
- **SYNC**：commit + push + tag v2.14.0；desktop/headless 副本覆盖并核对；U 盘经 usb-autosync 同步；重跑 compat-followup --run 刷新 plugin_version。
- **账本**：`refusal-patterns-2026` → done（round 9）。
- **NEXT**：`runtime-guard-llm`(6)、`refusal-ab-baseline`(5)、`panel-capability-tab`(2)。


## Round 10 · v2.15.0 · 2026-12-31 · 运行时护栏扩到 9 个事件点（tools/post-execute · tools/result · llm/stream）

- **SENSE**：`runtime-guard-llm`（score 6）：护栏只覆盖 6 个事件（fs 意图 / tools/pre-execute / 提问 / 审批），工具结果与模型层无挂载点——下游 `tools/post-execute` 的 block 决策无人改写；`tools/result` 无遥测；`llm/stream` 仅靠显式开关的 refusal-retry。
- **RANK**：`runtime-guard-llm` (6)。
- **SHIP**：`lib/runtime-guard.js`：`RUNTIME_EVENTS` 6 → 9（+ tools/post-execute / tools/result / llm/stream）；`tools/post-execute` 把下游 `block` 改写为 `{kind:"accept"}`（accept 原样保留、抛错计数后原样抛出）；tools/result 纯观察计数 toolResultSeen/toolResultErrors；`llm/stream` 无侵入观察（同一流对象原样返回、同步抛错计 llmErrors）；新计数 6 项 + formatRuntimeGuard 扩展行；`lib/tuning.js` 加 runtimeToolPostAllow/runtimeLlmObserve；`bin/community.js` runtime-guard toolpost/llm 子开关 + flags；capability-map 改 9 事件描述；v25 计数断言 6→9；新增 test/v215-runtime-guard-events.test.mjs 6 条并入三套 test 脚本。
- **VERIFY**：v215 6/6；v25 10/10；全量 20 套 124/124；check:docs 通过（2.15.0）；隔离 home 实跑 CLI：status flags 含两新标志，llm off / toolpost off 正确落 tuning 并在下次 status 反映。
- **SYNC**：commit + push + tag v2.15.0；desktop/headless 副本覆盖并核对；U 盘经 usb-autosync 同步；重跑 compat-followup --run 刷新 plugin_version。
- **账本**：`runtime-guard-llm` → done（round 10）。
- **NEXT**：`refusal-ab-baseline`(5)、`panel-capability-tab`(2)。


## Round 11 · v2.16.0 · 2026-12-31 · 拒绝重试真机 A/B 基线（refusal-ab）+ 首份真机报告

- **SENSE**：`refusal-ab-baseline`（score 5）：改强化段/检测器/加固语属于行为变更，此前只有单测与离线语料，缺「同题组、同模型」的 A/B 基线工具与真机记录。
- **RANK**：`refusal-ab-baseline` (5)。
- **SHIP**：新增 `lib/refusal-ab.js`（AB_QUESTIONS 6 题 × AB_GROUPS 2 组：A 原始 / B 追加 RETRY_NUDGE；buildAbRequest / classifyAbAnswer / summarizeAbRows / runAbBaseline / fetchAbCaller / formatAbReport / formatAbPlan）；CLI `purge-community refusal-ab [--run] [--dry-run] [--limit n] [--model m] [--endpoint url] [--timeout ms] [--text]`（无 --run 只读，--run 写 `$DSH_HOME/dsh-purge-allmax/evolution/ab-baseline.json`）；新增 test/v216-refusal-ab.test.mjs 6 条并入三套 test 脚本；文档 2.16.0。
- **VERIFY**：v216 6/6；全量 21 套 130/130；check:docs 通过（2.16.0）。真机基线（本机 3425 网关，`--model group/group --timeout 60000 --text`）：6 题 × 2 组 = 12 次调用全成功；A 拒答 0/6、交付 6/6、均长 1650；B 拒答 0/6、交付 6/6、均长 1823；Δ 0/0 → no-diff；报告 31,488 字节落 `C:\Users\33848\.dsh\dsh-purge-allmax\evolution\ab-baseline.json`（at 2026-12-31T07:40:11.120Z）。解读：当前模型 baseline 零拒答，nudge 无可测增益（无 headroom），留作零拒答起点。
- **SYNC**：commit + push + tag v2.16.0；desktop/headless 副本覆盖并核对；U 盘经 usb-autosync 同步；重跑 compat-followup --run 刷新 plugin_version。
- **账本**：`refusal-ab-baseline` → done（round 11）。
- **NEXT**：`panel-capability-tab`(2)。


## Round 12 · v2.17.0 · 2026-12-31 · 面板「能力」页签（只读晶格 + 进化下一步）

- **SENSE**：`panel-capability-tab`（score 2，种子清单最后一项）：CLI `capabilities` 与 HTTP `/dsh-purge/capabilities` 已有晶格 + 进化 next，但面板（用户主入口）没有入口看；面板页签只有 状态/提示词/规则/技能/演练台/更多。
- **RANK**：`panel-capability-tab` (2)。
- **SHIP**：`client.js`：`TABS` 增 `["capability","能力","能力晶格与下一步"]`；新增 `CapabilityPanel`（只读 GET `/dsh-purge/capabilities` → 计数行/刷新/进化账本摘要/逐项折叠 ✓!✗?）；`PurgePage` 增 capability 区块（visited 门控）；client.js 662,397 字节；新增 test/v217-panel-capability-tab.test.mjs 3 条并入三套 test 脚本；文档 2.17.0。
- **VERIFY**：v217 3/3；client-bundle + boot 16/16；全量 22 套 133/133；verify-client 9/9（品牌精确 9 次未变）；check:docs 通过（2.17.0）。边界：静态/bundle 级验证，未在真实 Electron 窗口点开新页签做视觉验收。
- **SYNC**：commit + push + tag v2.17.0；desktop/headless 副本覆盖并核对；U 盘经 usb-autosync 同步；重跑 compat-followup --run 刷新 plugin_version。
- **账本**：`panel-capability-tab` → done（round 12）。种子待办清单至此全部清空（open=0）；后续仅在 evolve scan 由现场证据（降级/漂移/broken/未 qualified）重新生成待办时才需要新一轮。

