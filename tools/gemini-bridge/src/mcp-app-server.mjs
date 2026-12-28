#!/usr/bin/env node
/**
 * Antigravity 2.0 Native MCP App Server for Hi Gemini.
 * Provides a zero-quota side-pane & global sidebar control console for:
 *  - Singleton daemon start / focus (auto-opens bound Gemini URL in built-in browser)
 *  - Debug Port desktop launcher generation (imports existing No-TUN.app env vars)
 *  - Dynamic context budget & SessionStart auto-start configuration
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  getDaemonStatus,
  restartDaemon,
  stopDaemon,
  triggerDaemonFocus,
} from './daemon-manager.mjs';
import {
  detectHostAppPath,
  generateDebugLauncher,
  inspectMacAppBundle,
  parseExistingLauncher,
  pickLauncherFile,
  removeOrRestoreLauncher,
  scanLauncherSources,
} from './launcher-generator.mjs';
import {
  clearGlobalSessionBinding,
  extractChatIdFromUrl,
  findGlobalBindingByChatId,
  getBridgePaths,
  getGlobalBridgePaths,
  getGlobalSessionBinding,
  getSessionBinding,
  inferTranscriptPathForConversation,
  listGlobalSessionBindings,
  listSessionBindings,
  readActiveSession,
  readGlobalSessions,
  readJsonSafe,
  setGlobalSessionBinding,
  shortId,
  writeJsonAtomic,
} from './session-store.mjs';

import { detectLiveAntigravityConversation } from './mode-resolver.mjs';
import { checkAccessibilityPermission, requestAccessibilityPermission } from './clipboard-helper.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BRIDGE_ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(BRIDGE_ROOT, 'config', 'bridge.config.json');
const APP_HTML_PATH = path.join(BRIDGE_ROOT, 'mcp-app', 'dist', 'app.html');
const LAUNCHER_HTML_PATH = path.join(BRIDGE_ROOT, 'mcp-app', 'dist', 'launcher.html');
const APP_URI = 'ui://hi-gemini/console.html';
const LAUNCHER_URI = 'ui://hi-gemini/launcher.html';

function resolveLatestActiveSession() {
  const wsActive = readActiveSession(WORKSPACE_ROOT);
  const globalState = readGlobalSessions();
  const globalLatest = globalState.lastActiveConversationId
    ? globalState.sessions[globalState.lastActiveConversationId] || null
    : null;
  if (globalLatest?.conversationId && wsActive?.conversationId) {
    return (globalLatest.updatedAt || 0) >= (wsActive.updatedAt || 0) ? globalLatest : wsActive;
  }
  return globalLatest || wsActive || null;
}

function parseWorkspaceArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--workspace' && argv[i + 1]) {
      return path.resolve(argv[i + 1]);
    }
    if (argv[i].startsWith('--workspace=')) {
      return path.resolve(argv[i].slice('--workspace='.length));
    }
  }
  return path.resolve(BRIDGE_ROOT, '../..');
}

const WORKSPACE_ROOT = parseWorkspaceArg(process.argv.slice(2));
const AUTOSTART_DISABLED_FILE = getGlobalBridgePaths().autostartDisabledPath;
const LEGACY_AUTOSTART_DISABLED_FILE = path.join(getBridgePaths(WORKSPACE_ROOT).bridgeDir, 'autostart.disabled');

function isAutoStartEnabled() {
  return !fs.existsSync(AUTOSTART_DISABLED_FILE) && !fs.existsSync(LEGACY_AUTOSTART_DISABLED_FILE);
}

function readBridgeConfig() {
  return readJsonSafe(CONFIG_PATH, {
    controlPort: 19224,
    modeA: { host: '127.0.0.1', port: 19222, probeTimeoutMs: 800 },
    modeB: { host: '127.0.0.1', port: 19223, appUrl: 'https://gemini.google.com/app' },
    tiling: { leftRatio: 0.55, rightRatio: 0.45 },
    transcript: { defaultTurns: 3, budgets: {} },
  });
}

function scanDesktopLaunchers() {
  const results = [];
  const desktopDir = path.join(os.homedir(), 'Desktop');
  try {
    if (!fs.existsSync(desktopDir)) return results;
    for (const entry of fs.readdirSync(desktopDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith('.app') && /antigravity/i.test(entry.name)) {
        results.push({ name: entry.name, path: path.join(desktopDir, entry.name) });
      }
    }
  } catch {
    // Non-fatal if Desktop access is restricted
  }
  return results;
}

function buildSessionRecord(conversationId, { workspaceName = '', source = 'explicit' } = {}) {
  const id = String(conversationId || '').trim();
  if (!id) return null;
  const globalState = readGlobalSessions();
  const known = globalState.sessions[id] || null;
  const globalBinding = getGlobalSessionBinding(id);
  const wsRoot = known?.workspaceRoot || globalBinding?.workspaceRoot || '';
  const wsName = workspaceName || known?.workspaceName || (wsRoot ? path.basename(wsRoot) : '');
  const transcriptPath = known?.transcriptPath
    || globalBinding?.transcriptPath
    || inferTranscriptPathForConversation(id);
  return {
    conversationId: id,
    transcriptPath,
    workspaceRoot: wsRoot || WORKSPACE_ROOT,
    workspaceName: wsName,
    source,
    updatedAt: known?.updatedAt || Date.now(),
  };
}

/**
 * Resolves the strictly scoped owning conversation for a right side-pane Hi Gemini card.
 * Priority: explicit pinned ID -> live Mode A CDP /c/<id> workbench URL -> hook fallback.
 */
