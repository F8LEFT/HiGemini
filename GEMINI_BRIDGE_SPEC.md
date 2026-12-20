# Antigravity ⇄ Gemini Web 协同桥接插件技术设计规范 (v2.0 双模自适应版)

## 1. 项目定位与核心设计原则

### 1.1 核心目标
构建一个本地轻量级协同桥接服务（`gemini-bridge`），在不消耗 Antigravity（反重力）Agent 额度的前提下，将高算力消耗的“需求规划、架构审计、UI/交互走查、图文设计规范生成”分流至已登录的 **Gemini 网页版（如 4 Carbon 模型）**；支持在 Gemini 网页端自由多轮追问打磨，定稿后一键将最新回复中的**高清原始设计图/矢量图**与**结构化 Markdown 规范**无损分离落盘，并回传给反重力直接执行代码修改。

### 1.2 核心架构升级（v2.0 特性）
1. **双模自适应容器（Dual-Mode Adaptive Runtime）**：
   - **Mode A（内置优先）**：自动探测本地 `19222` 调试端口。若反重力已带调试参数启动，直接通过 `playwright-core` (`connectOverCDP`) 接管反重力右侧**内置侧边栏浏览器**中的 Gemini 页面，实现单窗口内无遮挡体验，并支持向左侧反重力输入框直接预填回传指令。
   - **Mode B（外部无感兜底）**：若未检测到 `19222` 端口（用户直接点击常规图标裸开了反重力），自动以系统原生进程方式（非 `chromium.launch`，规避自动化风控拦截）拉起本机 Chrome/Edge 的 **`--app` 无边框独立窗口**（端口 `19223`，独立持久化 Profile 目录保存 Google 登录态），同时调用操作系统原生窗口脚本**将反重力与 Gemini 自动按左右并排（如 55% : 45%）平铺对齐**，防止聚焦切换时互相遮挡。
2. **零额外窗口的网页内嵌工具栏（In-Page Shadow DOM HUD）**：
   - 废弃独立的桌面悬浮小窗。无论运行在 Mode A 还是 Mode B，均由 Playwright 通过 `addInitScript` + `exposeBinding` 在 Gemini 网页顶部注入一套隔离样式的 **Shadow DOM 内嵌毛玻璃控制栏**，实现意图切换、图片挂载、上下文发送与一键收割回传的闭环交互。
3. **实施红线**：
   - 严禁调用反重力的 `/browser` 子代理操作网页（避免消耗 Agent 额度）。
   - 上下文提取仅采集 `transcript.jsonl` 中的纯对话摘要（User + Assistant 核心回复），剔除终端命令报错堆栈与大段代码 Diff。
   - 所有网页 DOM 选择器必须外置到 `config/selectors.json` 并配备多级语义回退，禁止在逻辑代码中硬编码单一混淆类名。

---

## 2. 目录结构契约

