# HiGemini 系统架构说明（Architecture Overview）

> 本文档由原 `GEMINI_BRIDGE_SPEC.md` 演进合并而来，定义 `HiGemini` 的双屏协同拓扑、四层模块职责、双模 CDP 运行时、会话状态流转与构建同步流水线。最高工程红线见 [docs/constitution.md](constitution.md)。

---

## 1. 核心目标与双屏协同闭环

`HiGemini` 针对 **Antigravity 原生桌面版 App** 构建零 Agent 浏览器额度消耗的本地桥接闭环：
- **左 → 右（规划/审计/UI走查/会诊分流）**：从本地 `transcript.jsonl` 逆向流式提取近期研发记录、结合 `@项目` Git 感知文件/Diff 与 SDD 权威宪章包，经脱敏后通过本地 CDP 注入右侧内置浏览器的 Gemini Web 页面。
- **右 → 左（定稿无损收割与分级落地）**：将 Gemini Web 定稿回复中的 GFM Markdown、原始分辨率图像/SVG 及 Canvas 代码收割落盘至 `<workspace>/.antigravity/specs/`，在 Mode A 下自动预填左屏指令（或触发 `/apply-gemini` 技能）交由 Antigravity 落地编码。

---

## 2. 四层代码架构与单向依赖边界

代码主体位于 `tools/gemini-bridge/` 与 `plugin/hi-gemini/`，严格按自底向上的单向依赖分层（`pure-core` → `state-and-daemon` → `hud-and-mcp-app` → `plugin-sync-and-tests`）：

```text
+---------------------------------------------------------------------------------------+
| L4 交互视图与宿主插件入口层 (hud-and-mcp-app / plugin-sync)                           |
|  ├── tools/gemini-bridge/hud/{hud.html,hud.css,hud.js} : 页内 Shadow DOM 悬浮胶囊抽屉 |
|  ├── MCP App (app.html 全局控制台 / launcher.html 会话遥控卡, esbuild 构建)           |
|  └── plugin/hi-gemini/ : Lifecycle Hooks (SessionStart/PreInvocation/Stop) & Skills   |
+-------------------------------------------▲-------------------------------------------+
                                            │ HTTP/RPC (127.0.0.1:19224) & 单页按需 CDP
+-------------------------------------------▼-------------------------------------------+
| L3 守护进程与 CDP 协同编排层 (state-and-daemon)                                       |
|  ├── src/index.mjs                : 单例守护进程、HTTP/RPC 路由、单 Tab 操作互斥编排   |
|  ├── src/mode-resolver.mjs        : Mode A(19222优先)/Mode B(19223显式兜底)+noDefaults|
|  ├── src/gemini-sender.mjs        : 预设文案拼装、input-area-v2 上传态判定与快速发送  |
|  ├── Harvester & src/antigravity-injector.mjs : 流式稳态判定、无损收割与左屏指令预填  |
|  └── src/window-tiler.mjs         : 冻结维护态 Mode B 显式窗口并排辅助脚本            |
+-------------------------------------------▲-------------------------------------------+
                                            │ 原子持久化读写 & 按需快照调用
+-------------------------------------------▼-------------------------------------------+
| L2 全局运行态存储与系统辅助层 (state-and-daemon — ~/.gemini/hi-gemini/)               |
|  ├── src/session-store.mjs        : sessions.json (2000 LRU, chatId 1:1 映射,         |
|  │                                  lastSentPreset, sentBundleKeys, .tmp+rename 原子写)|
|  └── src/clipboard-helper.mjs     : readClipboardSnapshot() 无状态按需图像快照读取    |
+-------------------------------------------▲-------------------------------------------+
                                            │ 纯函数调用 (严禁反向依赖 L2/L3/L4)
+-------------------------------------------▼-------------------------------------------+
| L1 纯净解析与校验核心域 (pure-core — 仅依赖 Node 标准库, 受 domain-purity.test 守卫)  |
|  ├── src/context-sanitizer.mjs    : 零宽字符/本地协议洗白、祈使句折叠、端口/PID 中性化|
|  ├── src/transcript-parser.mjs    : JSONL 逆向解析、6类语义打标、短代码块豁免截断     |
|  ├── src/sdd-manifest-schema.mjs  : .agents/sdd-manifest.json 沙箱校验与风险路径分类  |
|  ├── src/repo-inspector.mjs       : 零额度工作区拓扑嗅探与宪章初始化上下文打包        |
|  └── src/handoff-indexer.mjs      : 收割文档交接索引构建、目标文件与符号行号预定位    |
+---------------------------------------------------------------------------------------+
```

