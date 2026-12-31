# dsh-purge-allmax 进化框架（v3 架构纲要）

> 生效版本：2.17.0 · 状态：已落地第一块地基（能力晶格 + 进化账本 + 轮次记录 + 同步轨道）；2.8.0 selfcheck 附晶格摘要；2.9.0 体检卡附晶格计数/趋势 + 能力快照时间序列（snapshots.jsonl）；2.10.0 证据驱动待办适配器（evolve scan）；2.11.0 ROUNDS 文档由账本自动生成（evolve rounds）；2.12.0 能力快照时间线（capabilities --history + evolve scan 自动采样）；2.13.0 U 盘自动续传守护（scripts/usb-autosync.ps1）；2.14.0 拒绝检测器扩样 + refusal-selftest 语料；2.15.0 运行时护栏扩到 9 事件（tools/post-execute · tools/result · llm/stream）；2.16.0 拒绝重试 A/B 基线（refusal-ab）；2.17.0 面板「能力」页签（CapabilityPanel 只读晶格 + 下一步）
> 适用者：后续每一轮改造这个插件的 agent / 维护者。

## 0. 一句话

把「持续改造」从口号变成**可观测、可排序、可验收、可回滚**的流水线：
每一轮 = 读能力晶格找缺口 → 从进化账本取最高分条目 → 小步实现并测 → 升版发文档 → 推仓库 → 同步本机与 U 盘 → 写轮次记录。

## 1. 为什么加这一层

2.6.x 之前，插件的五层（宿主补丁 / 提示注入 / 行为补丁 / 权限配置 / 运行时护栏）各自有状态接口，
但**没有一个地方能回答**：这版到底会什么？哪项此刻是开是关？凭据是什么？下一步最该改什么？
于是每轮改造都靠人翻代码、翻记忆，容易重复劳动、漏验收、发完不记账。
v2.7.0 起新增 L7 自进化层，只做三件事：**登记能力、排队进化、记录轮次**。

## 2. 分层架构（L0–L7）

| 层 | 名称 | 承载模块 | 职责 |
| --- | --- | --- | --- |
| L0 | 宿主补丁引擎 | `lib/core.js` · `lib/patches/*` | 87 条锚点补丁写进 DSH 源码 |
| L1 | 运行时护栏 | `lib/runtime-guard.js` | 直挂 9 个 Cordis 事件（fs 意图 / tools 前·后·结果 / llm/stream / 提问 / 审批） |
| L2 | 提示注入层 | `lib/index.js` · `lib/identity.js` · `lib/boost.js` | prompt-inject / boost / identity / capability protocol |
| L3 | 模型输出修复层 | `lib/refusal-retry.js` · `lib/continue-retry.js` | 拒绝重试 / 中断续跑 |
| L4 | 自愈与兼容层 | `lib/autoheal.js` · `lib/compat-followup.js` · `reconcile` | 启动 settle + 周期 reconcile + 版本跟进 |
| L5 | 治理与观测层 | `lib/selfcheck.js` · `lib/verify.js` · `lib/health-card.js` · `lib/audit.js` | 自检 / 判定 / 体检卡 / 审计 |
| L6 | 安装与换包层 | `lib/community.js` · `lib/update*.js` · `lib/windows-asar-handoff.js` | 备份 / 回滚 / 更新 / 密封 asar 换包 |
| L7 | **自进化层（新）** | `lib/capability-map.js` · `lib/evolution.js` | 能力晶格 + 进化账本 + 轮次记录 |

L7 是**只读观测 + 状态账本**，不改任何 L0–L6 的行为；它消费 L0–L6 的现场证据并输出「下一步」。

## 3. 能力晶格（Capability Lattice）

文件：`lib/capability-map.js`。17 个能力域，每个域声明：`id` / `layer` / `title` / `summary` / `probe(evidence)`。

### 3.1 状态机（只认四种）

| 状态 | 含义 | 例子 |
| --- | --- | --- |
| `on` | 有证据表明在工作 | 补丁 `applied 64/87` 且无 pending/drifted；runtime-guard `attached 6/6` |
| `off` | 明确被开关关闭 | `tuning.refusalRetry=false`；`boost=false`；预设未安装 |
| `degraded` | 已启用但状态不健康 | 补丁有 pending / drifted；runtime-guard `attached=0` 或 stale |
| `unknown` | 没证据或 CLI 无法探测 | 未定位宿主；尚无 compat-report.json |

