# Feature Spec: <Feature Title>

- **Spec ID**: `<NNN-feature-slug>`
- **Change Tier**: `L3` | `L4`
- **Status**: Draft | Approved | Implemented

## 1. Goal & Non-Goals

### Goal
说明本特性解决的核心协同痛点与预期交互闭环。

### Non-Goals
显式列出本次明确不做的内容，防止范围蔓延（如不扩展 Mode B 跨屏平铺、不引入后台轮询等）。

## 2. User Flow & Functional Behavior

- **Trigger & Entrypoint**: （左侧 MCP 全局设置 / 右侧会话跳板 / 页内 Shadow DOM HUD / CLI Hook）
- **State Transitions & Fallback**: （正常流转、端口未就绪/断连降级、换绑或发送后复位逻辑）

## 3. Host Safety, CSP & Gateway Guardrails Check

- [ ] 零 `/browser` Agent 额度消耗，CDP 连接保持 `{ noDefaults: true }` 且无 `BrowserContext` 级全局注入。
- [ ] 若触及 `hud/hud.js`：零 `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `DOMParser`，弹层向下或视口内自适应展开防截断。
- [ ] 若触及上下文组装/路径读取：通过 Fail-Closed 路径沙箱校验，且不向主提问框拼接易触发网关误拦的强祈使系统模板。
- [ ] 所有运行态读写收敛于 `~/.gemini/hi-gemini/`（无业务工作区垃圾文件）。

## 4. Acceptance Criteria & Live Verification

- [ ] 可观测、可单测断言的验收条件 1
- [ ] 可观测、可单测断言的验收条件 2
- [ ] 本地门禁（`npm --prefix tools/gemini-bridge test`、`build:mcp-app`、`install:plugin`、`./scripts/doctor.sh`）与 Mode A 实机验证通过
