两项决策已锁定：回传口令统一采用带单文件时间戳锚点的 **`/apply-gemini @.antigravity/specs/spec-<ts>.md`**（剥离原本冗长的中文直改指令与多图拼接尾巴），同时将 **L3 特性归档收敛为单文件零复写复制（`specs/<NNN-slug>/spec.md`）**。

由于本次修改同步调整了 `AGENTS.md` 与 `specs/README.md` 中的 L3 归档口径并新增里程碑代码守卫，按本仓规范属于 **L4（宪章流程微调）+ L3（零搜索交接索引特性）合并落地**。下面给出可直接点击顶部 **`📥 回传反重力`** 交由左屏一次性落盘的完整定稿契约与执行清单。

## 一、 核心契约与文件格式定稿

### 1\. 回传口令与日志折叠契约（剪贴板 / 左屏注入 / 摘要脱敏）

-   **剪贴板与左屏 CDP 预填文本（`config/prompts.json` & `src/antigravity-injector.mjs`）**：
    
    Plaintext
    
    ```plaintext
    /apply-gemini @.antigravity/specs/spec-YYYYMMDD-HHMMSS.md
    ```
    -   不再在口令末尾拼接 `@.antigravity/specs/assets/...` 或 Canvas 文件引用，避免多图场景把输入框撑满；所有关联资产统一从该 `spec-<ts>.md` 顶部的 `HiGemini Handoff Index` 读取。
        
    -   `@` 路径天然带动空格收起 Antigravity 的 `/` 斜杠补全浮层，回车即可直发，同时保留时间戳文件名防并发覆盖。
        
-   **日志回传轮脱敏折叠（`src/context-sanitizer.mjs` & `src/transcript-parser.mjs`）**：
    
    -   `neutralizeHandoffPrompt` 放宽 `/apply-gemini` 匹配模式（兼容纯 `/apply-gemini` 与带 `@.antigravity/specs/spec-<ts>.md` 及后续补充备注的形态），统一折叠为中性摘要（如 `[已触发 /apply-gemini 应用设计规范 spec-YYYYMMDD-HHMMSS.md]`），同时确保 `HANDOFF_TAG_RE` 继续将该轮识别为 **`[回传]`** 标签。
        

### 2\. 收割文档头部：`HiGemini Handoff Index` 注入格式

守护进程在 `gemini-harvester.mjs` 落盘 `spec-<ts>.md`（并同步刷新 `latest-spec.md`）时，在正文前自动前置以下预解析头部（本地 Node 毫秒级生成，不消耗大模型额度）：

Markdown

```markdown
<!-- HIGEMINI_HANDOFF_INDEX_START -->
## 🧭 HiGemini Handoff Index
- **Source-Spec**: `.antigravity/specs/spec-20261222-160500.md`
- **Artifacts**:
  - Canvas: `.antigravity/specs/canvas-20261222-160500.html` (or `none`)
  - Images: `.antigravity/specs/assets/turn-1.png` (or `none`)
- **SDD-Snapshot**: `initialized=true` | `archetype=plugin-or-cli` | `layerOrder=pure-core -> state-and-daemon -> hud-and-mcp-app -> plugin-sync-and-tests`
- **Verify-Gates**: `npm --prefix tools/gemini-bridge test` ; `npm --prefix tools/gemini-bridge run build:mcp-app` ; `npm --prefix tools/gemini-bridge run check`
- **Target-Files (Pre-Indexed)**:
  - `[MODIFY]` `tools/gemini-bridge/src/context-sanitizer.mjs` (224 lines, tags: `核心域`) — anchors: `neutralizeHandoffPrompt@L174`
  - `[MODIFY]` `plugin/hi-gemini/skills/apply-gemini/SKILL.md` (86 lines, tags: `契约`)
  - `[NEW]` `tools/gemini-bridge/src/handoff-indexer.mjs` (do NOT search workspace)
<!-- HIGEMINI_HANDOFF_INDEX_END -->
```

**预解析边界规则（`src/handoff-indexer.mjs`）**：

1.  **路径提取范围**：优先扫描 `【开发落地清单】` 标题之后的文本（若无该标题则扫描全文），复用 `validateWorkspaceFileSandbox` 拦截 `..` 越界、外部绝对路径与 `.env*` 敏感文件。
    
2.  **`[MODIFY]` vs `[NEW]` 判定**：
    
    -   磁盘已存在的普通文件标为 `[MODIFY]`，读取总行数、计算 `classifyChangedFilesByManifest` 风险标签，并用文档内出现的反引号标识符（长度 `4~64` 的函数名、常量名或 `#id` / `.class` 选择器，排除通用保留字）在源码中做轻量逐行子串定位，每个文件最多保留前 6 个 `symbol@L<line>` 锚点。
        
    -   磁盘尚不存在、但首段目录命中工作区已知顶层目录（如 `tools/`、`plugin/`、`specs/`、`docs/`、`scripts/`、`.agents/`、`.github/`）或紧邻“新建/创建/新增”语义词的合法相对路径，标为 `[NEW]`。
        