async function resolveScopedSession({ explicitConversationId = '', config = null } = {}) {
  const explicit = String(explicitConversationId || '').trim();
  if (explicit) {
    return buildSessionRecord(explicit, { source: 'pinned' });
  }
  const cfg = config || readBridgeConfig();
  const live = await detectLiveAntigravityConversation(
    cfg.modeA?.host || '127.0.0.1',
    cfg.modeA?.port || 19222,
    500
  );
  if (live?.conversationId) {
    return buildSessionRecord(live.conversationId, {
      workspaceName: live.workspaceName || '',
      source: 'live_cdp',
    });
  }
  const fallback = resolveLatestActiveSession();
  if (fallback?.conversationId) {
    return {
      ...fallback,
      workspaceName: fallback.workspaceName || (fallback.workspaceRoot ? path.basename(fallback.workspaceRoot) : ''),
      source: 'hook_fallback',
    };
  }
  return null;
}

function buildLauncherHint(debugPort) {
  try {
    const scan = scanLauncherSources({ debugPort });
    const injectedWrapper = (scan.sources || []).find((s) => s && s.kind === 'wrapper' && s.isInjected && s.parsedPort === debugPort);
    if (injectedWrapper) {
      return { injected: true, launcherName: injectedWrapper.name || '', debugPort };
    }
    for (const target of Object.values(scan.generatedTargets || {})) {
      if (target && target.exists && target.parsedPort === debugPort) {
        return { injected: true, launcherName: path.basename(target.path || ''), debugPort };
      }
    }
  } catch {}
  return { injected: false, launcherName: '', debugPort };
}

/**
 * Returns strictly isolated state for the right side-pane launcher card:
 * ONLY the owning conversation's session & binding — never leaks other conversations' bindings.
 */
async function collectScopedLauncherState({ conversationId = '', forceRefresh = false } = {}) {
  const config = readBridgeConfig();
  const debugPort = config.modeA?.port || 19222;
  const [status, activeSession, accessibility] = await Promise.all([
    getDaemonStatus(WORKSPACE_ROOT, config),
    resolveScopedSession({ explicitConversationId: conversationId, config }),
    checkAccessibilityPermission({ forceRefresh }),
  ]);
  const activeWsRoot = activeSession?.workspaceRoot || WORKSPACE_ROOT;
  const binding = activeSession?.conversationId
    ? (getGlobalSessionBinding(activeSession.conversationId) || getSessionBinding(activeWsRoot, activeSession.conversationId))
    : null;
  const launcherHint = buildLauncherHint(debugPort);

  return {
    workspaceRoot: activeWsRoot,
    status,
    accessibility,
    launcherHint,
    activeSession,
    binding,
    sessionSource: activeSession?.source || 'none',
    config,
  };
}

