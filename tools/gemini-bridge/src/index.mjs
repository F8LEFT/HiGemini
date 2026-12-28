import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  appendBridgeLog,
  clearGlobalSessionBinding,
  extractChatIdFromUrl,
  findBindingByChatId,
  findGlobalBindingByChatId,
  getBridgePaths,
  getGlobalBridgePaths,
  getGlobalSessionBinding,
  getSessionBinding,
  inferTranscriptPathForConversation,
  listRecentGlobalSessions,
  migrateWorkspaceBindingsToGlobal,
  readActiveSession,
  readGlobalSessions,
  readJsonSafe,
  resolveEffectivePartnerSkill,
  setGlobalSessionBinding,
  setGlobalSessionColdStartDismissed,
  setWorkspacePartnerSkill,
  shortId,
  writeJsonAtomic,
} from './session-store.mjs';
import { probeDaemonHealth } from './daemon-manager.mjs';
import {
  collectBrowserPages,
  extractConversationIdFromAntigravityUrl,
  extractWorkspaceNameFromAntigravityTitle,
  findChromiumBinary,
  isAntigravityWorkbenchUrl,
  isGeminiUrl,
  pickAntigravityPage,
  probeCdp,
  resolveModeAndConnect,
} from './mode-resolver.mjs';
import { tileWindows } from './window-tiler.mjs';
import { checkAccessibilityPermission, readClipboardSnapshot, requestAccessibilityPermission, triggerOsPasteShortcut } from './clipboard-helper.mjs';
import { formatTurnsForPrompt, listRecentTurnCandidates, readRecentTurns } from './transcript-parser.mjs';
import { ensureHudOnPage, isHudMounted, loadHudBundle, pushProgress, pushStateUpdate } from './hud-injector.mjs';
import { navigateToNewGeminiChat, sendToGemini } from './gemini-sender.mjs';
import { harvestLatestResponse } from './gemini-harvester.mjs';
import { deliverHandoff } from './antigravity-injector.mjs';
import { listSmartWorkspaceFiles } from './workspace-bundler.mjs';
import { classifyChangedFilesByManifest, loadWorkspaceSddManifest, normalizePartnerSkillName } from './sdd-manifest-schema.mjs';
import { createSddInitAttachmentFile, buildSddInitPayload } from './repo-inspector.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_DIR = path.resolve(__dirname, '../config');

export function resolveDefaultWorkspaceRoot() {
  return path.resolve(__dirname, '../../..');
}

export function loadConfigs() {
  const config = readJsonSafe(path.join(CONFIG_DIR, 'bridge.config.json'));
  const selectors = readJsonSafe(path.join(CONFIG_DIR, 'selectors.json'));
  const promptsConfig = readJsonSafe(path.join(CONFIG_DIR, 'prompts.json'));
  if (!config || !selectors || !promptsConfig) {
    throw new Error(`Missing or invalid config files in ${CONFIG_DIR}`);
  }
  return { config, selectors, promptsConfig };
}

export function createPageOperationGuard() {
  const activeOps = new WeakMap();
  return {
    getActiveOp(page) {
      return page ? (activeOps.get(page) || null) : null;
    },
    async runExclusive(page, opType, fn) {
      if (page && activeOps.has(page)) {
        const current = activeOps.get(page);
        const label = current === 'send' ? '发送' : (current === 'harvest' ? '收割回传' : current);
        throw new Error(`当前标签页正在执行${label}操作，请等待完成后再试`);
      }
      if (page) activeOps.set(page, opType);
      try {
        return await fn();
      } finally {
        if (page && activeOps.get(page) === opType) {
          activeOps.delete(page);
        }
      }
    },
  };
}

const pagePinnedSessions = new WeakMap();

function getLiveAntigravityConversation(runtime) {
  if (!runtime || runtime.mode !== 'A') return null;
  const candidates = [];
  if (runtime.antigravityPage && !runtime.antigravityPage.isClosed()) {
    candidates.push(runtime.antigravityPage);
  }
  if (runtime.browser && (typeof runtime.browser.isConnected !== 'function' || runtime.browser.isConnected())) {
    for (const p of collectBrowserPages(runtime.browser)) {
      if (p !== runtime.antigravityPage && !p.isClosed()) candidates.push(p);
    }
  }
  for (const p of candidates) {
    const url = p.url() || '';
    const conversationId = extractConversationIdFromAntigravityUrl(url);
    if (conversationId) {
      return {
        conversationId,
        workspaceName: '',
        url,
      };
    }
  }
  return null;
}

function getSessionRecordById(defaultWorkspaceRoot, conversationId, liveHint = null) {
  if (!conversationId) return null;
  const { sessions } = readGlobalSessions();
  const s = sessions[conversationId];
  const globalBinding = getGlobalSessionBinding(conversationId);
  const wsRoot = s?.workspaceRoot || globalBinding?.workspaceRoot || defaultWorkspaceRoot;
  const binding = globalBinding || getSessionBinding(wsRoot, conversationId);
  const wsActive = readActiveSession(wsRoot);
  if (s || binding) {
    return {
      conversationId,
      transcriptPath: s?.transcriptPath
        || binding?.transcriptPath
        || (wsActive?.conversationId === conversationId ? wsActive.transcriptPath : '')
        || inferTranscriptPathForConversation(conversationId),
      workspaceRoot: wsRoot,
      workspaceName: s?.workspaceName || liveHint?.workspaceName || path.basename(wsRoot),
      binding,
    };
  }
  if (wsActive?.conversationId === conversationId) {
    return {
      conversationId,
      transcriptPath: wsActive.transcriptPath || inferTranscriptPathForConversation(conversationId),
      workspaceRoot: wsActive.workspaceRoot || defaultWorkspaceRoot,
      workspaceName: liveHint?.workspaceName || path.basename(wsActive.workspaceRoot || defaultWorkspaceRoot),
      binding: getSessionBinding(wsActive.workspaceRoot || defaultWorkspaceRoot, conversationId),
    };
  }
  // Live Antigravity conversation with no hook record yet (brand-new or just switched to)
  if (liveHint && liveHint.conversationId === conversationId) {
    return {
      conversationId,
      transcriptPath: inferTranscriptPathForConversation(conversationId),
      workspaceRoot: defaultWorkspaceRoot,
      workspaceName: liveHint.workspaceName || '',
      binding: null,
    };
  }
  return null;
}

