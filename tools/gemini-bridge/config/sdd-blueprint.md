# SDD Meta-Blueprint: Constitutional & Tiered Spec-Driven Development Compiler

> **定位**：本文档是跨项目通用的「元宪章配置蓝图」。请勿将本文档直接复制为业务仓库宪章，而是结合当前项目的仓库嗅探指纹（`repo-fingerprint.md`）或用户的立项描述，与用户交互配置并实时编译出适配该项目技术栈的 **三层 SDD 工程宪章体系** 与 **`.agents/sdd-manifest.json` 机器监测清单**。

---

## 一、 跨项目不变的五条元定律（Invariant Meta-Laws）

无论目标项目采用何种编程语言、框架或业务形态，编译出的治理体系均须遵循以下结构约束：

1. **三层防失忆文档预算（3-Tier Context Budget）**
   - **常驻入口层（`AGENTS.md`）**：严格控制在 **22～30 行** 以内，仅包含权威文档索引、4～6 条不可妥协的红线（Non-Negotiables）、L1–L4 分级摘要与硬验证门禁命令，确保每次会话常驻加载而不挤压上下文窗口。
   - **长期宪章层（`docs/`）**：沉淀 `docs/constitution.md`（最高工程宪法）与 `docs/architecture.md`；仅在包含用户界面时生成 `docs/design-system.md`，在需要约束产品边界防发散时生成 `docs/product-direction.md`。
   - **迭代规格层（`specs/`）**：由 `specs/README.md` 维护分级规则与里程碑总表，每个 L3/L4 特性独立存放在 `specs/<NNN-feature-slug>/{spec,plan,tasks}.md`。
2. **风险成比例的 L1–L4 分级治理（Proportional Governance）**
   - **L1（纯 Bugfix / 微小文案样式修正）**：不建 `specs/` 目录、无原型门禁；强制确认根因（`file:line`）并执行 **Regression-First**（先写一条回退修复即失败的自动化测试），单次独立提交 `fix(...)`。
   - **L2（Bugfix + 局部小增强 / 小改版）**：不建新 `specs/` 目录，先在对话中确认 **Mini-Plan（边界、异常降级、Non-Goals、回滚方式）**；强制 **`fix(...)` 与 `feat(...)` 解耦分两次独立提交**，确保增强能力可单独回滚。
   - **L3（标准 Feature）**：严格执行 `spec.md（含显式 Non-Goals，先签收） → [涉 UI 时] 原型先行签收 → plan.md → tasks.md（含 Git Checkpoints） → 按模块依赖序自底向上实现与闭环验收`。
   - **L4（架构边界 / 核心域口径 / 宪章与设计系统变更）**：强制 **宪章与护栏先行**——先修订 `docs/` 宪章文档、同步更新 `.agents/sdd-manifest.json` 并补充代码级架构守卫测试，经确认后再修改业务代码。
3. **按需激进裁剪，拒绝空壳模板（Aggressive Pruning）**
   - 严禁在无前端的项目中生成 `design-system.md`、`ui-prototype` 技能或 `spec.md` 中的 UI 矩阵章节；严禁在无跨层接口契约的项目中生成 `sync-api-contract` 技能。所有模板章节与核对清单必须贴合目标项目的真实技术栈。
4. **核心边界代码化守卫（Test-as-Law）**
   - 架构分层红线不能仅停留在自然语言叮嘱。凡划定了「确定性/纯净核心域（Pure Core Domain）」的项目，须配套生成对应语言原生测试框架可执行的 **静态依赖纯度守卫测试**（如拦截核心计算/解析层导入 Web 路由框架、UI/DOM 驱动或外部 LLM SDK）。
5. **本地门禁与 CI 同构 & 拒绝纯 Mock 签收（Homologous Gates & Closed-Loop）**
   - 统一收敛本地验证入口（`Makefile`、`package.json` scripts 或 `justfile`）与环境自检脚本（`scripts/doctor.sh`），并与 `.github/workflows/ci.yml` 对齐；跨层改动须使用真实样本数据或本地服务完成端到端闭环验证，不以纯单元 Mock 替代签收。

---

## 二、 六大动态配置槽位（Dynamic Configuration Slots）

请先从仓库指纹中自动推断已知信息，仅对无法从代码中确证的槽位向用户发起提问：