function mergeBindingsList(activeSession, binding) {
  const map = new Map();
  for (const item of [...listGlobalSessionBindings(), ...listSessionBindings(WORKSPACE_ROOT)]) {
    if (!item?.conversationId) continue;
    const prev = map.get(item.conversationId);
    if (!prev || (item.updatedAt || 0) >= (prev.updatedAt || 0)) {
      map.set(item.conversationId, item);
    }
  }
  if (activeSession?.conversationId && binding?.url && !map.has(activeSession.conversationId)) {
    map.set(activeSession.conversationId, {
      conversationId: activeSession.conversationId,
      shortId: shortId(activeSession.conversationId, 6),
      ...binding,
    });
  }
  return Array.from(map.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

async function collectFullState({ forceRefresh = false } = {}) {
  const config = readBridgeConfig();
  const [status, accessibility] = await Promise.all([
    getDaemonStatus(WORKSPACE_ROOT, config),
    checkAccessibilityPermission({ forceRefresh }),
  ]);
  const activeSession = resolveLatestActiveSession();
  const activeWsRoot = activeSession?.workspaceRoot || WORKSPACE_ROOT;
  const binding = activeSession?.conversationId
    ? (getGlobalSessionBinding(activeSession.conversationId) || getSessionBinding(activeWsRoot, activeSession.conversationId))
    : null;
  const bindings = mergeBindingsList(activeSession, binding);
  const debugPort = config.modeA?.port || 19222;
  const launcherScan = scanLauncherSources({ debugPort });
  const detectedLaunchers = launcherScan.sources
    .filter((s) => s.kind === 'wrapper')
    .map((s) => ({ name: s.name, path: s.path }));
  const autoStartEnabled = isAutoStartEnabled();

  return {
    workspaceRoot: WORKSPACE_ROOT,
    hostAppPath: launcherScan.hostAppPath || detectHostAppPath(),
    detectedLaunchers: detectedLaunchers.length > 0 ? detectedLaunchers : scanDesktopLaunchers(),
    launcherScan,
    status,
    accessibility,
    activeSession,
    binding,
    bindings,
    autoStartEnabled,
    config,
  };
}

function appResult(data) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

const server = new McpServer({
  name: 'hi-gemini',
  version: '2.5.0',
});

// UI Resource (single self-contained HTML bundled by scripts/build-mcp-app.mjs)
server.resource(
  'hi-gemini-console',
  APP_URI,
  {
    description: 'Hi Gemini native Antigravity 2.0 control console',
    mimeType: 'text/html;profile=mcp-app',
    _meta: { ui: { prefersBorder: false } },
  },
  async () => {
    const htmlPath = process.env.GEMINI_BRIDGE_APP_HTML || APP_HTML_PATH;
    const html = fs.existsSync(htmlPath)
      ? fs.readFileSync(htmlPath, 'utf8')
      : '<!DOCTYPE html><html><body><p>app.html not built. Run npm --prefix tools/gemini-bridge run build:mcp-app</p></body></html>';
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: html,
        },
      ],
    };
  }
);