function resolveSessionForPage(defaultWorkspaceRoot, page, explicitUrl = '', openPages = [], liveHint = null) {
  const pageUrl = explicitUrl || (page && !page.isClosed() ? page.url() : '');
  const chatId = extractChatIdFromUrl(pageUrl);

  // 1. If the tab URL has a chatId owned by a binding, lock this tab strictly to that owner.
  if (chatId) {
    const matched = findGlobalBindingByChatId(chatId) || findBindingByChatId(defaultWorkspaceRoot, chatId);
    if (matched) {
      if (page) pagePinnedSessions.set(page, matched.conversationId);
      const wsRoot = matched.workspaceRoot || defaultWorkspaceRoot;
      const { sessions } = readGlobalSessions();
      const s = sessions[matched.conversationId];
      const wsActive = readActiveSession(wsRoot);
      return {
        conversationId: matched.conversationId,
        transcriptPath: matched.transcriptPath
          || s?.transcriptPath
          || (wsActive?.conversationId === matched.conversationId ? wsActive.transcriptPath : '')
          || inferTranscriptPathForConversation(matched.conversationId),
        workspaceRoot: wsRoot,
        workspaceName: s?.workspaceName || path.basename(wsRoot),
        binding: matched,
        source: 'page_binding',
        isLockedToPage: true,
      };
    }
  }

  // 2. For unbound tabs, honor any existing per-tab pin so background hooks never hijack it.
  if (page && pagePinnedSessions.has(page)) {
    const pinnedId = pagePinnedSessions.get(page);
    const rec = getSessionRecordById(defaultWorkspaceRoot, pinnedId, liveHint);
    if (rec) {
      return {
        ...rec,
        workspaceName: rec.workspaceName || path.basename(rec.workspaceRoot || defaultWorkspaceRoot),
        source: 'page_pin',
        isLockedToPage: false,
      };
    }
  }

  // 3. Brand new unpinned tab: prefer the live visible Antigravity UI conversation strictly (Mode A).
  if (liveHint?.conversationId) {
    if (page) pagePinnedSessions.set(page, liveHint.conversationId);
    const rec = getSessionRecordById(defaultWorkspaceRoot, liveHint.conversationId, liveHint);
    if (rec) {
      return {
        ...rec,
        workspaceName: rec.workspaceName || liveHint.workspaceName || path.basename(rec.workspaceRoot || defaultWorkspaceRoot),
        source: 'live_cdp',
        isLockedToPage: false,
      };
    }
  }

  // 4. Fallback (e.g. Mode B where Antigravity workbench URL isn't in CDP): newest global session not already open.
  const openBoundChatIds = new Set(
    openPages
      .filter((other) => other && other !== page && !other.isClosed())
      .map((other) => extractChatIdFromUrl(other.url()))
      .filter(Boolean)
  );
  const recent = listRecentGlobalSessions(20);
  const preferredUnbound = recent.find((s) => !s.boundChatId && !openBoundChatIds.has(s.boundChatId));
  const preferredUnopened = recent.find((s) => !s.boundChatId || !openBoundChatIds.has(s.boundChatId));
  const globalState = readGlobalSessions();
  const wsActive = readActiveSession(defaultWorkspaceRoot);

  const chosenId = preferredUnbound?.conversationId
    || preferredUnopened?.conversationId
    || globalState.lastActiveConversationId
    || wsActive?.conversationId
    || '';

  if (chosenId) {
    if (page) pagePinnedSessions.set(page, chosenId);
    const rec = getSessionRecordById(defaultWorkspaceRoot, chosenId, liveHint);
    if (rec) {
      return {
        ...rec,
        workspaceName: rec.workspaceName || path.basename(rec.workspaceRoot || defaultWorkspaceRoot),
        source: 'auto_pin',
        isLockedToPage: false,
      };
    }
  }

  return {
    conversationId: '',
    transcriptPath: '',
    workspaceRoot: defaultWorkspaceRoot,
    workspaceName: path.basename(defaultWorkspaceRoot),
    binding: null,
    source: 'none',
    isLockedToPage: false,
  };
}

const RISK_CATEGORY_LABELS = {
  l4Constitution: 'L4宪章',
  pureCoreDomain: '核心域',
  contracts: '契约',
  migrations: '迁移',
};

function buildHudSddSummary(targetWsRoot, sentBundleKeys = [], preloaded = null) {
  const loaded = preloaded || loadWorkspaceSddManifest(targetWsRoot, { checkExistence: true });
  const manifest = loaded.manifest;
  return {
    initialized: loaded.initialized,
    workspaceRoot: targetWsRoot,
    manifestPath: loaded.manifestPath,
    projectName: manifest?.projectName || path.basename(targetWsRoot || ''),
    archetype: manifest?.archetype || '',
    stackSummary: manifest?.stackSummary || '',
    partnerSkill: manifest?.partnerSkill || null,
    hasSpecsReadme: Boolean(targetWsRoot && fs.existsSync(path.join(targetWsRoot, 'specs', 'README.md'))),
    contextBundles: manifest?.contextBundles || {},
    uiPrototype: manifest?.uiPrototype || null,
    monitoredKeywords: manifest?.monitoredKeywords || null,
    executionWorkflow: manifest?.executionWorkflow || null,
    sentBundleKeys: Array.isArray(sentBundleKeys) ? sentBundleKeys : [],
    warnings: loaded.warnings || [],
    errors: loaded.errors || [],
  };
}

function buildHudState(defaultWorkspaceRoot, runtime, config, page = null, explicitUrl = '', openPages = [], accessibility = null) {
  const liveHint = getLiveAntigravityConversation(runtime);
  const resolved = resolveSessionForPage(defaultWorkspaceRoot, page, explicitUrl, openPages, liveHint);
  const targetWsRoot = resolved.workspaceRoot || defaultWorkspaceRoot;
  const sentBundleKeys = Array.isArray(resolved.binding?.sentBundleKeys) ? resolved.binding.sentBundleKeys : [];
  const loadedSdd = loadWorkspaceSddManifest(targetWsRoot, { checkExistence: true });
  const skillInfo = resolveEffectivePartnerSkill(targetWsRoot, loadedSdd.manifest);
  const partnerSkill = skillInfo.partnerSkill;
  const partnerSkillColdStarted = Boolean(
    partnerSkill && sentBundleKeys.includes(`partnerSkill:${partnerSkill}`)
  );
  const coldStartDismissed = resolved.binding
    ? Boolean(resolved.binding.coldStartDismissed)
    : Boolean(resolved.conversationId && readGlobalSessions().sessions?.[resolved.conversationId]?.coldStartDismissed);
  // Strict isolation in Mode A: side-pane tabs only know their own owning conversationId.
  const availableSessions = runtime.mode === 'A'
    ? []
    : listRecentGlobalSessions(8).map((s) => ({
        conversationId: s.conversationId,
        shortId: s.shortId,
        workspaceName: s.workspaceName || '',
        boundChatId: s.boundChatId || '',
        isCurrent: s.conversationId === resolved.conversationId,
      }));
  return {
    mode: runtime.mode,
    modeLabel: runtime.modeLabel,
    conversationId: resolved.conversationId,
    shortConversationId: shortId(resolved.conversationId, 6),
    workspaceRoot: targetWsRoot,
    workspaceName: resolved.workspaceName || path.basename(defaultWorkspaceRoot),
    boundUrl: resolved.binding?.url || '',
    boundChatId: resolved.binding?.chatId || '',
    lastSentPreset: resolved.binding?.lastSentPreset ?? null,
    sentBundleKeys,
    partnerSkill,
    partnerSkillSource: skillInfo.source,
    partnerSkillColdStarted,
    coldStartDismissed,
    sddStatus: buildHudSddSummary(targetWsRoot, sentBundleKeys, loadedSdd),
    isLockedToPage: Boolean(resolved.isLockedToPage),
    availableSessions,
    defaultTurns: config.transcript?.defaultTurns ?? 3,
    minTurns: config.transcript?.minTurns ?? 0,
    maxTurns: config.transcript?.maxTurns ?? 10,
    accessibility: accessibility || (process.platform === 'darwin' ? { supported: true, trusted: false } : { supported: false, trusted: false }),
  };
}

/**
 * Runs a non-invasive preflight check (--check). Does NOT launch Chrome or block.
 */
