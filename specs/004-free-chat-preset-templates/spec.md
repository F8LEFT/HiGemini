<!-- HIGEMINI_HANDOFF_INDEX_START -->
## 🧭 HiGemini Handoff Index
- **Source-Spec**: `.antigravity/specs/spec-20261222-164523.md`
- **Artifacts**:
  - Canvas: `none`
  - Images: `none`
- **SDD-Snapshot**: `initialized=true` | `archetype=plugin-or-cli` | `layerOrder=pure-core -> state-and-daemon -> hud-and-mcp-app -> plugin-sync-and-tests`
- **Verify-Gates**: `npm --prefix tools/gemini-bridge test` ; `npm --prefix tools/gemini-bridge run build:mcp-app` ; `npm --prefix tools/gemini-bridge run check`
- **Target-Files (Pre-Indexed)**:
  - `[MODIFY]` `tools/gemini-bridge/config/sdd-blueprint.md` (134 lines, tags: `L4宪章`) — anchors: `constitution@L13`, `specTemplates@L101`, `defaultForPresets@L94`, `layerOrder@L36`, `planning@L104`, `architecture@L13`
  - `[MODIFY]` `.agents/sdd-manifest.json` (104 lines, tags: `L4宪章`) — anchors: `constitution@L7`, `specTemplates@L18`, `defaultForPresets@L14`, `layerOrder@L90`, `innerHTML@L57`, `DOMParser@L58`
  - `[MODIFY]` `tools/gemini-bridge/src/sdd-manifest-schema.mjs` (459 lines, tags: `核心域`) — anchors: `defaultForPresets@L254`, `layerOrder@L300`
  - `[MODIFY]` `tools/gemini-bridge/config/prompts.json` (49 lines, tags: `契约`) — anchors: `modeDirective@L11`, `planning@L4`, `architecture@L14`
  - `[MODIFY]` `tools/gemini-bridge/src/gemini-sender.mjs` (1127 lines) — anchors: `lastSentPreset@L85`, `layerOrder@L142`, `directive@L80`, `modeDirective@L186`, `textContent@L547`, `planning@L83`
  - `[MODIFY]` `tools/gemini-bridge/src/session-store.mjs` (577 lines, tags: `迁移`) — anchors: `lastSentPreset@L134`
  - `[MODIFY]` `tools/gemini-bridge/src/index.mjs` (1251 lines) — anchors: `buildHudState@L283`, `planning@L638`
  - `[MODIFY]` `tools/gemini-bridge/hud/hud.js` (2436 lines) — anchors: `defaultForPresets@L1118`, `createElement@L3`, `textContent@L28`, `planning@L186`, `architecture@L187`
  - `[MODIFY]` `tools/gemini-bridge/hud/hud.css` (2096 lines)
  - `[MODIFY]` `tools/gemini-bridge/test/sender-and-harvester.test.mjs` (1343 lines) — anchors: `lastSentPreset@L303`, `layerOrder@L383`, `directive@L306`, `textContent@L553`, `innerHTML@L558`, `planning@L118`
  - `[MODIFY]` `tools/gemini-bridge/test/clipboard-and-hud.test.mjs` (309 lines) — anchors: `modeDirective@L259`, `innerHTML@L193`, `DOMParser@L193`
  - `[MODIFY]` `scripts/doctor.sh` (85 lines)
<!-- HIGEMINI_HANDOFF_INDEX_END -->

本地排查记录已经抓住了两个很直接的提示词诱因：一是全仓 `layerOrder` 把所有模块名一次性点出来产生了“锚定效应”，二是 `modeDirective` 末尾固定索要【开发落地清单】把轻量核对带偏成了重型方案设计。

不过把整条发送链路串起来看，除了这两处文案问题，通常还有**两个隐藏的交互与状态机制**在推波助澜，四者叠加才导致了一句“帮忙检查这几家是否合理”引发跨模块脑补。

## 一、 需求拆解：导致“跨模块过度脑补”的四重叠加根因

1.  **`layerOrder` 全量点名引发大模型的“填空倾向”**：在 `规划` 与 `架构` 预设下，发送器直接把 `quant → backend → contracts → frontend/packages → frontend/apps` 拼进提示词。大模型对显式列出的目录名非常敏感，缺乏单模块隔离声明时，往往倾向于给下游未涉及的层级也顺手安排一套接口或前端改动。
    