// UI Resource 2: Ultra-slim session direct-launch card for right side pane (`aux_pane`)
server.resource(
  'hi-gemini-launcher',
  LAUNCHER_URI,
  {
    description: 'Hi Gemini side-pane session direct-launch card',
    mimeType: 'text/html;profile=mcp-app',
    _meta: { ui: { prefersBorder: false } },
  },
  async () => {
    const htmlPath = process.env.GEMINI_BRIDGE_LAUNCHER_HTML || LAUNCHER_HTML_PATH;
    const html = fs.existsSync(htmlPath)
      ? fs.readFileSync(htmlPath, 'utf8')
      : '<!DOCTYPE html><html><body><p>launcher.html not built. Run npm --prefix tools/gemini-bridge run build:mcp-app</p></body></html>';
    return {
      contents: [
        {
          uri: LAUNCHER_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: html,
        },
      ],
    };
  }
);

// Entrypoint 1: Right side pane "+" menu & /hi-gemini skill -> instant session direct-launch
server.registerTool(
  'open_hi_gemini',
  {
    title: 'Hi Gemini',
    description: 'Auto-start the Hi Gemini daemon and immediately open the current conversation bound Gemini Web tab in the right side pane.',
    inputSchema: {
      autoLaunch: z.boolean().optional(),
    },
    _meta: {
      ui: { resourceUri: LAUNCHER_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Hi Gemini' },
        ],
      },
    },
  },
  async ({ autoLaunch = true } = {}) => {
    const config = readBridgeConfig();
    const scoped = await resolveScopedSession({ config });
    let autoLaunchResult = null;
    if (autoLaunch !== false) {
      const focusRes = await triggerDaemonFocus(scoped?.workspaceRoot || WORKSPACE_ROOT, config, {
        conversationId: scoped?.conversationId || '',
      }).catch((err) => ({
        ok: false,
        error: err?.message || String(err),
      }));
      autoLaunchResult = {
        ...focusRes,
        desiredUrl: focusRes.desiredUrl || focusRes.url || config.modeB?.appUrl || 'https://gemini.google.com/app',
        autoOpenBrowser: Boolean(focusRes.ok && !focusRes.waitingModeA && focusRes.mode !== 'B'),
      };
    }

    const state = await collectScopedLauncherState({ conversationId: scoped?.conversationId || '' });
    const statusText = state.status.running
      ? `Running (${state.status.modeLabel || `Mode ${state.status.mode}`}, PID ${state.status.pid})`
      : 'Stopped';
    const launchText = autoLaunchResult
      ? (autoLaunchResult.ok ? ` Auto-launched -> ${autoLaunchResult.desiredUrl}.` : ` Auto-launch failed: ${autoLaunchResult.error || 'unknown'}.`)
      : '';
    return {
      content: [{ type: 'text', text: `Hi Gemini ready. Daemon: ${statusText}.${launchText}` }],
      structuredContent: {
        ...state,
        ...(autoLaunchResult ? { autoLaunchResult } : {}),
      },
    };
  }
);

// Entrypoint 2: Left global sidebar -> full Hi Gemini settings console (never auto-launches browser)
server.registerTool(
  'open_hi_gemini_settings',
  {
    title: 'Hi Gemini',
    description: 'Open the full Hi Gemini global settings console (launcher setup, daemon controls, and context budget preferences).',
    inputSchema: {},
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'global', title: 'Hi Gemini' },
        ],
      },
    },
  },
  async () => {
    const state = await collectFullState();
    const statusText = state.status.running
      ? `Running (${state.status.modeLabel || `Mode ${state.status.mode}`}, PID ${state.status.pid})`
      : 'Stopped';
    return {
      content: [{ type: 'text', text: `Hi Gemini settings ready. Daemon: ${statusText}.` }],
      structuredContent: state,
    };
  }
);

// --- App-only tools (zero model quota; hidden from model) ---
const APP_ONLY = { ui: { visibility: ['app'] } };

server.registerTool(
  'bridge_get_state',
  {
    title: 'Get Bridge State',
    inputSchema: {
      conversationId: z.string().optional(),
      scope: z.enum(['session', 'global']).optional(),
      forceRefresh: z.boolean().optional(),
    },
    _meta: APP_ONLY,
  },
  async ({ conversationId, scope, forceRefresh = false } = {}) => {
    if (scope === 'session' || (typeof conversationId === 'string' && conversationId.trim().length > 0)) {
      return appResult(await collectScopedLauncherState({ conversationId: conversationId || '', forceRefresh }));
    }
    return appResult(await collectFullState({ forceRefresh }));
  }
);

