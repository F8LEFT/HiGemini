你提的这两个思路非常切中痛点——目前在反重力产出统计报表（如 `.csv` / `.json` / `.md` 分析报告或图表）后，如果要在 HUD 里点 `📁 文件` 弹出 macOS Finder 一层层翻深层工作区目录去选文件，操作链路太长；而我们的守护进程本身就在本地跑并通过 CDP `setInputFiles` 上传附件，天然具备「免弹 Finder、一键直挂本地工作区文件」的优势。

你列的第 1 点和第 2 点其实**不是二选一的互斥关系，最佳方案是把两者打通，同时不新增任何底栏常驻按钮**（目前底栏已有 `📎 贴图`、`📁 文件`、`@ 项目`，在右侧 45% 窄半屏里再加独立按钮容易拥挤换行）。

## 一、 交互方案对比与架构取舍

以下三种交互布局在发现速度与界面复杂度上的表现会随单次涉及的文件数量及日常是否展开摘要面板而有所差异：

| 维度 | 方案 A：仅在 `👁️ 摘要` 展开详情内点链接（思路 1） | 方案 B：底栏新增独立 `[🔗 引用文件]` 按钮（思路 2 变体） | 方案 C：「输入区智能推荐条 + `@ 项目` 聚合分区 + 摘要详情芯片」三处联动（推荐） |
| --- | --- | --- | --- |
| **操作步数** | 偏多（需点开 `👁️ 摘要` → 找对应轮次 → 点展开预览 → 在正文中找链接） | 中等（需点开新弹窗勾选） | **极短**（默认附带近 3 轮时，输入框旁直接浮现 `[+ 📊 report.csv]`，1 次点击即挂载） |
| **防漏选能力** | 较弱（平时直接按默认近 3 轮盲发、不点开摘要时，容易漏带报告） | 中等（依赖按钮角标提醒） | **强**（自动从当前勾选轮次提取并把“报告/数据文件”排在最前主动提示） |
| **窄屏空间占用** | 低 | 偏高（底栏第 4 个按钮在窄屏易挤压 `收起 / 发送`） | **克制**（无关联文件时完全隐藏；多文件折叠进 `@ 项目` 顶部分区） |
| **Trusted Types 兼容** | 正文富文本改造 `<a>` 较易触碰 CSP 或误跳页面 | 安全（纯列表渲染） | **安全**（摘要详情内改用结构化文件芯片条，全程 `createElement` 零 `innerHTML`） |

### 两个关键架构决策

1.  **走「独立原文件上传通道」，而非拼进 `@ 项目` 的单一 Markdown** `@ 项目` 现有的机制是把多个代码文件合并打包成一个 `workspace-context-<ts>.md`。但反重力回复里关联的数据统计报告往往是 `.csv`、`.json`、`.html`、`.pdf`、`.png` 或独立的长篇 `.md` 报表——把它们作为**独立原文件附件**（与 `📁 文件` 共用待上传附件队列，受 Gemini 网页端单次最多 10 个附件槽位约束）直接上传，Gemini 网页端才能更好地调用原生表格解析与多模态能力，而不是在混杂的 Markdown 代码块里硬啃数据。
    
2.  **在 `👁️ 摘要` 展开预览里用「结构化芯片栏」替代「正文富文本超链接」** 受限于 `HiGemini` 宪章中 `hud/hud.js` 禁用 `innerHTML` / `DOMParser` 的 Trusted Types 红线，若在几百字的脱敏摘要正文里手工做正则切分渲染 `<a>` 标签，不仅代码脆弱，还容易因为 `#L12-L30` 行号锚点触发页面误跳转。更稳妥顺手的做法是：展开某轮预览时，在该轮详情顶部直接渲染一行紧凑的 **`📎 本轮提及文件：[+ 📊 stats.csv (18KB)] [✓ 📄 summary.md]`** 芯片，一眼看清、一点即挂。
    

## 二、 推荐交互布局与状态流转示意

整体设计遵循「有文件才露头、报告类优先排、三处状态实时同步」的原则：

Plaintext

