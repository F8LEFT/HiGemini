<!-- HIGEMINI_HANDOFF_INDEX_START -->
## 🧭 HiGemini Handoff Index
- **Source-Spec**: `.antigravity/specs/spec-20261223-192154.md`
- **Artifacts**:
  - Canvas: `none`
  - Images: `none`
- **SDD-Snapshot**: `initialized=true` | `archetype=plugin-or-cli` | `layerOrder=pure-core -> state-and-daemon -> hud-and-mcp-app -> plugin-sync-and-tests`
- **Verify-Gates**: `npm --prefix tools/gemini-bridge test` ; `npm --prefix tools/gemini-bridge run build:mcp-app` ; `npm --prefix tools/gemini-bridge run check`
- **Target-Files (Pre-Indexed)**:
  - `[MODIFY]` `docs/constitution.md` (66 lines, tags: `L4宪章`) — anchors: `rename@L39`, `lastSentPreset@L41`, `sentBundleKeys@L41`, `textContent@L26`, `innerHTML@L26`, `outerHTML@L26`
  - `[MODIFY]` `docs/architecture.md` (88 lines, tags: `L4宪章`) — anchors: `#ag-gen-subpill@L23`, `rename@L41`, `lastSentPreset@L41`, `sentBundleKeys@L41`, `osPaste@L77`
  - `[MODIFY]` `.agents/sdd-manifest.json` (102 lines, tags: `L4宪章`) — anchors: `innerHTML@L55`, `DOMParser@L56`
  - `[MODIFY]` `tools/gemini-bridge/test/domain-purity.test.mjs` (230 lines) — anchors: `innerHTML@L65`, `outerHTML@L65`, `insertAdjacentHTML@L73`, `DOMParser@L65`
  - `[MODIFY]` `tools/gemini-bridge/src/sdd-manifest-schema.mjs` (459 lines, tags: `核心域`) — anchors: `workspaceRoot@L107`
  - `[MODIFY]` `tools/gemini-bridge/src/session-store.mjs` (587 lines, tags: `迁移`) — anchors: `workspaceRoot@L345`, `lastSentPreset@L144`, `sentBundleKeys@L145`
  - `[MODIFY]` `tools/gemini-bridge/src/index.mjs` (1276 lines) — anchors: `workspaceRoot@L362`, `lastSentPreset@L307`, `sentBundleKeys@L287`, `osPaste@L567`
  - `[MODIFY]` `tools/gemini-bridge/src/gemini-sender.mjs` (2717 lines) — anchors: `workspaceRoot@L53`, `lastSentPreset@L88`, `sentBundleKeys@L2168`, `countAttachments@L1079`, `waitForAttachmentsSettled@L1165`, `textContent@L1857`
  - `[NEW]` `workspacePrefs[workspaceRoot].partnerSkill` (do NOT search workspace)
  - `[MODIFY]` `README.md` (230 lines) — anchors: `lastSentPreset@L66`, `BrowserContext@L48`
  - `[MODIFY]` `tools/gemini-bridge/hud/hud.html` (188 lines) — anchors: `#ag-gen-subpill@L44`
  - `[MODIFY]` `tools/gemini-bridge/hud/hud.css` (2216 lines) — anchors: `.ag-ws-popover@L1555`
  - `[MODIFY]` `tools/gemini-bridge/hud/hud.js` (3037 lines) — anchors: `lastSentPreset@L252`, `sentBundleKeys@L262`, `handleSend@L1993`, `textContent@L28`, `handleHarvest@L2149`
  - `[NEW]` `tools/gemini-bridge/.../sdd-blueprint.md` (do NOT search workspace)
  - `[MODIFY]` `plugin/hi-gemini/skills/apply-gemini/SKILL.md` (57 lines, tags: `契约`)
  - `[NEW]` `specs/006-partner-skill-cold-start/spec.md` (do NOT search workspace)
  - `[MODIFY]` `specs/README.md` (28 lines)
  - `[MODIFY]` `scripts/doctor.sh` (85 lines)
<!-- HIGEMINI_HANDOFF_INDEX_END -->