server.registerTool(
  'bridge_request_accessibility',
  {
    title: 'Request macOS Accessibility Permission',
    inputSchema: {},
    _meta: APP_ONLY,
  },
  async () => {
    const res = await requestAccessibilityPermission();
    return appResult({
      ok: true,
      ...res,
      accessibility: { supported: Boolean(res.supported), trusted: Boolean(res.trusted) },
    });
  }
);

server.registerTool(
  'bridge_start_or_focus',
  {
    title: 'Start or Focus Hi Gemini',
    inputSchema: {
      forceModeB: z.boolean().optional(),
      conversationId: z.string().optional(),
    },
    _meta: APP_ONLY,
  },
  async ({ forceModeB = false, conversationId } = {}) => {
    const config = readBridgeConfig();
    const scoped = await resolveScopedSession({ explicitConversationId: conversationId || '', config });
    const res = await triggerDaemonFocus(scoped?.workspaceRoot || WORKSPACE_ROOT, config, {
      conversationId: scoped?.conversationId || '',
      forceModeB: Boolean(forceModeB),
    });
    if (!res.ok) {
      return {
        isError: true,
        content: [{ type: 'text', text: res.error || 'Failed to start or focus Hi Gemini' }],
      };
    }
    return appResult({
      ...res,
      desiredUrl: res.desiredUrl || res.url || 'https://gemini.google.com/app',
    });
  }
);

server.registerTool(
  'bridge_restart_daemon',
  { title: 'Restart Bridge Daemon', inputSchema: {}, _meta: APP_ONLY },
  async () => {
    const config = readBridgeConfig();
    const res = await restartDaemon(WORKSPACE_ROOT, config);
    if (!res.ok) {
      return {
        isError: true,
        content: [{ type: 'text', text: res.error || 'Failed to restart daemon' }],
      };
    }
    return appResult({
      ...res,
      desiredUrl: res.desiredUrl || res.url || 'https://gemini.google.com/app',
    });
  }
);

server.registerTool(
  'bridge_stop_daemon',
  { title: 'Stop Bridge Daemon', inputSchema: {}, _meta: APP_ONLY },
  async () => {
    const config = readBridgeConfig();
    return appResult(await stopDaemon(WORKSPACE_ROOT, config));
  }
);

server.registerTool(
  'bridge_import_launcher',
  {
    title: 'Import Existing Launcher',
    inputSchema: { launcherPath: z.string() },
    _meta: APP_ONLY,
  },
  async ({ launcherPath }) => {
    const parsed = parseExistingLauncher(launcherPath);
    return appResult(parsed);
  }
);

server.registerTool(
  'bridge_generate_launcher',
  {
    title: 'Generate Debug Launcher',
    inputSchema: {
      writeMode: z.enum(['in-place', 'create-new']).optional(),
      targetPath: z.string().optional(),
      hostAppPath: z.string().optional(),
      debugPort: z.number().int().min(1024).max(65535).optional(),
      appName: z.string().optional(),
      destination: z.string().optional(),
      envVars: z.array(z.object({ key: z.string(), value: z.string() })).optional(),
      extraArgs: z.array(z.string()).optional(),
    },
    _meta: APP_ONLY,
  },
  async (params) => {
    const res = await generateDebugLauncher(params);
    return appResult({
      ...res,
      desiredUrl: res.desiredUrl || res.url || 'https://gemini.google.com/app',
    });
  }
);

server.registerTool(
  'bridge_remove_or_restore_launcher',
  {
    title: 'Remove or Restore Launcher',
    inputSchema: {
      mode: z.enum(['remove', 'restore']),
      targetPath: z.string(),
      debugPort: z.number().int().min(1024).max(65535).optional(),
    },
    _meta: APP_ONLY,
  },
  async (params) => {
    const res = await removeOrRestoreLauncher(params);
    return appResult(res);
  }
);

