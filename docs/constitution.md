# HiGemini 工程宪法（Constitution）

> 本文档是 `HiGemini`（Antigravity ⇄ Gemini Web 协同桥接插件）的最高工程约束。所有需求规格（`spec.md`）、技术方案（`plan.md`）、代码实现与审查均须遵守以下条款；若某条规则需随宿主升级而调整，必须先按 L4 流程修订本宪法、同步 `.agents/sdd-manifest.json` 并更新守卫测试，再修改业务代码。

---

## 第一条：双额度池隔离与宿主零侵入铁律（Quota Isolation & Host Non-Intrusion）

1. **严禁消耗 Antigravity `/browser` 子代理额度**
   - 所有网页端交互（HUD 注入、附件上传、提示词填送、多模态产物收割与左屏指令预填）必须全部通过本地 `playwright-core` 直连 CDP 完成，严禁调用宿主内置的 `/browser` 自动化代理。
2. **CDP 附着零默认污染（`noDefaults: true`）**
   - 调用 `chromium.connectOverCDP` 连接 Mode A（`127.0.0.1:19222`）或 Mode B（`127.0.0.1:19223`）时，必须显式传入 `{ noDefaults: true }`，禁止 Playwright 下发默认 `Emulation.setEmulatedMedia` 覆盖 macOS 或 Antigravity 主窗口的深浅色主题与视口配置。
3. **禁止 `BrowserContext` 级全局注入**
   - 严禁在 `BrowserContext` 层调用 `context.addInitScript()`、`context.exposeBinding()` 或全局路由拦截，以防污染 Antigravity Electron 主界面（Workbench UI）。
   - 仅允许对 URL 校验匹配 `https://gemini.google.com` 的目标 Page 按需挂载单页 RPC 与 Shadow DOM HUD；且须适配 Electron CDP 不支持 `Target.createTarget` / `context.newPage()` 的限制，采用被动发现与断线自动重连机制。
4. **Mode B 冻结为显式应急兜底**
   - 当 `19222` 端口不可达时，默认进入 `waiting_mode_a` 状态引导启用桌面启动器，禁止静默自动拉起外部 Chrome 窗口或强行触发系统辅助功能窗口平铺弹窗；仅在用户显式点击应急入口时拉起不带 `--enable-automation` 的独立窗口。

---

## 第二条：分层纯净度与页内 Trusted Types 安全铁律（Pure Core & Trusted Types Safety）

1. **L1 纯净核心域零外部副作用**
   - `tools/gemini-bridge/src/` 下的 `context-sanitizer.mjs`、`transcript-parser.mjs`、`sdd-manifest-schema.mjs`、`repo-inspector.mjs` 与 `handoff-indexer.mjs` 属于 L1 纯净核心域，仅可依赖 Node.js 标准库，严禁导入 `playwright-core`、DOM 全局对象或 `session-store.mjs` 等运行态模块，由 `test/domain-purity.test.mjs` 静态守卫强制拦截。
2. **Gemini 页内 HUD 严守 Trusted Types CSP**
   - `tools/gemini-bridge/hud/hud.js` 运行于 Gemini Web 严格 CSP 环境中，严禁使用 `innerHTML`、`outerHTML`、`insertAdjacentHTML` 或 `DOMParser`（统一使用 `document.createElement` / `textContent` 构建节点），同样由 `test/domain-purity.test.mjs` 静态扫描强制拦截。
3. **功能性防遮挡 HUD 边界（免除重型视觉设计系统）**
   - HUD 宿主容器保持 `pointer-events: none` 与顶部错位布局（胶囊 `top: 58px`，不篡改 Gemini 原生 DOM 结构，避开顶部模型切换器与原生菜单）。
   - 抽屉内二级弹出层（如 `.ag-ws-popover`、`#ag-path-tooltip`、图片悬停预览）必须采用向下或视口边界自适应展开策略并配置限高滚动，防止被内置浏览器顶栏或窄半屏右边界裁切。

---

## 第三条：隐私沙箱、无状态剪贴板与全局运行态隔离（Privacy & Global State Isolation）

1. **零后台剪贴板轮询与零磁盘 Hash 记账**
   - 严禁在守护进程启动后台常驻剪贴板定时器或向磁盘写入 `clipboard_hash.txt`。仅在 HUD 处于 `展开态 && UI走查模式 && 页面可见` 窗口期内按需调用无状态 `readClipboardSnapshot()`（进入时跳过未知时间旧图基准，离开立即 `clearInterval`）。
2. **全局单例运行态收敛与原子持久化**
   - 所有运行态文件（`sessions.json`、PID、守护日志、临时导出附件、Mode B `chrome-profile`）统一隔离在 `~/.gemini/hi-gemini/` 下，绝不污染用户业务工作区（仅在用户主动点击「回传反重力」收割定稿时写入 `<workspace>/.antigravity/specs/`）。
   - `sessions.json`（含 2000 条静默 LRU 上限）跨 Lifecycle Hook 与守护进程读写，更新时须采用同目录临时文件加原子重命名（`.tmp` + `rename`）防止并发写损坏或状态回退。