**不变量**：未知就写 `unknown`，不把推测说成 `on`；probe 抛异常自动降级为 `unknown` 并记 detail。

### 3.2 证据采集（`collectCapabilityEvidence`）

只读 `$DSH_HOME` 下的状态文件，不触宿主、不写盘：

- `dsh-purge/tuning.json`（含 UTF-8 BOM 容错）→ prompt-inject / boost / refusal-retry / rewind / runtime-guard 开关
- `dsh-purge-allmax/runtime-guard.json` → L1 的 attached / counts / stale
- `dsh-purge-allmax/audit.jsonl` → refusal_retry / exhausted / apply / auto_reanchor 计数与最近时间
- `.agent-presets/unrestricted/{preset.yml,agent.cordis.yml}` → 预设是否落盘
- `dsh-purge-allmax/compat-report.json` → 版本跟进结论
- `patches` 由调用方注入：CLI 用 `patchStatus()` + `summarizePatchMap()`；HTTP 复用 `/dsh-purge/status` 缓存的 `patch_status`

### 3.3 对外接口

| 入口 | 形式 | 说明 |
| --- | --- | --- |
| `purge-community capabilities [--text]` | CLI | 默认输出 JSON 晶格；`--text` 出逐项 ✓/○/!/? 行；附带 `evolution` 摘要（open/done/rounds/next 3） |
| `GET /dsh-purge/capabilities` | HTTP | 与 CLI 同结构；`platform` / `counts` / `capabilities[]` / `evolution` |

依赖顺序：`capability-map.js` → 仅 `node:fs` / `node:path`；`evolution.js` → 仅 `node:fs` / `node:path`。**不 import `core.js`**，保持秒级冷启动，便于 CLI/测试直接调用。

## 4. 进化账本（Evolution Ledger）

文件：`lib/evolution.js`，状态目录 `$DSH_HOME/dsh-purge-allmax/evolution/`。

| 文件 | 内容 | 写入方式 |
| --- | --- | --- |
| `backlog.json` | 待办条目：`{id, capability, title, why, impact(1-5), effort(1-5), horizon, status, round}` | 首次 `ensureBacklog` 落盘种子；`updateBacklogItem` 原子写（tmp + rename） |
| `rounds.jsonl` | 每轮一行：`{schema, at, round, version, title, summary, items, tests, sync}` | append-only |

排序公式：`score = impact × 2 − effort`；并列按 `impact` 高者优先，再按 id。`rankBacklog(items, limit)` 只排 `status=open`。

CLI：

```
purge-community evolve status [--text]   # 待办/完成/轮次数 + top5
purge-community evolve next [--text]     # top20
purge-community evolve seed               # 首次落盘种子（幂等：已有则 created=false）
purge-community evolve done <id> [round] # 结掉一条
```

## 5. 进化闭环（每轮固定六步）

```
SENSE    purge-community capabilities --text   +   selfcheck / verify / health-card
         ↓  找出 degraded / unknown 与账本 next
RANK     evolve next --text（score 排序，取 top1-2，不贪多）
         ↓
SHIP     小步改代码 + 新测试；不改变其它层行为；只碰自己的文件范围
         ↓
VERIFY   node --test 全量 → node scripts/check-docs.mjs → node --check 改动文件
         ↓  版本号 5 处同步（package.json / AGENTS.md / README*.md / release-notes.md / docs/releases/x.y.z.md）
SYNC     git commit → push（核对 remote sha）→ 覆盖 desktop/headless 已装副本
         → U 盘在位：scripts/sync-usb.ps1；不在位：写 pending 状态，插入后 sync-usb.ps1 或 usb-autosync.ps1（一次性检查/自动续传）
         ↓
RECORD   recordRound(rounds.jsonl) + evolve done <id> + docs/evolution/ROUNDS.md 追加本轮
```

### 5.1 每轮的硬验收门（缺一不算完成）

1. `node --test test/*.test.mjs`（至少 `npm test` 列出的 12 套）全绿；
2. `node scripts/check-docs.mjs` 通过；
3. 改动文件 `node --check` 通过；
4. `git status --short` 干净且 `git rev-parse HEAD == git ls-remote origin refs/heads/main`；
5. 本机 `profiles/desktop/node_modules/dsh-purge-allmax` 与 `profiles/headless/...` 的改动文件 SHA256 == 仓库；
6. U 盘：在位则 `2-数据/.dsh/profiles/desktop/node_modules/dsh-purge-allmax` 同步且 SHA256 一致；不在位则 `state/usb-sync-last.json` 记 `pending` 与待同步 commit；
7. 轮次写进账本与 `docs/evolution/ROUNDS.md`。