```text
<workspace_root>/
├── .agents/
│   └── plugins/
│       └── gemini-bridge/
│           ├── plugin.json                # Antigravity 插件清单 (实施前请先校验当前客户端版本支持的字段结构)
│           ├── hooks.json                 # 挂载 SessionStart / Stop 钩子 (Antigravity 实际约定位于插件根目录)
│           ├── hooks/
│           │   └── sync_session.mjs       # 同步当前 conversationId 与 transcriptPath 至运行时目录
│           └── skills/
│               └── apply-gemini/
│                   └── SKILL.md           # 通用回传执行技能 (/apply-gemini)，兼容 Mode A/B 一键读取最新落盘规范
├── .antigravity/
│   ├── bridge/                            # 运行时状态目录 (自动加入 .gitignore)
│   │   ├── active_session.json            # 当前活跃反重力会话信息
│   │   ├── session_map.json               # conversationId <-> Gemini Chat URL (https://gemini.google.com/app/<id>)
│   │   ├── clipboard_hash.txt             # 最近一次自动挂载的剪贴板图片 SHA-256，防止重复挂载旧图
│   │   └── chrome-profile/                # Mode B 专用独立浏览器用户数据目录（持久化保存 Google 登录态）
│   └── specs/                             # 定稿回传的设计规范与视觉资产归档目录
│       ├── latest-spec.md                 # 始终同步为最新一次回传的完整 Markdown 规范副本
│       ├── spec-<YYYYMMDD-HHmmss>.md      # 带时间戳的历史规范归档
│       └── assets/                        # 无损提取的原始全尺寸 PNG 设计图与 SVG 架构图
│           └── turn-<timestamp>-<idx>.png
└── tools/
    └── gemini-bridge/                     # 桥接守护核心工程 (Node.js ESM)
        ├── package.json                   # 核心依赖: playwright-core, turndown, turndown-plugin-gfm
        ├── config/
        │   ├── bridge.config.json         # 端口配置 (19222/19223)、左右分屏比例 (默认 0.55/0.45)、默认截取轮数
        │   ├── selectors.json             # Gemini Web 与 Antigravity 输入框的多级回退选择器配置
        │   └── prompts.json               # 首轮协同协议头、增量追问包裹模板、多轮定稿汇总指令模板
        ├── src/
        │   ├── index.mjs                  # 守护进程入口：执行双模探测、维持 CDP 连接、挂载页面桥接函数
        │   ├── mode-resolver.mjs          # 双模路由器：探测 19222 -> 失败则原生拉起 Chrome App (19223) + 窗口平铺
        │   ├── window-tiler.mjs           # 跨平台窗口左右并排脚本封装 (macOS AppleScript/JXA, Windows PowerShell Win32)
        │   ├── clipboard-helper.mjs       # 跨平台系统剪贴板图片二进制读取、Hash 计算与文本写入
        │   ├── transcript-parser.mjs      # 逆向流式读取 transcript.jsonl，提取最近 N 轮纯净人机对话
        │   ├── hud-injector.mjs           # 向 Gemini 页面注入 Shadow DOM 顶部工具栏并绑定 Node 侧 RPC 方法
        │   ├── gemini-sender.mjs          # 会话 URL 路由、合成 ClipboardEvent 多图粘贴、Prompt 注入与自动发送
        │   ├── gemini-harvester.mjs       # 流式结束检测、最后一条回复原图/SVG 无损提取、DOM 转 GFM Markdown
        │   └── antigravity-injector.mjs   # Mode A 左屏输入框自动预填；Mode B (及降级态) 自动写剪贴板 + 状态通知
        ├── hud/
        │   ├── hud.html                   # 内嵌控制栏结构模板
        │   ├── hud.css                    # Shadow DOM 隔离样式（支持紧凑折叠态与展开输入态，自适应深浅色）
        │   └── hud.js                     # 前端交互状态机（意图胶囊联动、多图预览槽、快捷键监听）
        └── scripts/
            ├── start-bridge.mjs           # 一键启动桥接服务入口
            └── launch-antigravity-cdp.*   # (可选) 带 --remote-debugging-port=19222 启动反重力的便捷脚本 (.sh / .ps1)
```

---

## 3. 双模自适应连接与窗口排布规范 (`mode-resolver.mjs` & `window-tiler.mjs`)

下面表格列出了两种运行模式在连接、窗口管理与指令回传上的具体行为差异（具体端口与分屏比例可在 `bridge.config.json` 中调整）：

| 维度 | Mode A：内置浏览器接管模式（优先） | Mode B：外部独立 Chrome App 模式（自动兜底） |
| :--- | :--- | :--- |
| **触发条件** | `http://127.0.0.1:19222/json/version` 探测响应成功 | `19222` 端口未开启或连接超时（>800ms） |
| **浏览器宿主** | Antigravity 右侧内置侧边栏浏览器 WebContents | 本机已安装的 Google Chrome 或 Microsoft Edge（零浏览器二进制下载） |
| **登录风控规避** | 复用内置浏览器独立持久化 Profile | 使用 Node `child_process.spawn` 原生启动进程（**禁止**使用 `playwright.chromium.launch` 以免注入 `--enable-automation` 导致 Google 账号拒登），指定 `--user-data-dir=.antigravity/bridge/chrome-profile`、`--app=https://gemini.google.com/app`、`--remote-debugging-port=19223` |
| **防遮挡机制** | 同属反重力单窗口内部左右分屏，天然不遮挡 | 启动或点击 HUD 上的 `[◫ 左右对齐]` 按钮时，触发 `window-tiler.mjs` 将反重力窗口置于屏幕左侧 55%，Gemini App 窗口置于屏幕右侧 45% |
| **指令回传方式** | 通过 `19222` CDP 直接定位左屏反重力输入框**自动预填指令并聚焦**（用户按回车即执行） | 自动将 `@spec + @assets` 执行指令写入系统剪贴板，并在 HUD 弹出高亮提示 + 系统通知（用户点左屏直接 `Cmd/Ctrl+V` 或输入 `/apply-gemini`） |