server.registerTool(
  'bridge_pick_launcher_file',
  {
    title: 'Pick Launcher or Host App',
    inputSchema: {},
    _meta: APP_ONLY,
  },
  async () => {
    const pick = await pickLauncherFile();
    if (!pick.ok || !pick.path) return appResult(pick);
    const info = process.platform === 'darwin' ? inspectMacAppBundle(pick.path) : { isLightweightWrapper: false, isHiGeminiGenerated: false, hasBackup: false };
    let parsed = null;
    if (info.isLightweightWrapper) {
      try {
        parsed = parseExistingLauncher(pick.path);
      } catch {
        parsed = null;
      }
    }
    return appResult({
      ok: true,
      path: pick.path,
      name: path.basename(pick.path),
      isWrapper: info.isLightweightWrapper,
      isHiGeminiGenerated: info.isHiGeminiGenerated,
      hasBackup: info.hasBackup,
      parsed,
    });
  }
);

server.registerTool(
  'bridge_set_binding',
  {
    title: 'Set Session Binding',
    inputSchema: {
      conversationId: z.string().optional(),
      url: z.string(),
    },
    _meta: APP_ONLY,
  },
  async ({ conversationId, url }) => {
    const config = readBridgeConfig();
    const scoped = await resolveScopedSession({ explicitConversationId: conversationId || '', config });
    const targetConvId = scoped?.conversationId || '';
    if (!targetConvId) {
      return {
        isError: true,
        content: [{ type: 'text', text: '尚未检测到活跃反重力会话，请先在会话内发一条消息。' }],
      };
    }
    const trimmedUrl = String(url || '').trim();
    const chatId = extractChatIdFromUrl(trimmedUrl);
    if (!chatId) {
      return {
        isError: true,
        content: [{ type: 'text', text: '请输入有效的 Gemini 会话链接（格式如 https://gemini.google.com/app/<id>）' }],
      };
    }
    const prevOwner = findGlobalBindingByChatId(chatId);
    const transferredFrom = prevOwner && prevOwner.conversationId !== targetConvId
      ? shortId(prevOwner.conversationId, 6)
      : '';
    const targetWsRoot = scoped?.workspaceRoot || WORKSPACE_ROOT;
    const targetTranscript = scoped?.transcriptPath || inferTranscriptPathForConversation(targetConvId);
    setGlobalSessionBinding(targetConvId, trimmedUrl, {
      chatId,
      transcriptPath: targetTranscript,
      workspaceRoot: targetWsRoot,
    });
    const note = transferredFrom
      ? `（已从旧会话 #${transferredFrom} 迁移 1:1 归属）`
      : '';
    return appResult({
      ok: true,
      conversationId: targetConvId,
      url: trimmedUrl,
      chatId,
      transferredFrom,
      message: `🔗 已绑定至专属 Gemini 会话 (${chatId.slice(0, 6)})${note}`,
    });
  }
);

server.registerTool(
  'bridge_clear_binding',
  {
    title: 'Clear Session Binding',
    inputSchema: { conversationId: z.string().optional() },
    _meta: APP_ONLY,
  },
  async ({ conversationId }) => {
    const config = readBridgeConfig();
    const scoped = await resolveScopedSession({ explicitConversationId: conversationId || '', config });
    const targetConvId = scoped?.conversationId || '';
    if (!targetConvId) {
      return appResult({ ok: true, removed: false, conversationId: '' });
    }
    const removed = clearGlobalSessionBinding(targetConvId, scoped?.workspaceRoot || WORKSPACE_ROOT);
    return appResult({ ok: true, removed, conversationId: targetConvId });
  }
);