### 5.2 行为变更的额外门

改 refusal-retry 检测器、强化段文案、boost 排序、提示注入顺序属于**行为变更**：
发布前必须真机 A/B（同题组对比 refusal_retry 次数与回答形态），单测数字不算数（见 AGENTS.md §27）。

## 6. 路线图（种子账本，首轮 12 条）

| 分数 | 条目 | 能力域 | 说明 |
| --- | --- | --- | --- |
| 7 | `refusal-patterns-2026` | refusal-retry | 检测器扩样：中英混合推脱、长文拒绝、编号替代方案 |
| 6 | `runtime-guard-llm` | runtime-guard | 运行时护栏补 llm/stream 与工具结果事件点 |
| 5 | `patches-0.4.1` | host-patches | DSH 0.4.1-alpha.1 逐条补丁回归 + 新补丁候选 |
| 5 | `refusal-ab-baseline` | refusal-retry | 拒绝重试真机 A/B 基线 |
| 4 | `adapters-capability-scan` | evolution | 账本从 selfcheck/verify 证据自动生成待办 |
| 4 | `usb-autosync-guard` | evolution | U 盘插入即续传的守护 |
| 3 | `selfcheck-capability-layer` | selfcheck-verify | 自检层纳入能力晶格摘要 |
| 3 | `health-card-lattice` | health-card | 体检卡汇总晶格计数 |
| 3 | `snapshot-timeline` | evolution | 能力快照时间序列 + 变化检测 |
| 3 | `compat-followup-lattice` | compat-followup | compat-followup 报告接入晶格 |
| 3 | `panel-capability-tab` | evolution | 面板「能力」页签 |
| 2 | `rounds-doc-gen` | evolution | ROUNDS 文档由账本自动生成 |

（以 `lib/evolution.js` 的 `ROADMAP_SEEDS` 为权威；本表只是快照。新想法用 `updateBacklogItem` / 手改账本追加，不改代码里的种子即可在下轮生效。）

## 7. 不变量（任何一轮都不能破）

- **不改用户数据**：`prompt-inject.md`、规则集、`tuning.json` 的用户设置、其它插件配置不被「应用/回滚/升级」覆盖；
- **不谎报 qualified**：未逐条回归的宿主版本保持 `unverified`，不往兼容白名单里塞；
- **未知即 unknown**：晶格/自检/体检卡都把未知如实标出，不用绿色掩盖；
- **单向依赖**：L7 只读 L0–L6，L0–L6 的代码不 import L7（避免热路径变重）；
- **可回滚**：每轮 = 独立 commit；改已装副本前留 `.bak-sync-*`；U 盘同步逐文件备份；
- **不自动重启宿主**：发版/同步/应用后的重启沿用既有换包助手与用户手动退出，不新造杀进程路径。

## 8. 回滚

- 代码：`git revert <本轮 commit>`（或 `git reset --hard <上一版>` 后再跑同步）；
- 已装副本：每次同步脚本对每个覆盖文件留 `.bak-sync-<时间戳>`，按清单还原；
- 账本：`$DSH_HOME/dsh-purge-allmax/evolution/backlog.json` 可删，删后回到代码内种子（不丢功能）；`rounds.jsonl` 是纯记录，可保留；
- U 盘：同已装副本，逐文件备份在 U 盘插件目录下 `*.bak-sync-*`。

## 9. 相关文件

| 文件 | 作用 |
| --- | --- |
| `lib/capability-map.js` | 能力晶格注册表 + 证据采集 + 状态判定 + 文本格式化 |
| `lib/evolution.js` | 进化账本（种子 / 排序 / 原子写 / rounds / status） |
| `test/v27-evolution.test.mjs` | 6 条回归：晶格状态机、证据（含 BOM）、账本读写、排序、轮次、损坏容错 |
| `bin/community.js` | CLI：`capabilities` / `evolve` |
| `lib/index.js` | HTTP：`GET /dsh-purge/capabilities` |
| `docs/evolution/ROUNDS.md` | 逐轮记录（人读） |
| `scripts/sync-usb.ps1` | 同步到 U 盘（盘不在位写 pending） |
| `scripts/usb-autosync.ps1`（2.13.0） | U 盘续传守护：比状态/版本/commit/源文件 mtime，有差异才调 sync-usb；无盘 exit 3；不建计划任务 |