```plaintext
┌─ HUD 展开抽屉（当勾选的近 3 轮日志中识别到有效工作区文件时）───────────────────────┐
│ (📋 规划)  🏗️ 架构  🎨 UI走查  🐛 会诊        ☑ 附带 [- 3 +] 轮 [标准] (👁️ 摘要)  │
│ 📋 标准上下文 (8k) · 侧重需求拆解、方案对比与分阶段路线       (🎨 Canvas) (🌐 Deep)│
│                                                                                    │
│ 🔗 日志提及: [+ 📊 q4-backtest-stats.csv] [+ 📄 perf-report.md]  [全部 5 项 ▸]     │
│ ┌────────────────────────────────────────────────────────────────────────────────┐ │
│ │ 结合刚跑出来的统计报告，帮我看看滑点损耗为什么集中在早盘...                    │ │
│ └────────────────────────────────────────────────────────────────────────────────┘ │
│ [📊 q4-backtest-stats.csv ×]   ← 点击上方「+」后立刻落入待发附件芯片栏             │
│ (📎 贴图) (📁 文件) (@ 项目 ·2)                                  收起  (🚀 发送)   │
└────────────────────────────────────────────────────────────────────────────────────┘
```

### 三处入口的联动细节

1.  **入口 1：输入框上方的「🔗 日志提及」单行快选条（主快车道）**
    
    -   **动态跟随日志选择**：当用户通过 `[- 3 +]` 调整轮数，或在 `👁️ 摘要` 里勾选/取消某几轮时，该推荐条自动重算当前选中轮次所提及的文件集合（若取消 `☐ 附带` 或选中轮次未提及任何本地文件，该行自动隐藏，零空间浪费）。
        
    -   **报告与产物智能置顶**：解析出的文件按类型优先级排序——**数据与统计报告类**（`.csv`, `.tsv`, `.json`, `.md`, `.txt`, `.html`, `.pdf`, `.png`, `.svg`）优先直接展示在前 2～3 个快捷位；常规源码文件（`.mjs`, `.ts`, `.py` 等）折叠进右侧的 `[全部 N 项 ▸]`。
        
2.  **入口 2：点 `[全部 N 项 ▸]` 或点底栏 `@ 项目`（批量勾选区）**
    
    -   点击 `[全部 N 项 ▸]` 直接展开 `@ 项目` 面板。在 `@ 项目` 面板内（`权威规范包` 下方、`Git 未提交变更` 上方）新增一个紧凑分组 **`🔗 选中日志提及的文件`**，每行标明文件大小与来源轮次（如 `#10`），勾选即加入独立附件队列（与下方打包进 `workspace-context.md` 的常规 Git 代码区分清楚，或对纯代码文件支持按原方式打包、对数据/报告文件按独立附件上传）。
        
3.  **入口 3：`👁️ 摘要` 展开单轮详情时的上下文芯片（精准核对区）**
    
    Plaintext
    
    ```plaintext
    │ ☑ #10 [门禁] 跑完 5 年样本统计并输出滑点分布报表                      [1.2k字 ▴] │
    │   ┌─ 📎 本轮提及: [✓ 📊 q4-backtest-stats.csv (42KB)] [+ 📄 perf-report.md] ───┐ │
    │   │ 阶段结论：已完成样本统计，核心分位数指标写入 reports/q4-backtest-stats.csv │ │
    │   └────────────────────────────────────────────────────────────────────────────┘ │
    ```
    -   用户在看 `#10` 轮具体聊了什么时，不用在字里行间瞄准小链接，直接点预览框顶部的芯片即可切换挂载状态（已挂载显示蓝底 `✓`，未挂载显示 `+`），且状态与外层附件栏、`@ 项目` 分组保持双向同步。
        

## 三、 底层解析时机与宪章安全红线适配

结合反重力（Antigravity）真实的日志结构与 `HiGemini` 刚落盘的 `AGENTS.md` 六条铁律，实现时有 3 个关键技术边界需要卡死：

1.  **必须在 `context-sanitizer` 脱敏之前提取原始路径**
    
    -   反重力在 `transcript.jsonl` 中的文件链接通常带有完整本地协议和行号锚点，例如 `[stats.csv](file:///Users/.../workspace/reports/stats.csv#L10-L25)`、绝对路径链接或行内反引号 `` `reports/perf-report.md` ``。
        
    -   由于 `sanitizeContextForWeb()` 会把 `file:///` 协议和绝对路径洗白成普通文本，路径提取器 `extractReferencedFilesFromTurn()` 应当在 `transcript-parser.mjs` 读取原始 Assistant / User 消息时先行提取，剥离 `#L\d+(?:-L?\d+)?` 与 `?query` 后缀后再做工作区相对化映射。
        