export async function runPreflightCheck(workspaceRoot = resolveDefaultWorkspaceRoot()) {
  const { config, selectors, promptsConfig } = loadConfigs();
  const activeSession = readActiveSession(workspaceRoot);
  const probeA = await probeCdp(config.modeA.host, config.modeA.port, config.modeA.probeTimeoutMs);
  const probeB = await probeCdp(config.modeB.host, config.modeB.port, 500);
  const chromeBinary = findChromiumBinary();

  return {
    ok: true,
    platform: process.platform,
    workspaceRoot,
    configs: {
      bridgeConfigValid: Boolean(config.modeA && config.modeB && config.tiling),
      selectorGroups: Object.keys(selectors.gemini || {}).length,
      intentModes: (promptsConfig.intentModes || []).map((m) => m.id),
    },
    activeSession: activeSession
      ? {
          conversationId: activeSession.conversationId,
          transcriptExists: Boolean(activeSession.transcriptPath && fs.existsSync(activeSession.transcriptPath)),
          hookEventName: activeSession.hookEventName || '',
        }
      : null,
    modeA: {
      port: config.modeA.port,
      reachable: probeA.ok,
    },
    modeB: {
      port: config.modeB.port,
      alreadyRunning: probeB.ok,
      browserBinary: chromeBinary || null,
    },
    allowAutoFallbackModeB: Boolean(config.allowAutoFallbackModeB ?? false),
    resolvedMode: probeA.ok ? 'A' : (config.allowAutoFallbackModeB ? 'B' : 'waiting_mode_a'),
  };
}

/**
 * Starts the dual-mode Gemini Bridge daemon.
 */