2.  **`modeDirective` 无条件绑定【开发落地清单】**：现有 4 个预设的补充说明均以“最后整理一份【开发落地清单】”收尾。当你的真实意图是**阶段性评审、数据合理性核验或逻辑拍板**（“是否合理，能否继续”）时，强制索要开发清单会诱导模型“没活硬找活”。
    
3.  **预设胶囊“单选锁死”，缺少零注入的「自由提问」态**：HUD 顶部的 4 枚预设胶囊目前是必选单选组（默认停在 `📋 规划`）。日常开发中大量只需“传几轮近期日志 + 传个统计表 + 随口问一句判断”的轻量回合，也被迫套上了重度规划模板。
    
4.  **刷新页面后 HUD 预设复位，加上首轮自动预挂 `Spec模板` 放大发散**：
    
    -   在你贴出的 Demo 中，触发的是转场句 `接下来想切到一般规划视角...`。这通常是因为该会话此前用过其他预设（如 `架构` 或 `会诊`），而网页刷新或抽屉重载后 HUD 前端默认复位回了 `规划`，导致下一次发送被误判为“主动切换预设”而重新注入整段引导词。
        
    -   同时，`规划` 预设在会话首次触发时还会通过 `defaultForPresets` 自动预挂 `[📄 Spec模板]`。在全栈业务仓里，`spec.md` 模板自带完整的前后端、契约与 UI 状态章节，随简短提问一并发出时，很容易让 Gemini 误以为你要起草一份全栈 Feature 规格书。
        

## 二、 方案对比与交互流程设计

围绕“既保留预设的高效引导，又不挤占右屏 45% 窄抽屉横向空间”，有三种演进方案可供权衡（下表对误触发改善与操作成本的评估基于常规“局部答疑 + 跨层规划”混合开发场景，具体体感会随单次对话轮数有所差异）：

| 方案选项 | 核心做法 | 界面空间与操作成本 | 抑制跨模块脑补效果 | 局限性 |
| --- | --- | --- | --- | --- |
| **方案 A：仅软化提示词文案** | 保持 4 预设必选；仅修改 `prompts.json` 与 `layerOrder` 措辞，增加“单模块跳过其余层”与“按需输出清单” | 界面无改动，零额外点击 | 中等（可缓解大部分强行凑模块现象） | 随口核对问题仍会附带数行视角元指令，且未解决刷新误判切预设与自动预挂 `Spec模板` 的干扰 |
| **方案 B：新增第 5 胶囊 `[💬 纯聊]` 或独立开关** | 在顶栏加第 5 个预设按钮，或在底栏加 `[☑ 注入视角说明]` 勾选框 | 窄半屏顶栏/底栏按钮偏挤，小视口下较易折行 | 好（切到纯聊即可剥离附加指令） | 增加常驻视觉元素，日常仍需记得手动去切第 5 个按钮 |
| **方案 C：胶囊可点击取消（自由态）+ 会话预设记忆对齐 + 提示词双护栏（推荐）** | ① 点击已高亮预设即可取消选中（退回 `💬 自由提问` 零注入态）；② 刷新页面自动对齐该会话 `lastSentPreset`；③ 软化提示词边界并取消 `Spec模板` 默认强挂 | **零新增按钮**；忘记取消预设时也有提示词护栏兜底 | **显著**（兼顾“纯对话零干扰”与“带预设不越界”） | 需在状态栏用一行清晰文案提示“当前为自由提问态”，让可取消交互直观可见 |

### 推荐交互与注入流转图（方案 C）

Plaintext

```plaintext
HUD 初始化 / 绑定会话加载 (buildHudState)
   │
   ├─ 已发送过的存量会话 ──▶ 前端胶囊自动对齐 session.lastSentPreset（防刷新复位误触发“切预设”）
   └─ 全新未发送会话 ─────▶ 默认停留预设（支持一键点击已激活胶囊 ──▶ 切换为 preset = "none" 自由态）
                                 │
                                 ▼ 用户点击 [🚀 发送]
        ┌────────────────────────┼────────────────────────┐
        ▼                        ▼                        ▼
[preset === "none"]      [preset === lastSent]    [首轮 或 用户主动切预设]
 💬 自由提问态             同预设连续追问           注入「带收敛护栏的视角说明」
 • 不拼 modeDirective     • 不重复拼 modeDirective  • 意图护栏：核对/评估/答疑类直给结论，
 • 不拼 layerOrder        • 不重复拼 layerOrder       仅在方案收口准备编码时列【开发落地清单】
 • 自动卸下未发的预挂包    • 仅按需传新增日志/文件   • 范围护栏：仅涉及单模块时严禁延伸上下游，
                                                      确需跨模块列清单时再按触及子集参考 layerOrder
```

