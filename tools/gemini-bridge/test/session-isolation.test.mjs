import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import {
  clearGlobalSessionBinding,
  findBindingByChatId,
  findGlobalBindingByChatId,
  getGlobalSessionBinding,
  getSessionBinding,
  getWorkspacePrefs,
  listRecentGlobalSessions,
  migrateWorkspaceBindingsToGlobal,
  readGlobalSessions,
  resolveEffectivePartnerSkill,
  setGlobalSessionBinding,
  setGlobalSessionColdStartDismissed,
  setSessionBinding,
  setWorkspacePartnerSkill,
  upsertGlobalSession,
  writeJsonAtomic,
} from '../src/session-store.mjs';
import {
  detectLiveAntigravityConversation,
  extractConversationIdFromAntigravityUrl,
  extractWorkspaceNameFromAntigravityTitle,
} from '../src/mode-resolver.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const HUD_JS_PATH = path.resolve(__dirname, '../hud/hud.js');

test('setSessionBinding and setGlobalSessionBinding enforce strict 1:1 chatId exclusivity', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-iso-1to1-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  const globalDir = path.join(tmpRoot, 'global');
  const ws = path.join(tmpRoot, 'ws');
  process.env.HI_GEMINI_GLOBAL_DIR = globalDir;

  try {
    const url = 'https://gemini.google.com/app/shared12345';
    setSessionBinding(ws, 'conv-a', url, { sendCount: 2 });
    assert.equal(getSessionBinding(ws, 'conv-a')?.chatId, 'shared12345');

    setSessionBinding(ws, 'conv-b', url, { sendCount: 1 });
    assert.equal(getSessionBinding(ws, 'conv-a'), null, 'Previous owner must be evicted on 1:1 transfer');
    assert.equal(getSessionBinding(ws, 'conv-b')?.chatId, 'shared12345');

    const cleanWs = path.join(tmpRoot, 'clean-ws');
    setGlobalSessionBinding('conv-c', url, { workspaceRoot: cleanWs, sendCount: 3 });
    assert.equal(getGlobalSessionBinding('conv-c')?.chatId, 'shared12345');
    assert.equal(fs.existsSync(path.join(cleanWs, '.antigravity')), false, 'setGlobalSessionBinding must NOT create workspace .antigravity/');
    setGlobalSessionBinding('conv-d', url, { workspaceRoot: cleanWs, sendCount: 1 });
    assert.equal(getGlobalSessionBinding('conv-c'), null);
    assert.equal(getGlobalSessionBinding('conv-d')?.chatId, 'shared12345');
    assert.equal(findGlobalBindingByChatId('shared12345')?.conversationId, 'conv-d');
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('findBindingByChatId resolves legacy duplicates deterministically and migrateWorkspaceBindingsToGlobal deduplicates', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-iso-legacy-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  const globalDir = path.join(tmpRoot, 'global');
  const ws = path.join(tmpRoot, 'ProjectX');
  process.env.HI_GEMINI_GLOBAL_DIR = globalDir;

  try {
    const mapPath = path.join(ws, '.antigravity', 'bridge', 'session_map.json');
    writeJsonAtomic(mapPath, {
      'conv-winner': {
        url: 'https://gemini.google.com/app/dupchat999',
        chatId: 'dupchat999',
        sendCount: 4,
        updatedAt: 2000,
      },
      'conv-stale': {
        url: 'https://gemini.google.com/app/dupchat999',
        chatId: 'dupchat999',
        sendCount: 0,
        updatedAt: 1000,
      },
    });
    writeJsonAtomic(path.join(ws, '.antigravity', 'bridge', 'active_session.json'), {
      conversationId: 'conv-winner',
      transcriptPath: '/tmp/winner.jsonl',
      workspaceRoot: ws,
      hookEventName: 'Stop',
      updatedAt: 3000,
    });

    const found = findBindingByChatId(ws, 'dupchat999');
    assert.equal(found?.conversationId, 'conv-winner');

    migrateWorkspaceBindingsToGlobal(ws);
    assert.equal(findGlobalBindingByChatId('dupchat999')?.conversationId, 'conv-winner');
    assert.equal(getGlobalSessionBinding('conv-stale'), null);
    assert.equal(getGlobalSessionBinding('conv-winner')?.workspaceRoot, ws);

    const recent = listRecentGlobalSessions(5);
    assert.equal(recent[0]?.conversationId, 'conv-winner');
    assert.equal(recent[0]?.workspaceName, 'ProjectX');
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('hud.js remains Trusted Types safe (no innerHTML or DOMParser)', () => {
  const raw = fs.readFileSync(HUD_JS_PATH, 'utf8');
  const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.equal(/\binnerHTML\b/.test(codeOnly), false);
  assert.equal(/\bDOMParser\b/.test(codeOnly), false);
});

test('setSessionBinding enforces silent LRU cap while retaining the newly written entry', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-iso-lru-'));
  const ws = path.join(tmpRoot, 'ws');
  try {
    setSessionBinding(ws, 'conv-1', 'https://gemini.google.com/app/c1', { updatedAt: 100, maxEntries: 3 });
    setSessionBinding(ws, 'conv-2', 'https://gemini.google.com/app/c2', { updatedAt: 200, maxEntries: 3 });
    setSessionBinding(ws, 'conv-3', 'https://gemini.google.com/app/c3', { updatedAt: 300, maxEntries: 3 });
    setSessionBinding(ws, 'conv-4', 'https://gemini.google.com/app/c4', { updatedAt: 400, maxEntries: 3 });

    assert.equal(getSessionBinding(ws, 'conv-1'), null, 'Oldest entry should be evicted past LRU cap');
    assert.ok(getSessionBinding(ws, 'conv-2'));
    assert.ok(getSessionBinding(ws, 'conv-3'));
    assert.ok(getSessionBinding(ws, 'conv-4'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('extractConversationIdFromAntigravityUrl, extractWorkspaceNameFromAntigravityTitle, and detectLiveAntigravityConversation isolate live workbench conversation', async () => {
  assert.equal(
    extractConversationIdFromAntigravityUrl('http://127.0.0.1:55515/c/11111111-2222-3333-4444-555555555555?project=demo1234'),
    '11111111-2222-3333-4444-555555555555'
  );
  assert.equal(
    extractConversationIdFromAntigravityUrl('https://chatgpt.com/c/11111111-2222-3333-4444-555555555555'),
    ''
  );
  assert.equal(
    extractConversationIdFromAntigravityUrl('https://gemini.google.com/app/demoChatId0001'),
    ''
  );
  assert.equal(
    extractWorkspaceNameFromAntigravityTitle('Antigravity Gemini Bridge Spec - HiGemini - Antigravity'),
    'HiGemini'
  );
  assert.equal(
    extractWorkspaceNameFromAntigravityTitle('Task View - SampleApp - Antigravity'),
    'SampleApp'
  );
  assert.equal(extractWorkspaceNameFromAntigravityTitle('Hi Gemini - Google Gemini'), '');

  const server = http.createServer((req, res) => {
    if (req.url === '/json/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([
        { type: 'page', title: 'Hi Gemini - Google Gemini', url: 'https://gemini.google.com/app/demoChatId0001' },
        { type: 'page', title: 'Refactor Loop - SampleApp - Antigravity', url: 'http://127.0.0.1:55515/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee?project=abc' },
      ]));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const live = await detectLiveAntigravityConversation('127.0.0.1', port, 800);
    assert.ok(live);
    assert.equal(live.conversationId, 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    assert.equal(live.workspaceName, 'SampleApp');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('migrateWorkspaceBindingsToGlobal preserves lastSentPreset and unions sentBundleKeys across restarts', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-iso-migrate-bundles-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  const globalDir = path.join(tmpRoot, 'global');
  const ws = path.join(tmpRoot, 'ws');
  process.env.HI_GEMINI_GLOBAL_DIR = globalDir;

  try {
    const urlWithChat = 'https://gemini.google.com/app/chatKeepBundles1';
    setGlobalSessionBinding('conv-global', urlWithChat, {
      sendCount: 3,
      lastSentPreset: 'planning',
      sentBundleKeys: ['specTemplates', 'constitution'],
      updatedAt: 2000,
    });
    // Legacy workspace entry sharing the same chatId carries an extra bundle key
    setSessionBinding(ws, 'conv-legacy', urlWithChat, {
      sendCount: 1,
      lastSentPreset: 'architecture',
      sentBundleKeys: ['design', 'specTemplates'],
      updatedAt: 1000,
    });
    // Entry without chatId must also retain its fields
    setGlobalSessionBinding('conv-no-chat', 'https://gemini.google.com/app', {
      sendCount: 1,
      lastSentPreset: 'ui_review',
      sentBundleKeys: ['specTemplates'],
      updatedAt: 1500,
    });

    migrateWorkspaceBindingsToGlobal(ws);

    const winner = getGlobalSessionBinding('conv-global');
    assert.ok(winner);
    assert.equal(winner.lastSentPreset, 'planning');
    assert.deepEqual(winner.sentBundleKeys, ['specTemplates', 'constitution', 'design']);

    const noChat = getGlobalSessionBinding('conv-no-chat');
    assert.ok(noChat);
    assert.equal(noChat.lastSentPreset, 'ui_review');
    assert.deepEqual(noChat.sentBundleKeys, ['specTemplates']);
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('workspacePrefs partnerSkill precedence survives upsertGlobalSession and coldStartDismissed resets cleanly', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-iso-skill-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  const globalDir = path.join(tmpRoot, 'global');
  const ws = path.join(tmpRoot, 'CleanRepo');
  process.env.HI_GEMINI_GLOBAL_DIR = globalDir;

  try {
    // 1. SDD default used when no local override exists
    const sddManifest = { partnerSkill: 'sdd-partner' };
    assert.deepEqual(resolveEffectivePartnerSkill(ws, sddManifest), {
      partnerSkill: 'sdd-partner',
      source: 'sdd',
      hasLocalOverride: false,
    });

    // 2. Local override wins and never creates workspace .antigravity/
    setWorkspacePartnerSkill(ws, '@local-partner');
    assert.equal(fs.existsSync(path.join(ws, '.antigravity')), false);
    assert.equal(getWorkspacePrefs(ws)?.partnerSkill, 'local-partner');
    assert.deepEqual(resolveEffectivePartnerSkill(ws, sddManifest), {
      partnerSkill: 'local-partner',
      source: 'local',
      hasLocalOverride: true,
    });

    // 3. upsertGlobalSession (called by Hooks) must preserve workspacePrefs & coldStartDismissed
    upsertGlobalSession({ conversationId: 'conv-hook-1', workspaceRoot: ws, hookEventName: 'SessionStart' });
    setGlobalSessionColdStartDismissed('conv-hook-1', true, ws);
    upsertGlobalSession({ conversationId: 'conv-hook-1', workspaceRoot: ws, hookEventName: 'PreInvocation' });
    assert.equal(getWorkspacePrefs(ws)?.partnerSkill, 'local-partner');
    assert.equal(readGlobalSessions().sessions['conv-hook-1']?.coldStartDismissed, true);

    // 4. Explicit empty string unbinds locally overriding SDD manifest; null clears override
    setWorkspacePartnerSkill(ws, '');
    assert.deepEqual(resolveEffectivePartnerSkill(ws, sddManifest), {
      partnerSkill: null,
      source: null,
      hasLocalOverride: true,
    });
    setWorkspacePartnerSkill(ws, null);
    assert.deepEqual(resolveEffectivePartnerSkill(ws, sddManifest), {
      partnerSkill: 'sdd-partner',
      source: 'sdd',
      hasLocalOverride: false,
    });

    // 5. Bound coldStartDismissed persists for same chatId, resets on chatId change and clearGlobalSessionBinding
    setGlobalSessionBinding('conv-hook-1', 'https://gemini.google.com/app/chatA1', {
      workspaceRoot: ws,
      coldStartDismissed: true,
    });
    assert.equal(getGlobalSessionBinding('conv-hook-1')?.coldStartDismissed, true);

    setGlobalSessionBinding('conv-hook-1', 'https://gemini.google.com/app/chatB2', {
      workspaceRoot: ws,
    });
    assert.equal(getGlobalSessionBinding('conv-hook-1')?.coldStartDismissed, false);

    setGlobalSessionColdStartDismissed('conv-hook-1', true, ws);
    assert.equal(getGlobalSessionBinding('conv-hook-1')?.coldStartDismissed, true);
    clearGlobalSessionBinding('conv-hook-1', ws);
    assert.equal(readGlobalSessions().sessions['conv-hook-1']?.coldStartDismissed, false);
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