---

## 3. 核心运行时机制与状态流转一致性

### 3.1 双模运行时（Dual-Mode Runtime）与双入口职责分离
- **Mode A（内置浏览器直连，主力模式）**：通过左侧全局控制台「Mode A 桌面启动器配置」为 `Antigravity.app`（或已有免 TUN 启动壳）注入 `--args --remote-debugging-port=19222 --remote-debugging-address=127.0.0.1`（支持 `<2MB` 安全校验的一键备份与还原）。守护进程以 `{ noDefaults: true }` 直连 `19222`，动态发现并接管右侧内置 Gemini 标签页，宿主重启后自动重连。
- **Mode B（外部独立窗口，冻结态显式备胎）**：`19222` 未就绪时进入 `waiting_mode_a` 指引态，不自动弹窗；仅当用户显式触发应急模式时，以原生进程拉起独立 Profile（`~/.gemini/hi-gemini/chrome-profile`）的无边框 Chrome/Edge `--app` 窗口（端口 `19223`）。
- **MCP App 双入口分离**：
  - **左侧全局导航（`Plugins -> Hi Gemini`）**：纯全局管理（守护进程状态/日志/重启、Mode A 桌面启动器生成与还原、自启与默认上下文档位）。
  - **会话内右侧栏（`+ -> Hi Gemini` 或 `/hi-gemini`）**：会话专属跳板，打开即聚焦当前 `conversationId` 绑定的 Gemini 标签页，支持粘贴 URL 换绑、新建会话或解绑。

### 3.2 多会话 1:1 隔离与并发安全边界
- **Hook 零额度追踪**：通过 `SessionStart`、`PreInvocation`、`Stop` 钩子同步活跃 `conversationId` 与 `transcript.jsonl` 路径，并静默保活单例守护进程（端口 `19224`）。
- **状态原子落盘**：`session-store.mjs` 在写入 `~/.gemini/hi-gemini/sessions.json` 时使用同目录临时文件加原子 `rename`，避免 Hook 短进程与常驻守护进程并发写产生竞态覆盖。
- **单标签页操作串行化**：针对同一绑定 Gemini 标签页的组装发送、汇总与提取回传操作在守护进程侧保持互斥保护，并在发送附件时仅限定检测 `input-area-v2` 内可见进度指示器，避免页外隐藏 `<mat-progress-spinner>` 造成假死等待。

### 3.3 SDD 四路动态联动与 `/apply-gemini` 三路分诊
- 当目标工作区存在 `.agents/sdd-manifest.json` 时，守护进程与 HUD 自动激活：① `@项目` 权威文档快捷包与按会话 `sentBundleKeys` 增量预挂；② Git 变更文件的 `L4宪章` / `核心域` / `契约` / `迁移` 风险标签；③ `👁️ 摘要` 基于 `gateCommands` 的 `[门禁]` 标签（`[排错]` 优先于 `[门禁]`）与红线词防误删保护；④ 发送端按 `executionWorkflow.layerOrder` 注入模块清单顺序提示。
- 左屏 `/apply-gemini` 技能根据工作区与收割文档特征自动执行三路路由：**宪章初始化落盘**、**SDD 工作区 L1–L4 分级施工**、或**普通非 SDD 项目直接执行清单**。

---

## 4. 构建、全局安装与自动化验证拓扑

1. **源码与构建产物关系**：修改 MCP App 源码后须执行 `npm --prefix tools/gemini-bridge run build:mcp-app` 重新打包 `app.html` 与 `launcher.html`；修改 `plugin/hi-gemini/`、Hooks 或 Skills 后须执行 `npm --prefix tools/gemini-bridge run install:plugin` 同步至 `~/.gemini/config/plugins/hi-gemini`。
2. **本地与 CI 同构测试**：所有测试基于 Node 原生 `node:test`（`tools/gemini-bridge/test/*.test.mjs`），涵盖纯函数净化、JSONL 逆向解析、剪贴板与 HUD DOM 生命周期、会话隔离、MCP App 服务、SDD Manifest 沙箱及 `domain-purity.test.mjs` 静态架构守卫，由 `.github/workflows/ci.yml` 在每次 Push / PR 时自动执行。
