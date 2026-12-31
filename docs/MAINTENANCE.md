# 维护、迁移与恢复

当前版本 **2.14.0**。包名 `dsh-purge-allmax`，来源仅本仓库正式 GitHub Releases；保留内部 Cordis ID `dsh-purge`、HTTP `/dsh-purge/*` 及用户数据目录。主安装步骤与镜像故障决策树统一见 [安装指南](INSTALLATION.md)；[AGENTS.md](../AGENTS.md) 是 Agent 操作说明。

## 兼容与操作边界

已验证宿主目标为 Desktop 0.2.1-rc.1 / rc.2。缺失宿主布局时停止写入；其他版本标为未验证，组件版本不一致只报告。兼容状态不是“全部补丁已生效”的保证，使用 selfcheck/diagnose 逐条核对。安装器支持 Windows 入口不等于完整 Windows 补丁/UI 已验收。

安装/更新、应用宿主补丁、重启是独立动作。安装前备份，应用宿主补丁前也备份；不因安装成功自动应用或重启。更新检查与自动安装分别设置，默认检查开、安装关，已有偏好继续保留。

## 快照

路径 `$DSH_HOME/dsh-purge-allmax/backups/<id>/manifest.json`，完整性清单含 SHA256 与原 profile、Purge bundles；大文件内容寻址去重在 `objects/`。默认保留最近 5 份、每天 1 份共 7 天、200MB 上限，当前操作快照受保护。维护锁防止并发；异常退出残留锁先确认没有维护进程，不能盲目删锁。

包含已安装 Purge 包、profile 的 package.json/cordis.patch.yml/pnpm-lock.yaml、Purge 状态、prompt-inject.md、规则。不会额外扫描独立凭证、会话或 Qwen 图库/模型。profile 本身可能含私密连接信息，**不要公开整个备份**。

## 失败恢复

下载/校验失败未进入迁移；迁移开始后先快照再安装。安装包复制到持久 pkgs 目录，避免 file: 依赖指向临时下载。失败返回备份 ID；原 package.json 仅在无其他依赖并发变更时恢复，不宣称整个 node_modules/锁文件已原子回滚。核对实际状态后再走回滚。

回滚先验证快照、备份当前状态，用当前实例 DSH CLI 安装快照代码，仅恢复 Purge 启用入口，保留现在的提示词、规则和其他插件配置。用户内容若要取回，从快照按文件人工选择；不整份覆盖 profile。安装器失败的原锁文件可供核对，不能覆盖别的插件的新变化。

```sh
purge-community backup
purge-community rollback <backup-id>
# 已装插件无法加载时，用另行校验过的发行包 CLI：
# 设置 PURGE_DSH_CLI / DSH_HOME / DSH_PROFILE 后执行
node package/bin/community.js rollback <backup-id>
```

profile 不存在/有多个且未明确选择时停止。Web/Headless 只用当前服务 CLI；见 [实例定位](WEB-MAINTENANCE.md)。不扫描并误操作其他桌面安装。

## 镜像与更新

独立迁移器只为 issue #7 的明确公开包缺版本错误执行一次 scoped 官方源重试。官方元数据不完整、私有/未知源、真实发布时间/完整性/信任失败均停止。安装失败日志保留原错误，不清锁、不清全局缓存、不关闭校验、不全局换源。DSH 市场安装前置于插件加载，需选择官方源或换用独立入口。

## 发布约束

同步 package.json、release-notes、README.md、README.zh-CN.md、英文指南、AGENTS.md、维护与安装文档的当前版本。`npm run check:docs` 检查中文副本一致及关键安装边界。CI 运行功能/打包回归和三个操作系统的安装器测试，Windows 入口同时跑 PowerShell 5.1/7；通过后 tag 发布 tgz、稳定别名、SHA256。市场索引跟随正式 release。真实宿主验收与模拟测试分别报告，不把未知平台写成已验证。

## Windows 换包状态与离线恢复（issue #10）

1.6.26 不再通过定时退出后台或杀掉桌面壳换包。用户点「应用」后助手等待所有同安装路径的 DSH 进程退出，保存唯一的原归档备份，验证 SHA256，然后停止；用户自行打开。正在运行的其他安装不受影响。等待期间官方替换归档会报错并保留新归档，须对新版本重新应用。

诊断位于 `resources/app.asar.purge-handoff.json` 和 `.json.log`。`starting` 不是就绪，`waiting_for_quit` 不是完成，磁盘补丁数不是当前进程已加载。助手没有确认就绪、提前结束或超时时，宿主保持运行。不要仅删除 pending 标记就宣布修复，不要禁用防病毒软件、全局调整权限或修改宿主崩溃提示来掩盖错误。