### 3.1 跨平台自动左右分屏实现要点 (`window-tiler.mjs`)
- **macOS**：通过 `osascript -l JavaScript` (JXA) 或 AppleScript 读取主屏幕（或当前反重力所在显示器）的可视工作区尺寸（扣除菜单栏与 Dock），将进程名为 `Antigravity` 的主窗口 `bounds` 设为左侧 `55%`，将标题含 `Gemini` 的独立 Chrome App 窗口设为右侧 `45%`。*(首次运行若缺少辅助功能权限，捕获错误并在终端/HUD 给出开启提示，不阻塞主流程)*。
- **Windows**：通过无依赖的 `powershell -NoProfile -Command` 调用内联 C# `user32.dll` (`FindWindow` / `MoveWindow` / `SetForegroundWindow`)，获取 `SystemParameters.WorkArea` 后按比例并排两个窗口。
- **Linux**：按需检测 `wmctrl` 或 `xdotool`，若未安装则仅通过 Chrome 启动参数 `--window-position` 与 `--window-size` 将 Gemini 固定在屏幕右半区。

---

## 4. 网页内嵌工具栏设计 (`hud-injector.mjs` & `hud/`)

通过 `context.addInitScript` 与页面导航监听，确保在 `https://gemini.google.com/*` 下始终挂载一个宿主元素 `<div id="ag-gemini-bridge-root">`，内部开启 `attachShadow({ mode: 'open' })`，并给页面顶部容器预留约 `44px` 顶部内边距以免遮挡 Gemini 原生顶栏。

### 4.1 两种折叠形态（不抢占阅读视野）
1. **常驻紧凑条（Collapsed Bar，高 40px，平时默认形态）**：
   - 左侧显示状态徽标：`🟢 Mode A (内置) | 已绑定 #8f2a` 或 `🔵 Mode B (并排) | 未绑定` + `[🔗 绑定当前页]` / `[🆕 新建]` + *(Mode B 专属)* `[◫ 重新并排]`。
   - 中间快捷唤起钮：`[✏️ 组装上下文发给 Gemini (Alt+G)]`。
   - 右侧核心收割区：`[☐ 先汇总多轮]` 复选框 + **`[📥 提取最新图文回传反重力]`** 高亮按钮。
2. **展开投递抽屉（Expanded Composer，点击中间按钮或按 `Alt+G` 滑出）**：
   - **第一行：意图模式胶囊（4 选 1 单选）**
     - `📋 一般规划`（默认） | `🏗️ 架构/逻辑审计` | `🎨 UI/交互走查` | `🐛 疑难会诊`
   - **第二行：按需图片挂载槽**
     - **默认留空策略**：在 `一般规划`、`架构/逻辑审计`、`疑难会诊` 模式下，**默认不自动读取剪贴板图片**。
     - **UI 模式智能嗅探**：当用户点击切换至 `🎨 UI/交互走查` 时，通过 `window.__agBridge.checkClipboardImage()` 读取系统剪贴板。若存在图片且其 SHA-256 与 `clipboard_hash.txt` 不同，自动生成缩略图挂入图片槽并更新 Hash；若是已挂载过的旧图则忽略。
     - **手动多图操作**：常驻 `[+ 贴入剪贴板截图]` 与 `[+ 选择/拖拽本地图片]`（支持 `<input type="file" multiple accept="image/*">` 及拖拽释放），每张缩略图支持点击 `[×]` 移除。
   - **第三行：反重力会话上下文控制**
     - `[✓] 附带最近 [ 3 ] 轮反重力纯对话`（步进范围 `0 ~ 10`，附带 `[👁️ 预览摘要]` 折叠区，可随时查看从 `transcript.jsonl` 抽出的实际文本）。
   - **第四行：诉求输入框 + `[🚀 发送至当前会话 (Cmd/Ctrl+Enter)]`**
     - 点击发送后，抽屉自动收起回 40px 紧凑条，页面下方 Gemini 原生对话流开始实时接收图文并流式输出。

