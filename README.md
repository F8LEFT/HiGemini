<div align="center">
  <img src="./plugin/hi-gemini/assets/logo.svg" width="84" height="84" alt="Hi Gemini Logo" />
  <h1>Hi Gemini</h1>
  <p><strong>Antigravity ⇄ Gemini Web 零额度双模协同桥接插件</strong></p>
  <p>
    零 Agent 额度消耗 · 宿主零侵入 · 严格 1:1 多会话隔离 · 网页内嵌 Shadow DOM 悬浮 HUD · 原图无损收割回传
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-2.4.0-3b82f6?style=flat-square" alt="Version 2.4.0" />
    <img src="https://img.shields.io/badge/node-%3E%3D20.0.0-16a34a?style=flat-square" alt="Node >= 20" />
    <img src="https://img.shields.io/badge/license-MIT-64748b?style=flat-square" alt="MIT License" />
    <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-8b5cf6?style=flat-square" alt="Platform" />
  </p>
</div>

<p align="center">
  <img src="./docs/assets/hero-preview.png" alt="Hi Gemini 主界面展示图" width="96%" />
</p>

> **一句话定位**：在不消耗 Antigravity Agent 额度的前提下，将高算力消耗的「需求规划、架构审计、UI 视觉走查、疑难根因会诊」顺滑分流至已登录的 **Gemini Web**；在右侧网页端自由多轮打磨定稿后，一键无损收割**原始全尺寸 PNG/SVG/Canvas 产物**与**结构化 Markdown 规范**回传左屏 Antigravity 直接落地改代码。

---

## 为什么需要 Hi Gemini？（核心痛点）

1. **Agent 额度消耗过快**：把需求拆解、多轮架构权衡、UI 反复调整和疑难排查全交给本地代码代理，会迅速消耗 Agent 额度；而订阅制的 Gemini 网页版擅长深度推理与视觉生成，却与本地 IDE 割裂。
2. **手动搬运上下文低效且失真**：手动复制对话和终端输出往往混入大量工具调用日志、报错堆栈、绝对路径与内部协议链接，不仅信噪比低，还容易触发网页端安全分类器误判拦截。
3. **视觉设计稿与代码落地脱节**：在网页端生成的 UI 效果图或架构图，手动下载、整理规范、再回填路径到左屏非常繁琐；直接对半屏窗口截图还会损失原图分辨率。
4. **多会话串线与自动化侵入宿主**：同时打开多个项目会话时容易互相覆盖绑定；常规 Playwright / CDP 自动化连接会污染 Electron 主窗口（例如强制篡改系统深浅色主题）、触发 Google 登录风控，或在项目仓库里散落临时状态文件。

---

## 核心特性与设计思路

### 1. 原生 MCP App 控制台 + 静默 Hook（零额度消耗）
- 通过 [plugin/hi-gemini](./plugin/hi-gemini) 原生集成进 Antigravity 左侧侧边栏（全局设置）与右侧面板 `+` 菜单（会话直达入口），全程走本地 MCP 工具与 HTTP 控制端口（`19224`），**不调用模型、不占用 Agent 额度**。
- `SessionStart` / `Stop` / `PreInvocation` Hook 静默同步活跃会话；所有运行态文件（会话映射、PID、日志、临时附件、Mode B Profile）统一存放在 **`~/.gemini/hi-gemini/`**，**绝不污染项目工作区**（仅在主动回传定稿时写入 `<workspace>/.antigravity/specs/`）。

### 2. 双模自适应运行时与宿主零侵入
| 运行模式 | 触发条件 | 说明 |
| :--- | :--- | :--- |
| **Mode A（内置优先）** | 本机 `127.0.0.1:19222` 可达 | 直接接管 Antigravity 右侧内置浏览器标签页，单窗口无遮挡；回传时自动将执行指令预填至左侧输入框（不自动回车）。 |
| **Mode B（外部应急兜底）** | 显式手动触发（默认冻结静默弹窗） | 以系统原生进程拉起独立 Chrome/Edge `--app` 窗口（端口 `19223`，不注入 `--enable-automation`，避免 Google 登录风控），持久化保存登录态于 `~/.gemini/hi-gemini/chrome-profile/`，支持左右 55% : 45% 平铺。 |

