<!-- HIGEMINI_HANDOFF_INDEX_START -->
## 🧭 HiGemini Handoff Index
- **Source-Spec**: `.antigravity/specs/spec-20261228-092328.md`
- **Artifacts**:
  - Canvas: `none`
  - Images: `none`
- **SDD-Snapshot**: `initialized=true` | `archetype=plugin-or-cli` | `layerOrder=pure-core -> state-and-daemon -> hud-and-mcp-app -> plugin-sync-and-tests`
- **Verify-Gates**: `npm --prefix tools/gemini-bridge test` ; `npm --prefix tools/gemini-bridge run build:mcp-app` ; `npm --prefix tools/gemini-bridge run check`
- **Target-Files (Pre-Indexed)**:
  - `[MODIFY]` `tools/gemini-bridge/src/clipboard-helper.mjs` (971 lines) — anchors: `accessibility@L300`
  - `[MODIFY]` `tools/gemini-bridge/src/gemini-sender.mjs` (3251 lines) — anchors: `osPaste@L2731`, `countAttachments@L1406`, `waitForAttachmentsSettled@L1492`, `textContent@L2194`
  - `[MODIFY]` `tools/gemini-bridge/src/index.mjs` (1368 lines) — anchors: `osPaste@L571`
  - `[MODIFY]` `tools/gemini-bridge/src/mcp-app-server.mjs` (732 lines)
  - `[MODIFY]` `tools/gemini-bridge/mcp-app/client.mjs` (675 lines) — anchors: `textContent@L47`
  - `[MODIFY]` `tools/gemini-bridge/mcp-app/launcher-client.mjs` (414 lines) — anchors: `textContent@L42`
  - `[MODIFY]` `tools/gemini-bridge/hud/hud.html` (217 lines)
  - `[MODIFY]` `tools/gemini-bridge/hud/hud.css` (2403 lines)
  - `[MODIFY]` `tools/gemini-bridge/hud/hud.js` (3544 lines) — anchors: `visibilitychange@L3492`, `textContent@L28`, `handleSend@L2310`, `handleHarvest@L2495`
  - `[NEW]` `specs/007-onboarding-and-accessibility-guard/spec.md` (do NOT search workspace)
  - `[MODIFY]` `specs/README.md` (29 lines)
  - `[MODIFY]` `scripts/doctor.sh` (85 lines)
<!-- HIGEMINI_HANDOFF_INDEX_END -->

这两个取舍定下来后，交互闭环就非常清晰了：既然兼容模式（回退 `input_files` / 非 OS 粘贴）在 Gemini Web 下触发 BotGuard 风控拒答或漏传附件的概率很高，那对辅助功能权限就不能做“温和一次性提示”，而应该做成「不可静默关闭、贯穿点击前—填入时—报错现场的高频强警示链路」，直到权限真正开启才自动消退。

下面直接按 `HiGemini` 的 **`L3` 标准特性**整理出可一键「回传反重力」交由 `/apply-gemini` 执行的规格文档与【开发落地清单】（本特性不触及 L1 `pure-core` 解析模块，清单按规约直接跳过该层）。

# Feature Spec: Dual-Step Onboarding & High-Visibility Accessibility Guard

-   **Spec ID**: `007-onboarding-and-accessibility-guard`
    
-   **Change Tier**: `L3`
    
-   **Status**: Approved
    

## 1\. Goal & Non-Goals

### Goal

围绕 `HiGemini` 正常运行的两个核心前提（**① `19222` 调试端口启动参数生效**、**② macOS 辅助功能权限已授权**），在全局控制台（`app.html`）与会话跳板（`launcher.html`）建立渐进式双步引导与全绿自动折叠机制；同时在页内 HUD 建立「四触点高频强提醒 + 拒答现场直接归因」机制，确保未开辅助权限进入高风险兼容模式时，用户能高频感知并在发生拒答/失败的第一时间定位根因并一键唤起修复。