| 槽位 | 需确定的核心配置项 | 代码嗅探可推断项 | 通常需向用户确认的高杠杆问题 |
| :--- | :--- | :--- | :--- |
| **S1. 领域铁律与安全合规红线** | 时间/精度/幂等不变量、合规措辞边界、LLM 幻觉防护、环境与密钥隔离（Fail-Closed） | `.env.example`、已有鉴权/校验中间件 | 业务上最不能犯的致命逻辑错误是什么？（如未来函数、越权访问、破坏宿主环境、额度泄漏等） |
| **S2. 模块分层与纯净核心域** | 目录职责边界、允许的单向依赖序（`layerOrder`）、纯净核心域路径及禁止导入的包清单 | workspace 包结构、`src/` 子目录与现有 import 关系 | 哪一层属于“零外部副作用的纯净核心域”？需要用静态测试硬性拦截哪些向上/外部依赖？ |
| **S3. 跨层契约先行流** | 契约唯一真源（OpenAPI / Protobuf / IPC RPC Schema / GraphQL / TS Shared Types）及同步命令 | `openapi.json`、`*.proto`、RPC 路由定义文件 | 前后端/跨进程间是否需要强制单向契约自动生成？还是同语言共享类型即可？ |
| **S4. UI 设计锚点与原型载体** | 视觉风格（Adopt vs. Avoid 反模式）、核心语义 Token、目标视口、**N 态 UI 矩阵**、原型载体 | 前端框架（Next.js / Vite / Electron / Shadow DOM / 无 UI）、Tailwind 配置 | 原型走 **Gemini Canvas 单页交互沙盒**、**仓库 `/prototype/*` 开发路由**，还是 **双轨结合**？页面需强制覆盖哪几种状态（如常规 4 态 vs 含付费墙/分享卡的 6 态）？ |
| **S5. 硬验证门禁与闭环定义** | Lint / Typecheck / Unit & Golden Test / E2E 命令，以及跨链路闭环验收的标准动作 | `Makefile`、`package.json`、`pyproject.toml`、`.github/workflows/*` | 现有测试命令外，是否需要补充黄金数据集回归（Golden Tests）或特定实机冒烟步骤？ |
| **S6. 产品范围收敛基准** | 当前阶段核心主线与明确不做项（防 AI 顺手过度设计） | `README.md`、近期 commit 历史 | 当前阶段明确**不做**哪些看似合理但容易发散的方向？ |

---

## 三、 项目形态裁剪矩阵（Archetype Pruning Matrix）

根据目标项目形态裁剪产物，保持工程最小必要复杂度：

| 产物文件 / 模块 | `fullstack-app`（前后端/跨端应用） | `backend-or-data`（纯后端/量化/数据管道） | `plugin-or-cli`（桌面插件/扩展/CLI） | `library-sdk`（通用库/SDK） |
| :--- | :--- | :--- | :--- | :--- |
| `AGENTS.md` (≤30 行) & `docs/constitution.md` | 必选 | 必选 | 必选 | 必选 |
| `docs/architecture.md` | 必选 | 必选 | 必选（侧重宿主边界与生命周期） | 按需精简 |
| `docs/design-system.md` | 必选（Token + N 态矩阵 + 反模式） | **裁剪跳过** | 仅含嵌入式 UI/HUD 时生成轻量版 | **裁剪跳过** |
| `docs/product-direction.md` | 推荐生成 | 按需生成 | 按需生成 | **裁剪跳过** |
| `specs/README.md` & `_templates/{spec,plan,tasks}.md` | 完整版（含 UI 原型门禁与契约步） | 裁剪 UI 章节，强化数据/边界/黄金测试章节 | 裁剪重型 DB/OpenAPI 章节，强化宿主兼容章节 | 聚焦公开 API 兼容性与 SemVer 变更章节 |
| `.agents/skills/bugfix-and-triage/SKILL.md` | 必选 | 必选 | 必选 | 必选 |
| `.agents/skills/sdd-feature/SKILL.md` | 必选 | 必选 | 必选 | 必选 |
| `.agents/skills/ui-prototype/SKILL.md` | 必选（Route 或 Canvas+Route） | **裁剪跳过** | 仅含 UI 时生成（默认 `gemini-canvas` 载体） | **裁剪跳过** |
| `.agents/skills/sync-api-contract/SKILL.md` | 跨语言/独立前后端必选 | 暴露外部 API Schema 时生成 | 存在跨进程 RPC/MCP 契约时按需生成 | 聚焦导出类型/契约快照校验 |
| 静态域纯度守卫测试 + `.agents/sdd-manifest.json` | 必选 | 必选 | 必选 | 必选 |

---

## 四、 两阶段交互编译协议（Two-Pass Execution Protocol）