- **宿主隔离保护**：
  - `chromium.connectOverCDP(endpoint, { noDefaults: true })`：跳过 Playwright 默认媒体/主题覆盖，彻底保留 macOS 与 Antigravity 原本的深浅色主题。
  - **回环限定**：启动器与便捷脚本统一附加 `--remote-debugging-address=127.0.0.1`，防止局域网扫描。
  - **无 `BrowserContext` 全局钩子**：移除 `context.addInitScript` 与 `context.exposeBinding`，严格过滤反重力主窗口与内部协议页面，仅对验证过的 `https://gemini.google.com` 页面按需调用单页 `page.exposeBinding` 注入 Shadow DOM HUD。
  - **可视化启动器向导**：一键为 `Antigravity.app` 生成带调试端口的桌面启动图标，或就地修补现有代理启动壳（完整保留 `--env` 代理变量并自动补充 `NO_PROXY`，支持 `.bak` 一键还原与安全移除）。

### 3. 严格 1:1 多会话隔离
- 在 Mode A 下通过实时 CDP 检测当前可见 Antigravity 工作台 URL（`/c/<conversationId>`），确保不同项目、不同会话各自独立绑定专属的 Gemini Chat URL，互不串线、互不抢占标签页。

### 4. 网页内嵌 Shadow DOM 悬浮胶囊 HUD（零额外桌面窗）
无需维护独立桌面悬浮窗，HUD 直接以隔离的 Shadow DOM 挂载在 Gemini 网页内，包含**四大意图预设**：

| 预设 | 默认上下文配额（密度“自动”） | 代码块保留策略 | 自动抓图 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **📋 一般规划** (`planning`) | 标准 `8k`（最新 3500 / 更早 1500） | 保留 ≤25 行 / ≤800 字符短片段 | 关 | 需求拆解、方案对比、流程图与分阶段路线 |
| **🏗️ 架构/逻辑审计** (`architecture`) | 深度 `15k`（最新 6000 / 更早 2500） | 保留 ≤40 行 / ≤1600 字符 | 关 | 模块职责边界、状态流转、竞态隐患与重构约束 |
| **🎨 UI/交互走查** (`ui_review`) | 标准 `8k`（最新 3500 / 更早 1500） | 保留 ≤25 行 / ≤800 字符短片段（方便对照 CSS/DOM） | **开**（仅抽屉展开且页面可见期） | 视觉层级、间距排版、交互微调与线框/效果图 |
| **🐛 疑难会诊** (`debugging`) | 深度 `15k`（最新 6000 / 更早 2500） | 保留 ≤40 行 / ≤1600 字符 | 关 | 跳出局部修补，做全局根因排查与验证闭环 |

- **纯净发送 & 跨预设动态衔接**：
  - 勾选 `>= 1` 条研发记录时，统一脱敏并导出为 `recent-dev-notes-<ts>.md` **作为附件上传**，保持主输入框绝对纯净，显著降低网页端安全网关误判概率。
  - 基于 `lastSentPreset` 状态追踪：**首轮发送**追加温和的第一人称 `（补充说明：...）` → **同预设连续追问**不再复读 → **中途切换预设**自动补一句轻量的视角切换说明；`UI走查` 在无附图时自动避免“结合所附截图”穿帮。
- **高信噪比上下文选择器**：
  - 逆向流式读取 `transcript.jsonl`，剔除工具输出与报错堆栈；自动标记语义标签（`回传` / `提交` / `确认` / `排错` / `探讨`），支持逐条勾选、一键 **`去事务`** 过滤与三态同步。
  - 支持 **`@项目`** Git 感知文件选择器（脏工作区显示未提交文件、干净工作区显示最近一次 commit 文件，支持搜索与 `Git Diff` 打包为 `.md` 附件）。
  - 活跃期剪贴板监控（仅 UI 走查展开且页面可见时触发，关闭即停），支持缩略图自适应悬停预览与点击高清灯箱。

### 5. 一键无损收割与回传落地
- 可选勾选 **`先汇总多轮`**，先触发 Gemini 将前文确认的方案合并为唯一终版回复。
- 流式生成结束后锁定最后一条模型回复，突破分屏视口限制直接拉取**原始全分辨率 PNG**、**SVG（同步渲染高分 PNG 副本）**及 **Canvas 产物**，转换为干净的 GFM Markdown 落盘至 `<workspace>/.antigravity/specs/`（同步更新 `latest-spec.md`）。
- Mode A 自动将执行指令预填至左侧 Antigravity 输入框（不自动回车）；也可直接输入 **`/apply-gemini`** 让 Antigravity 读取最新规范与配图立即执行代码修改。