## 三、 分阶段改造思路（三大收敛支点）

### 1\. 提示词双护栏：切断“点名锚定”与“清单强迫症”

即便用户保持 `📋 规划` 或 `🏗️ 架构` 处于点亮状态，注入的补充说明也应当具备自适应弹性：

-   **交付物条件化（`prompts.json`）**：去掉生硬的“最后麻烦整理一份【开发落地清单】”，改为两段式弹性引导——若当前提问侧重**合理性核查、局部逻辑确认或方案评估**，优先直接给出判断结论与取舍依据，**无需强行凑出开发清单**；当讨论进入**准备编码或方案收口阶段**时，再整理【开发落地清单】。
    
-   **`layerOrder` 子集隔离（`gemini-sender.mjs`）**：改变直接罗列全仓链路的写法，明确加上前置限定条件——**仅聚焦问题实际涉及的单一或局部模块，切勿为了完整性把未提及的其他模块拉入回答**；只有当改动确实跨越多个层级且需要输出落地清单时，才对**实际触及的模块子集**按 `<layerOrder>` 排序。
    

### 2\. 零新增按钮的「再点一次取消」与刷新状态对齐

-   **Toggle 取消进入自由态**：点击顶栏当前已激活的胶囊（例如已高亮的 `📋 规划`），将其取消高亮并置 `preset = 'none'`；此时下方说明条切换为 `💬 自由提问 · 仅传递所选日志与附件，不附加视角引导与清单要求`。同时，若待发附件栏中存在刚被 `defaultForPresets` 自动挂上的规范包芯片，一并联动移除（用户自己在 `@ 项目` 手动勾选的文件保留不变）。
    
-   **会话 `lastSentPreset` 双向同步**：守护进程 `buildHudState` 将当前绑定会话的 `lastSentPreset` 返回给 HUD。页面刷新或重连已有会话时，HUD 直接恢复该会话上次使用的预设（包括 `'none'` 自由态），避免 UI 悄悄跳回 `规划` 造成下一次提问误触发 `接下来想切到一般规划视角...` 转场注入。
    

### 3\. 收紧 `Spec模板` 的自动预挂策略

-   `[🏛️ 核心宪章]`（含 ≤30 行的 `AGENTS.md` 与核心红线）在首次切入 `🏗️ 架构` 时自动预挂通常是有益的边界约束；但 `[📄 Spec模板]` 属于典型的“确定要写正式 L3 新特性规格书”时才用得上的重模板。
    
-   建议在元蓝图 `sdd-blueprint.md` 与本仓 `.agents/sdd-manifest.json` 中，将 `specTemplates.defaultForPresets` 默认设为空数组 `[]`（保留 `@ 项目` 面板顶部的 `[📄 Spec模板]` 一键胶囊供写新 Feature 时手动点选），从源头减少日常规划探讨时的模板噪音。
    

## 四、 【开发落地清单】

以下按本项目 `pure-core → state-and-daemon → hud-and-mcp-app → plugin-sync-and-tests` 的模块依赖顺序梳理改动要点：

-   **模块 1：收敛元宪章蓝图的 `Spec模板` 默认预挂建议（`pure-core` — `tools/gemini-bridge/config/sdd-blueprint.md`、`.agents/sdd-manifest.json`、`src/sdd-manifest-schema.mjs`）**
    
    -   **模块职责**：优化 SDD 规范包的默认触发粒度，避免日常普通规划探讨被重型 Feature 模板带偏。
        
    -   **状态边界与改动要点**：
        
        -   更新 `config/sdd-blueprint.md` 第五节 Schema 示例及说明：建议 `constitution` 默认关联 `["architecture"]`，而 `specTemplates` 的 `defaultForPresets` 默认设为 `[]`（在 `@ 项目` 中按需一键勾选，不随每次新开 `planning` 会话自动强挂）；同步更新本仓 `.agents/sdd-manifest.json` 对应字段。
            
        -   核对 `src/sdd-manifest-schema.mjs` 对 `defaultForPresets: []` 空数组的归一化兼容性，保持 L1 纯净度约束。
            