### Non-Goals（防回退边界）

-   **不触碰 L1 `pure-core` 与宪章边界**：不修改 `context-sanitizer.mjs`、`transcript-parser.mjs`、`sdd-manifest-schema.mjs`、`repo-inspector.mjs`、`handoff-indexer.mjs`；不改变 Mode B 冻结态显式兜底策略与 `{ noDefaults: true }` CDP 附着隔离规则。
    
-   **不提供“不再提示”静默开关**：未授予 macOS 辅助功能权限时，HUD 警示角标、抽屉横幅与每次降级填入的警告 Toast **不设关闭或忽略按钮**，仅在权限探测变为已授权后自动解除（非 macOS 平台按 `supported: false` 处理，不误报 macOS 授权按钮）。
    
-   **不阻断应急填入动作**：保留兼容填充降级执行能力（不弹窗锁死按钮），通过按钮变色与强提醒明确告知高风控风险。
    
-   **严守单测函数位置、CSP 与行数不变量**：不在 `hud.js` 的 `handleSend` 与 `handleHarvest` 之间插入新函数；不在 `gemini-sender.mjs` 的 `countAttachments` 与 `waitForAttachmentsSettled` 之间插入新函数；`hud.js` 禁用 `innerHTML` 等违反 Trusted Types 的 API；保持 `AGENTS.md <= 30` 行与 7 处版本号一致。
    

## 2\. User Flow & Functional Behavior

### 2.1 全局控制台（`app.html`）与跳板（`launcher.html`）：双步向导与全绿折叠

1.  **顶栏三状态药丸（`1. 守护进程运行状态`）**：
    
    -   在现有 `运行中 (Mode A)` 与 `端口 (19222) 就绪` 旁新增第 3 枚状态药丸（macOS 下展示）：已授权显示 `🟢 辅助权限已就绪`；未授权显示高亮 `🔴 辅助权限未授权（高拒答风险）`（点击直接滚至或展开授权引导）。
        
2.  **未全绿时展开「`⚡ 启用前准备（已完成 X/2）`」步进向导**：
    
    -   **第 1 步（内置浏览器 `19222` 启动参数）三态细分**：
        
        -   *未注入且 `19222` 未通*：展开启动器配置，高亮主按钮 `一键注入 19222 端口`。
            
        -   *启动器已注入但 `19222` 仍未通（`pending_restart`）*：展示琥珀色醒目指引——**「启动器已写入 `19222` 端口参数，请按 `⌘Q` 完全退出当前 Antigravity，再从桌面双击刚注入的启动器重新打开」**（提示仅关窗口或点旧 Dock 图标可能不生效），配 `↻ 重新检测端口` 按钮及面板打开期间自动轮询探测。
            
        -   *`19222` 端口已连通*：单行打勾收起（`✅ 第 1 步已完成：19222 端口已连通`）。
            
    -   **第 2 步（macOS 辅助功能权限）一键唤起与 TCC 排障**：
        
        -   说明用途与隐私边界（用于点击填入时触发系统级真实 `⌘V` 规避网页端风控拒答，仅在点击瞬间执行，无后台键鼠监听）。
            
        -   主按钮 **`🔑 唤起授权并打开系统设置`**：由守护进程调用 `AXIsProcessTrustedWithOptions`（带 `kAXTrustedCheckOptionPrompt: true` 使宿主进程自动出现在系统辅助功能列表）并同步打开系统设置「隐私与安全性 -> 辅助功能」面板；旁配 `↻ 我已开启，重新检测` 按钮，并在面板窗口重新获焦（`focus` / `visibilitychange`）时自动复检。
            
        -   附常驻排障小字：*“若系统列表中对应开关已开启仍提示未授权（常见于客户端更新或重新注入后），请将该开关**先关闭再重新打开**（或点 `-` 移除后重新唤起）以刷新系统签名。”*
            
