import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizePartnerSkillName } from './sdd-manifest-schema.mjs';

export function getGlobalBridgePaths() {
  const globalDir = process.env.HI_GEMINI_GLOBAL_DIR
    ? path.resolve(process.env.HI_GEMINI_GLOBAL_DIR)
    : path.join(os.homedir(), '.gemini', 'hi-gemini');
  return {
    globalDir,
    sessionsPath: path.join(globalDir, 'sessions.json'),
    sessionMapPath: path.join(globalDir, 'session_map.json'),
    pidPath: path.join(globalDir, 'daemon.pid'),
    logPath: path.join(globalDir, 'daemon.log'),
    lastSendDebugPath: path.join(globalDir, 'last_send_debug.json'),
    lastSendNetworkPath: path.join(globalDir, 'last_send_network.json'),
    autostartDisabledPath: path.join(globalDir, 'autostart.disabled'),
    tmpDir: path.join(globalDir, 'tmp'),
    chromeProfileDir: path.join(globalDir, 'chrome-profile'),
  };
}

/**
 * Infers the local Antigravity transcript path for a conversationId when no hook
 * record has been written yet (e.g. a brand-new or switched-to conversation).
 */
export function inferTranscriptPathForConversation(conversationId) {
  const id = typeof conversationId === 'string' ? conversationId.trim() : '';
  if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return '';
  const logsDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain', id, '.system_generated', 'logs');
  const fullPath = path.join(logsDir, 'transcript_full.jsonl');
  const compactPath = path.join(logsDir, 'transcript.jsonl');
  if (fs.existsSync(fullPath)) return fullPath;
  if (fs.existsSync(compactPath)) return compactPath;
  return fullPath;
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function getBridgePaths(workspaceRoot) {
  const bridgeDir = path.join(workspaceRoot, '.antigravity', 'bridge');
  const specsDir = path.join(workspaceRoot, '.antigravity', 'specs');
  const assetsDir = path.join(specsDir, 'assets');
  return {
    workspaceRoot,
    bridgeDir,
    specsDir,
    assetsDir,
    activeSessionPath: path.join(bridgeDir, 'active_session.json'),
    sessionMapPath: path.join(bridgeDir, 'session_map.json'),
    clipboardHashPath: path.join(bridgeDir, 'clipboard_hash.txt'),
    lastSendDebugPath: path.join(bridgeDir, 'last_send_debug.json'),
    bridgeLogPath: path.join(bridgeDir, 'bridge.log'),
    pidPath: path.join(bridgeDir, 'bridge.pid'),
    latestSpecPath: path.join(specsDir, 'latest-spec.md'),
  };
}

export function writeSendDebugSnapshot(_workspaceRoot, snapshot) {
  try {
    const { lastSendDebugPath } = getGlobalBridgePaths();
    writeJsonAtomic(lastSendDebugPath, snapshot);
  } catch {
    // Best-effort diagnostics must never break the bridge flow.
  }
}

export function writeSendNetworkSnapshot(_workspaceRoot, snapshot) {
  try {
    const { lastSendNetworkPath } = getGlobalBridgePaths();
    writeJsonAtomic(lastSendNetworkPath, snapshot);
  } catch {
    // Best-effort diagnostics must never break the bridge flow.
  }
}

export function appendBridgeLog(_workspaceRoot, level, message, extra = null) {
  try {
    const { globalDir, logPath } = getGlobalBridgePaths();
    fs.mkdirSync(globalDir, { recursive: true });
    const entry = {
      time: new Date().toISOString(),
      level,
      message,
      ...(extra ? { extra } : {}),
    };
    fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    // Best-effort diagnostics must never break the bridge flow.
  }
}

export function readActiveSession(workspaceRoot) {
  const { activeSessionPath } = getBridgePaths(workspaceRoot);
  return readJsonSafe(activeSessionPath, null);
}

export function readSessionMap(workspaceRoot) {
  const { sessionMapPath } = getBridgePaths(workspaceRoot);
  const data = readJsonSafe(sessionMapPath, {});
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

function normalizeSentBundleKeys(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeBindingEntry(entry) {
  if (!entry) return null;
  if (typeof entry === 'string') {
    return {
      url: entry,
      chatId: extractChatIdFromUrl(entry),
      transcriptPath: '',
      workspaceRoot: '',
      sendCount: 0,
      lastSentPreset: null,
      sentBundleKeys: [],
      coldStartDismissed: false,
      updatedAt: 0,
    };
  }
  if (typeof entry === 'object' && typeof entry.url === 'string' && entry.url) {
    return {
      url: entry.url,
      chatId: entry.chatId || extractChatIdFromUrl(entry.url),
      transcriptPath: typeof entry.transcriptPath === 'string' ? entry.transcriptPath : '',
      workspaceRoot: typeof entry.workspaceRoot === 'string' ? entry.workspaceRoot : '',
      sendCount: Number.isFinite(entry.sendCount) ? entry.sendCount : 0,
      lastSentPreset: typeof entry.lastSentPreset === 'string' && entry.lastSentPreset.trim()
        ? entry.lastSentPreset.trim()
        : null,
      sentBundleKeys: normalizeSentBundleKeys(entry.sentBundleKeys),
      coldStartDismissed: Boolean(entry.coldStartDismissed),
      updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
    };
  }
  return null;
}

function pickWinningBinding(matches) {
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0];
  return [...matches].sort((a, b) => {
    const sendDiff = (b.sendCount || 0) - (a.sendCount || 0);
    if (sendDiff !== 0) return sendDiff;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  })[0];
}

export const MAX_SESSION_MAP_ENTRIES = 2000;

function writeBindingIntoMap(mapPath, conversationId, url, extra = {}) {
  const map = readJsonSafe(mapPath, {});
  const safeMap = map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  const prev = normalizeBindingEntry(safeMap[conversationId]);
  const chatId = extra.chatId ?? extractChatIdFromUrl(url);

  // Enforce strict 1:1 chatId exclusivity: remove any other conversation mapped to the same chatId
  if (chatId) {
    for (const [otherId, raw] of Object.entries(safeMap)) {
      if (otherId === conversationId) continue;
      const other = normalizeBindingEntry(raw);
      if (other && other.chatId === chatId) {
        delete safeMap[otherId];
      }
    }
  }

  const isChatChanged = Boolean(prev?.chatId && chatId && prev.chatId !== chatId);
  const nextLastSentPreset = extra.lastSentPreset !== undefined
    ? (typeof extra.lastSentPreset === 'string' && extra.lastSentPreset.trim() ? extra.lastSentPreset.trim() : null)
    : (isChatChanged ? null : (prev?.lastSentPreset ?? null));
  const nextSentBundleKeys = extra.sentBundleKeys !== undefined
    ? normalizeSentBundleKeys(extra.sentBundleKeys)
    : (isChatChanged ? [] : normalizeSentBundleKeys(prev?.sentBundleKeys));
  const nextColdStartDismissed = extra.coldStartDismissed !== undefined
    ? Boolean(extra.coldStartDismissed)
    : (isChatChanged ? false : Boolean(prev?.coldStartDismissed));

  const next = {
    url,
    chatId,
    transcriptPath: extra.transcriptPath !== undefined ? (extra.transcriptPath || '') : (prev?.transcriptPath || ''),
    workspaceRoot: extra.workspaceRoot !== undefined ? (extra.workspaceRoot || '') : (prev?.workspaceRoot || ''),
    sendCount: Number.isFinite(extra.sendCount) ? extra.sendCount : (prev?.sendCount ?? 0),
    lastSentPreset: nextLastSentPreset,
    sentBundleKeys: nextSentBundleKeys,
    coldStartDismissed: nextColdStartDismissed,
    updatedAt: Number.isFinite(extra.updatedAt) ? extra.updatedAt : Date.now(),
  };
  safeMap[conversationId] = next;

  // Silent LRU cap: keep the newest entries and always retain the newly written conversationId
  const cap = Number.isFinite(extra.maxEntries) && extra.maxEntries > 0
    ? Math.floor(extra.maxEntries)
    : MAX_SESSION_MAP_ENTRIES;
  const keys = Object.keys(safeMap);
  if (keys.length > cap) {
    const others = keys
      .filter((k) => k !== conversationId)
      .sort((a, b) => {
        const ua = normalizeBindingEntry(safeMap[a])?.updatedAt || 0;
        const ub = normalizeBindingEntry(safeMap[b])?.updatedAt || 0;
        return ub - ua;
      });
    const keep = new Set([conversationId, ...others.slice(0, Math.max(0, cap - 1))]);
    for (const k of keys) {
      if (!keep.has(k)) delete safeMap[k];
    }
  }

  writeJsonAtomic(mapPath, safeMap);
  return next;
}

function findWinningBindingInMap(map, chatId) {
  if (!chatId || typeof chatId !== 'string' || !map || typeof map !== 'object') return null;
  const matches = [];
  for (const [conversationId, raw] of Object.entries(map)) {
    const binding = normalizeBindingEntry(raw);
    if (binding && binding.chatId === chatId) {
      matches.push({ conversationId, ...binding });
    }
  }
  return pickWinningBinding(matches);
}

function listBindingsFromMap(map) {
  if (!map || typeof map !== 'object') return [];
  const list = [];
  for (const [conversationId, raw] of Object.entries(map)) {
    const binding = normalizeBindingEntry(raw);
    if (!binding) continue;
    list.push({
      conversationId,
      shortId: shortId(conversationId, 6),
      ...binding,
    });
  }
  return list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function getSessionBinding(workspaceRoot, conversationId) {
  if (!conversationId) return null;
  const map = readSessionMap(workspaceRoot);
  return normalizeBindingEntry(map[conversationId]);
}

export function setSessionBinding(workspaceRoot, conversationId, url, extra = {}) {
  if (!conversationId || !url) return null;
  const { sessionMapPath } = getBridgePaths(workspaceRoot);
  return writeBindingIntoMap(sessionMapPath, conversationId, url, {
    ...extra,
    workspaceRoot: extra.workspaceRoot !== undefined ? extra.workspaceRoot : workspaceRoot,
  });
}

/**
 * Reverse-looks up the owning Antigravity conversation by Gemini chatId.
 * Returns a deterministic winner (highest sendCount, then newest updatedAt) if legacy duplicates exist.
 */
export function findBindingByChatId(workspaceRoot, chatId) {
  return findWinningBindingInMap(readSessionMap(workspaceRoot), chatId);
}

/**
 * Lists all saved 1:1 conversation bindings sorted most-recently-updated first.
 */
export function listSessionBindings(workspaceRoot) {
  return listBindingsFromMap(readSessionMap(workspaceRoot));
}

export function incrementSessionSendCount(workspaceRoot, conversationId, lastSentPreset, sentBundleKeysToAdd) {
  if (!conversationId) return null;
  const binding = getSessionBinding(workspaceRoot, conversationId);
  if (!binding) return null;
  const extra = {
    chatId: binding.chatId,
    sendCount: binding.sendCount + 1,
  };
  if (typeof lastSentPreset === 'string' && lastSentPreset.trim()) {
    extra.lastSentPreset = lastSentPreset.trim();
  }
  const addKeys = normalizeSentBundleKeys(sentBundleKeysToAdd);
  if (addKeys.length > 0) {
    extra.sentBundleKeys = normalizeSentBundleKeys([...(binding.sentBundleKeys || []), ...addKeys]);
  }
  return setSessionBinding(workspaceRoot, conversationId, binding.url, extra);
}

export function clearSessionBinding(workspaceRoot, conversationId) {
  if (!conversationId) return false;
  const { sessionMapPath } = getBridgePaths(workspaceRoot);
  const map = readSessionMap(workspaceRoot);
  if (!(conversationId in map)) return false;
  delete map[conversationId];
  writeJsonAtomic(sessionMapPath, map);
  return true;
}

// --- Global cross-workspace registry (~/.gemini/hi-gemini/) ---

export function readGlobalSessions() {
  const { sessionsPath } = getGlobalBridgePaths();
  const data = readJsonSafe(sessionsPath, null);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { lastActiveConversationId: '', sessions: {}, workspacePrefs: {} };
  }
  const sessions = data.sessions && typeof data.sessions === 'object' && !Array.isArray(data.sessions)
    ? data.sessions
    : {};
  const workspacePrefs = data.workspacePrefs && typeof data.workspacePrefs === 'object' && !Array.isArray(data.workspacePrefs)
    ? data.workspacePrefs
    : {};
  return {
    lastActiveConversationId: typeof data.lastActiveConversationId === 'string' ? data.lastActiveConversationId : '',
    sessions,
    workspacePrefs,
  };
}

export function normalizeWorkspacePrefKey(workspaceRoot) {
  if (typeof workspaceRoot !== 'string') return '';
  const trimmed = workspaceRoot.trim();
  if (!trimmed) return '';
  return path.resolve(trimmed);
}

export function getWorkspacePrefs(workspaceRoot) {
  const key = normalizeWorkspacePrefKey(workspaceRoot);
  if (!key) return null;
  const { workspacePrefs } = readGlobalSessions();
  const entry = workspacePrefs[key];
  return entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : null;
}

/**
 * Sets, explicitly unbinds (`''`), or clears (`null`/`undefined`) the global
 * `partnerSkill` override for a workspace inside `~/.gemini/hi-gemini/sessions.json`.
 */
export function setWorkspacePartnerSkill(workspaceRoot, value) {
  const key = normalizeWorkspacePrefKey(workspaceRoot);
  if (!key) return null;
  const { sessionsPath } = getGlobalBridgePaths();
  const state = readGlobalSessions();
  const prefs = { ...(state.workspacePrefs || {}) };
  const prev = prefs[key] && typeof prefs[key] === 'object' && !Array.isArray(prefs[key])
    ? { ...prefs[key] }
    : {};

  if (value === null || value === undefined) {
    delete prev.partnerSkill;
    const remainingKeys = Object.keys(prev).filter((k) => k !== 'updatedAt');
    if (remainingKeys.length === 0) {
      delete prefs[key];
    } else {
      prev.updatedAt = Date.now();
      prefs[key] = prev;
    }
    state.workspacePrefs = prefs;
    writeJsonAtomic(sessionsPath, state);
    return prefs[key] || null;
  }

  if (value === '') {
    const next = { ...prev, partnerSkill: '', updatedAt: Date.now() };
    prefs[key] = next;
    state.workspacePrefs = prefs;
    writeJsonAtomic(sessionsPath, state);
    return next;
  }

  const normalized = normalizePartnerSkillName(value);
  if (!normalized) {
    throw new Error(`Invalid partnerSkill name: "${String(value)}"`);
  }
  const next = { ...prev, partnerSkill: normalized, updatedAt: Date.now() };
  prefs[key] = next;
  state.workspacePrefs = prefs;
  writeJsonAtomic(sessionsPath, state);
  return next;
}

/**
 * Resolves the effective Partner Skill for a workspace with strict precedence:
 *   `workspacePrefs[workspaceRoot].partnerSkill` > `sddManifest.partnerSkill` > `null`.
 * An explicit empty string `''` in `workspacePrefs` acts as a local unbind overriding SDD.
 */
export function resolveEffectivePartnerSkill(workspaceRoot, sddManifest = null) {
  const pref = getWorkspacePrefs(workspaceRoot);
  if (pref && Object.prototype.hasOwnProperty.call(pref, 'partnerSkill')) {
    if (pref.partnerSkill === '') {
      return { partnerSkill: null, source: null, hasLocalOverride: true };
    }
    const localNormalized = normalizePartnerSkillName(pref.partnerSkill);
    if (localNormalized) {
      return { partnerSkill: localNormalized, source: 'local', hasLocalOverride: true };
    }
  }
  const sddNormalized = normalizePartnerSkillName(sddManifest?.partnerSkill);
  if (sddNormalized) {
    return { partnerSkill: sddNormalized, source: 'sdd', hasLocalOverride: false };
  }
  return { partnerSkill: null, source: null, hasLocalOverride: false };
}

/**
 * Persists `coldStartDismissed` for a conversation across both its bound session
 * entry (`session_map.json`, if bound) and its global session record (`sessions.json`)
 * so dismissals on unbound blank Gemini tabs survive until sent or reset.
 */
export function setGlobalSessionColdStartDismissed(conversationId, dismissed = true, workspaceRoot = '') {
  if (!conversationId) return false;
  const flag = Boolean(dismissed);
  const existingBinding = getGlobalSessionBinding(conversationId);
  if (existingBinding) {
    setGlobalSessionBinding(conversationId, existingBinding.url, {
      coldStartDismissed: flag,
    });
  }
  const { sessionsPath } = getGlobalBridgePaths();
  const state = readGlobalSessions();
  const prev = state.sessions[conversationId];
  if (prev && typeof prev === 'object') {
    state.sessions[conversationId] = {
      ...prev,
      coldStartDismissed: flag,
    };
  } else if (!existingBinding) {
    const wsRoot = normalizeWorkspacePrefKey(workspaceRoot);
    state.sessions[conversationId] = {
      conversationId,
      transcriptPath: '',
      workspaceRoot: wsRoot,
      workspaceName: wsRoot ? path.basename(wsRoot) : '',
      hookEventName: '',
      coldStartDismissed: flag,
      updatedAt: Date.now(),
    };
  }
  writeJsonAtomic(sessionsPath, state);
  return true;
}

export function upsertGlobalSession(record) {
  if (!record || !record.conversationId) return null;
  const { sessionsPath } = getGlobalBridgePaths();
  const state = readGlobalSessions();
  const prev = state.sessions[record.conversationId] || {};
  const workspaceRoot = record.workspaceRoot || prev.workspaceRoot || '';
  const entry = {
    conversationId: record.conversationId,
    transcriptPath: record.transcriptPath || prev.transcriptPath || '',
    workspaceRoot,
    workspaceName: workspaceRoot ? path.basename(workspaceRoot) : (prev.workspaceName || ''),
    hookEventName: record.hookEventName || prev.hookEventName || '',
    coldStartDismissed: record.coldStartDismissed !== undefined
      ? Boolean(record.coldStartDismissed)
      : Boolean(prev.coldStartDismissed),
    updatedAt: Number.isFinite(record.updatedAt) ? record.updatedAt : Date.now(),
  };
  state.sessions[record.conversationId] = entry;
  state.lastActiveConversationId = record.conversationId;

  // Keep at most 50 most recent sessions
  const sorted = Object.values(state.sessions).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if (sorted.length > 50) {
    const trimmed = {};
    for (const item of sorted.slice(0, 50)) {
      trimmed[item.conversationId] = item;
    }
    state.sessions = trimmed;
  }

  writeJsonAtomic(sessionsPath, state);
  return entry;
}

export function readGlobalSessionMap() {
  const { sessionMapPath } = getGlobalBridgePaths();
  const data = readJsonSafe(sessionMapPath, {});
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

export function getGlobalSessionBinding(conversationId) {
  if (!conversationId) return null;
  return normalizeBindingEntry(readGlobalSessionMap()[conversationId]);
}

export function setGlobalSessionBinding(conversationId, url, extra = {}) {
  if (!conversationId || !url) return null;
  const { sessionMapPath } = getGlobalBridgePaths();
  return writeBindingIntoMap(sessionMapPath, conversationId, url, extra);
}

export function clearGlobalSessionBinding(conversationId, workspaceRoot = '') {
  if (!conversationId) return false;
  const { sessionMapPath } = getGlobalBridgePaths();
  const map = readGlobalSessionMap();
  const existing = normalizeBindingEntry(map[conversationId]);
  let removed = false;
  if (conversationId in map) {
    delete map[conversationId];
    writeJsonAtomic(sessionMapPath, map);
    removed = true;
  }
  // Reset unbound coldStartDismissed flag so newChat / unbind restores first-turn cold-start
  const { sessionsPath } = getGlobalBridgePaths();
  const globalState = readGlobalSessions();
  if (globalState.sessions[conversationId]?.coldStartDismissed) {
    globalState.sessions[conversationId] = {
      ...globalState.sessions[conversationId],
      coldStartDismissed: false,
    };
    writeJsonAtomic(sessionsPath, globalState);
  }
  const wsRoot = workspaceRoot || existing?.workspaceRoot || '';
  if (wsRoot) {
    try {
      if (fs.existsSync(getBridgePaths(wsRoot).sessionMapPath)) {
        clearSessionBinding(wsRoot, conversationId);
      }
    } catch {}
  }
  return removed;
}

export function incrementGlobalSessionSendCount(conversationId, workspaceRoot = '', lastSentPreset, sentBundleKeysToAdd) {
  if (!conversationId) return null;
  const binding = getGlobalSessionBinding(conversationId)
    || (workspaceRoot ? getSessionBinding(workspaceRoot, conversationId) : null);
  if (!binding) return null;
  const extra = {
    chatId: binding.chatId,
    transcriptPath: binding.transcriptPath,
    workspaceRoot: binding.workspaceRoot || workspaceRoot || '',
    sendCount: binding.sendCount + 1,
  };
  if (typeof lastSentPreset === 'string' && lastSentPreset.trim()) {
    extra.lastSentPreset = lastSentPreset.trim();
  }
  const addKeys = normalizeSentBundleKeys(sentBundleKeysToAdd);
  if (addKeys.length > 0) {
    extra.sentBundleKeys = normalizeSentBundleKeys([...(binding.sentBundleKeys || []), ...addKeys]);
  }
  return setGlobalSessionBinding(conversationId, binding.url, extra);
}

export function findGlobalBindingByChatId(chatId) {
  return findWinningBindingInMap(readGlobalSessionMap(), chatId);
}

export function listGlobalSessionBindings() {
  return listBindingsFromMap(readGlobalSessionMap());
}

export function listRecentGlobalSessions(limit = 12) {
  const { sessions } = readGlobalSessions();
  const map = readGlobalSessionMap();
  const merged = new Map();

  for (const [conversationId, s] of Object.entries(sessions)) {
    if (!conversationId || !s) continue;
    const binding = normalizeBindingEntry(map[conversationId]);
    const workspaceRoot = s.workspaceRoot || binding?.workspaceRoot || '';
    merged.set(conversationId, {
      conversationId,
      shortId: shortId(conversationId, 6),
      workspaceRoot,
      workspaceName: s.workspaceName || (workspaceRoot ? path.basename(workspaceRoot) : ''),
      transcriptPath: s.transcriptPath || binding?.transcriptPath || '',
      updatedAt: Math.max(s.updatedAt || 0, binding?.updatedAt || 0),
      boundUrl: binding?.url || '',
      boundChatId: binding?.chatId || '',
    });
  }

  for (const [conversationId, raw] of Object.entries(map)) {
    if (merged.has(conversationId)) continue;
    const binding = normalizeBindingEntry(raw);
    if (!binding) continue;
    const workspaceRoot = binding.workspaceRoot || '';
    merged.set(conversationId, {
      conversationId,
      shortId: shortId(conversationId, 6),
      workspaceRoot,
      workspaceName: workspaceRoot ? path.basename(workspaceRoot) : '',
      transcriptPath: binding.transcriptPath || '',
      updatedAt: binding.updatedAt || 0,
      boundUrl: binding.url || '',
      boundChatId: binding.chatId || '',
    });
  }

  return Array.from(merged.values())
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, Math.max(1, limit));
}

export function migrateWorkspaceBindingsToGlobal(workspaceRoot) {
  if (!workspaceRoot) return { migratedBindings: 0, migratedSession: false };
  let migratedBindings = 0;
  let migratedSession = false;

  try {
    const active = readActiveSession(workspaceRoot);
    if (active?.conversationId) {
      const globalState = readGlobalSessions();
      const existing = globalState.sessions[active.conversationId];
      if (!existing || (active.updatedAt || 0) > (existing.updatedAt || 0)) {
        upsertGlobalSession({
          ...active,
          workspaceRoot: active.workspaceRoot || workspaceRoot,
        });
        migratedSession = true;
      }
    }
  } catch {}

  try {
    const wsMap = readSessionMap(workspaceRoot);
    const { sessionMapPath } = getGlobalBridgePaths();
    const globalMap = readGlobalSessionMap();

    // Group all candidate entries (existing global + workspace) by chatId to deduplicate deterministically
    const candidatesByChatId = new Map();
    const withoutChatId = [];

    const register = (conversationId, entry, fromWorkspace) => {
      if (!entry) return;
      const item = {
        conversationId,
        ...entry,
        workspaceRoot: entry.workspaceRoot || (fromWorkspace ? workspaceRoot : ''),
      };
      if (!item.chatId) {
        withoutChatId.push(item);
        return;
      }
      if (!candidatesByChatId.has(item.chatId)) {
        candidatesByChatId.set(item.chatId, []);
      }
      candidatesByChatId.get(item.chatId).push(item);
    };

    for (const [cid, raw] of Object.entries(globalMap)) {
      register(cid, normalizeBindingEntry(raw), false);
    }
    for (const [cid, raw] of Object.entries(wsMap)) {
      register(cid, normalizeBindingEntry(raw), true);
    }

    const nextGlobal = {};
    for (const item of withoutChatId) {
      nextGlobal[item.conversationId] = {
        url: item.url,
        chatId: item.chatId,
        transcriptPath: item.transcriptPath || '',
        workspaceRoot: item.workspaceRoot || '',
        sendCount: item.sendCount || 0,
        lastSentPreset: item.lastSentPreset ?? null,
        sentBundleKeys: normalizeSentBundleKeys(item.sentBundleKeys),
        coldStartDismissed: Boolean(item.coldStartDismissed),
        updatedAt: item.updatedAt || 0,
      };
    }

    for (const [, list] of candidatesByChatId.entries()) {
      const winner = pickWinningBinding(list);
      if (!winner) continue;
      const prevGlobal = normalizeBindingEntry(globalMap[winner.conversationId]);
      if (!prevGlobal || (winner.sendCount || 0) > (prevGlobal.sendCount || 0) || (winner.updatedAt || 0) > (prevGlobal.updatedAt || 0)) {
        migratedBindings += 1;
      }
      const mergedSentBundleKeys = normalizeSentBundleKeys(
        list.flatMap((entry) => entry.sentBundleKeys || [])
      );
      nextGlobal[winner.conversationId] = {
        url: winner.url,
        chatId: winner.chatId,
        transcriptPath: winner.transcriptPath || '',
        workspaceRoot: winner.workspaceRoot || '',
        sendCount: winner.sendCount || 0,
        lastSentPreset: winner.lastSentPreset ?? null,
        sentBundleKeys: mergedSentBundleKeys,
        coldStartDismissed: Boolean(winner.coldStartDismissed),
        updatedAt: winner.updatedAt || 0,
      };
    }

    writeJsonAtomic(sessionMapPath, nextGlobal);
  } catch {}

  return { migratedBindings, migratedSession };
}

export function extractChatIdFromUrl(url) {
  if (typeof url !== 'string') return '';
  const match = url.match(/https?:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : '';
}

export function shortId(id, len = 6) {
  if (!id || typeof id !== 'string') return '';
  return id.slice(0, len);
}