server.registerTool(
  'bridge_save_config',
  {
    title: 'Save Bridge Config',
    inputSchema: {
      autoStartEnabled: z.boolean().optional(),
      allowAutoFallbackModeB: z.boolean().optional(),
      modeAPort: z.number().int().min(1024).max(65535).optional(),
      defaultTurns: z.number().int().min(0).max(10).optional(),
      leftRatio: z.number().min(0.2).max(0.8).optional(),
      rightRatio: z.number().min(0.2).max(0.8).optional(),
      budgets: z
        .object({
          standard: z
            .object({
              latestTurnChars: z.number().int().optional(),
              olderTurnChars: z.number().int().optional(),
              totalMaxChars: z.number().int().optional(),
            })
            .optional(),
          deep: z
            .object({
              latestTurnChars: z.number().int().optional(),
              olderTurnChars: z.number().int().optional(),
              totalMaxChars: z.number().int().optional(),
            })
            .optional(),
        })
        .optional(),
    },
    _meta: APP_ONLY,
  },
  async (params) => {
    const cfg = readBridgeConfig();
    if (typeof params.allowAutoFallbackModeB === 'boolean') {
      cfg.allowAutoFallbackModeB = params.allowAutoFallbackModeB;
    }
    if (params.modeAPort) {
      cfg.modeA = { ...(cfg.modeA || {}), port: params.modeAPort };
    }
    if (params.leftRatio !== undefined) {
      cfg.tiling = {
        ...(cfg.tiling || {}),
        leftRatio: params.leftRatio,
        rightRatio: params.rightRatio ?? Number((1 - params.leftRatio).toFixed(2)),
      };
    }
    cfg.transcript = {
      ...(cfg.transcript || {}),
      defaultTurns: params.defaultTurns ?? cfg.transcript?.defaultTurns ?? 3,
      budgets: {
        ...(cfg.transcript?.budgets || {}),
        standard: {
          ...(cfg.transcript?.budgets?.standard || {}),
          ...(params.budgets?.standard || {}),
        },
        deep: {
          ...(cfg.transcript?.budgets?.deep || {}),
          ...(params.budgets?.deep || {}),
        },
      },
    };
    writeJsonAtomic(CONFIG_PATH, cfg);

    if (typeof params.autoStartEnabled === 'boolean') {
      fs.mkdirSync(path.dirname(AUTOSTART_DISABLED_FILE), { recursive: true });
      if (params.autoStartEnabled) {
        if (fs.existsSync(AUTOSTART_DISABLED_FILE)) fs.unlinkSync(AUTOSTART_DISABLED_FILE);
        if (fs.existsSync(LEGACY_AUTOSTART_DISABLED_FILE)) {
          try { fs.unlinkSync(LEGACY_AUTOSTART_DISABLED_FILE); } catch {}
        }
      } else {
        fs.writeFileSync(AUTOSTART_DISABLED_FILE, 'disabled\n', 'utf8');
      }
    }

    return appResult({ ok: true, config: cfg, autoStartEnabled: isAutoStartEnabled() });
  }
);

server.registerTool(
  'bridge_read_logs',
  {
    title: 'Read Bridge Logs',
    inputSchema: { maxLines: z.number().int().min(10).max(500).optional() },
    _meta: APP_ONLY,
  },
  async ({ maxLines = 80 }) => {
    const globalPaths = getGlobalBridgePaths();
    const legacyPaths = getBridgePaths(WORKSPACE_ROOT);
    const logPath = fs.existsSync(globalPaths.logPath) ? globalPaths.logPath : legacyPaths.bridgeLogPath;
    const debugPath = fs.existsSync(globalPaths.lastSendDebugPath) ? globalPaths.lastSendDebugPath : legacyPaths.lastSendDebugPath;
    let logTail = '';
    try {
      if (fs.existsSync(logPath)) {
        const lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/);
        logTail = lines.slice(-maxLines).join('\n').trim();
      }
    } catch {}
    const lastSendDebug = readJsonSafe(debugPath, null);
    return appResult({ logTail, lastSendDebug });
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