---

## 5. 核心数据流与模块详细逻辑

### 5.1 静默会话追踪与纯对话提取 (`hooks/` & `transcript-parser.mjs`)
1. **实施前校验步骤**：反重力在开发 Phase 1 时，应先检查本机 `~/.gemini/antigravity/brain/` 下真实生成的 `transcript.jsonl` 样本格式以及 `.agents/plugins/` 的最新 Hook 事件输入结构，确保字段名精准对齐。
2. **Hook 同步 (`sync_session.mjs`)**：在 `SessionStart` 和 `Stop` 事件触发时，从 `stdin` 读取会话 ID 与日志路径，写入 `.antigravity/bridge/active_session.json`（耗时控制在 50ms 内，零网络请求）。
3. **纯净对话过滤 (`transcript-parser.mjs`)**：
   - 从 `transcript.jsonl` 文件末尾逆向读取最近 `N` 轮对话。
   - **仅提取**：用户的自然语言提问（User Prompt）与反重力的最终回复/阶段性方案总结（Assistant Text）。
   - **严格剔除**：所有工具执行过程（终端命令 `stdout/stderr` 报错栈、文件全文读取记录、底层 JSON 工具入参、大段原始代码 Diff），单条超长回复做首尾保留截断（上限约 800 字符），保证发给 Gemini 的背景高信噪比。

### 5.2 左 → 右：1:1 会话路由与自动化图文发送 (`gemini-sender.mjs`)
当用户在 HUD 抽屉点击 **`[🚀 发送]`** 时，Node 侧通过 Playwright 执行以下原子流程：
1. **会话路由匹配**：
   - 读取 `active_session.json` 中的 `conversationId`，查找 `session_map.json`。
   - **已绑定 URL**：比对当前 Gemini `page.url()`；若不在目标会话页，调用 `page.goto(boundUrl)` 并等待输入区就绪。
   - **未绑定 URL**：若当前不在空白新会话页（`https://gemini.google.com/app`），点击页面“发起新对话（New chat）”或直接导航至 `/app`。
2. **多图无损注入**：
   - 若本轮图片槽包含 `1..K` 张图片，按序在浏览器上下文内将 Base64 还原为 `Blob/File`，装入 `DataTransfer`，在 Gemini 富文本输入框（按 `selectors.json` 顺序匹配，如 `rich-textarea div[contenteditable="true"]` → `div[role="textbox"]`）派发 `new ClipboardEvent('paste', { clipboardData, bubbles: true })`。
   - 轮询等待输入区内的图片缩略图附件挂载完毕且无上传加载态（设置 15 秒超时保护）。
3. **结构化文本填入与提交**：
   - 按 `prompts.json` 拼接：`[意图模式标签]` + `最近 N 轮反重力对话摘要（N>0 时）` + `用户本次诉求` + `输出约定尾注`（同一绑定会话的第 2 次及以后发送，自动切换为更简短的增量追问模板，避免重复堆砌角色设定）。
   - 聚焦输入框，优先通过 CDP `Input.insertText` 一次性写入完整多行文本，派发 `input` 事件激活发送按钮，随后自动点击发送按钮（匹配 `button.send-button` / `button[aria-label*="Send"]` / `button[aria-label*="发送"]`）。
4. **新会话 URL 自动捕获绑定**：
   - 若本轮为新建会话，后台监听 URL 变更为 `https://gemini.google.com/app/<chat_id>` 后，立即写入 `session_map.json` 并刷新顶部 HUD 状态徽标。