3.  **全绿巡航态自动折叠 `2. Mode A 桌面启动器配置`**：
    
    -   当 `19222 端口就绪 && 辅助权限已就绪` 时，顶部的双步准备卡隐藏，且 `2. Mode A 桌面启动器配置` 默认折叠为与下方高级项同构的单行摘要（如 `▸ 2. Mode A 桌面启动器配置（🟢 已注入 Antigravity (No-TUN).app · 19222 就绪 · 点击展开修改或还原）`）；一旦 `19222` 未连通则自动展开。
        
4.  **右侧会话跳板（`launcher.html`）同步透出**：
    
    -   `waiting_mode_a` 态区分“未注入启动器”与“已注入待 `⌘Q` 重启”；当 `19222` 已连上但辅助权限未开启时，在跳板顶部常驻琥珀色警示条并提供 `🔑 开启辅助权限` 快捷按钮，覆盖不常打开左侧全局控制台的用户。
        

### 2.2 页内 HUD（`#ag-gemini-bridge-root` & `#ag-gen-subpill`）：四触点高频强提醒与故障归因

当 `accessibility.supported === true && accessibility.trusted === false` 时，激活以下完整警示闭环（切回页面 `visibilitychange` / `window.focus` 自动复检，授权生效即刻全部恢复正常态）：

1.  **触点 1 — 收起态主胶囊常驻角标（未展开即感知）**：
    
    -   在顶部收起胶囊右侧常驻高对比度琥珀/红底角标 **`⚠️ 缺辅助权限`**，不展开抽屉也能一眼看到异常状态。
        
2.  **触点 2 — 展开态抽屉顶部不可关闭横幅 + 主按钮降级态（每次操作前警示）**：
    
    -   抽屉内输入区上方固定展示琥珀色警示横幅：`⚠️ 未授 macOS 辅助权限：当前退回兼容填充，极易触发 Gemini 拒答或漏传附件`，内嵌 **`[🔑 一键去授权]`**（直调守护进程唤起系统辅助功能设置）与 **`[↻ 重检]`** 按钮。
        
    -   抽屉主操作按钮由常规 `✨ 填入` 变更为琥珀色警示样式 **`⚠️ 兼容填入`**（悬停 Title 提示高失败率风险）。
        
3.  **触点 3 — 每次降级填入必弹长驻警告 Toast（高频操作反馈）**：
    
    -   凡因缺少辅助权限降级走兼容通道（`degradedReason === 'accessibility_untrusted'`）完成填充，**每一次**均弹出醒目警告 Toast（展示时长延长至 `7000ms`）：`⚠️ 本次走兼容模式填入（未开辅助权限）；若发送后被拒答或丢附件，请点抽屉「一键去授权」开启。`
        
4.  **触点 4 — 失败/拒答现场直接定性归因（`#ag-gen-subpill` 联动定位）**：
    
    -   当监控副胶囊 `#ag-gen-subpill` 检测到拒答/异常中断（如 `我只是一个语言模型...`、`textLength <= 120` 异常停止恢复态）或 `>= 20s` 无首字卡蓝点预警，且当前 `accessibility.trusted === false` 时，直接在副胶囊与提示文案中标明根因：**`⚠️ 疑似缺辅助权限触发风控 · 先点此授权再重发`**（提供一键唤起授权动作），让用户在翻车瞬间直接定位到权限问题，避免在兼容模式下盲目反复重发。
        

## 3\. 【开发落地清单】（按依赖序仅列实际触及模块）

> L1 `pure-core` 层完全未触及，直接跳过。

### Step 1：`state-and-daemon`（L2 系统权限探针 & L3 守护进程状态/降级归因）

-   **涉及文件**：
    
    1.  `tools/gemini-bridge/src/clipboard-helper.mjs`
        
    2.  `tools/gemini-bridge/src/gemini-sender.mjs`
        
    3.  `tools/gemini-bridge/src/index.mjs`
        