既然实测确认**纯文本粘贴 `@<skill-name>` 即可直接唤醒云端 Skill**，整条链路就无需任何 CDP 模拟 `@` 弹窗选词点击，可直接复用现有的 `osPaste`（`pbcopy` + `⌘V`）防风控填充主路径。

三个核心问题现已全部拍板收口。下面整理出可直接用于「回传反重力」+ `/apply-gemini` 落地的 **`006` 特性规格与【开发落地清单】**。由于本次在 `.agents/sdd-manifest.json` 中新增了可选字段 `partnerSkill`，按项目分级规范属于 **`L3` 标准特性（含 `L4` Manifest 结构扩展）**，落地时须遵循「宪章/架构文档与守卫单测先行，再改业务代码」的顺序。

# Feature Spec: Gemini Partner Skill Cold-Start & Lifecycle

-   **Spec ID**: `006-partner-skill-cold-start`
    
-   **Change Tier**: `L3`（含 `L4` `.agents/sdd-manifest.json` 可选字段扩展，按 L4 文档与守卫先行执行）
    
-   **Status**: Approved
    

## 1\. Goal & Non-Goals

### Goal

通过「云端原生 Partner Skill 承载慢变量（项目定位、分层架构、长期避坑经验）+ 本地 HUD 按需附件承载快变量（`recent-dev-notes` 与 `@项目` 变更）」，解决新开 Gemini 会话在默认自由提问态下缺乏项目背景、或频繁重传完整宪章包占用槽位与粘贴耗时的问题，并在 HUD 内闭环 Skill 的「初始化、新会话首轮 `@` 唤醒、日常沉淀校准与交接胶囊生成」生命周期。

### Non-Goals（防回退边界与明确跳过项）

-   **不触碰底层剪贴板与 OS 键鼠原语**：纯文本 `@<skill-name>` 已可唤醒 Skill，不修改 `clipboard-helper.mjs`、`mode-resolver.mjs`、`window-tiler.mjs`、`antigravity-injector.mjs`、`transcript-parser.mjs` 与 `handoff-indexer.mjs`。
    
-   **不触碰看门狗与 MCP App 双面板**：不修改 `#ag-gen-subpill` 状态机，本次不在 `app.html` / `launcher.html` 增加配置表单（入口收敛于页内 HUD，免除额外构建面）。
    
-   **不引入后台自动 LLM 总结或自动回车发送**：不在 Lifecycle Hook（`SessionStart` / `PreInvocation` / `Stop`）中触发任何额度消耗；所有 Skill 初始化与更新动作均停留在 HUD 预填 / `autoSubmit: false` 手动 `Enter` 确认态。
    
-   **不自动污染业务工作区**：非 SDD 项目或用户在 HUD 手动绑定的 Skill 映射仅写入 `~/.gemini/hi-gemini/sessions.json`，不自动往用户业务仓库写入未跟踪配置。
    
-   **严守单测函数位置与行数不变量**：不在 `hud.js` 的 `handleSend` 与 `handleHarvest` 之间插入新函数；不在 `gemini-sender.mjs` 的 `countAttachments` 与 `waitForAttachmentsSettled` 之间插入新函数；保持 `AGENTS.md <= 30` 行与 7 处版本号一致。
    

## 2\. User Flow & Functional Behavior

### 2.1 工作区 Skill 绑定解析优先级

1.  **解析顺序**：`effectivePartnerSkill = workspacePrefs[workspaceRoot]?.partnerSkill ?? sddManifest?.partnerSkill ?? null`（若用户在本地显式设为空字符串解绑或覆盖，以全局 `workspacePrefs` 为准；未配置本地覆盖时，SDD 项目自动读取 `.agents/sdd-manifest.json` 的 `partnerSkill`）。
    
2.  **命名校验规范**：统一归一化剥离前导 `@` 或 `user:`，仅接受小写字母、数字与连字符（`/^[a-z0-9]+(?:-[a-z0-9]+)*$/`，长度 `<= 64`），非法值按 Fail-Closed 忽略或报错提示。
    

### 2.2 新会话首轮冷启动唤醒与宪章包减负状态机

-   **新会话首轮默认点亮**：当 `effectivePartnerSkill` 存在，且当前绑定 Gemini 会话满足 `!sentBundleKeys.includes('partnerSkill:' + skillName)` 且 `!coldStartDismissed` 时，HUD 顶栏/工具条的 **`🧠 @<skill-name>`** 芯片默认处于 **点亮态（`ON`）**。
    