2.  **严守 Fail-Closed 路径沙箱与过滤噪音文件**
    
    -   反重力回复中有时也会提及工作区外的路径（如 `~/.gemini/hi-gemini/sessions.json`、系统临时文件）或已删除的过渡文件。
        
    -   守护进程侧校验函数须通过 `fs.realpathSync` 确认目标文件：**① 真实存在且为普通文件（非目录）；② 严格位于当前绑定 `workspaceRoot` 目录树内部（拒绝 `..` 越界与外部绝对路径，防止符号链接逃逸）；③ 命中 `.env*`、密钥凭证、`node_modules/`、`.git/` 或单文件体积超限（如 `> 20MB`）时一律静默过滤**。
        
    -   同时默认过滤掉桥接器自身的临时回传软链（如 `.antigravity/specs/latest-spec.md`），避免把上一轮回传指令本身又推荐回给 Gemini。
        
3.  **10 个附件槽位预算协调**
    
    -   Gemini 网页版单轮最多支持 10 个附件（其中 `recent-dev-notes-<ts>.md` 占 1 个，`@ 项目` 代码包 `workspace-context-<ts>.md` 最多占 1 个，剩余约 8 个槽位可供截图、手动文件与日志关联报告共享）。当附件总数达上限时，点击 `+` 芯片给出轻量 Toast 提示（`单次最多附带 10 个附件`），防止发送阶段溢出。
        

## 四、 【开发落地清单】

以下按本项目 `pure-core → state-and-daemon → hud-and-mcp-app → plugin-sync-and-tests` 的单向依赖顺序拆解模块职责与边界：

-   **模块 1：日志关联文件纯函数提取与沙箱校验（`pure-core` — `tools/gemini-bridge/src/transcript-parser.mjs`）**
    
    -   **模块职责**：从每轮原始对话（尤其 Assistant 回复）中识别文件引用，并在工作区沙箱内归一化为安全的相对路径元数据。
        
    -   **状态边界与修改要点**：
        
        -   新增纯函数 `extractTurnFileReferences(rawText, { workspaceRoot })`：支持识别 Markdown 链接 `[label](file:///...#Lxx)`、`[label](/abs/or/rel/path#Lxx)` 以及行内反引号 `` `path/to/file.ext` ``；自动剥离 `#L...` 行号锚点与行尾标点。
            
        -   执行 Fail-Closed 沙箱过滤：仅保留 `realpath` 严格位于 `workspaceRoot` 内、磁盘实际存在、非目录、非 `.env*`/凭证/忽略目录、且非 `.antigravity/specs/latest-*` 的文件。
            
        -   为每个文件标记分类权重 `category: 'report' | 'doc' | 'media' | 'code'`（将 `.csv`, `.tsv`, `.json`, `.parquet` 摘要, `.html`, `.pdf`, `.md`, `.txt`, `.png`, `.svg` 归为高优报告/文档/图表类，排在常规源码文件之前），随 `getTranscriptPreview` 的每轮条目输出 `referencedFiles: [{ relPath, ext, sizeBytes, category }]`。
            
        -   严守 `domain-purity.test.mjs`：仅使用 Node 标准库（`node:fs`, `node:path`, `node:url`），不引入任何 L2/L3 模块。
            
-   **模块 2：守护进程按路径直传附件支持（`state-and-daemon` — `tools/gemini-bridge/src/index.mjs`、`src/gemini-sender.mjs`）**
    
    -   **模块职责**：允许 HUD 仅传工作区相对路径 `workspaceAttachmentPaths: string[]`，由守护进程二次校验沙箱后直接通过 CDP 上传原文件，免除浏览器 `<input type="file">` 弹窗。
        
    -   **状态边界与修改要点**：
        
        -   在 `sendToGemini` 组装上传文件列表时，对传入的 `workspaceAttachmentPaths` 再次执行工作区沙箱与文件大小校验（不信任前端裸传路径），去重后与用户手动上传文件、`recent-dev-notes-<ts>.md` 合并计入 10 个附件总配额。
            
        -   在 `listWorkspaceFiles`（`@ 项目` 数据接口）中支持接收当前选中的轮次或直接复用前端已拉取的 `turnCandidates` 聚合去重列表，保证零多余磁盘扫描。
            