-   **职责与状态边界**：
    
    -   `clipboard-helper.mjs` 封装无状态 macOS TCC 辅助功能权限只读探测与交互式系统授权唤起，不启动后台常驻轮询定时器。
        
    -   `index.mjs` / `gemini-sender.mjs` 统一透出权限状态与兼容降级原因码。
        
-   **改动要点**：
    
    -   **`clipboard-helper.mjs`**：
        
        -   新增并导出 `checkAccessibilityPermission()`：在 `process.platform === 'darwin'` 下通过 JXA `ObjC.import('ApplicationServices'); $.AXIsProcessTrusted();` 返回 `{ supported: true, trusted: Boolean }`（可做 `1500ms` 内存微缓存防并发抖动，支持 `forceRefresh: true` 绕过缓存）；非 macOS 返回 `{ supported: false, trusted: false }`。
            
        -   新增并导出 `requestAccessibilityPermission()`：通过 JXA 调用 `$.AXIsProcessTrustedWithOptions`（传入 `kAXTrustedCheckOptionPrompt: true` 触发系统列表自动登记），并执行 `open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"` 确保系统设置面板置顶打开，返回最新探测快照（JXA 严守无参属性语法规范）。
            
    -   **`gemini-sender.mjs`**：
        
        -   在默认 `osPaste` 填充分支（含附件逐文件 `⌘V` 与文本 `triggerOsPaste`）因辅助功能未授权而跳过或回退兼容通道时，在返回结果及 `~/.gemini/hi-gemini/last_send_debug.json` 中显式写入 `accessibilityTrusted: false` 与 `degradedReason: 'accessibility_untrusted'`。
            
        -   **结构红线**：严禁在 `countAttachments` 与 `waitForAttachmentsSettled` 之间插入新函数。
            
    -   **`index.mjs`**：
        
        -   在守护进程 `/status` 响应及 HUD 状态同步数据中附带 `accessibility: { supported, trusted }`。
            
        -   新增 `POST /accessibility/request`（及对应 HUD 页面桥接 RPC 动作），供 MCP App 与页内 HUD 一键唤起系统设置并即时回传刷新后的 `accessibility` 状态。
            

### Step 2：`hud-and-mcp-app`（全局控制台、会话跳板与页内 HUD 四触点警示）

-   **涉及文件**：
    
    1.  `tools/gemini-bridge/src/mcp-app-server.mjs`、`tools/gemini-bridge/mcp-app/client.mjs`（及 `app.html` 模板/样式）、`tools/gemini-bridge/mcp-app/launcher-client.mjs`（及 `launcher.html`）
        
    2.  `tools/gemini-bridge/hud/hud.html`、`tools/gemini-bridge/hud/hud.css`、`tools/gemini-bridge/hud/hud.js`
        