启动错误另见 `.json.broker.log`、`.json.launch.log`、`.json.launch.log.error`。实机发现 Electron 的 detached PowerShell 会退出 0 却不执行脚本，因此用短 broker 启动独立助手。broker 成功不代表握手成功；最终以状态文件为准。维护回归必须提供真实 Electron，并验证启动进程退出后助手仍存活，直到归档换包完成。

助手始终没有完成时：先保留日志，从系统托盘完整退出 DSH，确认任务管理器没有**该安装路径**的进程。仅当本次「应用」已成功、`resources/app/package.json` 及宿主文件完整时，才在独立 PowerShell 中将 `resources/app.asar` **改名保留**为新的带时间戳 `.bak`，再手动打开 DSH。这绕开的是失效的交接进程，不是重写补丁。若文件仍被占用/权限不足，保持原件并停止；不要删除 app.asar 或强杀所有 Electron。此步骤不能套到刚被官方更新替换的新归档。

回到原宿主：完整退出后，核对状态文件记录的 `backup` 与 `archive_sha256`，用 `Get-FileHash -Algorithm SHA256` 校验该原归档备份，确认没有跨官方版本。保留当前解包目录及现存归档，再将原备份复制回 `resources/app.asar`，手动打开。此过程不恢复 profile，不覆盖当前提示词、规则或其他插件设置。插件版本回滚仍使用前文 `rollback <id>`，两种回滚不要混淆。

## 原生设置接口与 #42 迁移（issue #9）

新版在原生 `describe` / `replace` 宿主只补设置更新事件，不制造混合 API。已注入的精确旧版 legacy shim 会在下次「应用」移除，需手动退出重开后生效。用户的 entry Config、settings.yaml/imported/legacy 文档均保留；这次修复不会把历史写入错误存储的数据静默合并。若其他插件此前把数据写入旧文档，先备份后由用户选择性迁移。未知第三方改写的 shim 停止应用，保留原文件、备份与诊断。

## 解包后 pnpm 路径缺失

1.6.9 预发布后发现 Windows 相对 junction 会随启动目录指错。1.6.26 使用绝对目标，安装前修复当前实例的链接，旧错误链接改名留存。若旧更新器已报 pnpm.mjs 不存在，使用独立安装入口固定 1.6.26；不要删除 app/runtime 目录内容或手动清空锁文件。换包前运行时不可用时保留原归档。

## 命令重名、接口 404 与自检黄色项（1.6.26）

#12 的作者已更正最初推测：实测中断点是 `/rewind` 重名，不是 inactive context。新版保留命令原持有者，并通过备用命令继续提供 Purge 功能。无需卸载其他插件或添加进程级轮询。

#15 将文件原值与有效值混淆。新版把 `inferred`、`unknown` 与 `broken` 分开；面板问号展示证据和范围。CLI 不执行配置表达式、不通过扫描别的安装猜测当前实例。参见 AGENTS §16；不要自动修改用户权限。
## 预设迁移与回滚（1.6.26）

`tool-subagent: toolFilter is no longer supported` 是预设激活兼容问题，不能用权限自检或“YAML 能解析”代替验收。新版会在注册前将可表达的旧 spawn deny 策略转换为原生子预设，原始用户文件不动。备份位于 `$DSH_HOME/dsh-purge-allmax/preset-migrations/`，每份带 SHA256 清单；缺少备份权限或已有快照损坏时停止。

不要使用 `preset install --force` 覆盖自定义文件来消除红框，不要只删除 `toolFilter`。父会话工具完整，子会话仍排除原来的工具，深度、人设和设置保留。现阶段只支持单个 spawn deny 清单，未知工具/已有 agentPreset/allow/多策略需要单独设计，不能自动猜测。

使用当前 Desktop 的真实 Electron 执行 `test/desktop-presets.mjs`，覆盖原错误复现、真实父/子 Agent 工具目录、重复加载、卸载和备份字节校验。此测试在隔离 home 中创建空白 Agent，不发送模型请求。代码回滚会撤销运行时转换，不需要覆盖用户文件；重新加载旧版本也会重新遇到新宿主的旧参数错误。不要自动重启用户应用。


## 1.6.26 权限恢复与只读诊断