-   **首轮手动点灭（防打扰）**：若用户在新会话首轮只想问无关问题、手动点灭该芯片，则当前会话记录 `coldStartDismissed: true`，后续轮次不再自动点亮，但芯片保持可见，随时支持手动点亮做单次唤醒。
    
-   **填充落地与防重复位**：当芯片处于 `ON` 态触发填充/发送时，发送端在组装提示词最前端前置 `@<skill-name>\n\n`（若用户正文已包含独立的 `@<skill-name>` 词元则跳过防重）；填充成功后将 `'partnerSkill:' + skillName` 记入当前会话 `sentBundleKeys`，次轮芯片自动复位为 **熄灭态（`OFF`）**（与 `004` 预设按需单次复位逻辑一致）。
    
-   **换绑与新建会话重置**：切换绑定 URL、解绑或点击「新建会话」时，随 `lastSentPreset` 和 `sentBundleKeys` 一并清空 `coldStartDismissed`。
    
-   **预设宪章包自动减负**：当 `effectivePartnerSkill` 已配置，且（本轮开启了 `@<skill-name>` 芯片 **或** 当前会话 `sentBundleKeys` 已含 `'partnerSkill:' + skillName`）时，点击 `规划` / `架构` / `UI走查` / `会诊` 预设不再自动预挂 `workspace-context-*.md` 权威宪章包；用户仍可在 `@项目` 弹层手动勾选宪章包（用于 L4 逐行审计或校准 Skill）。
    

### 2.3 Skill 生命周期四类 HUD 预填交互（复用单一 `handleSend` 链路）

所有生命周期动作均采用「HUD 输入框预填温和第一人称提示词 + 自动配好对应芯片/附件开关 → 用户在 HUD 审阅/补充后点填充按钮走现有 `osPaste` 主路径」，不另起平行发送通道：

1.  **未绑定态（`🧠 绑定 Skill` 弹层）**：
    
    -   支持直接输入已有 Skill 名称保存绑定（默认推荐 `<repo-slug>-partner`）。
        
    -   **「初始化项目 Skill」**：保存目标 Skill 名，自动勾选核心背景包（SDD 项目勾选核心宪章包；非 SDD 项目点亮单次 `📦 仓库概览` 开关，发送时由守护进程调用 `repo-inspector.mjs` + `README.md` 摘要在 `~/.gemini/hi-gemini/` 生成单个脱敏临时 `.md` 附件），并在 HUD 输入框预填「按快慢分离原则创建 `<skill-name>`」的温和第一人称引导词。
        
2.  **已绑定态维护菜单（`🧠 @<name> ▾` 向下自适应弹层）**：
    
    -   **「沉淀重点到 Skill」**（高频）：点亮 `@<name>` 芯片、不挂重文档，在 HUD 输入框预填原地合并更新引导词（强调仅合并已验证结论、删旧补新、不写入未验证设想），光标聚焦输入框末尾供用户随手补一句本轮重点（或直接发送汇总本轮定论）。
        
    -   **「架构校准 Skill」**（低频，L4/重大 L3 后）：点亮 `@<name>` 芯片并自动挂载最新核心规范包（或非 SDD `📦 仓库概览`），预填对比清理过时架构条目的校准引导词。
        
    -   **「生成交接胶囊」**（跨窗续聊）：点亮 `@<name>` 芯片，预填生成 `<= 25` 行跨窗口交接胶囊（含基线、已确认结论、待推进项与 Non-Goals、新窗口首句 `@<name>` 唤醒提示）的请求词。
        
    -   **「修改 / 解绑名称」**：更新或清除 `workspacePrefs[workspaceRoot].partnerSkill`。
        
3.  **与 SDD 初始化「两拍顺延」衔接**：
    
    -   第一拍：SDD 宪章初始化生成 `.agents/sdd-manifest.json` 时默认带上 `"partnerSkill": "<repo-slug>-partner"`，经「回传反重力」+ `/apply-gemini` 落盘本地宪章。
        
    -   第二拍：`/apply-gemini` 宪章落盘收尾时输出一行提示，引导用户回到右侧同一 Gemini 会话点击 HUD `🧠 @<repo-slug>-partner ▾ -> 初始化/校准项目 Skill`（或直接回复确认），趁当前会话握有完整上下文完成云端 Skill 创建。
        

