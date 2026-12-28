#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BRIDGE_ROOT = path.resolve(__dirname, '..');
const ENTRY = path.join(BRIDGE_ROOT, 'mcp-app', 'client.mjs');
const LAUNCHER_ENTRY = path.join(BRIDGE_ROOT, 'mcp-app', 'launcher-client.mjs');
const DIST_DIR = path.join(BRIDGE_ROOT, 'mcp-app', 'dist');
const OUT_HTML = path.join(DIST_DIR, 'app.html');
const OUT_LAUNCHER_HTML = path.join(DIST_DIR, 'launcher.html');

const [bundleResult, launcherBundleResult] = await Promise.all([
  esbuild.build({
    entryPoints: [ENTRY],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    minify: true,
    write: false,
  }),
  esbuild.build({
    entryPoints: [LAUNCHER_ENTRY],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    minify: true,
    write: false,
  }),
]);

const bundledJs = bundleResult.outputFiles[0].text;
const bundledLauncherJs = launcherBundleResult.outputFiles[0].text;

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Hi Gemini Console</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px 18px 34px;
      background: var(--color-background-primary, #f8fafc);
      color: var(--color-text-primary, #0f172a);
      font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif);
      font-size: 13px;
      line-height: 1.5;
    }
    .wrap {
      max-width: 760px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    header {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    h1 {
      margin: 0;
      font-size: 17px;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .subtitle {
      margin: 0;
      color: var(--color-text-secondary, #64748b);
      font-size: 12px;
    }
    .card {
      background: var(--color-background-secondary, #ffffff);
      border: 1px solid var(--color-border-primary, rgba(15, 23, 42, 0.12));
      border-radius: 12px;
      padding: 13px 15px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .card-head-left {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .managed-count {
      font-size: 11px;
      font-weight: 500;
      color: var(--color-text-secondary, #64748b);
    }
    .managed-count[hidden] {
      display: none;
    }
    .daemon-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .card h2 {
      margin: 0;
      font-size: 13px;
      font-weight: 600;
    }
    .icon-btn {
      appearance: none;
      border: 1px solid transparent;
      background: transparent;
      color: var(--color-text-secondary, #64748b);
      border-radius: 7px;
      padding: 3px 7px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .icon-btn:hover:not(:disabled) {
      background: var(--color-background-tertiary, rgba(100, 116, 139, 0.12));
      color: var(--color-text-primary, #0f172a);
    }
    .status-row {
      display: flex;
      flex-wrap: wrap;
      gap: 7px;
      align-items: center;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2.5px 9px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 600;
      background: var(--color-background-tertiary, rgba(100, 116, 139, 0.14));
      color: var(--color-text-primary, #0f172a);
    }
    .badge.ok {
      background: var(--color-background-success, rgba(16, 185, 129, 0.16));
      color: var(--color-text-success, #047857);
    }
    .badge.warn {
      background: var(--color-background-warning, rgba(245, 158, 11, 0.18));
      color: var(--color-text-warning, #b45309);
    }
    .badge.danger {
      background: var(--color-background-danger, rgba(239, 68, 68, 0.16));
      color: var(--color-text-danger, #b91c1c);
    }
    .badge.badge-btn {
      appearance: none;
      border: 1px solid transparent;
      cursor: pointer;
      font-family: inherit;
    }
    .badge.badge-btn.danger {
      border-color: rgba(239, 68, 68, 0.35);
    }
    .badge.badge-btn:hover {
      filter: brightness(0.95);
    }
    .onboarding-card {
      border: 1px solid rgba(245, 158, 11, 0.42);
      background: var(--color-background-secondary, #ffffff);
    }
    .onboarding-card[hidden] {
      display: none;
    }
    .onb-step {
      border: 1px solid var(--color-border-primary, rgba(15, 23, 42, 0.1));
      background: var(--color-background-primary, #f8fafc);
      border-radius: 10px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .onb-step[hidden] {
      display: none;
    }
    .onb-step.done {
      border-color: rgba(16, 185, 129, 0.3);
      background: var(--color-background-success, rgba(16, 185, 129, 0.08));
      color: var(--color-text-success, #047857);
      font-weight: 600;
      padding: 7px 11px;
    }
    .onb-step.warn {
      border-color: rgba(245, 158, 11, 0.45);
      background: var(--color-background-warning, rgba(245, 158, 11, 0.1));
    }
    .onb-step-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 12.5px;
      font-weight: 600;
    }
    .onb-step-desc {
      margin: 0;
      font-size: 12px;
      color: var(--color-text-secondary, #475569);
    }
    .onb-tip {
      margin: 0;
      font-size: 11.2px;
      color: var(--color-text-secondary, #64748b);
      line-height: 1.45;
    }
    details.launcher-card {
      padding: 13px 15px;
    }
    details.launcher-card > summary.launcher-card-summary {
      cursor: pointer;
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      user-select: none;
      font-size: 13px;
      font-weight: 600;
    }
    details.launcher-card > summary.launcher-card-summary::-webkit-details-marker {
      display: none;
    }
    .launcher-summary-left {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .launcher-summary-left::before {
      content: '▸';
      font-size: 10px;
      color: var(--color-text-secondary, #64748b);
      transition: transform 120ms ease;
    }
    details.launcher-card[open] > summary.launcher-card-summary .launcher-summary-left::before {
      transform: rotate(90deg);
    }
    .launcher-summary-meta {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--color-text-secondary, #64748b);
    }
    details.launcher-card[open] > .launcher-card-body {
      margin-top: 10px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .source-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .source-label {
      font-size: 12px;
      font-weight: 500;
      color: var(--color-text-secondary, #475569);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .source-row select {
      flex: 1;
      min-width: 140px;
    }
    .write-mode-row {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      align-items: center;
      font-size: 12px;
      color: var(--color-text-primary, #0f172a);
    }
    .write-mode-row[hidden] {
      display: none;
    }
    .radio-opt {
      display: inline-flex;
      flex-direction: row;
      align-items: center;
      gap: 5px;
      color: inherit;
      cursor: pointer;
    }
    .host-note {
      font-size: 11.5px;
      color: var(--color-text-secondary, #64748b);
    }
    .host-note[hidden] {
      display: none;
    }
    .target-card {
      border: 1px solid var(--color-border-primary, rgba(15, 23, 42, 0.12));
      background: var(--color-background-primary, #f8fafc);
      border-radius: 10px;
      padding: 12px 13px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .target-info {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      min-width: 220px;
      flex: 1;
    }
    .target-icon {
      width: 34px;
      height: 34px;
      border-radius: 9px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 17px;
      background: rgba(37, 99, 235, 0.12);
      flex-shrink: 0;
    }
    .target-main {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
    }
    .target-title-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .target-name {
      font-size: 13px;
      font-weight: 700;
      color: var(--color-text-primary, #0f172a);
    }
    .target-summary {
      font-size: 11.5px;
      color: var(--color-text-secondary, #64748b);
      word-break: break-all;
    }
    .target-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 7px;
      align-items: center;
      flex-shrink: 0;
    }
    .confirm-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      padding: 8px 11px;
      border-radius: 8px;
      background: rgba(239, 68, 68, 0.08);
      border: 1px solid rgba(239, 68, 68, 0.25);
      font-size: 12px;
      color: #b91c1c;
    }
    .confirm-bar[hidden] {
      display: none;
    }
    details.advanced {
      border-top: 1px dashed var(--color-border-primary, rgba(15, 23, 42, 0.14));
      padding-top: 8px;
    }
    details.advanced > summary {
      cursor: pointer;
      font-size: 12px;
      font-weight: 500;
      color: var(--color-text-secondary, #64748b);
      user-select: none;
      list-style: none;
      display: flex;
      align-items: center;
      gap: 5px;
    }
    details.advanced > summary::-webkit-details-marker {
      display: none;
    }
    details.advanced > summary::before {
      content: '▸';
      font-size: 10px;
      transition: transform 120ms ease;
    }
    details.advanced[open] > summary::before {
      transform: rotate(90deg);
    }
    details.advanced .adv-body {
      margin-top: 10px;
      display: flex;
      flex-direction: column;
      gap: 9px;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
      gap: 9px 11px;
    }
    .pref-row {
      display: flex;
      flex-wrap: wrap;
      gap: 14px;
      align-items: center;
      justify-content: space-between;
    }
    .pref-inline-group {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      align-items: center;
    }
    .pref-field {
      display: inline-flex;
      flex-direction: row;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--color-text-secondary, #475569);
    }
    .pref-field input[type="number"] {
      width: 62px;
      padding: 4px 7px;
    }
    .pref-field select {
      width: auto;
      padding: 4px 8px;
    }
    .preset-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }
    .preset-pill {
      appearance: none;
      border: 1px solid var(--color-border-primary, rgba(15, 23, 42, 0.16));
      background: transparent;
      color: var(--color-text-secondary, #475569);
      border-radius: 999px;
      padding: 3.5px 10px;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
    }
    .preset-pill:hover {
      background: var(--color-background-tertiary, rgba(100, 116, 139, 0.1));
    }
    .preset-pill[data-active="true"] {
      background: rgba(37, 99, 235, 0.12);
      border-color: rgba(37, 99, 235, 0.35);
      color: #1d4ed8;
      font-weight: 600;
    }
    .autosave-hint {
      font-size: 11.5px;
      color: var(--color-text-success, #047857);
      font-weight: 500;
    }
    .autosave-hint[hidden] {
      display: none;
    }
    label {
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 12px;
      color: var(--color-text-secondary, #475569);
    }
    label.inline {
      flex-direction: row;
      align-items: center;
      gap: 7px;
      color: var(--color-text-primary, #0f172a);
      cursor: pointer;
    }
    input[type="text"],
    input[type="number"],
    select,
    textarea {
      width: 100%;
      padding: 6px 9px;
      border-radius: 8px;
      border: 1px solid var(--color-border-primary, rgba(15, 23, 42, 0.18));
      background: var(--color-background-secondary, #ffffff);
      color: var(--color-text-primary, #0f172a);
      font-family: inherit;
      font-size: 12.5px;
      outline: none;
    }
    input:focus, select:focus, textarea:focus {
      border-color: var(--color-ring-primary, #2563eb);
    }
    textarea {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      min-height: 68px;
      resize: vertical;
    }
    .btn-row {
      display: flex;
      flex-wrap: wrap;
      gap: 7px;
      align-items: center;
    }
    button {
      appearance: none;
      border: 1px solid var(--color-border-primary, rgba(15, 23, 42, 0.14));
      background: var(--color-background-tertiary, rgba(15, 23, 42, 0.06));
      color: var(--color-text-primary, #0f172a);
      border-radius: 8px;
      padding: 5.5px 11px;
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    button:hover:not(:disabled) {
      filter: brightness(0.95);
    }
    button:disabled {
      opacity: 0.6;
      cursor: wait;
    }
    button.primary {
      background: #2563eb;
      color: #ffffff;
      border-color: transparent;
    }
    button.primary:hover:not(:disabled) {
      background: #1d4ed8;
    }
    button.danger {
      background: rgba(239, 68, 68, 0.1);
      color: #b91c1c;
      border-color: rgba(239, 68, 68, 0.28);
    }
    button.danger:hover:not(:disabled) {
      background: rgba(239, 68, 68, 0.18);
    }
    .notice {
      display: none;
      padding: 8px 11px;
      border-radius: 8px;
      font-size: 12px;
      white-space: pre-wrap;
      border-left: 3px solid var(--color-ring-primary, #2563eb);
      background: var(--color-background-info, rgba(59, 130, 246, 0.12));
      color: var(--color-text-info, inherit);
    }
    .notice.show { display: block; }
    .notice.ok {
      border-left-color: #10b981;
      background: var(--color-background-success, rgba(16, 185, 129, 0.14));
      color: var(--color-text-success, inherit);
    }
    .notice.warn {
      border-left-color: #f59e0b;
      background: var(--color-background-warning, rgba(245, 158, 11, 0.16));
      color: var(--color-text-warning, inherit);
    }
    .notice.err {
      border-left-color: #ef4444;
      background: var(--color-background-danger, rgba(239, 68, 68, 0.15));
      color: var(--color-text-danger, inherit);
    }
    pre.log-box {
      margin: 0;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--color-border-primary, rgba(15, 23, 42, 0.14));
      background: var(--color-background-primary, #0f172a);
      color: var(--color-text-primary, #e2e8f0);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 11px;
      line-height: 1.45;
      max-height: 240px;
      overflow: auto;
      white-space: pre-wrap;
    }
    .custom-budget-grid[hidden] {
      display: none;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>✨ Hi Gemini</h1>
      <p class="subtitle">Antigravity ⇄ Gemini Web 协同控制台 · 零模型额度 · 免终端启停与启动器状态管理</p>
    </header>

    <!-- 1. 守护进程运行状态（纯全局基础设施） -->
    <section class="card">
      <div class="card-head">
        <div class="card-head-left">
          <h2>1. 守护进程运行状态</h2>
          <span class="managed-count" id="managed-count" hidden></span>
        </div>
        <button type="button" class="icon-btn" id="btn-refresh" title="刷新运行状态与端口探测">🔄 刷新</button>
      </div>
      <div class="daemon-bar">
        <div class="status-row">
          <span class="badge" id="badge-daemon">守护进程: 检测中…</span>
          <span class="badge" id="badge-modea">Mode A (19222): 检测中…</span>
          <button type="button" class="badge badge-btn" id="badge-a11y" hidden>辅助权限: 检测中…</button>
        </div>
        <div class="btn-row">
          <button type="button" id="btn-restart">↻ 重启</button>
          <button type="button" id="btn-stop">■ 停止</button>
          <button type="button" id="btn-toggle-logs">📄 日志</button>
        </div>
      </div>
      <div class="notice" id="status-notice"></div>
      <div id="log-panel" hidden>
        <pre class="log-box" id="log-content"></pre>
      </div>
    </section>

    <!-- 1.5 双步启用前准备向导（全绿自动隐藏） -->
    <section class="card onboarding-card" id="onboarding-card" hidden>
      <div class="card-head">
        <h2 id="onboarding-title">⚡ 启用前准备（已完成 0/2）</h2>
      </div>
      <div class="onb-step" id="onb-step-port">
        <div class="onb-step-head">
          <span id="onb-port-title">第 1 步：开启内置浏览器 19222 调试端口</span>
        </div>
        <p class="onb-step-desc" id="onb-port-desc">请在下方「2. Mode A 桌面启动器配置」一键注入 19222 端口参数。</p>
        <div class="btn-row" id="onb-port-actions">
          <button type="button" class="primary" id="btn-jump-launcher">⚡ 前往一键注入 19222 端口</button>
          <button type="button" id="btn-recheck-port" hidden>↻ 重新检测端口</button>
        </div>
      </div>
      <div class="onb-step" id="onb-step-a11y" hidden>
        <div class="onb-step-head">
          <span id="onb-a11y-title">第 2 步：授予 macOS 辅助功能权限</span>
        </div>
        <p class="onb-step-desc" id="onb-a11y-desc">用于点击「填入」时触发系统级真实 ⌘V 规避网页端风控拒答（仅在点击瞬间执行，无后台键鼠监听）。</p>
        <div class="btn-row" id="onb-a11y-actions">
          <button type="button" class="primary" id="btn-request-a11y">🔑 唤起授权并打开系统设置</button>
          <button type="button" id="btn-recheck-a11y">↻ 我已开启，重新检测</button>
        </div>
        <p class="onb-tip" id="onb-a11y-tip">若系统列表中对应开关已开启仍提示未授权（常见于客户端更新或重新注入后），请将该开关<strong>先关闭再重新打开</strong>（或点 - 移除后重新唤起）以刷新系统签名。</p>
      </div>
      <div class="notice" id="onboarding-notice"></div>
    </section>

    <!-- 2. Mode A 桌面启动器目标状态卡片（全绿默认折叠） -->
    <details class="card launcher-card" id="launcher-card-details" open>
      <summary class="launcher-card-summary" id="launcher-card-summary">
        <span class="launcher-summary-left">2. Mode A 桌面启动器配置</span>
        <span class="launcher-summary-meta" id="launcher-card-summary-meta"></span>
      </summary>
      <div class="launcher-card-body">
      <div class="source-row">
        <span class="source-label">基准来源</span>
        <select id="launcherSelect" aria-label="基准来源启动器"></select>
        <button type="button" id="btn-browse-launcher">📂 浏览</button>
      </div>
      <div class="write-mode-row" id="write-mode-row" hidden>
        <span class="source-label">写入方式</span>
        <label class="radio-opt">
          <input type="radio" name="writeMode" id="wm-in-place" value="in-place" checked />
          <span>就地注入该启动器（不新增重复图标）</span>
        </label>
        <label class="radio-opt">
          <input type="radio" name="writeMode" id="wm-create-new" value="create-new" />
          <span>继承参数并另存为新桌面图标</span>
        </label>
      </div>
      <div class="host-note" id="host-mode-note" hidden></div>

      <div class="target-card" id="target-card">
        <div class="target-info">
          <div class="target-icon" id="target-icon">🚀</div>
          <div class="target-main">
            <div class="target-title-row">
              <span class="target-name" id="target-name">Antigravity (Hi Gemini).app</span>
              <span class="badge warn" id="target-status-badge">⚪ 检测中…</span>
              <span class="badge ok" id="target-runtime-badge" hidden>当前运行中</span>
            </div>
            <div class="target-summary" id="target-summary">正在扫描本机启动器…</div>
          </div>
        </div>
        <div class="target-actions">
          <button type="button" class="primary" id="btn-generate-launcher">🚀 创建桌面图标</button>
          <button type="button" class="danger" id="btn-remove-restore" hidden>🗑 移除图标</button>
        </div>
      </div>

      <div class="confirm-bar" id="confirm-bar" hidden>
        <span id="confirm-text">确认执行此操作？</span>
        <div class="btn-row">
          <button type="button" id="btn-confirm-cancel">取消</button>
          <button type="button" class="danger" id="btn-confirm-ok">确认</button>
        </div>
      </div>

      <div class="notice" id="launcher-notice"></div>

      <details class="advanced" id="advanced-launcher-details">
        <summary id="advanced-summary">⚙️ 高级参数与环境变量微调</summary>
        <div class="adv-body">
          <div class="grid">
            <label>
              宿主应用路径
              <input type="text" id="hostAppPath" />
            </label>
            <label>
              调试端口号（Mode A）
              <input type="number" id="debugPort" value="19222" min="1024" max="65535" />
            </label>
            <label id="appName-wrap">
              新启动器名称
              <input type="text" id="appName" value="Antigravity (Hi Gemini)" />
            </label>
            <label id="destination-wrap">
              生成位置
              <select id="destination">
                <option value="desktop">桌面 (Desktop)</option>
                <option value="applications">应用程序目录 (~/Applications)</option>
              </select>
            </label>
          </div>
          <label>
            附加环境变量（每行 KEY=VALUE；含代理变量时自动补齐 NO_PROXY 本地直连）
            <textarea id="envVarsText" placeholder="HTTP_PROXY=http://127.0.0.1:2333&#10;HTTPS_PROXY=http://127.0.0.1:2333"></textarea>
          </label>
          <label>
            额外启动参数（空格分隔，可选）
            <input type="text" id="extraArgsText" placeholder="例如：--disable-gpu-sandbox" />
          </label>
        </div>
      </details>
      </div>
    </details>

    <!-- 3. 偏好设置精简区 -->
    <section class="card">
      <div class="card-head">
        <h2>3. 偏好设置</h2>
        <span class="autosave-hint" id="autosave-hint" hidden>✓ 已自动保存</span>
      </div>
      <div class="pref-row">
        <label class="inline">
          <input type="checkbox" id="autoStartToggle" checked />
          <span>会话启动时静默自启守护进程</span>
        </label>
        <div class="pref-inline-group">
          <span class="pref-field">
            默认轮数
            <input type="number" id="defaultTurns" min="0" max="10" value="3" />
          </span>
        </div>
      </div>
      <div class="preset-row" id="budget-presets">
        <span class="source-label">上下文容量</span>
        <button type="button" class="preset-pill" data-preset="balanced">均衡默认 (8k/15k)</button>
        <button type="button" class="preset-pill" data-preset="compact">紧凑省流 (4k/8k)</button>
        <button type="button" class="preset-pill" data-preset="generous">超大宽裕 (16k/30k)</button>
        <button type="button" class="preset-pill" data-preset="custom">自定义 ▾</button>
      </div>
      <div class="grid custom-budget-grid" id="custom-budget-grid" hidden>
        <label>标准档 · 最新轮上限<input type="number" id="stdLatest" min="500" max="30000" step="100" /></label>
        <label>标准档 · 历史轮上限<input type="number" id="stdOlder" min="300" max="20000" step="100" /></label>
        <label>标准档 · 总上限<input type="number" id="stdTotal" min="1000" max="50000" step="500" /></label>
        <label>深度档 · 最新轮上限<input type="number" id="deepLatest" min="500" max="30000" step="100" /></label>
        <label>深度档 · 历史轮上限<input type="number" id="deepOlder" min="300" max="20000" step="100" /></label>
        <label>深度档 · 总上限<input type="number" id="deepTotal" min="1000" max="50000" step="500" /></label>
      </div>
      <div class="notice" id="config-notice"></div>
      <details class="advanced" id="modeb-fallback-details">
        <summary>🛟 应急外部浏览器兜底（Mode B · 冻结态）</summary>
        <div class="adv-body">
          <label class="inline">
            <input type="checkbox" id="allowAutoFallbackModeB" />
            <span>未开启 19222 端口时自动弹出独立 Chrome 窗口 (Mode B)</span>
          </label>
          <div class="pref-inline-group">
            <span class="pref-field">
              Mode B 分屏
              <select id="leftRatio">
                <option value="0.55">55% : 45%</option>
                <option value="0.5">50% : 50%</option>
                <option value="0.6">60% : 40%</option>
                <option value="0.65">65% : 35%</option>
                <option value="0.45">45% : 55%</option>
              </select>
            </span>
          </div>
          <span class="host-note">默认已关闭自动降级以避免裸开原版应用时意外弹窗；独立窗口 Profile 已统一至 ~/.gemini/hi-gemini/chrome-profile。</span>
        </div>
      </details>
    </section>
  </div>

  <script>${bundledJs.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`;

const launcherHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Hi Gemini</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px 18px;
      background: var(--color-background-primary, #f8fafc);
      color: var(--color-text-primary, #0f172a);
      font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif);
      font-size: 13px;
      line-height: 1.5;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .jump-card {
      width: 100%;
      max-width: 420px;
      background: var(--color-background-secondary, #ffffff);
      border: 1px solid var(--color-border-primary, rgba(15, 23, 42, 0.12));
      border-radius: 14px;
      padding: 18px 20px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    h1 {
      margin: 0;
      font-size: 16px;
      font-weight: 700;
    }
    .badges {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      padding: 2.5px 9px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 600;
      background: var(--color-background-tertiary, rgba(100, 116, 139, 0.14));
      color: var(--color-text-primary, #0f172a);
    }
    .badge.ok {
      background: var(--color-background-success, rgba(16, 185, 129, 0.16));
      color: var(--color-text-success, #047857);
    }
    .badge.warn {
      background: var(--color-background-warning, rgba(245, 158, 11, 0.18));
      color: var(--color-text-warning, #b45309);
    }
    .badge.danger {
      background: var(--color-background-danger, rgba(239, 68, 68, 0.16));
      color: var(--color-text-danger, #b91c1c);
    }
    .badge.badge-btn {
      appearance: none;
      border: 1px solid transparent;
      cursor: pointer;
      font-family: inherit;
    }
    .badge.badge-btn.danger {
      border-color: rgba(239, 68, 68, 0.35);
    }
    .badge.badge-btn:hover {
      filter: brightness(0.95);
    }
    .onboarding-card {
      border: 1px solid rgba(245, 158, 11, 0.42);
      background: var(--color-background-secondary, #ffffff);
    }
    .onboarding-card[hidden] {
      display: none;
    }
    .onb-step {
      border: 1px solid var(--color-border-primary, rgba(15, 23, 42, 0.1));
      background: var(--color-background-primary, #f8fafc);
      border-radius: 10px;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .onb-step[hidden] {
      display: none;
    }
    .onb-step.done {
      border-color: rgba(16, 185, 129, 0.3);
      background: var(--color-background-success, rgba(16, 185, 129, 0.08));
      color: var(--color-text-success, #047857);
      font-weight: 600;
      padding: 7px 11px;
    }
    .onb-step.warn {
      border-color: rgba(245, 158, 11, 0.45);
      background: var(--color-background-warning, rgba(245, 158, 11, 0.1));
    }
    .onb-step-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 12.5px;
      font-weight: 600;
    }
    .onb-step-desc {
      margin: 0;
      font-size: 12px;
      color: var(--color-text-secondary, #475569);
    }
    .onb-tip {
      margin: 0;
      font-size: 11.2px;
      color: var(--color-text-secondary, #64748b);
      line-height: 1.45;
    }
    details.launcher-card {
      padding: 13px 15px;
    }
    details.launcher-card > summary.launcher-card-summary {
      cursor: pointer;
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      user-select: none;
      font-size: 13px;
      font-weight: 600;
    }
    details.launcher-card > summary.launcher-card-summary::-webkit-details-marker {
      display: none;
    }
    .launcher-summary-left {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .launcher-summary-left::before {
      content: '▸';
      font-size: 10px;
      color: var(--color-text-secondary, #64748b);
      transition: transform 120ms ease;
    }
    details.launcher-card[open] > summary.launcher-card-summary .launcher-summary-left::before {
      transform: rotate(90deg);
    }
    .launcher-summary-meta {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--color-text-secondary, #64748b);
    }
    details.launcher-card[open] > .launcher-card-body {
      margin-top: 10px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .url-row {
      display: flex;
      gap: 7px;
      align-items: center;
    }
    .url-input {
      flex: 1;
      min-width: 0;
      padding: 6.5px 9px;
      border-radius: 8px;
      background: var(--color-background-primary, #f8fafc);
      border: 1px solid var(--color-border-primary, rgba(15, 23, 42, 0.16));
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 11.5px;
      color: var(--color-text-primary, #0f172a);
      outline: none;
    }
    .url-input:focus {
      border-color: var(--color-ring-primary, #2563eb);
    }
    .actions {
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .secondary-actions {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      align-items: center;
    }
    .secondary-actions > button {
      flex: 1;
      min-width: 120px;
      font-size: 12px;
      padding: 6px 10px;
    }
    .emergency-row {
      display: flex;
      justify-content: flex-end;
    }
    .emergency-row[hidden] {
      display: none;
    }
    button.link-subtle {
      appearance: none;
      border: none;
      background: transparent;
      color: var(--color-text-secondary, #64748b);
      font-size: 11.5px;
      font-weight: 500;
      padding: 2px 4px;
      text-decoration: underline;
      cursor: pointer;
    }
    button.link-subtle:hover:not(:disabled) {
      color: var(--color-text-primary, #0f172a);
    }
    button.danger {
      background: rgba(239, 68, 68, 0.1);
      color: #b91c1c;
      border-color: rgba(239, 68, 68, 0.28);
    }
    button.danger:hover:not(:disabled) {
      background: rgba(239, 68, 68, 0.18);
    }
    button[hidden] {
      display: none;
    }
    button {
      appearance: none;
      border: 1px solid var(--color-border-primary, rgba(15, 23, 42, 0.14));
      background: var(--color-background-tertiary, rgba(15, 23, 42, 0.06));
      color: var(--color-text-primary, #0f172a);
      border-radius: 8px;
      padding: 7px 12px;
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
    }
    button.primary {
      flex: 1;
      background: #2563eb;
      color: #ffffff;
      border-color: transparent;
    }
    button.primary:hover:not(:disabled) {
      background: #1d4ed8;
    }
    button:disabled {
      opacity: 0.65;
      cursor: wait;
    }
    .notice {
      display: none;
      padding: 7px 10px;
      border-radius: 8px;
      font-size: 12px;
      border-left: 3px solid var(--color-ring-primary, #2563eb);
      background: var(--color-background-info, rgba(59, 130, 246, 0.12));
      color: var(--color-text-info, inherit);
    }
    .notice.show { display: block; }
    .notice.ok {
      border-left-color: #10b981;
      background: var(--color-background-success, rgba(16, 185, 129, 0.14));
      color: var(--color-text-success, inherit);
    }
    .notice.warn {
      border-left-color: #f59e0b;
      background: var(--color-background-warning, rgba(245, 158, 11, 0.16));
      color: var(--color-text-warning, inherit);
    }
    .notice.err {
      border-left-color: #ef4444;
      background: var(--color-background-danger, rgba(239, 68, 68, 0.15));
      color: var(--color-text-danger, inherit);
    }
    .foot-tip {
      margin: 0;
      font-size: 11.5px;
      color: var(--color-text-secondary, #64748b);
    }
    .a11y-alert-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 8px 10px;
      border-radius: 9px;
      border: 1px solid rgba(245, 158, 11, 0.48);
      background: var(--color-background-warning, rgba(245, 158, 11, 0.16));
      color: var(--color-text-warning, #b45309);
      font-size: 12px;
      font-weight: 600;
    }
    .a11y-alert-bar[hidden] {
      display: none;
    }
    .a11y-alert-btn {
      appearance: none;
      border: none;
      background: #d97706;
      color: #ffffff;
      border-radius: 7px;
      padding: 4px 9px;
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .a11y-alert-btn:hover:not(:disabled) {
      background: #b45309;
    }
  </style>
</head>
<body>
  <div class="jump-card">
    <div class="a11y-alert-bar" id="a11y-alert-bar" hidden>
      <span>⚠️ 未授 macOS 辅助权限（高拒答风险）</span>
      <button type="button" class="a11y-alert-btn" id="btn-launcher-a11y">🔑 开启辅助权限</button>
    </div>
    <div class="head">
      <h1>✨ Hi Gemini</h1>
      <button type="button" id="btn-refresh" title="刷新状态">🔄</button>
    </div>
    <div class="badges">
      <span class="badge" id="badge-mode">正在连接…</span>
      <span class="badge" id="badge-conv" hidden></span>
      <span class="badge" id="badge-session">当前会话: —</span>
    </div>
    <div class="url-row">
      <input type="text" id="bind-url-input" class="url-input" placeholder="粘贴 https://gemini.google.com/app/&lt;id&gt; 手动换绑…" />
      <button type="button" id="btn-rebind">🔗 换绑</button>
    </div>
    <div class="notice show info" id="jump-notice">⏳ 正在自动唤醒当前会话绑定的 Gemini 网页…</div>
    <div class="actions">
      <button type="button" class="primary" id="btn-open-gemini">🚀 打开 / 切换至 Gemini 网页</button>
    </div>
    <div class="secondary-actions">
      <button type="button" id="btn-new-session">🆕 换新 Gemini 会话</button>
      <button type="button" class="danger" id="btn-unbind" hidden>⛓️‍💥 解除绑定</button>
    </div>
    <div class="emergency-row" id="mode-b-row" hidden>
      <button type="button" class="link-subtle" id="btn-open-mode-b" hidden>🌐 临时使用外部浏览器 (Mode B)</button>
    </div>
    <p class="foot-tip">全局启动器配置、守护进程管理与上下文预算请从左侧边栏 <strong>Hi Gemini</strong> 打开。</p>
  </div>
  <script>${bundledLauncherJs.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`;

fs.mkdirSync(DIST_DIR, { recursive: true });
fs.writeFileSync(OUT_HTML, html, 'utf8');
fs.writeFileSync(OUT_LAUNCHER_HTML, launcherHtml, 'utf8');
console.log(`Built MCP App HTML: ${OUT_HTML} (${Buffer.byteLength(html, 'utf8')} bytes)`);
console.log(`Built MCP Launcher HTML: ${OUT_LAUNCHER_HTML} (${Buffer.byteLength(launcherHtml, 'utf8')} bytes)`);
