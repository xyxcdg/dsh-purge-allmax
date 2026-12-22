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