## 3\. 【开发落地清单】（按依赖序聚焦实际触及模块）

> 未触及模块（`clipboard-helper.mjs`、`mode-resolver.mjs`、`window-tiler.mjs`、`antigravity-injector.mjs`、`transcript-parser.mjs`、`handoff-indexer.mjs`、`#ag-gen-subpill`、MCP App `app.html`/`launcher.html`）全部跳过，不做无关改动。

### Step 0：L4 文档、自身 Manifest 与架构守卫先行

-   **涉及文件**：`docs/constitution.md`、`docs/architecture.md`、`.agents/sdd-manifest.json`、`tools/gemini-bridge/test/domain-purity.test.mjs`（及 Manifest Schema 单测）
    
-   **职责与改动要点**：
    
    -   在 `docs/constitution.md` 第四条第 2 款补充一句：`partnerSkill` 已激活或当前会话已完成 `@<partnerSkill>` 冷启动时，预设切换免除默认预挂全量宪章包（保留手动勾选与校准挂载）。
        
    -   在 `docs/architecture.md` 第 3.3 节补充 `.agents/sdd-manifest.json` 可选字段 `partnerSkill`、新会话首轮 `@<partnerSkill>` 唤醒状态机及非 SDD 全局 `workspacePrefs` 存储边界。
        
    -   在本仓 `.agents/sdd-manifest.json` 中自举写入 `"partnerSkill": "hi-gemini-partner"`（保持 `AGENTS.md <= 30` 行不超限）。
        

### Step 1：`pure-core`（L1 纯净解析与校验域）

-   **涉及文件**：`tools/gemini-bridge/src/sdd-manifest-schema.mjs`
    
-   **职责与状态边界**：纯函数校验与归一化，仅依赖 Node.js 标准库，禁止引入任何运行态或 I/O 副作用。
    
-   **改动要点**：
    
    -   新增并导出纯函数 `normalizePartnerSkillName(raw)`：处理空值、剥离可选前导 `@` / `user:`、校验 `/^[a-z0-9]+(?:-[a-z0-9]+)*$/` 且长度 `<= 64`；不合法时返回 `null`（或在严格 Schema 校验下记录明确校验错误）。
        
    -   在 Manifest Schema 解析结果中透出合法的 `partnerSkill: string | null` 字段，供守护进程读取。
        

### Step 2：`state-and-daemon`（L2 会话存储 & L3 守护进程组装编排）

-   **涉及文件**：
    
    1.  `tools/gemini-bridge/src/session-store.mjs`
        
    2.  `tools/gemini-bridge/src/index.mjs`
        
    3.  `tools/gemini-bridge/src/gemini-sender.mjs`（及 `workspace-bundler.mjs` 预设默认包判定处）
        
-   **职责与状态边界**：
    
    -   `session-store.mjs` 负责 `~/.gemini/hi-gemini/sessions.json` 的原子持久化（`.tmp` + `rename`），隔离管理「按会话 URL 绑定的冷启动消费态」与「按 `workspaceRoot` 绑定的本地 `partnerSkill` 配置」。
        
    -   `index.mjs` / `gemini-sender.mjs` 负责向 HUD 下发冷启动派生状态、生成非 SDD 临时仓库概览附件（仅落盘于 `~/.gemini/hi-gemini/` 临时目录）以及执行 `@<partnerSkill>` 前缀防重拼装。
        