3. **严格 1:1 会话绑定隔离与 Fail-Closed 路径沙箱**
   - 严格维护「Antigravity `conversationId` ↔ Gemini Chat URL」1:1 映射，多项目并行切换互不串台；换绑会话时同步重置 `lastSentPreset` 与 `sentBundleKeys`。
   - `@项目` 打包与 `sdd-manifest-schema` 加载器必须拒绝 `..` 路径穿越、工作区外绝对路径以及 `.env*`、私钥、凭证等敏感文件。
   - **单会话 Artifact 窄白名单例外**：日志引用提取与直传附件通道仅额外放行**当前活跃会话自身**的 `~/.gemini/antigravity/brain/<currentConversationId>/`（规范化标识为 `brain://<rel>`，严禁放开整个 `brain/` 或跨会话访问，裸相对路径仅解析至工作区；`realpathSync` 防符号链接逃逸），并强制实施三层过滤：① **目录/文件黑名单**（拦截 `.system_generated/`、`browser_sandbox/`、任意 `.*` 隐藏段、`..` 穿越与 `.env*`/凭证名）；② **伴生快照剔除**（剔除 `*.metadata.json`、`*.resolved`、`*.resolved.*`、`*.tmp`、`*.lock`）；③ **扩展名白名单**（仅放行 `.md`、`.txt`、`.json`（非 metadata）、`.csv`、`.png`、`.jpg`、`.jpeg`、`.webp`、`.svg`、`.pdf`，单文件 `<= 20MB`）。

---

## 第四条：网关友好组装与无损多模态收割（Gateway-Safe Prompting & Lossless Harvest）

1. **研发记录统一脱敏转附件**
   - 凡勾选 `>= 1` 条近期反重力日志，一律经 `context-sanitizer.mjs` 脱敏（剥离零宽字符、折叠回传祈使句、中性化本地端口/PID/DOM 探查词、防反引号嵌套）后导出为 `recent-dev-notes-<ts>.md` 附件上传，保持主提问框纯净（仅在 10 个附件槽占满时降级内联）。
2. **温和第一人称跨预设衔接与冷启动减负**
   - 模式补充说明采用自然第一人称协作措辞（避免系统级强祈使句触发网页端外层分类器误拦）；基于 `lastSentPreset` 与 `sentBundleKeys` 实现「首轮注入 → 同预设连续追问不复读 → 中途切预设自动补转场说明与增量宪章包」。
   - 当工作区已配置 `partnerSkill` 且本轮激活 `@<partnerSkill>` 或当前会话 `sentBundleKeys` 已记录 `'partnerSkill:' + name` 时，预设切换免除默认预挂全量 `workspace-context-*.md` 宪章包（保留 `@项目` 手动勾选与校准挂载）。
3. **原图/SVG/Canvas 无损收割**
   - 收割定稿须等待流式生成稳态后锁定最后一条回复，绕过半屏视口缩放直接提取原始全尺寸 PNG/SVG、右侧 Canvas 产物与 GFM Markdown 落盘至 `.antigravity/specs/`。
4. **防风控 OS 级真实填送与自由提问默认态（BotGuard-Safe OS Fill & Free-Chat Default）**
   - 默认处于 `intentModeId = 'none'`（自由提问态，4 个预设按需点选并在发送后自动复位），默认 `sender.autoSubmit: false` + `sender.osPaste: true`（自动填充，手动 `Enter` 发送）。
   - Fill-only 模式严禁在 `.ql-editor` 上使用 `document.execCommand('insertText')` 或 CDP 合成鼠标/键盘事件；macOS 主路径采用真实 `MouseEvent` 校准 Quartz 坐标 + 三重护栏 `CGEvent` 点击（辅助功能 / 前台应用 / 窗口边界）+ 逐文件/文字系统级 `⌘V`（JXA 须用属性 `pb.clearContents;` 与全局 `delay()`），并保留零点击 `input_files` 安全降级。

---

## 第五条：L1–L4 分级变更治理与同构验证门禁（Tiered Governance & Verification Gates）

1. **风险成比例治理**
   - 所有代码变更按影响面划分为 L1（纯修复 / 微小调整）、L2（修复 + 局部小增强）、L3（标准特性）、L4（架构 / 宿主边界 / 宪章变更），执行细则见 [specs/README.md](../specs/README.md)（本项目不设独立视觉设计系统与前端原型路由门禁）。
2. **交付前强制门禁与三端同步**
   - 交付前须通过 `npm --prefix tools/gemini-bridge test`（含 `domain-purity.test.mjs`）；触及 MCP App 时须通过 `build:mcp-app`；触及 `plugin/hi-gemini/`、Skills、Hooks 或守护进程逻辑时须执行 `install:plugin` 与 `check`（或 `./scripts/doctor.sh`）验证全局插件与在线守护进程同步就绪。