---

## 系统架构

```mermaid
flowchart LR
  subgraph Host["Antigravity (左屏 / 宿主)"]
    AG["Antigravity 工作台"]
    Plugin["Hi Gemini 原生 MCP App & Hooks"]
    Skill["/apply-gemini 回传技能"]
  end

  subgraph Store["全局运行态 ~/.gemini/hi-gemini/"]
    State["sessions.json · session_map.json · tmp/"]
  end

  subgraph Daemon["桥接守护进程 tools/gemini-bridge"]
    Ctrl["控制端口 127.0.0.1:19224"]
    Parser["transcript-parser & sanitizer"]
    Bundler["workspace-bundler (Git 感知)"]
    Sender["gemini-sender (双通道上传)"]
    Harvester["gemini-harvester (原图 + GFM)"]
  end

  subgraph Web["Gemini Web (右屏)"]
    HUD["In-Page Shadow DOM HUD"]
    Page["gemini.google.com/app/<chatId>"]
  end

  Plugin -->|"零额度 MCP / Hook"| State
  Plugin -->|"启动 / 唤醒"| Ctrl
  HUD <-->|"单页 page.exposeBinding"| Ctrl
  Parser --> State
  Bundler --> Sender
  Sender -->|"CDP 19222 (noDefaults)"| Page
  Page --> Harvester
  Harvester -->|"原图 + Markdown"| Specs[".antigravity/specs/"]
  Specs --> Skill
  Skill --> AG
```

---

## 快速开始

### 环境要求
- **Node.js** `>= 20.0.0`
- **Antigravity 2.0+**（Mode A 推荐）或本机已安装的 Google Chrome / Microsoft Edge（Mode B）
- **macOS / Windows / Linux**（已在 macOS 完整实测）

### 1. 安装插件