### 3\. `/apply-gemini` 技能省 Token 执行协议（`plugin/hi-gemini/skills/apply-gemini/SKILL.md`）

将技能指令重构为紧凑的 **「索引直读 + 分级懒加载 + L3 零复写归档」** 流程：

1.  **Step 1 — 锁定唯一目标规格与索引（Index-First, Zero Blind Search）**：
    
    -   若用户输入携带 `@.antigravity/specs/spec-<ts>.md`，直接读取该文件（否则回退读取 `.antigravity/specs/latest-spec.md`）。
        
    -   解析顶部的 `HiGemini Handoff Index`：仅当 `Artifacts` 中列出了实际图片或 Canvas 路径时才调用 `read_file` 读取对应资产；对 `[MODIFY]` 文件优先围绕 `anchors` 给出的行号区间按需分段读取；对标有 `[NEW]` 的路径直接准备创建，**不做全仓 `find` / `glob` / `grep` 探查**（仅在索引为空或行号明显漂移时才允许局部检索）。
        
2.  **Step 2 — 宪章按级懒加载与三路路由**：
    
    -   **Route 1（宪章初始化）**：当文档同时含 `AGENTS.md` 与 `.agents/sdd-manifest.json` 定稿块时，执行初始化落盘并校验 `AGENTS.md <= 30` 行。
        
    -   **Route 2（已启用 SDD 工作区，`SDD-Snapshot: initialized=true`）**：读取 `AGENTS.md`（≤30 行）并显式声明 `L1 / L2 / L3 / L4` 定级：
        
        -   **省 Token 纪律**：若定级为 `L1` 或 `L2`，且 `Target-Files` 未命中 `L4宪章` 标签，直接使用索引头中的 `SDD-Snapshot` 与 `Verify-Gates`，**跳过读取 `docs/constitution.md` 与 `docs/architecture.md` 长文档**；
            
        -   **L3 零复写单文件归档**：定级为 `L3` 时，直接通过本地文件复制（如 `cp` 或原样写入）将 `Source-Spec` 归档至 `specs/<NNN-feature-slug>/spec.md`（仅在跨多周/多独立 PR 的大型特性且用户明确要求时才额外拆分 `plan.md` / `tasks.md`），并在实现完成后更新 `specs/README.md` 里程碑行，避免大模型在上下文中重新默写整套规格书；
            
        -   **L4 宪章先行**：先更新 `docs/*`、`AGENTS.md`、`.agents/sdd-manifest.json` 与 `domain-purity.test.mjs`，再改业务层代码。
            
    -   **Route 3（普通非 SDD 工作区）**：直接按索引定位代码并完成修改与测试。
        

## 二、 【开发落地清单】

请严格按本项目 `L4 宪章微调先行 → pure-core → state-and-daemon → hud-and-mcp-app → plugin-sync-and-tests` 的依赖顺序分段实施与验证：

-   **模块 0：L4 宪章与分级规范微调及 `002` 历史归档补齐（`AGENTS.md`、`specs/README.md`、`specs/002-transcript-file-refs/spec.md`）**
    
    -   **模块职责**：将 L3 归档口径正式收敛为“单文件 `specs/<NNN-slug>/spec.md` 零复写归档（`plan.md`/`tasks.md` 按需可选）”，并补齐 `002` 历史归档以闭环仓库状态。
        
    -   **状态边界与改动要点**：
        
        -   更新根目录 `AGENTS.md` 中 L3 描述行：`L3 (Standard Feature): Archive harvested spec to specs/<NNN-feature>/spec.md (plan.md/tasks.md optional) -> Implement (pure-core -> state-and-daemon -> hud-and-mcp-app -> plugin-sync-and-tests) -> Verify & update specs/README.md.`，确保总行数保持 `<= 30` 行。
            
        -   同步更新 `specs/README.md` 中 L3 表格说明，并将此前 `002` 特性的定稿规范补归档至 `specs/002-transcript-file-refs/spec.md`（若 `.antigravity/specs/` 下原稿仍在则直接复制归档，若已清理则按 `002` 交付摘要生成简要归档稿），顺手在 `specs/README.md` 登记本次 `003 | Zero-Search Handoff Index & /apply-gemini Routing` 里程碑。
            
-   **模块 1：交接索引纯函数构建器与回传口令脱敏适配（`pure-core` — 新增 `tools/gemini-bridge/src/handoff-indexer.mjs`，修改 `src/context-sanitizer.mjs`）**
    
    -   **模块职责**：纯本地解析回传 Markdown 中的工作区目标文件、区分 `[MODIFY]` / `[NEW]`、匹配关键符号行号锚点，并兼容新 `/apply-gemini @...` 口令的日志脱敏。
        
    -   **状态边界与改动要点**：
        
        -   新建 `tools/gemini-bridge/src/handoff-indexer.mjs`（仅依赖 Node 标准库及 `sdd-manifest-schema.mjs` / `transcript-parser.mjs` 沙箱辅助函数，严守 L1 纯净度零 Playwright/DOM/session-store 导入）：导出 `extractTargetPathsFromSpec(markdown, { workspaceRoot })`、`locateSymbolAnchors(fileContent, candidateSymbols)` 与 `buildHandoffIndexHeader(options)`。
            
        -   修改 `tools/gemini-bridge/src/context-sanitizer.mjs` 中的 `neutralizeHandoffPrompt`：支持匹配 `/apply-gemini @.antigravity/specs/spec-<ts>.md`（不截断超过 60 字符的路径参数），折叠时保留 `spec-<ts>.md` 短标识供历史追踪，同时确认 `transcript-parser.mjs` 中的 `HANDOFF_TAG_RE` 对新口令命中 `handoff`（`[回传]`）标签。
            