[#20](https://github.com/xyxcdg/dsh-purge-allmax/issues/20) 的原子替换丢失可执行位已修复。CLI 备份失败会停止写入；旧备份保留。回滚启动器时需同时恢复内容与普通 rwx 权限，不能只复制文本。备份为同目录 `.dsh-purge.bak`；若备份来自已损坏权限的版本，不能据此假定它具有正确执行位。不要对整个应用递归 chmod，也不要为了修复启动器去应用宿主补丁或重启应用。

[#19](https://github.com/xyxcdg/dsh-purge-allmax/issues/19) 保持排查中。使用 `purge-community host-status` 或状态接口 `host_layout`，分别核对磁盘布局和当前服务入口。磁盘存在 app.asar 不足以证明当前服务从归档加载；归档已移走也不足以证明旧进程已经重载。Web/CLI 路径与 Desktop 路径不同，应保留并对照具体实例证据；不要直接移走归档、覆盖旧备份或反复重启来“消红”。

本次只调整通用文件操作、CLI错误上报和只读诊断；未更改宿主补丁、换包助手、提示词或权限策略。完整验证见 [1.6.26](releases/1.6.26.md)。

## 1.6.29：回滚与网络

面板回滚通过归档安装并校验新进程加载，失败恢复本轮前的依赖图。更新代理只作用于插件请求，不修改系统；token 仅发往 GitHub API。环境变量需由实际宿主进程继承。旧版本损坏 link 可用校验后的新版发行包通过独立入口恢复；不要删用户设置或全局缓存。限制及实测方法见 [维护说明](maintenance-issues-34-35.md)。

## 1.6.39：慢网更新与审计属主

归档预算使用 `PURGE_DOWNLOAD_TIMEOUT_MS`（默认 180000，范围 30000–900000）；可选 `PURGE_GH_MIRROR` 仅传输社区 TGZ，官方摘要不可用就停止。容器 root home 需明确服务 UID/GID；不要扩大权限或改全局代理。完整步骤、变量及测试边界见 [维护说明](maintenance-issues-44-47.md)。不自动重启。

独立安装器下载与网络排查见 [#52 维护说明](maintenance-issue-52.md)，不要将网络失败误判为安装破坏或要求用户清配置。

## 1.6.41：更新状态核对

运行版本与当前 profile 磁盘版本分开核对；旧 pendingVersion 不代表当前安装。未知版本或读取失败继续告警，安装失败不会被成功检查掩盖。旧版已卡住时先手动安装新版，由用户手动退出重开一次；不要删除设置、改更新开关或自动重启。详见 [状态迁移与测试说明](maintenance-update-state.md)。

## 更新通道网络与 Windows 凭据保护（1.6.67 / #122）

代理探测、网络传输、HTTP 认证/限流和凭据文件权限分别报告。瞬时错误仅有限重试，不能隐藏证书、来源或摘要校验错误。Windows 首次读取旧凭据时迁移 ACL；写入前保护暂存目录及文件，原子替换失败保留旧文件。不要关闭防护、扩大普通用户权限或修改全局代理。测试方法和报告者尚待确认的环境见 [详细说明](update-channel-122.md)。

## 1.6.75 安装布局、镜像与市场

1.6.75 经维护者知悉 Windows 实机限制后批准发布。修复范围、真实运行证据及 Windows Defender 阻断见 [#130/#132/#137 验收记录](update-layout-130-132-137.md)。不能以组件测试或 pnpm 版本查询通过替代 Windows 完整安装、迁移、回滚通过。不要自动重启、清缓存或修改防护。

## 2.6.5 启动时写入被跳过的客户端补丁（2026-12-28）

- **症状**：桌面端面板长期显示「还有 1 条待应用」、补丁 59/72、自愈待自检；点「应用」后仍回到 1 条 pending。
- **根因**：补丁 #96 的目标 `dsh-experimental-inspector/lib/client.js` 命中 `isWatchedClientBundle`；启动 settle 的 `preserveClientBundles:true` 把整类 client bundle 跳过，而唯一写入口 `core.patchWatchedClientBundlesSync` 没有调用点。
- **改动**：`lib/index.js` 的 `apply()` 在 `installWebServer` 之前调用 `core.patchWatchedClientBundlesSync()`（密封 asar 或 `autoApplyOnStart:false` 时跳过；独立 try，写前留 `.dshpurge.bak`）。新增 `test/boot-client-bundle.test.mjs`（写入、备份、幂等），并纳入 `test` / `test:linux` / `test:next-host`。
- **验证**：11 个测试套件 90/90、`node scripts/check-docs.mjs`、`node scripts/verify-client.mjs` 通过；现场写入后 marker 存在、`.dshpurge.bak` 存在，补丁计数 59 applied / 2 disabled / 15 na / 11 skipped，pending 0。

## 2.6.4 自愈对账器 8 分钟空转修复（2026-12-27）

- **症状**：DSH Desktop 0.4.0-rc.1 下同一进程 04:22–13:58 自动 `revert → apply` 73 轮，每轮约 8 分钟，其中约 50 秒宿主未打补丁；面板仍显示全绿。
- **根因**：rc.1 把默认身份那句改成条件表达式，句子还在文件里、默认已关；`hostPromptKeepsInject()` 的兜底判据仍按「句子还在 = 没洗过」判假，`patchesMatchInstallStrict()` 每轮判假 → `reconcileTick` 调 `reapplyInstalled()`。
- **改动**：`lib/host-clean.js` 改判据（identity 关 + inject 在；旧宿主退回旧字面量；identity 开判假）；`lib/desktop.js` 内嵌 VBS 同口径；`lib/patches/new-tools.mjs` #25 增加 rc.1 条件身份行锚点；`test/v26-audit-fixes.test.mjs` 加 2 条回归。
- **验证**：`node --test test/v26-audit-fixes.test.mjs` 15/15、`npm test`、`check-docs`、`smoke` 通过。

## 2.6.3 去掉换包完成后的多余提示（2026-12-24）

- **改了什么**：面板 `LayoutNotice` 在「已确认从解包目录启动且 `app.asar` 已不在磁盘」的正常路径上不再渲染那条折叠提示（原文：✓ 已从解包目录启动（换包完成） / 当前服务启动入口指向解包目录；入口位置不能证明之后写入的内容已重新加载。 / 换包状态：换包完成，DSH 已自动重新打开。 / 详情：Archive preserved; DSH relaunched automatically.），直接 `return null`。
- **没改什么**：`asar_still_sealed=true`、未确认从解包目录启动、换包进行中（`preparing/awaiting_idle/stopping/swapping/relaunching` 等）、`failed/expired/helper_stopped` 等异常或等待状态的提示全部保留；后端 `/dsh-purge/status` 的 `host_layout` / `asar_handoff` 字段不变，仍可用于诊断与 CLI `host-status`。
- **验证**：`client.js` `node --check`、`scripts/verify-client.mjs` 9/9、`npm test`、`check-docs`、`smoke` 通过。

## 2.6.2 Windows 密封包换包架构重写（2026-12-24）

- **推倒重来的原因**：2.6.0/2.6.1 都在修补「轮询抢空档」——助手死等用户完整退出，然后在一个极小的窗口里改名。用户「退出→几秒内重开」就会让助手全程看不见「没有进程」，归档永远不会被换走；2.6.1 把 8 秒窗口压到毫秒级仍会漏，说明这条路的结构不可靠。
- **新架构**：持久 journal（`app.asar.purge-handoff.json`，schema 2，含 token / attempts / auto_swap / 相位）+ 事件驱动 + 空闲自驱。助手（计划任务 → 隐藏 wscript → PowerShell）读 `$DSH_HOME\storages\session_auto_resume.json` 的 `tables.running`，在**所有回合连续空闲约 20 秒**后才结束 DSH（回合中绝不杀，保留 2026-12-18 闸门）→ 立刻 `Move-Item`（只比 size+mtime，热路径不再算 247MB 哈希）→ 校验备份 SHA-256 → 用清理了 `ELECTRON_RUN_AS_NODE`/`DSH_BASE` 的环境变量 `Start-Process` 自动重新打开 DSH。
- **相位**：`starting → preparing → awaiting_idle → stopping → swapping → relaunching → complete`（或 `already_unsealed / failed / expired / helper_stopped`）。`auto_swap:true` 表示自动模式；熔断或旧记录时 `auto_swap:false` 退回 `waiting_for_quit` 手动模式。
- **熔断**：`lib/sealed-swap.js` 按 30 分钟窗口统计 attempts，达到 3 次不再自动杀 DSH（避免无限重启循环），改排手动模式；旧 schema 1 助手读到新 token 自行退出，由 2.6.2 助手接管。
- **兼容**：保留 `readWindowsAsarHandoff` / `scheduleWindowsAsarHandoff` / `WINDOWS_ASAR_HANDOFF_PS1` 导出与旧相位读取；macOS 仍是手动换包。
- **验证**：新增 `test/v262-sealed-swap.test.mjs`（状态机 / 熔断 / 旧 journal 兼容 / 无进程直换 / 忙回合超时不动归档 / 空闲后自动结束+换包+真拉起）；`npm test` 全过，`check-docs`、`verify-client`、`node --check`、`smoke` 通过。

## 2.6.1 Windows 密封包换包竞态修复（2026-12-24）

- **根因**：`lib/windows-asar-handoff.js` 的等待退出循环在 `$alive == 0` 后先对 247MB `app.asar` 做 SHA-256 再 `Move-Item`。用户「退出→马上重开」正好落在这个约 8 秒的窗口里：移动时新 DSH 已锁定归档 → Windows 错误 32 → 写 `waiting_for_unlock` → 回到循环顶部后新 DSH 仍在跑，只睡不试，30 分钟超时 `expired`。面板「59/72 条磁盘补丁（退出重开后加载）· 换包状态：等待归档解锁」反复出现的根因。
- **修复**：热循环只做 size + LastWriteTimeUtc 轻比较（初始 `$expectedHash` 仍在就绪前算一次）；`Move-Item` 前不再重算全量哈希。EBUSY 时 100ms×20 次紧循环重试，期间用同一进程判定：见 DSH 已回来就 `waiting_for_quit`（等下一次完整退出，而不是 `waiting_for_unlock`），无进程才 `waiting_for_unlock` 继续重试；成功路径同前（备份哈希校验、complete）。
- **验证**：新增 `test/v261-windows-handoff.test.mjs`；`npm test` 9 文件全过；`check-docs`、`verify-client`、`node --check`、`smoke` 通过。
## 2.6.0 底层到代码层审计修复（2026-12-24）

- **补丁引擎**：`#92` 加 `skipIfMarked` 幂等；`patchDrift` 上报 `pending_apply` / `unmatched` / `unknown_status` 必需漂移；`selfcheck` 为未归层必需补丁追加兜底层；`reapply.statusHasUnfinishedRequired` 将非就绪必需状态一律视为未对齐并 fail-closed。
- **自愈/体检/兼容**：`autoheal` 只处理锚点漂移行；`compat_followup` 审计写 `ok`；体检卡统计并告警 `unmatched` / `unknown` 与兼容跟进失败/未知。
- **更新器/解压/overlay**：`swapDir` 首次改名失败保留原目录；`copyTree` skip 仅顶层；`update.js` 避免二次回滚；`update-state` 损坏文件不再静默回落且历史先隔离；`update-policy.record` 加锁；`overlayAsarUnpacked` 比对后原子重写；`zip-extract` 强化路径/设备名/ADS 校验、Windows 大小写去重并统一 Node 解压。
- **运行时/面板**：桌面与 Web 重启 helper 的 spawn error 监听与 spawn 后退出；O_EXCL 锁与随机卸载 helper；状态缓存按 generation 失效；规则 cwd 校验；护栏 `chooseQuestionAnswer` 不再盲选第一项；`continue-retry` 适配 `agent/request-finish`；红队 API Host/Origin/Content-Type 守卫、技能读取路径边界、`savePoc` 根目录约束、`addShot` 不覆盖；模板库 `searchTemplates` 分页/类别过滤与 `byCategory`。
- **验证**：`test/v26-audit-fixes.test.mjs` 13 项；`npm test` 8 文件 70/70；`verify-client` 9/9；`check-docs`、全量 `node --check`、`smoke` 通过。宿主补丁保持 87 条。
## 2.5.2 DSH 0.4.0-alpha.1 升级后告警清零（2026-12-23）

- **自检层 #84 陈旧引用**：2.3.0 已把 #84 并入 #83 并从补丁表移除，但 `lib/selfcheck.js` 的「桌面宿主启动兜底」仍列 `[82,83,84]`，`status[84]` 恒为 undefined 导致该层永远 `unknown`（面板「1 层需确认」）。改为 `[82,83]`；新增回归测试要求所有自检层只引用 `ALL_PATCHES` 中真实存在的 id。
- **#91 可选旧宿主补丁**：`BROWSER_COOKIE_NAME_IGNORE_PORT` 只适用于 0.3.0 之前，新版宿主锚点消失；`lib/patches/engine.mjs` 加 `silentWhenMissing: true`，状态从 `drifted` 归 `skipped`（`patchDrift` 仍如实列可选漂移）。
- **CLI 与面板统一兼容口径**：`bin/community.js` 的 `health-card` / `verify` / `diagnose` / `status` 改用 `effectiveCompatibility(compatibility(target), home)`；0.4.0-alpha.1 的 compat-followup 报告 `checked=87 / drifted=0 / pass_rate=1 / promotable=true` 时自动 qualified，不再出现 selfcheck 说 qualified、verify 说 unverified。
- **0.4.0-alpha.1 真机验收**：`selfcheck` host 22/22、runtime/config/layout 各 1/1、state=ok；`verify` pass 6 / warn 0 / fail 0 → ready；体检卡 applied 66 / pending 0 / drifted 0 / skipped 12 / na 7 / disabled 2；运行时护栏 6/6 已挂载。可选补丁 #96 在新宿主压缩后的 `experimental-inspector` 客户端仍可命中，手动 `apply` 一次写入 `cordis/tree` 丢帧（`node --check` 通过），并在随后 8 分钟自愈 `revert→apply` 周期中保持 applied（自愈阶段为保护客户端 bundle 不重写它，首次需手动应用）。
- **测试**：`test/v23-patches.test.mjs` 新增 3 项；`npm test` 57/57，`verify-client` 9/9，`check-docs`、`smoke` 通过。补丁数保持 87。

## 2.5.1 审计修复与边界收口（2026-12-23）

- **H1 · tools/pre-execute**：下游返回 `{kind:"cancel"}` 原样透传（abort 不再被改成放行）；下游抛错计 `errors` 后原样抛出，不再伪装成 `allow`。只把 `deny/ask` 压成 `{kind:"allow"}`。
- **H2 · verify 不再假绿**：`readRuntimeStateFile` 增加 `pidAlive/stale`（`isPidAlive` 判活）；`evaluateVerify` 要求 `attached === requested` 且事件全 ok，过期进程记录/未确认 pid 存活/warn 或 `enabled=false` 都按 warn，半挂载按 fail。
- **M1 · 缺证据显式告警**：`selfcheck` 缺失与 `patchCounts.total` 缺失都记为 warn，不再静默消失后得出 `ready`。
- **M2 · 文档边界收口**：运行时护栏只覆盖 6 个 Cordis 事件点；`dsh-tool-fs` 先走 `sandbox.resolvePolicy` 再发 `fs/*-intent`（`fs/*-intent` 是观察/CAS 守卫），`tools/pre-execute` 返回 allow 后宿主仍会跑 `tools.checkGuards`，已打补丁的 `dsh-user-approval` 在瀑布前就短路。宿主升级后的主保障是 `autoApplyOnStart` + 8 分钟 reconcile 重打 87 条补丁。
- **L1/L2**：`runtime-guard on|off` 同步写落盘文件的 `enabled`；体检卡对 `attached < requested` 与 `counts.errors > 0` 也出 advisory。
- **测试**：`test/v25-runtime-guard.test.mjs` 由 8 项扩到 10 项（新增 verify 假绿回归、pid/stale/sync 两项；tools/pre-execute 用例补 cancel/throw 断言），`npm test` 7 文件共 54 项。

## 2.5.0 运行时护栏 + 一页 verdict（2026-12-23）

- **原创架构 · 运行时护栏（lib/runtime-guard.js）**：不再只靠改写宿主磁盘补丁，而是直接挂宿主 Cordis 事件瀑布——`fs/write-intent|edit-intent|delete-intent`（先跑下游观察者，再强制返回 `undefined` 无条件放行）、`tools/pre-execute`（下游 deny/ask 改写为 `{kind:"allow"}`，本来 allow 原样返回）、`user-questions/request`（立即合成 `{answers:[...]}`，不等待用户输入）、`approval/request`（直接 `"allowed-once"`）。开关关闭时走 `next()` 交还下游。宿主升级只要事件契约还在，本层无需重打补丁也继续生效。
- **开关（tuning.json，2s 缓存热生效）**：`runtimeGuard`（总开关）、`runtimeFsBypass`、`runtimeToolAllow`、`runtimeAskAutoAnswer`、`runtimeApprovalAllow`，默认全开。
- **可观测**：`runtime-guard.json` 落盘（debounce 3s）+ 进程内 live 优先；`publicRuntimeState(home)` 无记录时标 `source=none`，不伪造已挂载；计数分 `fsIntent / toolSeen / toolOverride / questionAnswered / approvalAllowed / errors`。
- **CLI / HTTP / 面板**：`purge-community runtime-guard [status|on|off|fs on|off|tools on|off|ask on|off|approval on|off] [--text]`；`GET /dsh-purge/runtime-guard`；`GET /dsh-purge/verify`；status 增加 `runtime_guard` 字段；体检卡增加 `runtime` 段与「已启用但 attached=0」告警；面板状态页新增「运行时护栏」行与「一页验收」区块。
- **原创 · 一页 verdict（lib/verify.js）**：`evaluateVerify` 纯函数输出 `{ok, verdict: ready|degraded|broken, summary, checks}`，检查项 host / compatibility / patches / selfcheck / runtime / lock；缺失证据按 warn，不把未知说成通过。CLI `verify` 在 broken 时退出码 1。
- **测试**：新增 `test/v25-runtime-guard.test.mjs`（8 项）；`npm test` 7 个文件共 52 项。
- **边界**：运行时护栏只覆盖上述 6 个 Cordis 事件；沙箱执行层、宿主进程生命周期仍由补丁层负责。未做真实模型会话的端到端 A/B（重启后以 `runtime_guard` 计数确认）。

## 2.4.0 可移植性与观测收口（2026-12-23）

- **维护锁跨文件系统**：`lib/maintenance-lock.js` 在 `linkSync` 报 `EISDIR/ENOTSUP/ENOSYS/EINVAL/EXDEV/EPERM` 时退化为"独立副本锁"：用 `wx` 独占创建 `maintenance.lock`，`check()/release()` 改为校验两个文件内容都等于本次 `raw` 且为普通文件，不再比对 inode。互斥语义不变；U 盘 FAT32/exFAT 上的 backup/rollback/prune 不再因 EISDIR 直接失败。其它错误（`ENOSPC/EACCES` 等）照旧抛出，不掩盖真实故障。
- **拒绝重试恢复归因**：`lib/refusal-report.js` 只统计 `refusal_stream_outcome` 里 `attempt>1` 的终态，输出 `recoveredAfterRetry / replayAfterRetry / failedAfterRetry` 与 `retriedOutcomesTop`；只按传输形态，不推算成功率。体检卡同步展示"重试后恢复"。
- **体检卡接入面板**：新增 `GET /dsh-purge/health-card?days=N`，复用 status 缓存的兼容/补丁/漂移摘要 + 审计 + 维护锁现场；面板状态页新增「体检卡」区块（1/3/7/14/30 天切换、全文折叠）。`lib/health-card.js` 新增 `readLockState(home)` 与 `lock` 输出，存在未释放锁时进入 advisories。
- **`refusal-report` 去外部依赖**：`scripts/refusal-report.mjs` 复用 `lib/refusal-report.js`，会话扫描改用新增的 `lib/zstd-frames.js`（按 RFC 8878 帧头/块头切帧后逐帧解压，绕开"只解第一帧"的静默丢帧），不再要求系统安装 `zstd`。
- **测试**：新增 `test/v24-portability.test.mjs`（6 项：无硬链接降级/旧锁回收/硬链接 inode 配对/维护锁体检/恢复归因/多帧 zstd）；`npm test` 6 个文件共 44 项。补丁数保持 87，未新增宿主补丁。

## 2.3.0 社区补丁对齐 + 原创观测（2026-12-23）

- **#83 合并升级**：`DESKTOP_HOST_CLOSE_SETTLES_STARTUP` 用三段精确匹配（官方原版 / 旧 #83 / 旧 #83+#84）迁移到同一份 close handler。close 时一定 settle `readyPromise` 与 control 等待者；signal / code=0 / code=null 只走静默 settle（不触发 `onFailure`，不写 crash log 不弹对话框）；真实非 0 exit 仍走 `this.fail(error)`。同时给 `ready` 的 `readyResolve` 加 `!this.stopping && this.child === child` 守卫，保留异步 cookie 校验原文。旧 #84 并入后从补丁表移除。
- **#95/#96 inspector 帧预算（可选）**：移植社区 1.8.22 同款预算保留与 `cordis/tree` 超限丢帧；目标键 `experimental-inspector` / `experimental-inspector-client`，文件不在场时 `optional + silentWhenMissing` 静默不适用。补丁总数 86 → 87（新增 2、合并 1）。实测 rc.4：宿主已原生带 `STATE_RECORD_OVERHEAD_BYTES=1024` 与 `maxStatePayloadBytes(maxFrameBytes)` 预算，两条旧「再减 1024」锚点不命中（无副作用）；实际新增的是服务端/客户端 `setState` 对 `cordis/tree` 超限时丢帧保留上一帧，两条均落盘并 `node --check` 通过。
- **原创 `lib/refusal-report.js` + `refusal-report` CLI**：只读汇总当前与 `.1/.2` 审计：事件计数、重试帧、判定类型、结束形态、最后触发/耗尽时间、耗尽占拒绝事件比（明确标注不等于成功率）。不改运行时行为。
- **原创 `lib/health-card.js` + `health-card`/`report` CLI**：一页体检卡；输入为 `compatibility()` + `patchDrift()` + `patchStatus()` + `readTuning()` + 拒绝报告 + `summarizeHealAudit()`；`advisories` 如实列未 qualified / 漂移 / 待应用 / 目标缺失 / 重试关闭 / 耗尽 / compat 未过。未定位实例时提示 `DSH_BASE`/`PURGE_DSH_CLI`，不扫描其它安装。
- **测试**：`test/v23-patches.test.mjs` 7 项；`npm test` 5 个文件共 38 项。真机 0.3.0-rc.4 干跑三个补丁替换后 `node --check` 过；应用与兼容结果见当次发布验收记录。
- **边界**：未移植社区 1.8.x 的 compaction-guard / signed-sidecars / pnpm10 短路径修复；社区移除的权限类补丁本 fork 保留。

## 2.2.0 全自动自愈（2026-12-23）

- `autoApplyOnStart` 默认改为 `true`（`cordis.patch.yml` 同步）：插件启动后的 settle 阶段若检测到宿主补丁与安装不一致，会先自动重锚再 `reapplyInstalled` 写入补丁；`reconcileTick`（默认 8 分钟）同样先重锚再重应用，不再依赖手动点「应用」。
- 新增 `lib/autoheal.js`：只在**必需补丁**且漂移原因全部为 `anchor_not_found` 时尝试；候选必须由新版源码真实片段构成（首尾行与旧锚点对齐、在文件中唯一出现、原 replace 内存验证命中），全量 `patchDrift` 复验通过才保留覆盖，失败恢复原 `anchor-overrides.json`。正则/多义/缺失文件一律放弃，绝不猜。
- `compat-followup.runFollowup` 支持 `autoRepair`：版本跟进先自动重锚再写报告；`__ensureFollowup` 只在报告 `promotable/qualified` 时记版本，未通过 60 秒重试；报告新增 `auto_repair` 明细。
- `refusalRetry` 模型拒绝自动重试仍是原能力，当前 `tuning.json` 为 true；本次未改其行为。
- 新增 `test/autoheal-2.2.0.test.mjs`；`npm test` 现含 4 个测试文件共 31 项。

## 2.1.0 审查修复（2026-12-22）

逐条审查后落地的修复：预设注册/迁移按能力自适应（`adaptListAgents` 不再锁 0.2.2-rc.1，`migratePresetDefinition` 归一化 subagent 配置）、缺件单文件自愈、`presetStatus` 口径统一；拒绝重试识别终态错误 `finish` 并原样透传（不参与空流重试）、审核类错误仍走重试、审计计入已缓冲前缀；兼容报告加 `ok`/`expected`/`patch_total`/`plugin_version` 指纹与字段守卫，写报告失败不记版本并退避重试；`autoContinue` 默认恢复 `false`、`takeRetry` 同 key 可消耗到上限、`inboxBusy` 支持布尔 getter；`community.atomic` 加 Windows rename 退避、快照失败不留半成品目录；`escapeDshInterpolation` 处理连续左花括号；`preset-composition` 拒绝 `__proto__`、修正 `!!js` 判定；`anchor-gate` 的 `maxBootstrapSteps` 恢复生效；红队预设去除转义反引号、修复 toolFilter 按缩进自愈。回归测试见 `test/audit-2.1.0.test.mjs`（与 `test/compat-followup-qualify.test.mjs` 夹具更新）。

## 2.0.0 Windows 解包补丁与新布局（2026-12-15 实机）

Windows 实机把 `resources\app.asar` 展开为 `resources\app\` 与 `resources\runtime\`（runtime 版本 0.2.1-rc.2）。`lib/runtime-layout.js` 新增 `RUNTIME_ENTRIES`（`cli/bin/dsh.cmd`、`cli/bin/dsh`）、`posixPath()` 与 `findRuntimeEntry(runtime)`，`ensureAppRuntimeLink` 改用该入口探测；`lib/windows-asar-handoff.js` 把 `$expectedHash = Archive-Hash` 提到 try 之前，runtimeEntry 检查改为三选一 `$handoffEvidence`（`runtime\cli\bin\dsh.cmd` / `app\lib\main.js` / `app\dsh\node_modules\@deepseek-ai\dsh\lib\bin.js`）。改动量：runtime-layout.js +29/-6，windows-asar-handoff.js +10/-3。

补丁工具 `tools\asarfix\apply-asarfix.mjs --check` 报 already=1（幂等），由 `purge-guard.ps1` 的 asarfix 段接线，改前备份 `.bak-asarfix-20261215-190628`；19:07:49 清掉 51 个旧 DSH-PurgeHelper 存档（清单在 `logs\purge-guard\residue-20261215-1907\purgehelper-tasks.txt`）。

`resources\app.asar.purge-handoff.json` 已为 phase=complete（pid 20076，token 7a873b79-7fd0-44a4-8d10-369711168eb6，archive_sha256 B2797DA5153A08E465F13B1735590A516F289C6B6CEBFA4422679BB3290E92C4）；handoff 看门狗那次没有拉起成功（handoff-watchdog-result.json launched:false），实际由 DSH-PurgeGuard 守护接住。21:26 又清了 DSH-PurgeHandoffWatch-7a873b79 等残留任务并禁用 DSH-Restart-App，存档 `logs\purge-guard\residue-20261215-2126\`。`tools\purge-restart\reload-allmax-now2.ps1` 的端口改为动态探活（备份 .bak-20261215-212957），`logs\purge-restart-mine.json` 补了 note。

文档侧：README.zh-CN.md 与 README.md 逐字节同步（旧 zh-CN 独有的 Qwen Studio 段随同删除），`node scripts/check-docs.mjs` 全绿。
