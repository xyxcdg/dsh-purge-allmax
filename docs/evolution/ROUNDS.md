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