### 5.3 右 → 左：多轮汇总与最后一条图文无损分离 (`gemini-harvester.mjs`)
用户在 Gemini 页面完成阅读（或直接在网页原生输入框自由多轮追问调整）后，点击顶部 HUD 的 **`[📥 提取最新图文回传反重力]`**：

1. **可选前置：多轮追问一键汇总定稿**：
   - 若顶部勾选了 `[✓ 先汇总多轮]`，先由 `gemini-sender` 自动发送汇总提示词（要求 Gemini 将前文多轮推敲确认的最终规范、视觉示意图与可执行修改清单合并输出为一条完整终版回复）。
   - **流式生成结束判定（Stream Settled Check）**：轮询检测“停止生成”按钮消失、发送按钮恢复可点击，且最后一条回复容器的 `innerText.length` 与内部 `<img>` 节点加载状态（`img.complete && img.naturalWidth > 0`）在连续 `1500ms` 内保持稳定。
2. **锁定最后一条模型回复节点**：
   - 使用 `selectors.json` 定位页面最后一个 AI 回复容器（例如最后一个 `model-response` 或消息流末尾的模型气泡），严格限定只解析该容器。
3. **突破分屏视口限制的原图/图表无损落盘**：
   - **高清位图提取（`<img>`，如 Nano Banana 生成的软件 UI 概念图）**：
     排除尺寸小于 `64x64` 的图标/头像。针对正文生成图，在 `page.evaluate` 内优先 `fetch(img.currentSrc || img.src, { credentials: 'include' })` 读取原始二进制字节流（若遇跨域 Blob/Canvas 限制则使用与 `naturalWidth × naturalHeight` 等大的离屏 `<canvas>` 导出 PNG），写入 `.antigravity/specs/assets/turn-<timestamp>-<idx>.png`。确保哪怕右屏窗口只有半屏宽，提取出的依然是 **100% 原始全分辨率大图**。
   - **矢量架构图提取（`<svg>` / Mermaid 图）**：
     提取完整 `<svg>` 节点补全命名空间落盘为 `.svg`，并同步通过离屏 Canvas 渲染一份高分辨率 `.png` 副本，方便反重力多模态模型直接识图。
4. **干净的 GFM Markdown 转换落盘**：
   - 克隆最后一条回复的内容节点，剔除底部的点赞、复制、重写、来源折叠按钮等 UI 噪音元素。
   - 将图片/SVG 节点替换为对应本地资产路径引用，通过 `turndown` + `turndown-plugin-gfm`（完整保留表格、标题层级、带语言标识的代码块）转换为 Markdown，保存至 `.antigravity/specs/spec-<YYYYMMDD-HHmmss>.md`，同时覆盖一份至 `.antigravity/specs/latest-spec.md`。
5. **双模自适应回传 (`antigravity-injector.mjs`)**：
   - 构造标准执行指令（动态拼接本轮实际落盘的规范文件与所有设计图路径）：
     ```text
     请结合最新定稿的设计规范 @.antigravity/specs/spec-20261218-180500.md 与配套设计图 @.antigravity/specs/assets/turn-1766109900-1.png ，严格按照其中的【开发落地清单】直接定位代码文件并完成修改。
     ```
   - **Mode A**：通过 `19222` CDP 定位左屏反重力对话输入框，自动填入该指令并聚焦（不自动回车，交由用户确认按回车）；若选择器未命中则无缝回退至 Mode B 逻辑。
   - **Mode B**：自动将该指令写入系统剪贴板，HUD 顶部闪烁绿色成功条：`✅ 已无损提取 N 张原图与完整规范！指令已复制，点击左屏粘贴回车（或输入 /apply-gemini）`。
   - **Slash Skill 双保险 (`.agents/plugins/gemini-bridge/skills/apply-gemini/SKILL.md`)**：配置 `/apply-gemini` 技能，当用户在左屏输入 `/apply-gemini` 时，指导反重力直接读取 `.antigravity/specs/latest-spec.md` 及其内部引用的 `.antigravity/specs/assets/*` 图片立即开始编码。

---

