# Feature <NNN> 原子任务清单（Tasks）

> **对应方案**：[plan.md](plan.md)
> **执行纪律**：严格按自底向上依赖序推进；每完成一阶段并通过 `node --check` 与 `npm --prefix tools/gemini-bridge test` 后按 Checkpoint 提交。

---

## 阶段一：L1 纯净核心域与单元测试（`pure-core`）

- [ ] **T001**：`<纯函数解析/脱敏/校验实现 + 对应 test/*.test.mjs 用例>`
  - *Git Checkpoint 1*：`feat(<scope>): <阶段一摘要>`

---

## 阶段二：L2/L3 状态存储与守护进程编排（`state-and-daemon`）

- [ ] **T002**：`<session-store / 守护进程 RPC / CDP 发送或收割逻辑实现 + 集成单测>`
  - *Git Checkpoint 2*：`feat(<scope>): <阶段二摘要>`

---

## 阶段三：L4 HUD / MCP App 视图与全局插件同步（`hud-and-mcp-app` & `plugin-sync-and-tests`）

- [ ] **T003**：`<hud/* 或 MCP App 交互实现（严守零 innerHTML/DOMParser）+ 视图结构单测>`
- [ ] **T004**：运行 `build:mcp-app`、`install:plugin`、全量 `test` 与 `./scripts/doctor.sh` 完成闭环核验并更新 `specs/README.md`
  - *Git Checkpoint 3*：`feat(<scope>): <阶段三摘要>`