-   **模块 2：收割器自动注入索引头与回传口令切换（`state-and-daemon` — `tools/gemini-bridge/src/gemini-harvester.mjs`、`src/antigravity-injector.mjs`、`config/prompts.json`）**
    
    -   **模块职责**：在收割落盘时将 `HiGemini Handoff Index` 写入 `spec-<ts>.md` 与 `latest-spec.md` 顶部，并将写入剪贴板与左屏输入框的口令统一改为 `/apply-gemini @.antigravity/specs/spec-<ts>.md`。
        
    -   **状态边界与改动要点**：
        
        -   `gemini-harvester.mjs`：加载当前工作区 `loadWorkspaceSddManifest(workspaceRoot)`，调用 `buildHandoffIndexHeader` 生成头部并拼入落盘 Markdown 最上方（幂等保护：若文本已含 `HIGEMINI_HANDOFF_INDEX_START` 则替换而非重复叠加）；接口返回值继续完整携带 `{ specPath, specRelPath, imagePaths, canvasPath }` 供 HUD Toast 使用。
            
        -   `config/prompts.json` 与 `antigravity-injector.mjs`：将回传提示词模板更新为 `/apply-gemini @{{SPEC_PATH}}`（移除 `{{ASSETS_CLAUSE}}` 拼接与旧版“直接定位代码文件并完成修改”长句）。
            
-   **模块 3：HUD 回传悬浮提示核对（`hud-and-mcp-app` — `tools/gemini-bridge/hud/hud.js`）**
    
    -   **模块职责**：保证剪贴板口令精简后，点击「📥 回传反重力」弹出的悬浮提示照常清晰展示提取到的具体文档名、图片张数与 Canvas 产物状态。
        
    -   **交互状态边界**：
        
        -   核对 `hud.js` 处理收割结果的状态提示逻辑，确保悬浮文案直接读取守护进程返回的结构化字段（如 `specRelPath`、`imageCount`、`canvasPath`），不从 `handoffPrompt` 剪贴板文本做正则反推；如有微调须保持纯 `textContent` / `createElement` 渲染，零 `innerHTML` / `DOMParser`。
            
-   **模块 4：升级 `/apply-gemini` 技能、全局同步与架构守卫单测（`plugin-sync-and-tests` — `plugin/hi-gemini/skills/apply-gemini/SKILL.md`、`tools/gemini-bridge/test/`）**
    
    -   **模块职责**：落地零盲搜省 Token 路由规则，并用自动化门禁锁死「L3 里程碑必有 `specs/<NNN-*>/spec.md` 归档」及索引器正确性。
        
    -   **改动与验证要点**：
        
        -   重写 `plugin/hi-gemini/skills/apply-gemini/SKILL.md`：写入 `@spec-<ts>.md` 参数优先读取（无参回退 `latest-spec.md`）、`HiGemini Handoff Index` 优先直读与 `[NEW]` 禁搜规则、L1/L2 免读长篇 `docs/*.md` 懒加载规则、以及 L3 单文件零复写复制归档步骤；同时同步更新项目内 `.agents/skills/sdd-feature/SKILL.md` 中的 L3 归档描述保持一致。
            
        -   在 `tools/gemini-bridge/test/domain-purity.test.mjs` 新增两项守卫：① 将 `src/handoff-indexer.mjs` 纳入 `PURE_CORE_FILES` 纯净度检查；② 解析 `specs/README.md` 里程碑表，断言所有状态标记为“已完成”且编号 `>= 002` 的条目在 `specs/` 下均存在匹配的 `<NNN-*>/spec.md` 归档文件。
            
        -   新增或扩展单测（`test/handoff-indexer.test.mjs` 及 `test/sender-and-harvester.test.mjs`）：覆盖 `[MODIFY]` 行号锚点提取、`[NEW]` 新文件识别、越界与 `.env` 路径剥离、`/apply-gemini @.antigravity/specs/spec-*.md` 口令生成及 `neutralizeHandoffPrompt` 脱敏折叠。
            
        -   执行完整同步与门禁闭环：`npm --prefix tools/gemini-bridge run install:plugin`、`npm --prefix tools/gemini-bridge run build:mcp-app`、`npm --prefix tools/gemini-bridge test`、`./scripts/doctor.sh`，并重启在线守护进程验证实机点击「📥 回传反重力」后剪贴板口令、悬浮提示与 `spec-<ts>.md` 头部索引均符合预期。