## 6. 协同提示词配置模板 (`config/prompts.json`)

### 6.1 首轮/带上下文投递模板
```markdown
[Antigravity 协同会诊 | 模式：{{INTENT_MODE}}]
{{#IF_HAS_CONTEXT}}
以下是当前项目在本地代码代理中的最近 {{TURN_COUNT}} 轮会话摘要（仅含核心诉求与结论）：
<antigravity_context>
{{RECENT_TRANSCRIPT_SUMMARY}}
</antigravity_context>
{{/IF_HAS_CONTEXT}}

### 本次需求 / 问题
{{USER_INPUT}}

---
*协同输出约定：请结合当前会话的完整历史上下文进行设计或审计。如需展示 UI 布局、视觉交互状态或架构流转，请直接生成配套界面设计图或结构图表；并在回复末尾单独列出结构清晰的【开发落地清单】（明确模块职责、交互状态边界与修改要点），以便后续一键同步回本地代码代理执行。*
```

### 6.2 多轮讨论后的一键定稿汇总模板
```markdown
我们已经通过上述多轮讨论确认了方案细节。请将刚才讨论敲定的**最终完整方案**汇总在接下来这一条回复中（剔除中途已被推翻的过渡想法），以便本地代码代理直接作为唯一依据执行：
1. **终版设计与技术规范**（包含最终确认的布局视觉规范、交互状态流转、数据结构或架构约束；若涉及视觉调整，请一并附上最终版设计示意图）；
2. **开发落地清单（Actionable Checklist）**：按执行顺序列出需要新增或修改的模块/文件职责、核心逻辑变更点与边界验收条件。
```

---

## 7. 分阶段开发与验收计划（请反重力按序执行）

- **Phase 1：本地环境勘探与 Hook 纯对话采集器**
  1. 检查本地 `~/.gemini/antigravity/` 下的 `transcript.jsonl` 实际 JSON 行结构，以及 `.agents/plugins/` 的配置文件格式；
  2. 初始化 `tools/gemini-bridge` 项目，完成 `hooks/` 会话同步脚本与 `transcript-parser.mjs`，编写单元测试验证能干净提取最近 N 轮人机对话并剔除终端报错与工具输出；
  3. 创建 `/apply-gemini` 兜底 Skill。

- **Phase 2：双模自适应路由器与跨平台自动左右平铺**
  1. 实现 `mode-resolver.mjs`：优先探测 `19222` 端口（Mode A）；未开启时使用原生进程拉起独立 Profile 的 Chrome/Edge `--app` 窗口并挂载 `19223` 端口（Mode B）；
  2. 实现 `window-tiler.mjs`：完成本机操作系统的反重力（左 55%）与 Gemini（右 45%）一键左右无遮挡平铺脚本，以及 `launch-antigravity-cdp` 可选启动脚本。

- **Phase 3：网页内嵌 Shadow DOM 工具栏 (HUD) 与剪贴板联动**
  1. 实现 `hud-injector.mjs` 与 `hud/` 前端组件（40px 紧凑顶栏 + 可展开投递抽屉）；
  2. 实现 `clipboard-helper.mjs`，联调 4 种意图胶囊切换逻辑，确保仅在点选 `🎨 UI/交互走查` 时自动做剪贴板新图片 SHA-256 去重嗅探，同时支持多图手动粘贴与本地文件拖拽增删。

- **Phase 4：双向图文自动化投递、无损收割与端到端验收**
  1. 实现 `gemini-sender.mjs`（1:1 会话 URL 绑定跳转、多图合成粘贴事件、文本注入与自动发送、新会话 URL 回写）；
  2. 实现 `gemini-harvester.mjs` 与 `antigravity-injector.mjs`（可选多轮汇总触发、流式结束判定、最后一条回复内原尺寸高清 PNG/SVG 提取落盘、GFM Markdown 转换、Mode A 左屏自动预填与 Mode B 剪贴板回传）；
  3. 输出简明清晰的 `tools/gemini-bridge/README.md`（含一键启动命令、`selectors.json` 维护说明及首次在 Mode B 窗口登录 Google 账号的操作指引）。
