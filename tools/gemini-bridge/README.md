# Hi Gemini — `tools/gemini-bridge` 开发与运行手册

> 完整项目介绍、架构图与使用体验请查看根目录 [README.md](../../README.md)。

本目录包含 Hi Gemini 的本地桥接守护进程、Shadow DOM 网页内嵌 HUD、Antigravity 原生 MCP App 控制台以及单元测试套件。

## 常用命令

```bash
# 安装依赖
npm --prefix tools/gemini-bridge install

# 构建 MCP App 前端资源（dist/app.html & dist/launcher.html）
npm --prefix tools/gemini-bridge run build:mcp-app

# 安装 / 同步全局插件至 ~/.gemini/config/plugins/hi-gemini/
npm --prefix tools/gemini-bridge run install:plugin

# 启动前自检（不弹窗）
npm --prefix tools/gemini-bridge run check

# 手动启动桥接守护进程
npm --prefix tools/gemini-bridge start

# 运行全部单元测试（64 tests）
npm --prefix tools/gemini-bridge test
```

> 可选：注册全局快捷命令 `ag-bridge`：
> ```bash
> npm --prefix tools/gemini-bridge link
> ag-bridge
> ```

## 双模运行时与隔离约定

| 模式 | 触发条件 | 说明 |
| :--- | :--- | :--- |
| **Mode A（内置优先）** | `127.0.0.1:19222` 探测成功 | 附着 Antigravity 右侧内置浏览器；CDP 连接启用 `noDefaults: true`（不覆盖系统深浅色主题），且不使用 `BrowserContext` 级 `addInitScript` / `exposeBinding`，仅在 `gemini.google.com` 页面按需绑定单页 RPC。 |
| **Mode B（外部应急兜底）** | 显式手动触发（`allowAutoFallbackModeB: false` 默认冻结静默回退） | 使用原生进程拉起本机 Chrome/Edge `--app` 独立窗口（端口 `19223`，持久化 Profile `~/.gemini/hi-gemini/chrome-profile/`），不注入 `--enable-automation`，支持自动左右平铺（55% : 45%）。 |

### 可选命令行启动 Mode A
启动参数统一限定回环地址 `--remote-debugging-address=127.0.0.1`：
- macOS：`./tools/gemini-bridge/scripts/launch-antigravity-cdp.sh`
- Windows：`.\tools\gemini-bridge\scripts\launch-antigravity-cdp.ps1`

### 全局运行态路径
- `~/.gemini/hi-gemini/sessions.json`：跨工作区会话索引
- `~/.gemini/hi-gemini/session_map.json`：严格 1:1 `conversationId <-> Gemini Chat URL` 绑定表（含 `lastSentPreset`）
- `~/.gemini/hi-gemini/daemon.pid` / `daemon.log`：单例进程 PID 与运行日志
- `~/.gemini/hi-gemini/tmp/`：上传用临时背景记录 `.md` 与 `@项目` 打包文件
- `~/.gemini/hi-gemini/chrome-profile/`：Mode B 专用独立浏览器 Profile

工作区仅在主动收割回传定稿时写入 `<workspace>/.antigravity/specs/`（含 `latest-spec.md`、`spec-<ts>.md` 与 `assets/`）。

## HUD 快捷键与关键交互

- **`Cmd/Ctrl+Enter`**：发送当前组装内容至 Gemini
- **`Esc`**：收起展开抽屉或关闭灯箱/浮层
- **四大预设**：`📋 规划` / `🏗️ 架构` / `🎨 UI走查` / `🐛 会诊`（`UI走查` 在抽屉展开且页面可见期自动嗅探新截图；按 `lastSentPreset` 自动决定首轮/切预设追加温和引导语，同预设追问不重复）
- **一键回传**：点击 **`回传反重力`**（可选先点亮 **`汇总`**），原图/SVG/Canvas 与 Markdown 自动落盘；左屏可通过预填指令或 `/apply-gemini` 执行落地。

## 配置维护

- `config/bridge.config.json`：端口（`19222`/`19223`/`19224`）、`allowAutoFallbackModeB`、分屏比例、上下文预算与 `contextAsFileThreshold`（默认 `0`：有研发记录即统一转为 `.md` 附件上传）
- `config/prompts.json`：四大预设文案、首轮/追问/汇总与回传指令模板
- `config/selectors.json`：Gemini Web 与 Antigravity DOM 选择器多级回退清单（网页改版时直接往数组顶部追加新选择器即可）

## 插件结构

- `plugin/hi-gemini/plugin.json`：插件清单
- `plugin/hi-gemini/mcp_config.json`：MCP 服务启动配置（`bin/start-mcp-app.sh`）
- `plugin/hi-gemini/hooks.json` & `hooks/sync_session.mjs`：静默生命周期钩子
- `plugin/hi-gemini/skills/hi-gemini/SKILL.md`：`/hi-gemini` 直达技能
- `plugin/hi-gemini/skills/apply-gemini/SKILL.md`：`/apply-gemini` 回传落地技能