-   **模块 3：HUD 三处联动芯片与零 `innerHTML` 渲染（`hud-and-mcp-app` — `tools/gemini-bridge/hud/hud.html`、`hud.css`、`hud.js`）**
    
    -   **模块职责**：渲染输入区上方的「🔗 日志提及」快捷推荐条、`👁️ 摘要` 展开详情内的「📎 本轮提及」芯片行，以及 `@ 项目` 面板内的聚合分组。
        
    -   **交互状态边界**：
        
        -   **双向状态同步**：维护 `state.selectedRefAttachments`（Map/Set，以 `relPath` 为键）；无论从推荐条、`👁️ 摘要` 展开框还是 `@ 项目` 面板点击某文件，三处选中态（`+` vs `✓`）与输入框下方的待发附件芯片栏（带 `×` 移除）同步更新，并在发送成功后自动清空复位。
            
        -   **动态显隐与防撑高**：当 `attachEnabled === false` 或当前选中轮次聚合出的关联文件数为 `0` 时，完全隐藏输入区推荐条；文件超过 3 个时仅内联展示前 3 个高优报告/文档芯片，其余收进 `[全部 N 项 ▸]`（点击展开 `@ 项目` 面板，并复用现有的 `#ag-path-tooltip` 悬停展示被截断的长路径）。
            
        -   **CSP 合规**：所有芯片按钮、图标与文件大小标签一律使用 `document.createElement` 与 `textContent` 构建，通过 `domain-purity.test.mjs` 的零 `innerHTML` / `DOMParser` 检查。
            
-   **模块 4：回归单测与实机闭环校验（`plugin-sync-and-tests` — `tools/gemini-bridge/test/`）**
    
    -   **修改要点**：
        
        -   在 `transcript-parser.test.mjs` 新增 `file:///.../report.csv#L10-L20` 解析、工作区外绝对路径与 `..` 越界拦截、`.env` 敏感文件拦截及报告类文件优先排序单测；
            
        -   在 `clipboard-and-hud.test.mjs` 与 `sender-and-harvester.test.mjs` 新增三处入口勾选联动、10 附件上限保护及 `workspaceAttachmentPaths` 沙箱上传单测；
            
        -   运行 `npm --prefix tools/gemini-bridge test`、`./scripts/doctor.sh` 并重启守护进程在 Mode A 下实测一键挂载本地报告文件。
            

你觉得「平时在输入框上方直接露 2～3 个高优报告快捷胶囊，点开 `👁️ 摘要` 详情或 `@ 项目` 也能同步点选」**这套组合手感如何？另外对于日志里提及的**普通源码文件（比如 `.mjs` / `.py`）**，你希望点击后也是作为**独立附件上传，还是自动联动勾选进 `@ 项目` 的合并代码包里？


---

从附件记录可以看到，第一版提取器同时扫描了 Markdown 链接、裸 `file://`、**行内反引号**以及 `@path` 四类语法，并且把所有 `.json` / `.md` 默认排在了前面。在反重力的日常回复里，随便一轮代码落地或门禁自检（比如执行 `node --check`、列举修改过的测试文件、提及 `specs/README.md` 或 `prompts.json`）通常就会用反引号包裹十几个工程路径，3 轮叠加下来自然会把候选列表塞满。

针对你提出的三个核心问题，最稳妥的解法不是单纯调整排序，而是做「按可点击性与文件角色分层准入 + 四维字典序确定性排序」。

## 一、 不可点击的完整路径，有必要放进「快速添加」吗？

**结论：普通源码与工程配置类的不可点击路径没有必要放进去，建议直接过滤；但「数据统计报告 / 导出图表」类的行内反引号路径建议保留作为次级候选。**

在反重力对话日志（`transcript.jsonl`）中，文件路径的出现形态通常对应着不同的意图强度（以下不同提取源的信噪比与处置建议基于常规编码与数据分析混合场景归纳，实际命中分布会随任务类型变化）：