-   **模块 2：提示词双护栏改造与 `preset: 'none'` / `lastSentPreset` 状态流转（`state-and-daemon` — `tools/gemini-bridge/config/prompts.json`、`src/gemini-sender.mjs`、`src/session-store.mjs`、`src/index.mjs`）**
    
    -   **模块职责**：支持无预设自由发送模式，软化 4 大预设的清单要求与 `layerOrder` 模块范围边界，并向前端透传已绑定会话的 `lastSentPreset`。
        
    -   **状态边界与改动要点**：
        
        -   `config/prompts.json`：重构 4 个预设的 `directive` 与 `transitionDirective`，将【开发落地清单】改为条件触发（局部评估/合理性确认类提问直给结论，方案收口进入开发时再列清单）。
            
        -   `src/gemini-sender.mjs`：
            
            1.  当传入 `preset === 'none'`（或空值）时，跳过 `modeDirective`、`layerOrder` 与 Canvas 原型附加句注入（仅保留所选近期日志附件引述句与用户原文）；
                
            2.  在拼接 `executionWorkflow.layerOrder` 时增加严格单模块收敛边界（明确未触及模块直接跳过、禁止跨层凑数，仅在确需输出跨模块清单时对涉及子集排序）。
                
        -   `src/session-store.mjs` & `src/index.mjs`：支持持久化记录 `lastSentPreset = 'none'`（与新会话未发送态 `null` 区分）；在 `buildHudState` 返回载荷中透传当前绑定会话的 `lastSentPreset`，供前端刷新后对齐状态。
            
-   **模块 3：HUD 预设胶囊点击取消交互与刷新记忆恢复（`hud-and-mcp-app` — `tools/gemini-bridge/hud/hud.js`、`hud/hud.css`）**
    
    -   **模块职责**：在不增加任何新按钮的前提下支持切换「💬 自由提问」态，并在页面刷新或换绑会话时同步正确的预设高亮态。
        
    -   **交互状态边界**：
        
        -   **Toggle 取消逻辑**：点击已处于 active 状态的预设胶囊时，取消其高亮并将 `state.preset` 设为 `'none'`；提示信息栏更新为自由提问状态说明，同时自动清理当前草稿中由 `defaultForPresets` 自动挂载（非用户手动点选）的规范包芯片。
            
        -   **会话预设恢复**：当 `buildHudState` 返回绑定会话已有非空 `lastSentPreset`（且用户尚未在当前页面手动改选或输入草稿）时，自动将 UI 预设同步为 `lastSentPreset`；换绑新会话（`lastSentPreset === null`）时再恢复默认初始预设。全程保持 `createElement` / `textContent` 渲染，严守禁用 `innerHTML` / `DOMParser` 约束。
            
-   **模块 4：插件同步与防越界回归单测（`plugin-sync-and-tests` — `tools/gemini-bridge/test/sender-and-harvester.test.mjs`、`test/clipboard-and-hud.test.mjs`）**
    
    -   **改动与验证要点**：
        
        -   在 `sender-and-harvester.test.mjs` 新增断言：① `preset: 'none'` 发送时不注入任何视角补充说明与 `layerOrder`；② `planning` / `architecture` 注入 `layerOrder` 时包含“单模块聚焦、未涉及模块跳过”收敛护栏及条件化清单措辞；③ 从具体预设切至 `'none'` 再切回时的 `lastSentPreset` 状态流转正确。
            
        -   在 `clipboard-and-hud.test.mjs` 新增胶囊二次点击取消高亮、联动卸除自动预挂芯片、以及刷新恢复 `lastSentPreset` 的交互逻辑校验。
            
        -   执行 `npm --prefix tools/gemini-bridge test`、`npm --prefix tools/gemini-bridge run build:mcp-app`、`npm --prefix tools/gemini-bridge run install:plugin` 与 `./scripts/doctor.sh`，重启守护进程实机验证。
            

在回传落盘前确认一个小偏好：当你打开一个**全新的未发送会话**时，你希望 HUD 默认依然点亮 **`📋 规划`**（靠新增的范围护栏防跑偏，需要纯聊时点一下取消），还是希望新会话默认处于**未选中的 `💬 自由提问` 态**（需要规划/架构清单时再主动点选对应胶囊）？