export async function startBridge(options = {}) {
  const workspaceRoot = path.resolve(options.workspaceRoot || resolveDefaultWorkspaceRoot());
  const { config, selectors, promptsConfig } = loadConfigs();
  const paths = getBridgePaths(workspaceRoot);
  const globalPaths = getGlobalBridgePaths();
  const controlPort = config.controlPort || 19224;

  // Hard singleton guard: exit cleanly before touching CDP if another daemon already owns controlPort
  const existing = await probeDaemonHealth(controlPort, 600);
  if (existing.ok) {
    console.log(`[gemini-bridge] Singleton daemon already active on port ${controlPort} (PID ${existing.data?.pid}); exiting.`);
    return;
  }

  // Migrate any legacy workspace session/bindings into global store & deduplicate shared chatIds
  migrateWorkspaceBindingsToGlobal(workspaceRoot);

  console.log(`[gemini-bridge] Workspace: ${workspaceRoot}`);
  console.log(`[gemini-bridge] Probing Mode A (127.0.0.1:${config.modeA.port})...`);

  let runtime = await resolveModeAndConnect(config, workspaceRoot, {
    mode: options.mode || null,
    noTile: Boolean(options.noTile),
  });

  console.log(`[gemini-bridge] Connected in ${runtime.modeLabel}${runtime.endpoint ? ` (${runtime.endpoint})` : ''}`);
  if (runtime.tileResult) {
    console.log(`[gemini-bridge] Window tiling: ${runtime.tileResult.message}`);
  }

  const bundle = loadHudBundle({
    intentModes: promptsConfig.intentModes,
    topOffsetTargets: selectors.gemini?.topOffsetTargets,
    offsetSelectors: {
      container: selectors.gemini?.topOffsetContainer,
      fixedTopZero: selectors.gemini?.fixedTopZeroTargets,
      fixedTopEight: selectors.gemini?.fixedTopEightTargets,
    },
  });

  const isBrowserConnected = () =>
    Boolean(runtime?.browser && (typeof runtime.browser.isConnected !== 'function' || runtime.browser.isConnected()));

  const getOpenGeminiPages = () =>
    isBrowserConnected()
      ? collectBrowserPages(runtime.browser).filter((p) => !p.isClosed() && isGeminiUrl(p.url()))
      : [];
  let cachedAccessibility = process.platform === 'darwin'
    ? { supported: true, trusted: false }
    : { supported: false, trusted: false };
  const refreshAccessibility = async (forceRefresh = false) => {
    const next = await checkAccessibilityPermission({ forceRefresh });
    cachedAccessibility = { supported: Boolean(next.supported), trusted: Boolean(next.trusted) };
    return cachedAccessibility;
  };
  await refreshAccessibility(true);

  const getInitialState = (page = null, explicitUrl = '') =>
    buildHudState(workspaceRoot, runtime, config, page, explicitUrl, getOpenGeminiPages(), { ...cachedAccessibility });
  const manualNewChatPages = new WeakSet();
  const autoRoutedPages = new WeakSet();
  const lastPushedStateJson = new WeakMap();

  const pushStateIfChanged = async (page, force = false) => {
    if (!page || page.isClosed() || !isGeminiUrl(page.url())) return false;
    const nextState = getInitialState(page);
    const serialized = JSON.stringify(nextState);
    if (!force && lastPushedStateJson.get(page) === serialized) return false;
    const ok = await pushStateUpdate(page, nextState);
    if (ok) lastPushedStateJson.set(page, serialized);
    return ok;
  };

  const broadcastState = async (force = false) => {
    for (const page of getOpenGeminiPages()) {
      await pushStateIfChanged(page, force);
    }
  };

  const buildSddStatus = (targetWsRoot, { includeInitPayload = false, changedFiles = null, sentBundleKeys = [] } = {}) => {
    const loaded = loadWorkspaceSddManifest(targetWsRoot, { checkExistence: true });
    const manifest = loaded.manifest;
    const changedRisk = loaded.initialized && Array.isArray(changedFiles)
      ? classifyChangedFilesByManifest(changedFiles, manifest)
      : null;
    return {
      initialized: loaded.initialized,
      workspaceRoot: targetWsRoot,
      manifestPath: loaded.manifestPath,
      projectName: manifest?.projectName || path.basename(targetWsRoot || ''),
      archetype: manifest?.archetype || '',
      stackSummary: manifest?.stackSummary || '',
      partnerSkill: manifest?.partnerSkill || null,
      hasSpecsReadme: Boolean(targetWsRoot && fs.existsSync(path.join(targetWsRoot, 'specs', 'README.md'))),
      contextBundles: manifest?.contextBundles || {},
      uiPrototype: manifest?.uiPrototype || null,
      monitoredKeywords: manifest?.monitoredKeywords || null,
      executionWorkflow: manifest?.executionWorkflow || null,
      sentBundleKeys: Array.isArray(sentBundleKeys) ? sentBundleKeys : [],
      warnings: loaded.warnings || [],
      errors: loaded.errors || [],
      changedRisk,
      initPayload: includeInitPayload ? buildSddInitPayload(targetWsRoot) : null,
    };
  };

  const pageOpGuard = createPageOperationGuard();

  const resolveAllowedOsPasteApps = () => (
    runtime.mode === 'A'
      ? (Array.isArray(config.tiling?.antigravityProcessNames) && config.tiling.antigravityProcessNames.length > 0
          ? config.tiling.antigravityProcessNames
          : ['Antigravity'])
      : ['Google Chrome', 'Chromium', 'Microsoft Edge', 'Brave Browser', 'Arc']
  );

  const handlers = {
    getState: async ({ page, data }) => {
      await refreshAccessibility(Boolean(data?.forceRefreshAccessibility));
      return getInitialState(page, data?.pageUrl || '');
    },

    requestAccessibility: async ({ page }) => {
      const res = await requestAccessibilityPermission();
      cachedAccessibility = { supported: Boolean(res.supported), trusted: Boolean(res.trusted) };
      await broadcastState(true);
      return {
        ok: true,
        ...res,
        accessibility: { ...cachedAccessibility },
        state: getInitialState(page),
      };
    },

    selectSession: async ({ page, data }) => {
      const targetId = typeof data?.conversationId === 'string' ? data.conversationId.trim() : '';
      if (!targetId) {
        return {
          ok: false,
          state: getInitialState(page),
          message: '未指定要切换的反重力会话 ID',
        };
      }
      const rec = getSessionRecordById(workspaceRoot, targetId);
      if (!rec) {
        return {
          ok: false,
          state: getInitialState(page),
          message: `未找到反重力会话 #${shortId(targetId, 6)}`,
        };
      }
      if (page) pagePinnedSessions.set(page, targetId);
      const state = getInitialState(page);
      if (page) lastPushedStateJson.set(page, JSON.stringify(state));
      return {
        ok: true,
        state,
        message: `📌 当前标签页已锁定指向 #${shortId(targetId, 6)}${rec.workspaceRoot ? ` (${path.basename(rec.workspaceRoot)})` : ''}`,
      };
    },

    bindCurrentPage: async ({ page, data }) => {
      const resolved = resolveSessionForPage(workspaceRoot, page, data?.url || '', getOpenGeminiPages(), getLiveAntigravityConversation(runtime));
      const requestedId = typeof data?.conversationId === 'string' ? data.conversationId.trim() : '';
      const targetId = requestedId || resolved.conversationId;
      const targetRec = targetId ? getSessionRecordById(workspaceRoot, targetId) : null;
      if (!targetId) {
        return {
          ok: false,
          state: getInitialState(page),
          message: '尚未检测到活跃反重力会话（sessions.json 为空）',
        };
      }
      const targetUrl = data?.url || page.url();
      const chatId = extractChatIdFromUrl(targetUrl);
      if (!chatId) {
        return {
          ok: false,
          state: getInitialState(page),
          message: '当前页面还不是具体对话页（需包含 /app/<chat_id>）',
        };
      }
      const targetWsRoot = targetRec?.workspaceRoot || resolved.workspaceRoot || workspaceRoot;
      const existingBinding = getGlobalSessionBinding(targetId);
      const isChatChanged = Boolean(existingBinding?.chatId && existingBinding.chatId !== chatId);
      setGlobalSessionBinding(targetId, targetUrl, {
        chatId,
        transcriptPath: targetRec?.transcriptPath || resolved.transcriptPath || '',
        workspaceRoot: targetWsRoot,
        ...(isChatChanged ? { coldStartDismissed: false } : {}),
      });
      if (isChatChanged) {
        setGlobalSessionColdStartDismissed(targetId, false, targetWsRoot);
      }
      if (page) pagePinnedSessions.set(page, targetId);
      const state = getInitialState(page);
      if (page) lastPushedStateJson.set(page, JSON.stringify(state));
      await broadcastState();
      return {
        ok: true,
        state,
        message: `🔗 已将当前 Gemini 对话 1:1 绑定至 #${shortId(targetId, 6)}`,
      };
    },

    newChat: async ({ page, data }) => {
      const resolved = resolveSessionForPage(workspaceRoot, page, data?.pageUrl || '', getOpenGeminiPages(), getLiveAntigravityConversation(runtime));
      if (resolved.conversationId) {
        clearGlobalSessionBinding(resolved.conversationId, resolved.workspaceRoot || workspaceRoot);
        if (page) pagePinnedSessions.set(page, resolved.conversationId);
      }
      if (page) manualNewChatPages.add(page);
      const rawOrigin = data?.viewportOrigin;
      const viewportOrigin = rawOrigin && Number.isFinite(Number(rawOrigin.x)) && Number.isFinite(Number(rawOrigin.y))
        ? { x: Number(rawOrigin.x), y: Number(rawOrigin.y) }
        : null;
      const osContext = {
        osInteractionEnabled: config.sender?.osPaste === true,
        platform: process.platform,
        allowedApps: resolveAllowedOsPasteApps(),
        viewportOrigin,
      };
      await navigateToNewGeminiChat(page, selectors, {
        appUrl: config.modeB.appUrl,
        navTimeoutMs: config.sender?.navigationTimeoutMs ?? 20000,
        osContext,
      });
      const state = getInitialState(page);
      await broadcastState(true);
      return { ok: true, state, message: '🆕 已新建空白 Gemini 会话' };
    },

    tileWindows: async () => {
      return tileWindows(config.tiling);
    },

    readClipboardSnapshot: async () => {
      return readClipboardSnapshot();
    },

    checkClipboardImage: async () => {
      const snap = await readClipboardSnapshot();
      return { ...snap, isNew: false };
    },

    forceReadClipboardImage: async () => {
      return readClipboardSnapshot();
    },

    triggerOsPaste: async ({ data } = {}) => {
      if (config.sender?.osPaste === false) {
        return { ok: false, reason: 'disabled', frontmostApp: '', needsAccessibilityPermission: false };
      }
      const rawPoint = data?.clickPoint;
      const clickPoint = rawPoint && Number.isFinite(Number(rawPoint.x)) && Number.isFinite(Number(rawPoint.y))
        ? { x: Number(rawPoint.x), y: Number(rawPoint.y) }
        : null;
      const pasteRes = await triggerOsPasteShortcut({
        allowedApps: resolveAllowedOsPasteApps(),
        clickPoint,
        selectAllBeforePaste: Boolean(data?.selectAllBeforePaste),
      });
      if (pasteRes?.reason === 'accessibility_denied' || pasteRes?.needsAccessibilityPermission === true) {
        cachedAccessibility = { supported: true, trusted: false };
        broadcastState(true).catch(() => {});
      } else if (pasteRes?.ok && cachedAccessibility.supported && !cachedAccessibility.trusted) {
        cachedAccessibility = { supported: true, trusted: true };
        broadcastState(true).catch(() => {});
      }
      return pasteRes;
    },

    getSddStatus: async ({ page, data }) => {
      const resolved = resolveSessionForPage(workspaceRoot, page, data?.pageUrl || '', getOpenGeminiPages(), getLiveAntigravityConversation(runtime));
      const targetWsRoot = resolved.workspaceRoot || workspaceRoot;
      const sentBundleKeys = Array.isArray(resolved.binding?.sentBundleKeys) ? resolved.binding.sentBundleKeys : [];
      return buildSddStatus(targetWsRoot, {
        includeInitPayload: Boolean(data?.includeInitPayload),
        changedFiles: Array.isArray(data?.changedFiles) ? data.changedFiles : null,
        sentBundleKeys,
      });
    },

    prepareSddInit: async ({ page, data }) => {
      const resolved = resolveSessionForPage(workspaceRoot, page, data?.pageUrl || '', getOpenGeminiPages(), getLiveAntigravityConversation(runtime));
      const targetWsRoot = resolved.workspaceRoot || workspaceRoot;
      return createSddInitAttachmentFile(targetWsRoot, { tmpDir: globalPaths.tmpDir });
    },

    setPartnerSkill: async ({ page, data }) => {
      const resolved = resolveSessionForPage(workspaceRoot, page, data?.pageUrl || '', getOpenGeminiPages(), getLiveAntigravityConversation(runtime));
      const targetWsRoot = resolved.workspaceRoot || workspaceRoot;
      const isUnbind = Boolean(data?.unbind) || data?.partnerSkill === '' || data?.partnerSkill === null;
      if (isUnbind) {
        const loadedSdd = loadWorkspaceSddManifest(targetWsRoot, { checkExistence: false });
        const hasSddSkill = Boolean(normalizePartnerSkillName(loadedSdd.manifest?.partnerSkill));
        setWorkspacePartnerSkill(targetWsRoot, hasSddSkill ? '' : null);
        const state = getInitialState(page);
        if (page) lastPushedStateJson.set(page, JSON.stringify(state));
        await broadcastState(true);
        return {
          ok: true,
          state,
          partnerSkill: null,
          message: '已解绑当前工作区的 Partner Skill',
        };
      }
      const normalized = normalizePartnerSkillName(data?.partnerSkill);
      if (!normalized) {
        return {
          ok: false,
          state: getInitialState(page),
          message: 'Skill 名称格式无效：仅支持小写字母、数字和连字符（≤64 字符）',
        };
      }
      setWorkspacePartnerSkill(targetWsRoot, normalized);
      const state = getInitialState(page);
      if (page) lastPushedStateJson.set(page, JSON.stringify(state));
      await broadcastState(true);
      return {
        ok: true,
        state,
        partnerSkill: normalized,
        message: `🧠 已绑定工作区 Skill：@${normalized}`,
      };
    },

    setColdStartDismissed: async ({ page, data }) => {
      const resolved = resolveSessionForPage(workspaceRoot, page, data?.pageUrl || '', getOpenGeminiPages(), getLiveAntigravityConversation(runtime));
      const targetWsRoot = resolved.workspaceRoot || workspaceRoot;
      const dismissed = data?.dismissed === undefined ? true : Boolean(data.dismissed);
      if (resolved.conversationId) {
        setGlobalSessionColdStartDismissed(resolved.conversationId, dismissed, targetWsRoot);
      }
      const state = getInitialState(page);
      if (page) lastPushedStateJson.set(page, JSON.stringify(state));
      return { ok: true, state };
    },

    listWorkspaceFiles: async ({ page, data }) => {
      const resolved = resolveSessionForPage(workspaceRoot, page, data?.pageUrl || '', getOpenGeminiPages(), getLiveAntigravityConversation(runtime));
      const targetWsRoot = resolved.workspaceRoot || workspaceRoot;
      const sentBundleKeys = Array.isArray(resolved.binding?.sentBundleKeys) ? resolved.binding.sentBundleKeys : [];
      const res = await listSmartWorkspaceFiles(targetWsRoot, {
        query: data?.query || '',
        limit: 50,
      });
      if (res && typeof res === 'object' && !Array.isArray(res) && Array.isArray(res.files)) {
        const changedPaths = res.files.map((f) => f?.relPath || f?.path || f).filter((p) => typeof p === 'string' && p.length > 0);
        const sddStatus = buildSddStatus(targetWsRoot, { changedFiles: changedPaths, sentBundleKeys });
        const tagsByFile = new Map();
        if (sddStatus.changedRisk?.matchedRules) {
          for (const rule of sddStatus.changedRisk.matchedRules) {
            const label = RISK_CATEGORY_LABELS[rule.category] || rule.category;
            if (!tagsByFile.has(rule.file)) tagsByFile.set(rule.file, []);
            const arr = tagsByFile.get(rule.file);
            if (!arr.some((t) => t.category === rule.category)) {
              arr.push({ category: rule.category, label });
            }
          }
        }
        const annotatedFiles = res.files.map((f) => {
          if (!f || typeof f !== 'object') return f;
          const rel = f.relPath || f.path || '';
          const riskTags = tagsByFile.get(rel) || [];
          return riskTags.length > 0 ? { ...f, riskTags } : f;
        });
        return {
          ...res,
          files: annotatedFiles,
          sddStatus,
        };
      }
      return res;
    },

    getTranscriptPreview: async ({ page, data }) => {
      const resolved = resolveSessionForPage(workspaceRoot, page, data?.pageUrl || '', getOpenGeminiPages(), getLiveAntigravityConversation(runtime));
      const targetWsRoot = resolved.workspaceRoot || workspaceRoot;
      const rawThreshold = config.sender?.contextAsFileThreshold;
      const contextAsFileThreshold = rawThreshold === undefined || rawThreshold === null ? 0 : Number(rawThreshold);
      const turnsRequested = Number(data?.turns ?? config.transcript?.defaultTurns ?? 3);
      const maxCandidates = Number(data?.maxCandidates ?? 10);
      const selectedTurnIds = Array.isArray(data?.selectedTurnIds) ? data.selectedTurnIds : null;
      if (!resolved.transcriptPath) {
        return { summary: '', turnCount: 0, candidates: [], contextAsFileThreshold };
      }
      const loadedSdd = loadWorkspaceSddManifest(targetWsRoot, { checkExistence: false });
      const excludedRelPaths = [];
      if (loadedSdd.initialized && loadedSdd.manifest?.contextBundles) {
        const seenExcluded = new Set();
        for (const bundleEntry of Object.values(loadedSdd.manifest.contextBundles)) {
          const files = Array.isArray(bundleEntry?.files) ? bundleEntry.files : [];
          for (const rel of files) {
            if (typeof rel === 'string' && rel.trim() && !seenExcluded.has(rel.trim())) {
              seenExcluded.add(rel.trim());
              excludedRelPaths.push(rel.trim());
            }
          }
        }
      }
      const parserOpts = {
        transcriptConfig: config.transcript,
        intentModeId: data?.intentModeId || 'none',
        density: data?.contextDensity || 'auto',
        monitoredKeywords: loadedSdd.initialized ? (loadedSdd.manifest?.monitoredKeywords || null) : null,
      };
      const candidates = listRecentTurnCandidates(resolved.transcriptPath, {
        ...parserOpts,
        maxCandidates,
        workspaceRoot: targetWsRoot,
        conversationId: resolved.conversationId || '',
        excludedRelPaths,
        sddInitialized: Boolean(loadedSdd.initialized),
      });
      const turns = selectedTurnIds !== null
        ? readRecentTurns(resolved.transcriptPath, selectedTurnIds.length, { ...parserOpts, selectedTurnIds })
        : (turnsRequested > 0 ? readRecentTurns(resolved.transcriptPath, turnsRequested, parserOpts) : []);
      return {
        summary: formatTurnsForPrompt(turns, { workspaceRoot: targetWsRoot }),
        turnCount: turns.length,
        candidates,
        contextAsFileThreshold,
      };
    },

    sendPrompt: async ({ page, data }) => pageOpGuard.runExclusive(page, 'send', async () => {
      const resolved = resolveSessionForPage(workspaceRoot, page, data?.pageUrl || '', getOpenGeminiPages(), getLiveAntigravityConversation(runtime));
      const targetWsRoot = resolved.workspaceRoot || workspaceRoot;
      pushProgress(page, config.sender?.autoSubmit ? '⏳ 正在发送图文...' : '⏳ 正在填充内容与附件...', 'info').catch(() => {});
      try {
        const result = await sendToGemini(page, data, {
          workspaceRoot: targetWsRoot,
          config,
          selectors,
          promptsConfig,
          activeSession: resolved,
          syncGlobal: true,
          allowedOsPasteApps: resolveAllowedOsPasteApps(),
          accessibilityTrusted: cachedAccessibility.supported ? cachedAccessibility.trusted : undefined,
          onStateChanged: () => {
            broadcastState().catch(() => {});
          },
        });
        if (result?.degradedReason === 'accessibility_untrusted') {
          cachedAccessibility = { supported: true, trusted: false };
        }
        return {
          ...result,
          state: getInitialState(page),
        };
      } catch (err) {
        const msg = err?.message || String(err);
        console.error(`[gemini-bridge] sendPrompt failed: ${msg}`);
        appendBridgeLog(targetWsRoot, 'ERROR', 'sendPrompt failed', {
          error: msg,
          stack: err?.stack || '',
          conversationId: resolved.conversationId || '',
        });
        throw err;
      }
    }),

    harvestLatest: async ({ page, data }) => pageOpGuard.runExclusive(page, 'harvest', async () => {
      const resolved = resolveSessionForPage(workspaceRoot, page, data?.pageUrl || '', getOpenGeminiPages(), getLiveAntigravityConversation(runtime));
      const targetWsRoot = resolved.workspaceRoot || workspaceRoot;
      try {
        const harvested = await harvestLatestResponse(
          page,
          {
            summarizeFirst: Boolean(data?.summarizeFirst),
            viewportOrigin: data?.viewportOrigin || null,
          },
          {
            workspaceRoot: targetWsRoot,
            config,
            selectors,
            promptsConfig,
            activeSession: resolved,
            syncGlobal: true,
            allowedOsPasteApps: resolveAllowedOsPasteApps(),
            onStateChanged: () => {
              broadcastState().catch(() => {});
            },
            onProgress: (msg) => {
              pushProgress(page, msg, 'info').catch(() => {});
            },
          }
        );
        const delivery = await deliverHandoff(harvested, runtime, config, selectors, promptsConfig, {
          conversationId: resolved.conversationId || '',
        });
        return {
          ok: true,
          ...harvested,
          ...delivery,
          state: getInitialState(page),
        };
      } catch (err) {
        const msg = err?.message || String(err);
        console.error(`[gemini-bridge] harvestLatest failed: ${msg}`);
        appendBridgeLog(targetWsRoot, 'ERROR', 'harvestLatest failed', {
          error: msg,
          stack: err?.stack || '',
          conversationId: resolved.conversationId || '',
        });
        throw err;
      }
    }),
  };

  const watchedPages = new WeakSet();
  const watchedContexts = new WeakSet();
  const pendingNavPages = new WeakSet();

  const isHostOrInternalPageUrl = (url) => {
    if (typeof url !== 'string') return false;
    return /^(?:file:|vscode-file:|devtools:|chrome-extension:|https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$))/i.test(url);
  };

  const watchPage = (page) => {
    if (!page || page.isClosed() || watchedPages.has(page)) return;
    if (!isGeminiUrl(page.url())) return;
    watchedPages.add(page);
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame() && isGeminiUrl(frame.url())) {
        const state = getInitialState(page);
        ensureHudOnPage(page, { bundle, initialState: state, handlers }).then((ok) => {
          if (ok) lastPushedStateJson.set(page, JSON.stringify(state));
        }).catch(() => {});
      }
    });
    const state = getInitialState(page);
    ensureHudOnPage(page, { bundle, initialState: state, handlers }).then((ok) => {
      if (ok) lastPushedStateJson.set(page, JSON.stringify(state));
    }).catch(() => {});
  };

  const attachContext = async (ctx) => {
    if (!ctx || watchedContexts.has(ctx)) return;
    watchedContexts.add(ctx);
    // Strict target isolation: never attach context.addInitScript or context.exposeBinding
    // so host Antigravity workbench pages remain completely untouched.
    for (const p of ctx.pages()) {
      if (!p.isClosed() && isGeminiUrl(p.url())) {
        watchPage(p);
      }
    }
    ctx.on('page', (p) => {
      if (!p || p.isClosed()) return;
      const initialUrl = p.url() || '';
      if (isHostOrInternalPageUrl(initialUrl)) return;
      if (isGeminiUrl(initialUrl)) {
        watchPage(p);
        return;
      }
      if (pendingNavPages.has(p)) return;
      pendingNavPages.add(p);
      const onNav = (frame) => {
        if (frame !== p.mainFrame()) return;
        const nextUrl = frame.url() || '';
        if (isHostOrInternalPageUrl(nextUrl)) {
          p.off('framenavigated', onNav);
          return;
        }
        if (isGeminiUrl(nextUrl)) {
          p.off('framenavigated', onNav);
          watchPage(p);
        }
      };
      p.on('framenavigated', onNav);
    });
  };

  let shuttingDown = false;
  let reconnectPromise = null;

  const bindDisconnectListener = (browser) => {
    if (!browser || typeof browser.on !== 'function') return;
    browser.on('disconnected', () => {
      if (shuttingDown) return;
      if (runtime.browser === browser) {
        runtime.geminiPage = null;
        runtime.antigravityPage = null;
        console.log('[gemini-bridge] CDP disconnected (client may have restarted). Will auto-reconnect on scan...');
      }
    });
  };

  bindDisconnectListener(runtime.browser);

  const ensureCdpConnected = async ({ allowLaunchModeB = false, forceMode = null } = {}) => {
    if (forceMode !== 'B' && isBrowserConnected()) return true;
    if (reconnectPromise) return reconnectPromise;

    reconnectPromise = (async () => {
      try {
        let nextRuntime = null;
        if (forceMode === 'B') {
          nextRuntime = await resolveModeAndConnect(config, workspaceRoot, {
            mode: 'B',
            noTile: Boolean(options.noTile),
            allowAutoFallbackModeB: true,
          });
        } else {
          const probeA = await probeCdp(config.modeA.host, config.modeA.port, config.modeA.probeTimeoutMs || 600);
          if (probeA.ok) {
            nextRuntime = await resolveModeAndConnect(config, workspaceRoot, { mode: 'A', noTile: true });
          } else {
            const probeB = await probeCdp(config.modeB.host, config.modeB.port, 500);
            if (probeB.ok) {
              nextRuntime = await resolveModeAndConnect(config, workspaceRoot, { mode: 'B', noTile: true });
            } else {
              const latestCfg = readJsonSafe(path.join(CONFIG_DIR, 'bridge.config.json'), config);
              const autoAllowed = Boolean(latestCfg?.allowAutoFallbackModeB ?? config.allowAutoFallbackModeB ?? false);
              if (allowLaunchModeB && autoAllowed) {
                nextRuntime = await resolveModeAndConnect(latestCfg || config, workspaceRoot, {
                  mode: options.mode || null,
                  noTile: Boolean(options.noTile),
                  allowAutoFallbackModeB: true,
                });
              }
            }
          }
        }
        if (!nextRuntime || !nextRuntime.browser) {
          if (runtime.mode !== 'waiting_mode_a') {
            runtime.mode = 'waiting_mode_a';
            runtime.modeLabel = `待开启 Mode A (${config.modeA.port})`;
            runtime.endpoint = '';
            runtime.browser = null;
            runtime.context = null;
            runtime.geminiPage = null;
            runtime.antigravityPage = null;
          }
          return false;
        }

        runtime = nextRuntime;
        bindDisconnectListener(runtime.browser);
        for (const ctx of runtime.browser.contexts()) {
          await attachContext(ctx);
        }
        const pidMeta = {
          pid: process.pid,
          controlPort,
          mode: runtime.mode,
          workspaceRoot,
          startedAt,
        };
        try { writeJsonAtomic(globalPaths.pidPath, pidMeta); } catch {}
        console.log(`[gemini-bridge] Reconnected in ${runtime.modeLabel} (${runtime.endpoint})`);
        return true;
      } catch (err) {
        console.warn(`[gemini-bridge] Auto-reconnect attempt failed: ${err?.message || err}`);
        return false;
      } finally {
        reconnectPromise = null;
      }
    })();

    return reconnectPromise;
  };

  if (runtime.browser) {
    for (const ctx of runtime.browser.contexts()) {
      await attachContext(ctx);
    }
  }

  const maybeAutoRouteBareGeminiTab = (page) => {
    if (runtime.mode !== 'A' || !page || page.isClosed()) return;
    if (manualNewChatPages.has(page) || autoRoutedPages.has(page)) return;
    const url = page.url();
    if (!isGeminiUrl(url) || extractChatIdFromUrl(url)) return;

    const resolved = resolveSessionForPage(workspaceRoot, page, url, getOpenGeminiPages(), getLiveAntigravityConversation(runtime));
    const binding = resolved?.binding;
    if (!binding?.url || !binding?.chatId) return;

    const alreadyOpenElsewhere = collectBrowserPages(runtime.browser).some(
      (other) => other !== page && !other.isClosed() && extractChatIdFromUrl(other.url()) === binding.chatId
    );
    if (alreadyOpenElsewhere) return;

    autoRoutedPages.add(page);
    page.goto(binding.url, {
      waitUntil: 'domcontentloaded',
      timeout: config.sender?.navigationTimeoutMs ?? 20000,
    }).catch(() => {});
  };

  // Electron side-pane browser tabs can appear dynamically inside existing or new contexts.
  // Also auto-reconnect cleanly if Antigravity restarted with a new CDP WebSocket endpoint.
  // Only inject when HUD is NOT mounted yet to eliminate 1.5s full-bundle re-injection spam.
  let scanInFlight = false;
  const scanTimer = setInterval(async () => {
    if (scanInFlight || shuttingDown) return;
    scanInFlight = true;
    try {
      if (!isBrowserConnected()) {
        const ok = await ensureCdpConnected({ allowLaunchModeB: false });
        if (!ok) return;
      }
      if (
        runtime.mode === 'A'
        && (
          !runtime.antigravityPage
          || runtime.antigravityPage.isClosed()
          || !isAntigravityWorkbenchUrl(runtime.antigravityPage.url())
        )
      ) {
        const refreshed = pickAntigravityPage(collectBrowserPages(runtime.browser));
        if (refreshed) runtime.antigravityPage = refreshed;
      }
      for (const ctx of runtime.browser.contexts()) {
        attachContext(ctx).catch(() => {});
        for (const p of ctx.pages()) {
          if (!p.isClosed() && isGeminiUrl(p.url())) {
            watchPage(p);
            maybeAutoRouteBareGeminiTab(p);
            const mounted = await isHudMounted(p);
            if (!mounted) {
              const state = getInitialState(p);
              const ok = await ensureHudOnPage(p, { bundle, initialState: state, handlers });
              if (ok) lastPushedStateJson.set(p, JSON.stringify(state));
            }
          }
        }
      }
    } catch {
      // Ignore transient CDP tab teardown errors
    } finally {
      scanInFlight = false;
    }
  }, 1500);
  if (typeof scanTimer.unref === 'function') scanTimer.unref();

  // Watch global registry only (never create <workspace>/.antigravity/bridge/ directories)
  fs.mkdirSync(globalPaths.globalDir, { recursive: true });
  let watchDebounce = null;
  const scheduleBroadcast = () => {
    if (watchDebounce) clearTimeout(watchDebounce);
    watchDebounce = setTimeout(() => {
      broadcastState().catch(() => {});
    }, 150);
  };
  const globalWatcher = fs.watch(globalPaths.globalDir, (_, filename) => {
    if (filename && filename !== 'sessions.json' && filename !== 'session_map.json') return;
    scheduleBroadcast();
  });

  const startedAt = Date.now();

  const readRequestJsonBody = (req) => new Promise((resolve) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 65536) raw = raw.slice(0, 65536);
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });

  async function focusActiveGeminiPage(focusOptions = {}) {
    const forceModeB = Boolean(focusOptions.forceModeB);
    const latestCfg = readJsonSafe(path.join(CONFIG_DIR, 'bridge.config.json'), config);
    const allowAutoFallback = Boolean(latestCfg?.allowAutoFallbackModeB ?? config.allowAutoFallbackModeB ?? false);
    const connected = await ensureCdpConnected({
      allowLaunchModeB: forceModeB || allowAutoFallback,
      forceMode: forceModeB ? 'B' : null,
    });
    const reqWsRoot = focusOptions.workspaceRoot ? path.resolve(focusOptions.workspaceRoot) : workspaceRoot;
    const reqConvId = typeof focusOptions.conversationId === 'string' ? focusOptions.conversationId.trim() : '';
    const liveHint = getLiveAntigravityConversation(runtime);
    const globalState = readGlobalSessions();
    const wsActive = readActiveSession(reqWsRoot);
    const targetConvId = reqConvId
      || liveHint?.conversationId
      || globalState.lastActiveConversationId
      || wsActive?.conversationId
      || '';
    const binding = targetConvId
      ? (getGlobalSessionBinding(targetConvId) || getSessionBinding(reqWsRoot, targetConvId))
      : null;
    const desiredUrl = binding?.url || config.modeB.appUrl;
    const desiredChatId = extractChatIdFromUrl(desiredUrl);

    if (!connected) {
      return {
        ok: true,
        mode: 'waiting_mode_a',
        waitingModeA: true,
        modeAPort: config.modeA.port,
        url: desiredUrl,
        desiredUrl,
        bound: Boolean(binding?.url),
        hasOpenGeminiTab: false,
        needsHostBrowserOpen: false,
        message: `当前未开启内置协同端口 (${config.modeA.port})，请前往左侧 Plugins -> Hi Gemini 一键启用桌面启动器并重启反重力。`,
      };
    }

    const openGeminiPages = getOpenGeminiPages();
    let targetPage = desiredChatId
      ? openGeminiPages.find((p) => extractChatIdFromUrl(p.url()) === desiredChatId) || null
      : null;

    if (runtime.mode === 'A') {
      // Never call context.newPage() in Electron Mode A (Target.createTarget is unsupported).
      if (targetPage) {
        runtime.geminiPage = targetPage;
        await targetPage.bringToFront().catch(() => {});
        await ensureHudOnPage(targetPage, { bundle, initialState: getInitialState(targetPage), handlers });
        return {
          ok: true,
          mode: 'A',
          url: targetPage.url(),
          desiredUrl,
          bound: Boolean(binding?.url),
          hasOpenGeminiTab: true,
          needsHostBrowserOpen: false,
        };
      }
      if (openGeminiPages.length > 0 && !desiredChatId) {
        // Strictly reuse ONLY an unbound Gemini tab not pinned to a different conversation!
        // Never hijack or return another conversation's bound Gemini tab.
        const reusableUnbound = openGeminiPages.find((p) => {
          if (extractChatIdFromUrl(p.url())) return false;
          const pinned = pagePinnedSessions.get(p);
          return !pinned || !targetConvId || pinned === targetConvId;
        }) || null;
        if (reusableUnbound) {
          targetPage = reusableUnbound;
          if (targetConvId) pagePinnedSessions.set(targetPage, targetConvId);
          runtime.geminiPage = targetPage;
          await targetPage.bringToFront().catch(() => {});
          await ensureHudOnPage(targetPage, { bundle, initialState: getInitialState(targetPage), handlers });
          return {
            ok: true,
            mode: 'A',
            url: targetPage.url(),
            desiredUrl,
            bound: Boolean(binding?.url),
            hasOpenGeminiTab: true,
            needsHostBrowserOpen: false,
          };
        }
      }
      return {
        ok: true,
        mode: 'A',
        url: desiredUrl,
        desiredUrl,
        bound: Boolean(binding?.url),
        hasOpenGeminiTab: openGeminiPages.length > 0,
        needsHostBrowserOpen: true,
      };
    }

    // Mode B: reuse standalone Chrome App window and navigate if needed
    if (!targetPage) {
      targetPage = (runtime.geminiPage && !runtime.geminiPage.isClosed())
        ? runtime.geminiPage
        : (openGeminiPages[0] || (await runtime.context.newPage()));
      runtime.geminiPage = targetPage;
    }

    const currentUrl = targetPage.url();
    const currentChatId = extractChatIdFromUrl(currentUrl);
    if (!isGeminiUrl(currentUrl) || (desiredChatId && currentChatId !== desiredChatId)) {
      await targetPage.goto(desiredUrl, {
        waitUntil: 'domcontentloaded',
        timeout: config.sender?.navigationTimeoutMs ?? 20000,
      }).catch(() => {});
    }
    if (targetConvId && !desiredChatId) {
      pagePinnedSessions.set(targetPage, targetConvId);
    }

    await targetPage.bringToFront().catch(() => {});
    if (isGeminiUrl(targetPage.url())) {
      await ensureHudOnPage(targetPage, { bundle, initialState: getInitialState(targetPage), handlers });
    }
    if (config.tiling?.enabled !== false && config.tiling?.autoOnLaunch === true) {
      await tileWindows(config.tiling).catch(() => {});
    }
    return {
      ok: true,
      mode: 'B',
      url: targetPage.url(),
      desiredUrl,
      bound: Boolean(binding?.url),
      hasOpenGeminiTab: true,
      needsHostBrowserOpen: false,
    };
  }

  let controlServer = null;

  const cleanup = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(scanTimer);
    try { globalWatcher.close(); } catch {}
    if (watchDebounce) clearTimeout(watchDebounce);
    try { if (controlServer) controlServer.close(); } catch {}
    for (const pidFile of [globalPaths.pidPath, paths.pidPath]) {
      try {
        if (fs.existsSync(pidFile)) {
          const rec = readJsonSafe(pidFile, null);
          if (!rec?.pid || rec.pid === process.pid) fs.unlinkSync(pidFile);
        }
      } catch {}
    }
    try { if (runtime.browser) await runtime.browser.close(); } catch {}
    process.exit(0);
  };

  controlServer = http.createServer(async (req, res) => {
    const sendJson = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const reqPath = parsedUrl.pathname;

    if (req.method === 'GET' && reqPath === '/sdd-status') {
      const wsParam = parsedUrl.searchParams.get('workspace');
      const targetWsRoot = wsParam ? path.resolve(wsParam) : workspaceRoot;
      const includeInitPayload = parsedUrl.searchParams.get('includeInitPayload') === '1'
        || parsedUrl.searchParams.get('includeInitPayload') === 'true';
      sendJson(200, {
        ok: true,
        ...buildSddStatus(targetWsRoot, { includeInitPayload }),
      });
      return;
    }

    if (req.method === 'GET' && (reqPath === '/health' || reqPath === '/status')) {
      const globalState = readGlobalSessions();
      const activeSession = readActiveSession(workspaceRoot);
      const accessibility = await refreshAccessibility(reqPath === '/status');
      sendJson(200, {
        ok: true,
        pid: process.pid,
        mode: runtime.mode,
        modeLabel: runtime.modeLabel,
        endpoint: runtime.endpoint,
        waitingModeA: runtime.mode === 'waiting_mode_a',
        cdpConnected: isBrowserConnected(),
        workspaceRoot,
        activeSession,
        lastActiveConversationId: globalState.lastActiveConversationId || activeSession?.conversationId || '',
        accessibility: { ...accessibility },
        startedAt,
      });
      return;
    }

    if (req.method === 'POST' && reqPath === '/accessibility/request') {
      try {
        const resA11y = await requestAccessibilityPermission();
        cachedAccessibility = { supported: Boolean(resA11y.supported), trusted: Boolean(resA11y.trusted) };
        broadcastState(true).catch(() => {});
        sendJson(200, {
          ok: true,
          ...resA11y,
          accessibility: { ...cachedAccessibility },
        });
      } catch (err) {
        sendJson(500, { ok: false, error: err?.message || String(err) });
      }
      return;
    }

    if (req.method === 'POST' && reqPath === '/api/sdd/prepare-init') {
      try {
        const body = await readRequestJsonBody(req);
        const targetWsRoot = typeof body?.workspaceRoot === 'string' && body.workspaceRoot.trim()
          ? path.resolve(body.workspaceRoot.trim())
          : workspaceRoot;
        const result = createSddInitAttachmentFile(targetWsRoot, { tmpDir: globalPaths.tmpDir });
        sendJson(200, { ok: true, ...result });
      } catch (err) {
        sendJson(500, { ok: false, error: err?.message || String(err) });
      }
      return;
    }

    if (req.method === 'POST' && reqPath === '/focus') {
      try {
        const body = await readRequestJsonBody(req);
        const result = await focusActiveGeminiPage(body);
        sendJson(200, result);
      } catch (err) {
        sendJson(500, { ok: false, error: err?.message || String(err) });
      }
      return;
    }

    if (req.method === 'POST' && reqPath === '/shutdown') {
      sendJson(200, { ok: true });
      setTimeout(() => { cleanup().catch(() => {}); }, 50);
      return;
    }

    sendJson(404, { ok: false, error: 'Not found' });
  });

  controlServer.on('error', (err) => {
    if (err?.code === 'EADDRINUSE') {
      console.log(`[gemini-bridge] Control port ${controlPort} already bound by another daemon; exiting cleanly.`);
      cleanup().catch(() => process.exit(0));
      return;
    }
    console.warn(`[gemini-bridge] Control port ${controlPort} unavailable: ${err.message}`);
  });
  controlServer.listen(controlPort, '127.0.0.1', () => {
    console.log(`[gemini-bridge] Control server listening at http://127.0.0.1:${controlPort}`);
  });

  const pidPayload = {
    pid: process.pid,
    controlPort,
    mode: runtime.mode,
    workspaceRoot,
    startedAt,
  };
  writeJsonAtomic(globalPaths.pidPath, pidPayload);

  console.log('[gemini-bridge] In-Page Shadow DOM HUD active. Press Ctrl+C to stop daemon.');
  if (runtime.mode === 'waiting_mode_a') {
    console.log(`[gemini-bridge] 当前未开启 Mode A 内置调试端口 (${config.modeA.port})，已进入待命态（未自动拉起外部 Chrome）。开启后将自动连接。`);
  } else if (runtime.mode === 'A' && !runtime.geminiPage) {
    console.log('[gemini-bridge] Mode A 待命已连接：请在 Antigravity 右侧内置浏览器打开 gemini.google.com/app（或点 Hi Gemini 控制台按钮直达），HUD 将自动挂载。');
  } else if (runtime.mode === 'B' && (!runtime.geminiPage || !isGeminiUrl(runtime.geminiPage.url()))) {
    console.log('[gemini-bridge] 首次使用请在弹出的 Gemini 窗口中完成 Google 登录，登录后 HUD 将自动挂载。');
  }

  process.once('SIGINT', cleanup);
  process.once('SIGTERM', cleanup);

  // Keep daemon alive
  await new Promise(() => {});
}