-   **改动要点**：
    
    -   **`session-store.mjs`**：
        
        -   顶层扩展轻量 `workspacePrefs` 映射（按归一化 `workspaceRoot` 存取 `{ partnerSkill }`，支持设置与置空清除）。
            
        -   会话条目新增 `coldStartDismissed: boolean`（默认 `false`），在换绑 URL、解绑或重置会话状态时与 `lastSentPreset`、`sentBundleKeys` 同步归零。
            
    -   **`index.mjs` & `workspace-bundler.mjs`**：
        
        -   状态同步接口向 HUD 返回 `partnerSkill`（合并后的有效值）、`partnerSkillSource`（`'local' | 'sdd' | null`）、`partnerSkillColdStarted`（`sentBundleKeys` 是否已含 `'partnerSkill:' + name`）与 `coldStartDismissed`。
            
        -   新增轻量 RPC/动作支持更新 `workspacePrefs[workspaceRoot].partnerSkill` 与标记 `coldStartDismissed`。
            
        -   当请求携带单次 `includeRepoBootstrap: true`（用于非 SDD 项目初始化或校准 Skill）时，复用 `repo-inspector.mjs` + `README.md` 头部摘要并经 `context-sanitizer.mjs` 脱敏，在 `~/.gemini/hi-gemini/` 导出单个 `repo-bootstrap-<ts>.md` 并入本次附件列表。
            
        -   预设包自动预挂收敛：当 `usePartnerSkill === true` 或 `partnerSkillColdStarted === true` 时，跳过按预设自动注入 `workspace-context-*.md`（仅保留用户显式勾选的 bundle keys）。
            
    -   **`gemini-sender.mjs`**：
        
        -   当 `usePartnerSkill` 为真且 `partnerSkill` 合法时，在最终文本最前端拼接 `@<partnerSkill>\n\n`（先用正则检测用户原文本首部或正文是否已含独立 `@<partnerSkill>` 词元，避免重复拼接）。
            
        -   填充/发送完成后回调记录 `sentBundleKeys` 追加 `'partnerSkill:' + partnerSkill`。
            
        -   **结构红线**：切勿在 `countAttachments` 与 `waitForAttachmentsSettled` 之间插入任何新函数。
            

### Step 3：`hud-and-mcp-app`（仅页内 Shadow DOM HUD）

-   **涉及文件**：`tools/gemini-bridge/hud/hud.html`、`tools/gemini-bridge/hud/hud.css`、`tools/gemini-bridge/hud/hud.js`
    
-   **职责与状态边界**：仅负责展示与切换冷启动芯片、向下弹出 Skill 维护菜单及将温和第一人称模板预填进 HUD 输入框，统一复用现有 `handleSend` 提交流程。
    