#### 方式一：下载 Release 自包含发布包（推荐普通用户，免 `npm install`）
1. 前往 [GitHub Releases](https://github.com/F8LEFT/HiGemini/releases) 下载最新版本的 **`hi-gemini-v*.tar.gz`**（macOS / Linux）或 **`hi-gemini-v*.zip`**（Windows / 通用）。
   > 发布包已预装纯 JS 生产依赖与构建好的 MCP App 前端资源，跨平台通用。
2. 解压后运行一键安装脚本：
   ```bash
   # macOS / Linux
   ./install.sh

   # 或全平台通用
   node tools/gemini-bridge/scripts/install-plugin.mjs --standalone
   ```
3. 安装脚本会将插件与运行时完整拷贝至 `~/.gemini/config/plugins/hi-gemini/`，并固化当前 `node` 绝对路径。**安装完成后可直接删除解压目录。**

#### 方式二：从源码克隆安装（推荐开发者）
```bash
git clone https://github.com/F8LEFT/HiGemini.git
cd HiGemini
npm --prefix tools/gemini-bridge install
npm --prefix tools/gemini-bridge run build:mcp-app
npm --prefix tools/gemini-bridge run install:plugin
```
源码安装默认将插件指向当前仓库目录，修改代码后无需重新复制（如需像发布包一样完全独立拷贝安装，可改用 `node tools/gemini-bridge/scripts/install-plugin.mjs --standalone`）。

### 2. 开启 Mode A 内联调试端口（仅首次）
1. 重启 Antigravity 后，在**左侧全局侧边栏**打开 **`Hi Gemini`** 控制台；
2. 在「Mode A 桌面启动器配置」中：
   - 可一键生成 **`Antigravity (Hi Gemini).app`**（桌面或应用程序目录）；
   - 或选择已有的轻量启动壳（如代理启动器），就地注入 `--remote-debugging-port=19222 --remote-debugging-address=127.0.0.1`（保留全部 `--env` 变量，支持一键还原）。
3. 彻底退出当前 Antigravity（macOS 按 `Cmd+Q`），双击新启动图标重新打开，状态栏显示 **`Mode A (19222) 就绪`** 即可。

> **命令行方式启动（可选）**：
> - macOS：`./tools/gemini-bridge/scripts/launch-antigravity-cdp.sh`
> - Windows：`.\tools\gemini-bridge\scripts\launch-antigravity-cdp.ps1`
> - 仅启动守护进程 / 自检：`npm --prefix tools/gemini-bridge start` / `npm --prefix tools/gemini-bridge run check`

---

## 日常使用流程

1. **打开当前会话专属 Gemini 页面**
   在任意项目会话右侧面板点击 **`+ → Hi Gemini`**（或在对话框输入 `/hi-gemini`），自动拉起单例守护进程并跳转到该会话 1:1 绑定的 Gemini URL。
2. **左 → 右组装发送**
   点击 Gemini 页面顶部悬浮胶囊的 **`组装发送`**：
   - 选择预设（`规划` / `架构` / `UI走查` / `会诊`）；
   - 按需勾选研发记录（点 `摘要` 可逐条挑选或一键 `去事务`）、`@项目` 文件/Diff 或截图；
   - 输入本次问题，按 `Cmd/Ctrl + Enter` 发送（研发记录会自动转为 `.md` 附件）。
3. **自由多轮打磨**
   直接在 Gemini 原生输入框继续追问、调整细节；需要切换任务视角时切到对应预设，HUD 会自动补一句轻量的视角衔接说明。
4. **右 → 左无损收割回传**
   点击悬浮胶囊的 **`回传反重力`**（可选点亮 **`汇总`** 先让 Gemini 输出终版汇总）：
   - 原始全尺寸图片、SVG/PNG 副本、Canvas 产物及规范 Markdown 自动写入 `<workspace>/.antigravity/specs/`；
   - Mode A 自动将执行指令预填至左侧输入框，按回车即可开始改代码（也可随时输入 **`/apply-gemini`**）。

---

## 目录结构

```text
HiGemini/
├── docs/assets/                   # README 展示图
├── plugin/hi-gemini/              # Antigravity 原生插件（MCP 配置、Hooks、Skills、Logo）
│   ├── bin/                       # run-hook.sh / start-mcp-app.sh
│   ├── hooks/sync_session.mjs     # 静默会话追踪（写入 ~/.gemini/hi-gemini/）
│   └── skills/                    # /hi-gemini 与 /apply-gemini 技能
├── tools/gemini-bridge/           # 桥接守护核心与 MCP App 工程
│   ├── config/                    # bridge.config.json / prompts.json / selectors.json
│   ├── hud/                       # In-Page Shadow DOM 悬浮胶囊与抽屉 (html/css/js)
│   ├── mcp-app/                   # Antigravity 原生控制台前端（esbuild 构建）
│   ├── scripts/                   # start-bridge / build-mcp-app / install-plugin / 启动脚本
│   ├── src/                       # 守护进程、双模路由、CDP 隔离注入、脱敏打包与收割引擎
│   └── test/                      # 65 个 Node 原生单元测试
└── README.md
```

---

## 配置维护与测试

- **运行测试**：
  ```bash
  npm --prefix tools/gemini-bridge test
  ```
- **配置文件说明**（位于 `tools/gemini-bridge/config/`）：
  - `bridge.config.json`：端口（`19222`/`19223`/`19224`）、上下文预算、`contextAsFileThreshold`（默认 `0`，即有研发记录统一转 `.md` 附件）、分屏比例与流式稳定窗口。
  - `prompts.json`：四大预设标签、提示词模板、多轮汇总与回传指令模板。
  - `selectors.json`：Gemini Web 与 Antigravity DOM 选择器的多级语义回退清单。网页改版时直接在此文件对应数组顶部追加新选择器即可。

---

## 安全与隐私说明

- **零远程上报**：全部桥接服务与控制接口仅监听本机回环地址 `127.0.0.1`（`19222`/`19223`/`19224`）。
- **出站上下文脱敏**：发往 Gemini 的研发记录会自动剥离零宽字符、`file://` / `vscode://` / `customization://` 协议、绝对路径中的 OS 用户名、PID 与报错堆栈。
- **工作区整洁**：所有运行时状态、会话映射与临时附件均保存在 `~/.gemini/hi-gemini/`，建议将 `.antigravity/` 加入项目 `.gitignore`。
- **请勿在开源仓库中提交**：Google Profile 目录、个人对话日志、真实会话 ID 或公司邮箱。

---

## License

本项目采用 [MIT License](./LICENSE) 开源协议。