| 日志中的路径形态 | 在反重力 UI 中是否可点击 | 典型出现场景 | 信噪比评估 | 建议准入策略 |
| --- | --- | --- | --- | --- |
| **1\. Markdown 文件链接 & `@` 引用** `[stats.csv](file:///...)`、`@data/out.csv` | **可点击** | 助手专门高亮的核心交付物、定位点，或用户显式 `@` 挂载的目标文件 | 高 | **全品类保留**：报告/图表直出快选条；可点击源码收纳进 `@ 项目` 与单轮详情 |
| **2\. 正文行内反引号路径** `` `reports/q4-summary.csv` ``、`` `src/index.mjs` `` | **不可点击** | 脚本跑完后顺手写的总结（如“结果已写入 `` `out/report.csv` ``”），或列举改了哪些源码/单测 | 分化明显（报告高，源码低） | **按格式分流**：仅保留**数据报告/图表类**；**直接丢弃**不可点击的源码、单测与脚本路径 |
| **3\. 围栏代码块 / 终端日志内路径** ` ```bash ` 内的 `node --check ...`、堆栈输出 | **不可点击** | 命令参数、`git status` 列表、报错堆栈中的中间调用帧 | 偏低（大量机械噪音） | **前置剥离**：解析非链接路径前先剔除 ` ```...``` ` 围栏代码块，避免命令行刷屏 |

之所以对“不可点击路径”留一道**仅限报告/图表的口子**，是因为跑数据分析或回测脚本时，反重力经常直接复述脚本输出（如 `` 已生成统计表 `artifacts/slippage-2026.csv` `` ）而未必每次都包装成 `file:///` Markdown 链接；如果一刀切只认超链接，这类真正想传给 Gemini 分析的数据产物反而容易漏掉。而反过来，被修改过的源码文件本来就会出现在 `@ 项目` 的 `Git 未提交变更` 列表里，没必要再通过反引号抓取去挤占独立附件槽位。

## 二、 顺手消除两类“伪报告”噪音（工程 JSON 与已挂载宪章）

在收紧不可点击路径的同时，建议修正两类容易霸占快选条前排的分类假阳性：

1.  **把「工程配置 JSON」从 `report` 降级为 `code/config`**： 目前 `.json` 统一归为高优 `report`，这会导致 `package.json`、`tsconfig.json`、`prompts.json`、`selectors.json`、`.agents/sdd-manifest.json` 等配置文件被当成数据统计报告顶到最前面。应当对常见工程配置名（如 `package*.json`、`*config*.json`、`*manifest*.json`、`selectors.json`、`prompts.json`、`schema*.json`）单独识别并降级为工程代码类；其余业务产出的 `.json`（尤其是位于 `reports/`、`data/`、`out*`、`artifacts/` 下或含 `stats`/`report`/`summary`/`result` 的文件）才保留为 `report`。
    
2.  **剔除与 SDD `权威规范包` 重复的常驻文档**： 像 `AGENTS.md`、`docs/constitution.md`、`specs/README.md` 这类已经在 `@ 项目` 顶部拥有专属快捷胶囊（且支持按会话增量预挂）的治理文档，通常不需要再作为单轮提及的 `.md` 重复推荐到快选条上。
    

## 三、 优先级排序设计：四维字典序模型（日志顺序 × 可点击性 × 格式）

综合考虑「日志新旧、是否可点击、文件格式」三个核心维度时，不建议用难以调试的加权小数打分，而是采用可预测、易写单测的「四维字典序优先级桶（4-Tuple Lexicographical Sort）」。

当同一文件在所选多轮日志中被多次提及时，先做**跨轮归并**：取它**最近一次出现的轮次（`maxTurnNumber`）**，以及它获得过的**最高引用强度（只要有一次可点击即视为 `clickable`）**，随后按以下 4 个层级从高到低依次比较：

Plaintext

