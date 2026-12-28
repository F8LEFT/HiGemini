# HiGemini 规范驱动开发索引（L1–L4 分级变更规范）

本项目采用精简版规范驱动开发（Spec-Driven Development），所有迭代遵循 [AGENTS.md](../AGENTS.md)、[docs/constitution.md](../docs/constitution.md) 与 [docs/architecture.md](../docs/architecture.md)（插件定位为功能性开发协同工具，免除独立 `design-system.md` 与 UI 原型门禁）。

---

## 分级变更规范（L1–L4）

| 级别 | 适用场景 | 规格与确认要求 | 验证与提交纪律 |
| :--- | :--- | :--- | :--- |
| **L1：纯 Bugfix / 微小交互修正** | 明确缺陷修复、选择器/提示词微调、HUD 弹层定位小修；**不改 RPC/Manifest 契约、不触碰 CDP 附着隔离规则** | **不建 `specs/` 目录**；确认 **① 根因（`file:line`）② 最小改动面 ③ 回归用例** 后直接实施 | **Regression-First**：先写回退必败单测 + `npm --prefix tools/gemini-bridge test`；单次提交 `fix(...): ...` |
| **L2：Bugfix + 局部小增强** | 修 Bug 同时附带局部增强（如新增摘要标签、Tooltip 浮层、超时容错优化），不新增顶层子系统或破坏持久化结构 | 对话内确认 **Mini-Plan（改动边界、异常降级、Non-Goals、回滚方式）** | **强制拆分提交（先 `fix(...)` 止血，再 `feat(...)` 增强）**；必要时重跑 `build:mcp-app` / `install:plugin` 并重启守护进程核验 |
| **L3：标准 Feature** | 新协同能力、新 MCP 工具/面板卡片、收割器新资产类型、跨层 RPC 与会话状态扩展 | 单文件零复写归档：将收割定稿原样复制至 `specs/<NNN-slug>/spec.md`（仅跨多周/多独立 PR 的大型特性按需拆分 `plan.md`/`tasks.md`） | 按 `pure-core → state-and-daemon → hud-and-mcp-app → plugin-sync-and-tests` 推进 + 全量单测 + Mode A 实机冒烟 + 更新路线图 |
| **L4：架构 / 宿主边界 / 宪章变更** | 修改 CDP 连接方式、宿主安全边界、L1 纯净域划分、`.agents/sdd-manifest.json` 结构或核心工程红线 | **宪章与护栏先行**：先更新 [docs/constitution.md](../docs/constitution.md)、[docs/architecture.md](../docs/architecture.md) 与 [.agents/sdd-manifest.json](../.agents/sdd-manifest.json) | 优先更新 `domain-purity.test.mjs` 等架构守卫单测，确认通过后再改业务代码并完成全链路回归 |

---

## 里程碑路线图（Milestone Roadmap）

| 编号 | Feature / 阶段 | 核心范围 | 当前状态 |
| :--- | :--- | :--- | :--- |
| **000** | `Core Dual-Mode Bridge & HUD` | Mode A(`19222` + `noDefaults`) / Mode B 兜底、1:1 会话隔离、MCP App 双入口、按需剪贴板灯箱、按轮勾选摘要与网关脱敏转附件 | **已完成（`76` 项单测通过 + Mode A 日常实机运行）** |
| **001** | `SDD Meta-Blueprint & Self-Hosting` | 内置 `sdd-blueprint.md`、Manifest 沙箱校验、仓库嗅探器、HUD 四路动态监测、`/apply-gemini` 三路分诊及 `HiGemini` 自身宪章与静态守卫落地 | **已完成（Pass 2 宪章、静态守卫与 CI 同构门禁已落盘）** |
| **002** | `Transcript-Referenced File Quick-Attach` | 日志脱敏前纯函数文件引用提取与 Fail-Closed 沙箱、独立原文件直传通道（`workspaceAttachmentPaths`）、HUD 三处联动芯片与 10 槽位预算协调 | **已完成（96 项单测通过 + Mode A 实机运行）** |
| **003** | `Zero-Search Handoff Index & /apply-gemini Routing` | 收割期纯函数交接索引头（`handoff-indexer.mjs`）、单文件时间戳 `/apply-gemini @spec-<ts>.md` 回传口令、省 Token 技能路由与 L3 单文件归档守卫 | **已完成（含 L4 宪章流程微调、单测与全局插件同步）** |
| **004** | `Free-Chat Default & On-Demand Preset Templates` | 默认未选中自由提问态（`intentModeId = 'none'`）、4 预设改为按需点选/发后复位模板、提示词条件化清单与 `layerOrder` 单模块收敛护栏、`Spec模板` 取消默认强挂 | **已完成（含单测与 Mode A 实机验证）** |
| **005** | `Generation Watchdog Sub-Pill & Interrupt-Retry` | 单标签页只读 DOM 首字/卡蓝点监控副胶囊（5 段状态机：4s 静默/常规/20s 预警/执行锁/异常留存恢复）、守护进程原生可信中断与三条件稳态重发、`enableNetworkDebugLog` 默认关闭（仅 debug 落盘） | **已完成（含单测与 Mode A 实机验证）** |
| **006** | `Partner Skill Cold-Start & Lifecycle` | `.agents/sdd-manifest.json` 可选 `partnerSkill` 扩展、非 SDD 全局 `workspacePrefs` 映射、新会话首轮可开关 `@<skill>` 自动唤醒与防重、预设宪章包自动减负、HUD 四段第一人称 Skill 生命周期预填与 `repo-bootstrap-<ts>.md` 零污染概览 | **已完成（含 L4 宪章/守卫扩展、单测、插件同步与 Mode A 实机验证）** |
| **007** | `Dual-Step Onboarding & Accessibility Guard` | 全局控制台/跳板双步准备向导（`19222` 已注入待 `⌘Q` 重启态与全绿自动折叠）+ macOS TCC 辅助功能权限无状态探测与一键唤起设置 + HUD 四触点不可关闭强警示、兼容填入 `7s` Toast 与 `#ag-gen-subpill` 拒答归因 | **已完成（含单测、MCP App 重打包、插件同步与 Mode A 守护进程重启验证）** |