-   **改动要点**：
    
    -   **CSP 与布局约束**：全部动态节点使用 `document.createElement` 与 `textContent` 构建，禁用 `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `DOMParser`；Skill 下拉弹层复用 `.ag-ws-popover` 的向下及视口右边界自适应限高策略，防止窄半屏裁切。
        
    -   **芯片三态联动**：
        
        -   未配置：`🧠 绑定 Skill`（点击展开名称绑定输入框 + `初始化项目 Skill` 预填入口，默认建议名取仓库目录 slug + `-partner`）。
            
        -   已配置且新会话待冷启动：`🧠 @<name>` 默认高亮激活；用户手动点击切换为关闭时同步通知守护进程记录 `coldStartDismissed: true`。
            
        -   已冷启动或已手动关闭：`🧠 @<name>` 呈常规未激活态，支持随时单次点亮并在发送后自动复位；右侧附带 `▾` 触发器提供 `初始化/重建项目 Skill`、`沉淀重点到 Skill`、`架构校准 Skill`、`生成交接胶囊`、`修改/解绑` 五项操作。
            
    -   **网关友好第一人称模板**：内置的四段预填文案均采用自然第一人称协作措辞，不出现大写强祈使系统指令词，防止触发 Gemini Web 外层分类器误拦。
        
    -   **结构红线**：所有新增辅助函数放在 `handleSend` 之前或 `handleHarvest` 之后，切勿插在两者之间。
        

### Step 4：`plugin-sync-and-tests`（SDD 两拍引导、归档与门禁）

-   **涉及文件**：
    
    1.  `tools/gemini-bridge/.../sdd-blueprint.md`（内置 SDD 初始化蓝图模板）与 `plugin/hi-gemini/skills/apply-gemini/SKILL.md`
        
    2.  `specs/006-partner-skill-cold-start/spec.md` 与 `specs/README.md`
        
    3.  `tools/gemini-bridge/test/*.test.mjs`
        
-   **职责与改动要点**：
    
    -   **SDD 两拍顺延衔接**：在 `sdd-blueprint.md` 的 `.agents/sdd-manifest.json` 示例模板中加入可选 `"partnerSkill": "<repo-slug>-partner"`；在 `plugin/hi-gemini/skills/apply-gemini/SKILL.md`（保持纯英文精简 Token）的 Constitution Init 分支末尾补充 1 条收尾提示：本地宪章落盘后提醒用户可在右侧同一 Gemini 会话使用 HUD `🧠 Skill` 完成第二拍云端 Skill 初始化。
        
    -   **L3 归档与路线图**：将收割定稿归档至 `specs/006-partner-skill-cold-start/spec.md`，并在 `specs/README.md` 里程碑路线图新增 `006` 条目。
        
    -   **单测覆盖**：
        
        -   `sdd-manifest-schema`：`partnerSkill` 合法归一化、非法字符/超长拒绝与缺省兼容。
            
        -   `session-store`：`workspacePrefs` 原子读写、换绑/新建会话时 `coldStartDismissed` 与 `sentBundleKeys` 重置。
            
        -   `sender / bundler`：`@<partnerSkill>` 前缀拼接与手写防重、冷启动生效后预设 `workspace-context` 自动减负且不影响手动勾选。
            
        -   `clipboard-and-hud` / `domain-purity`：HUD 新增节点 CSP 静态守卫、函数切片边界不变量与 `AGENTS.md <= 30` 行守卫。
            

## 4\. Host Safety, CSP & Gateway Guardrails Check

-   \[x\] 零 `/browser` Agent 额度消耗，复用 `osPaste` 纯文本 `@<skill-name>` 填充，CDP 连接保持 `{ noDefaults: true }` 且无 `BrowserContext` 级全局注入。
    
-   \[x\] `hud/hud.js` 零 `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `DOMParser`，Skill 弹层向下及视口内自适应展开防裁切。
    
-   \[x\] `partnerSkill` 名称与非 SDD 仓库快照均经 Fail-Closed 校验与 `context-sanitizer.mjs` 脱敏，所有预填模板均为温和第一人称口吻。
    
-   \[x\] 非 SDD 绑定配置与临时 `repo-bootstrap-<ts>.md` 均收敛于 `~/.gemini/hi-gemini/`，业务工作区零未跟踪文件污染。
    

## 5\. Acceptance Criteria & Mandatory Verification Gates

-   \[ \] **绑定与新会话首轮自亮**：本仓（`.agents/sdd-manifest.json` 含 `"partnerSkill": "hi-gemini-partner"`）在绑定全新 Gemini 会话时，HUD 自动点亮 `🧠 @hi-gemini-partner`；首轮填充后提示词首部自动带 `@hi-gemini-partner`，次轮芯片自动熄灭且切到 `架构` 预设不再重复自动预挂全量宪章包。
    
-   \[ \] **防重与防打扰**：手写输入已含 `@hi-gemini-partner` 时不会双倍拼接；首轮手动点灭芯片后次轮不再自动强亮，换绑新会话后恢复首轮自动点亮。
    
-   \[ \] **非 SDD 零污染闭环**：在无 `.agents/sdd-manifest.json` 的普通目录可在 HUD 绑定 Skill 名并通过 `初始化项目 Skill` 带出 `repo-bootstrap-<ts>.md` 与快慢分离初始化引导词，目标业务仓库 `git status` 保持干净。
    
-   \[ \] **强制验证与同步门禁**：
    
    1.  `node --check` 校验所有修改的 `.mjs` / `hud.js` 文件语法。
        
    2.  `npm --prefix tools/gemini-bridge test` 全量单测（含 `domain-purity.test.mjs`、`clipboard-and-hud.test.mjs`、`sender-and-harvester.test.mjs`）通过。
        
    3.  `npm --prefix tools/gemini-bridge run install:plugin` 与 `npm --prefix tools/gemini-bridge run check` 同步全局插件与 Skills。
        
    4.  重启在线 Mode A 守护进程并执行 `./scripts/doctor.sh`，在真实 Gemini 标签页完成首轮 `@hi-gemini-partner` 填充与 `last_send_debug.json` 核验。
        

审阅上面这份规格与清单若无其他调整，现在就可以直接点击 HUD 的「回传反重力」交由左屏 `/apply-gemini` 按序施工了。