````plaintext
原始选中轮次 (如 #10, #9, #8)
   │
   ├─ Step 1 [降噪准入]：剥离 ``` 代码块 ──▶ 丢弃不可点击的 code/test/config ──▶ 过滤已挂 SDD 宪章文档
   │
   ├─ Step 2 [跨轮去重归并]：同一 relPath 保留最新轮次号 + 最高可点击属性 (clickable > inline_code)
   │
   └─ Step 3 [四维字典序排序]：
        ├── 第 1 维：价值与显式度联合梯队 (Tier P0 > P1 > P2 > P3)
        │     • P0 [显式报告/图表] : clickable  × (report | media)      ← 绝对主角，优先喂给 Gemini 分析
        │     • P1 [隐式报告/显式文档]: inline_code × (report | media)  或  clickable × doc (非工程说明文档)
        │     • P2 [显式关键源码]   : clickable  × code (不含 *.test.* 与构建配置)
        │     • P3 [次级文档与配置] : inline_code × doc  或  clickable × (*.test.* | 工程配置 JSON)
        │
        ├── 第 2 维：日志新旧顺序 (Turn Recency)
        │     • 同梯队内，越新的轮次越靠前（#10 > #9 > #8），保证刚产出的新报表压过前几轮的旧报表
        │
        ├── 第 3 维：可点击性细化 (Clickability Tie-Breaker)
        │     • 同处于 P1 或 P3 且同轮次时，clickable 排在 inline_code 之前
        │
        └── 第 4 维：轮内位置与角色 (Intra-Turn Position)
              • 用户在本轮显式 @file 优先，其次按消息靠后位置（通常为阶段结论汇总区）排序
````

### 排序与三处 UI 曝光位的配合边界

排好序之后，三个 UI 入口不必展示完全相同长度的列表，而是按各自的空间职责做截流：

-   **输入框上方 `#ag-ref-bar`（黄金快选条，最多直出 3 项）**： **仅允许 `P0` 和 `P1` 进入直出芯片**（即只露真正的数据报告、图表和重点独立文档）。如果当前近 3 轮全是改代码（只有 `P2/P3`，没有任何报告或独立文档），快选条干脆保持隐藏（或仅在存在 `P2` 时收敛为一个极简的 `🔗 日志关联源码 2 项 ▸` 折叠入口，不平铺具体源码芯片），避免每次普通开发提问都在输入框头上顶一排 `.mjs` 文件。
    
-   **`👁️ 摘要` 单轮展开详情 `.ag-tp-ref-bar`（单轮核对区）**： 展示该轮通过准入过滤的 `P0–P3` 文件（建议单轮最多显示 5～6 个，按上述字典序排列，可点击的芯片带轻量图标区分）。
    
-   **`@ 项目` 顶部分区 `#ag-ws-ref-section`（全量收纳区）**： 汇总当前选中轮次的全部 `P0–P3` 候选文件（例如上限 10～12 项，超出可折叠），每行标明 `#轮次`、文件类型与体积，供需要把某个特定可点击源码或测试文件作为独立附件上传时勾选。
    

## 四、 【开发落地清单】

以下按 `pure-core → state-and-daemon → hud-and-mcp-app → plugin-sync-and-tests` 模块依赖顺序梳理改动要点：

-   **模块 1：分源提取、降噪过滤与四维字典序排序（`pure-core` — `tools/gemini-bridge/src/transcript-parser.mjs`）**
    
    -   **模块职责**：区分“可点击引用”与“非可点击反引号路径”，剔除代码块与配置假阳性，并输出稳定的优先级梯队元数据。
        
    -   **状态边界与修改要点**：
        
        -   升级 `extractTurnFileReferences(rawText, { workspaceRoot, speaker, excludedRelPaths })`：
            
            1.  先提取 Markdown 链接 `[label](target)`、裸 `file://` URI 与 `@rel/path`，标记 `clickable: true`；
                
            2.  将原文剔除 ` ```[\s\S]*?``` ` 围栏代码块后，再扫描剩余正文的反引号路径 `` `path/to/file.ext` ``，标记 `clickable: false`（不再扫描无反引号的裸文本源码路径）；
                
            3.  细化文件分类：将 `package*.json`、`tsconfig*.json`、`*config*.json`、`*manifest*.json`、`selectors.json`、`prompts.json` 等工程 JSON 归入 `code`（而非 `report`）；将 `*.test.*` / `*.spec.*` 标记 `isTest: true`；若路径位于 `excludedRelPaths`（如当前工作区 `sdd-manifest.json` 已声明的 `contextBundles` 文件及根目录 `README.md`），默认跳过或降入最低梯队。
                
            4.  计算确定性梯队 `priorityTier`（`0` 对应 P0，`1` 对应 P1，`2` 对应 P2，`3` 对应 P3），对 `clickable === false && category === 'code'` 的条目直接过滤不输出。
                
        -   新增跨轮聚合排序纯函数 `rankReferencedFilesAcrossTurns(selectedTurns)`：按 `relPath` 合并多轮引用（保留最新 `turnNumber`、布尔或运算 `clickable`、最小 `priorityTier`），严格按 `(priorityTier ASC, turnNumber DESC, clickable DESC, mentionOrder DESC)` 排序返回。
            
-   **模块 2：透传 SDD 已挂载列表做去重对齐（`state-and-daemon` — `tools/gemini-bridge/src/index.mjs`）**
    
    -   **模块职责**：让日志解析层感知当前工作区已配置的 SDD 宪章包文件列表，避免同一宪章文档在快捷包与日志提及条两边重复推荐。
        
    -   **状态边界与修改要点**：
        
        -   在 `getTranscriptPreview` 调用 `listRecentTurnCandidates` 时，若当前工作区 `sddStatus.initialized === true`，将 `contextBundles` 中包含的相对路径集合作为 `excludedRelPaths` 传入解析器；普通非 SDD 工作区传空集合即可（`gemini-sender.mjs` 的 10 槽位沙箱直传通道保持现有实现不变）。
            
-   **模块 3：HUD 快选条 P0/P1 准入收敛与视觉区分（`hud-and-mcp-app` — `tools/gemini-bridge/hud/hud.js`、`hud.css`）**
    
    -   **模块职责**：控制 `#ag-ref-bar` 仅直出高价值报告/图表/业务文档，保持主抽屉清爽，同时保留 `@ 项目` 与单轮详情的完整挑选能力。
        
    -   **交互状态边界**：
        
        -   前端聚合当前勾选轮次的 `referencedFiles` 时复用与后端一致的四维排序逻辑：
            
            -   `#ag-ref-bar`（输入框上方）：仅筛选 `priorityTier <= 1`（P0/P1 报告、图表与重点文档）渲染最多 3 枚直出芯片；若还存在 `priorityTier >= 2` 的可点击源码项（或 P0/P1 超过 3 项），统一收拢至右侧 `[全部 N 项 ▸]` 按钮（若全列表仅含 `P2/P3` 源码而无 `P0/P1` 报告，则不平铺文件芯片，仅显示一行低视觉权重的 `🔗 日志含 N 个可点击源码 ▸` 或完全收进 `@ 项目` 角标）。
                
            -   `#ag-ws-ref-section`（`@ 项目` 面板内）与 `.ag-tp-ref-bar`（`👁️ 摘要` 单轮预览内）：展示排序后的 `P0–P3` 候选（`#ag-ws-ref-section` 默认限高或截取 Top 10 防刷屏），可对 `clickable: true` 的条目展示链接小标识以区分反引号提取项；全程保持 `createElement` / `textContent` 零 `innerHTML`。
                
-   **模块 4：排序与降噪回归单测（`plugin-sync-and-tests` — `tools/gemini-bridge/test/transcript-parser.test.mjs`、`test/clipboard-and-hud.test.mjs`）**
    
    -   **修改要点**：
        
        -   新增反例过滤测试：验证 ` ```bash\nnode --check src/index.mjs\n``` ` 围栏代码块内的路径、正文中不可点击的反引号源码 `` `src/foo.mjs` ``、以及 `package.json` / `prompts.json` 不会混入 P0/P1 报告梯队；
            
        -   新增跨轮四维排序测试：验证「最新轮 `#10` 的可点击 CSV (`P0`) > 旧轮 `#8` 的可点击 CSV (`P0`) > 最新轮 `#10` 反引号提及的 CSV (`P1`) > 最新轮 `#10` 的可点击源码 (`P2`)」顺序严格成立；
            
        -   运行 `npm --prefix tools/gemini-bridge test` 与 `./scripts/doctor.sh`，重启守护进程核对真实对话下的快选条收敛效果。
            

其中有一个小细节想听听你的偏好：当近 3 轮**纯粹在改代码**（没有任何报告/图片/独立业务文档，只有两三个反重力专门加了可点击链接的关键源码文件 `P2`）时，你希望输入框上方的 `#ag-ref-bar` **完全隐藏**（只在底栏 `@ 项目` 按钮上显示数字角标），还是保留一个不占地方的单按钮提示 `🔗 日志提及 2 个关联源码 ▸`？