-   **改动要点**：
    
    -   **MCP App 双入口（`app.html` & `launcher.html`）**：
        
        -   `app.html` 卡片 1 增加第 3 枚辅助权限状态药丸；未全绿时顶部渲染双步向导卡（含启动器 `已注入待 ⌘Q 重启` 琥珀色态识别、辅助权限一键唤起按钮与 TCC“先关再开刷新签名”排障提示）。
            
        -   `app.html` 卡片 2（`2. Mode A 桌面启动器配置`）改为可折叠容器：当 `port19222Ready && (!accessibility.supported || accessibility.trusted)` 时默认折叠为单行状态摘要（保留点击展开修改/还原能力）；若用户手动展开过，当前面板生命周期内保持用户展开选择不因定时刷新跳回折叠；当 `19222` 未就绪时强制默认展开。
            
        -   `launcher.html` 同步展示 `已注入待 ⌘Q 重启` 区分提示，并在 Mode A 已连通但 `!accessibility.trusted` 时渲染顶部警示条与 `🔑 开启辅助权限` 按钮。
            
        -   两个面板均监听 `window.addEventListener('focus', ...)` 与 `visibilitychange`，从系统设置切回时自动刷新状态灯。
            
    -   **页内 Shadow DOM HUD（`hud.html` / `hud.css` / `hud.js`）**：
        
        -   全部 DOM 构建严格使用 `document.createElement` 与 `textContent`（零 `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `DOMParser`）。
            
        -   实现 2.2 节定义的四触点高频强提醒：① 收起胶囊 `⚠️ 缺辅助权限` 角标；② 抽屉内常驻不可关闭横幅（含 `[🔑 一键去授权]`、`[↻ 重检]`）+ 主按钮 `⚠️ 兼容填入` 琥珀色警示态；③ 每次 `degradedReason === 'accessibility_untrusted'` 填入后必弹 `7s` 强提醒 Toast（提醒开启权限后消息上方仍需视情况补测）；④ `#ag-gen-subpill` 在 `!accessibility.trusted` 下进入拒答/异常停止或 `20s` 预警态时，拼接显式权限归因提示与快捷授权按钮（不破坏原有 5 段状态机定时器与 Toast `top: 134px` 避让逻辑）。
            
        -   监听页面 `visibilitychange` 与 `window.focus` 自动触发轻量状态复检，授权后无需刷新 Gemini 网页即可自动消退所有警告并恢复 `✨ 填入`。
            
        -   **结构红线**：所有新增辅助函数均置于 `handleSend` 之前或 `handleHarvest` 之后，严禁插在两者之间。
            

### Step 3：`plugin-sync-and-tests`（规格归档、构建同步与门禁核验）

-   **涉及文件**：
    
    1.  `specs/007-onboarding-and-accessibility-guard/spec.md`、`specs/README.md`
        
    2.  `tools/gemini-bridge/test/*.test.mjs`
        
-   **改动要点**：
    
    -   将收割规格原样归档至 `specs/007-onboarding-and-accessibility-guard/spec.md`，并在 `specs/README.md` 路线图登记 `007`。
        
    -   增补单测覆盖：`checkAccessibilityPermission` / `requestAccessibilityPermission` 平台分支与降级标记 `degradedReason: 'accessibility_untrusted'`、`app.html` 全绿自动折叠与 `已注入待重启` 状态派生、HUD 四触点警示 DOM 状态切换及 `domain-purity.test.mjs` / `clipboard-and-hud.test.mjs` / `sender-and-harvester.test.mjs` 守卫不变量。
        

## 4\. Mandatory Verification & Sync Gates

-   \[ \] **语法与全量单测**：执行 `node --check <modified-files>` 与 `npm --prefix tools/gemini-bridge test`（确认 `domain-purity.test.mjs` 等全量通过）。
    
-   \[ \] **MCP App 重新打包（必跑）**：执行 `npm --prefix tools/gemini-bridge run build:mcp-app`，确保 `app.html` 与 `launcher.html` 构建产物更新。
    
-   \[ \] **全局插件同步与在线守护进程生效**：执行 `npm --prefix tools/gemini-bridge run install:plugin`、`npm --prefix tools/gemini-bridge run check`、重启在线 Mode A 守护进程并运行 `./scripts/doctor.sh`。
    
-   \[ \] **实机双态冒烟验证**：
    
    1.  全绿态下打开左侧 `Plugins -> Hi Gemini`，确认顶部显示三枚绿灯药丸且 `2. Mode A 桌面启动器配置` 默认折叠为单行摘要；
        
    2.  未授权模拟态（或临时关闭辅助权限开关）下，确认 HUD 收起胶囊角标、抽屉常驻横幅、`⚠️ 兼容填入` 按钮、填入后 `7s` 警告 Toast 及点 `[🔑 一键去授权]` 拉起 macOS 辅助功能设置面板并切回自动变绿全链路畅通。
        

确认无误后，直接点击 HUD 的「回传反重力」即可让左屏按清单施工并自动重打包 MCP App 与守护进程。