### Pass 1：嗅探诊断与高杠杆确认（首次收到配置请求时执行）
**严禁在首轮未经确认的情况下直接倾倒全套十几个文件的正文代码。** 首轮回复请严格聚焦以下三件事：
1. **输出「项目画像与六大槽位推断表」**：标明哪些已从仓库指纹自动识别，哪些给出了推荐默认值。
2. **输出「拟生成文件与 Skills 裁剪清单」**：明确列出将创建哪些文件、跳过哪些无关模块。
3. **提出 3～5 个高杠杆确认问题**：只问代码无法体现的领域红线、纯净域边界、UI 风格/原型载体及明确不做项（若用户点亮了 Canvas 且项目缺视觉规范，可主动提议在 Canvas 中顺手打样视觉基准卡片）。

### Pass 2：双态定稿输出（用户确认或修正 Pass 1 提案后执行）
收到用户拍板回复后，输出可直接回传本地代码代理一键落盘的完整规范包，须包含：
1. **`AGENTS.md` 完整定稿全文**（严格核对行数 ≤ 30 行，命令真实可运行）。
2. **`.agents/sdd-manifest.json` 完整定稿 JSON**（严格符合下方 Schema v1.0，供 `Hi Gemini` 实时挂载文件胶囊、风险路径、门禁关键词、原型规格与可选的 `"partnerSkill": "<repo-slug>-partner"`）。
3. **各裁剪后权威文档、模板、Skills 与静态纯度守卫测试的完整内容或精确生成约束**（条款需写实具体路径、模块名、Token 色值与命令，不留 `<TODO>` 空泛占位符）。
4. **末尾附标准【开发落地清单】**：按文件列出写入路径、权限校验与首次门禁自检步骤。

---

## 五、 `.agents/sdd-manifest.json` 目标结构规范（Schema v1.0）

生成的 `.agents/sdd-manifest.json` 必须为合法 JSON，所有文件路径均为工作区相对路径（禁止 `/` 开头、`..` 越界或包含 `.env*`）：

```json
{
  "schemaVersion": "1.0",
  "projectName": "<项目名称>",
  "archetype": "fullstack-app | backend-or-data | plugin-or-cli | library-sdk",
  "stackSummary": "<一句话技术栈摘要，供协同插件上下文提示>",
  "partnerSkill": "<repo-slug>-partner",
  "contextBundles": {
    "constitution": {
      "label": "🏛️ 核心宪章",
      "files": ["AGENTS.md", "docs/constitution.md", "docs/architecture.md"],
      "defaultForPresets": ["architecture"]
    },
    "design": {
      "label": "🎨 设计系统",
      "files": ["docs/design-system.md"],
      "defaultForPresets": ["ui_review"]
    },
    "specTemplates": {
      "label": "📄 Spec模板",
      "files": ["specs/README.md", "specs/_templates/spec.md"],
      "defaultForPresets": []
    }
  },
  "monitoredPaths": {
    "l4Constitution": ["AGENTS.md", "docs/constitution.md", "docs/architecture.md", ".agents/sdd-manifest.json"],
    "pureCoreDomain": ["<核心纯净域 glob，如 core/src/**>"],
    "contracts": ["<契约文件 glob，无则填 []>"],
    "migrations": ["<数据库或存储迁移 glob，无则填 []>"]
  },
  "monitoredKeywords": {
    "domainRedLines": ["<项目专属领域红线词，3~8 个>"],
    "l3L4Escalation": ["breaking change", "migration", "重构核心域", "修改契约"],
    "gateCommands": ["<本地门禁特征命令子串，用于自动标记门禁测试轮次>"]
  },
  "uiPrototype": {
    "enabled": true,
    "carrier": "none | gemini-canvas | app-route | canvas-and-route",
    "routePattern": "<若含 app-route 则填相对路径模板，否则为 null>",
    "viewports": ["Desktop 1440x900", "Mobile 390x844"],
    "requiredStates": ["Default", "Loading", "Empty", "Error/Degraded"],
    "designTokensSummary": "<1~2 句核心色彩/排版基准摘要，供 Canvas 原型生成时自动注入>",
    "antiPatterns": ["<明确禁止的 UI/文案反模式>"]
  },
  "executionWorkflow": {
    "layerOrder": ["<自底向上的模块实现依赖顺序>"],
    "contractSyncCmd": "<契约同步命令或 null>",
    "verifyCommands": ["<交付前必跑的完整门禁命令列表>"]
  }
}
```
