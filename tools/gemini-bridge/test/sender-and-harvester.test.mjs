import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { activateGeminiTool, buildManifestGuidanceSuffix, buildPrompt, captureResponseProgressSnapshot, classifyGeminiNetworkUrl, classifyPostStopRpcUrl, classifyProcessSessionPreWarmRequest, createContextNotesFile, createProcessSessionPreWarmGate, createSendNetworkMonitor, deactivateActiveGeminiTools, extractGeminiChatId, interruptActiveGenerationIfNeeded, navigateToNewGeminiChat, prependPartnerSkillMention, reconcileGeminiToolState, resolveDirectiveMode, resolveSafeWorkspaceAttachments, sendToGemini, shouldOffloadContextAsFile } from '../src/gemini-sender.mjs';
import { ensureDeepResearchPanelReady, extractCanvasFromDom, extractLastResponseFromDom, htmlToGfmMarkdown, inferCanvasExtension, writeHarvestArtifacts } from '../src/gemini-harvester.mjs';
import { deliverHandoff, formatHandoffCommand } from '../src/antigravity-injector.mjs';
import {
  appendBridgeLog,
  clearSessionBinding,
  findBindingByChatId,
  getBridgePaths,
  getGlobalBridgePaths,
  getSessionBinding,
  incrementSessionSendCount,
  listSessionBindings,
  setSessionBinding,
  writeSendDebugSnapshot,
} from '../src/session-store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROMPTS = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/prompts.json'), 'utf8'));

test('extractGeminiChatId parses /app/<id> URLs and rejects bare /app', () => {
  assert.equal(extractGeminiChatId('https://gemini.google.com/app/abc123_XYZ'), 'abc123_XYZ');
  assert.equal(extractGeminiChatId('https://gemini.google.com/u/1/app/chat999?hl=zh'), 'chat999');
  assert.equal(extractGeminiChatId('https://gemini.google.com/app'), '');
  assert.equal(extractGeminiChatId('https://accounts.google.com/signin'), '');
});

test('buildPrompt puts user question first, removes XML tags, and supports context attachment offloading', () => {
  const firstWithCtx = buildPrompt(PROMPTS, {
    intentModeId: 'ui_review',
    userInput: '\u200B审查导航栏对比度',
    transcriptSummary: '> **记录 1**\n> - **背景诉求**：调整顶栏',
    turnCount: 1,
    isFollowUp: false,
  });
  assert.ok(firstWithCtx.startsWith('审查导航栏对比度'), 'User question must appear first');
  assert.ok(firstWithCtx.indexOf('审查导航栏对比度') < firstWithCtx.indexOf('附：近期开发背景记录'));
  assert.ok(!firstWithCtx.includes('<antigravity_context>'));
  assert.ok(!firstWithCtx.includes('\u200B'));
  assert.ok(firstWithCtx.includes('【开发落地清单】'));
  assert.ok(firstWithCtx.includes('补充说明：'));
  assert.ok(firstWithCtx.includes('界面视觉层级'));
  assert.ok(firstWithCtx.includes('结合当前界面'));
  assert.ok(!firstWithCtx.includes('所附截图'));
  assert.ok(!firstWithCtx.includes('协同模式：'));
  assert.ok(!firstWithCtx.includes('本次为【'));
  assert.ok(!firstWithCtx.includes('本地代码代理执行'));

  const uiWithImage = buildPrompt(PROMPTS, {
    intentModeId: 'ui_review',
    userInput: '帮我看看这个顶栏',
    hasImageAttachments: true,
    includeDirective: true,
  });
  assert.ok(uiWithImage.includes('结合所附截图'));
  assert.ok(!uiWithImage.includes('结合当前界面'));
  assert.ok(uiWithImage.includes('【开发落地清单】'));

  const switchedToDebug = buildPrompt(PROMPTS, {
    intentModeId: 'debugging',
    userInput: '这里还是会闪烁',
    includeDirective: true,
    isPresetSwitch: true,
  });
  assert.ok(switchedToDebug.includes('接下来想切到疑难会诊视角，遇到个比较棘手的问题'));
  assert.ok(switchedToDebug.includes('【开发落地清单】'));

  const offloaded = buildPrompt(PROMPTS, {
    intentModeId: 'architecture',
    userInput: '审计状态机竞态',
    transcriptSummary: '> **记录 1**\n> - **背景诉求**：长摘要正文',
    turnCount: 3,
    isFollowUp: true,
    contextAttachedFilename: 'recent-dev-notes-123.md',
  });
  assert.ok(offloaded.startsWith('审计状态机竞态'));
  assert.ok(offloaded.includes('recent-dev-notes-123.md'));
  assert.ok(offloaded.includes('供你参考'));
  assert.ok(!offloaded.includes('长摘要正文'), 'Offloaded context must not be inlined');
  assert.ok(!offloaded.includes('附：近期开发背景记录'));

  const debugTurn = buildPrompt(PROMPTS, {
    intentModeId: 'debugging',
    userInput: '定位竞态条件',
    transcriptSummary: '',
    turnCount: 0,
    isFollowUp: false,
  });
  assert.ok(debugTurn.includes('根因排查'));
  assert.ok(!debugTurn.includes('本次为【'));

  const archTurn = buildPrompt(PROMPTS, {
    intentModeId: 'architecture',
    userInput: '审计状态机',
    transcriptSummary: '',
    turnCount: 0,
    isFollowUp: false,
  });
  assert.ok(archTurn.includes('模块职责边界'));
  assert.ok(!archTurn.includes('本次为【'));

  const bridgeCfg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/bridge.config.json'), 'utf8'));
  assert.equal(bridgeCfg.sender?.contextAsFileThreshold, 0, 'contextAsFileThreshold must default to 0 to always offload notes');
  assert.equal(shouldOffloadContextAsFile({ transcriptLength: 120, turnCount: 1, threshold: 0, alreadyUsingFileChannel: false, hasSlot: true }), true);
  assert.equal(shouldOffloadContextAsFile({ transcriptLength: 120, turnCount: 1, threshold: 0, alreadyUsingFileChannel: false, hasSlot: false }), false);
  assert.equal(shouldOffloadContextAsFile({ transcriptLength: 0, turnCount: 0, threshold: 0, alreadyUsingFileChannel: false, hasSlot: true }), false);
  assert.equal(shouldOffloadContextAsFile({ transcriptLength: 500, turnCount: 1, threshold: 2000, alreadyUsingFileChannel: false, hasSlot: true }), false);
  assert.equal(shouldOffloadContextAsFile({ transcriptLength: 2500, turnCount: 1, threshold: 2000, alreadyUsingFileChannel: false, hasSlot: true }), true);
  assert.ok(!PROMPTS.summarizeTemplate.includes('本地代码代理直接作为唯一依据执行'));

  const firstNoCtx = buildPrompt(PROMPTS, {
    intentModeId: 'planning',
    userInput: '设计缓存层',
    transcriptSummary: '',
    turnCount: 0,
    isFollowUp: false,
  });
  assert.ok(!firstNoCtx.includes('附：近期开发背景记录'));
  assert.ok(firstNoCtx.includes('设计缓存层'));

  const followUp = buildPrompt(PROMPTS, {
    intentModeId: 'architecture',
    userInput: '改成 LRU 策略',
    transcriptSummary: '',
    turnCount: 0,
    isFollowUp: true,
  });
  assert.equal(followUp, '改成 LRU 策略');

  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ctx-notes-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ctx-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;
  try {
    const notes = createContextNotesFile(tmpWs, {
      content: '\u200B> **记录 1**\n> - **背景诉求**：[a.js](file://' + tmpWs + '/src/a.js)',
      turnCount: 1,
      now: 1700000000001,
    });
    assert.ok(notes);
    assert.equal(notes.filename, 'recent-dev-notes-1700000000001.md');
    assert.ok(notes.filePath.startsWith(tmpGlobal), 'Context notes must be stored in global tmp dir');
    assert.equal(fs.existsSync(path.join(tmpWs, '.antigravity')), false, 'Context notes must NOT create workspace .antigravity/');
    const saved = fs.readFileSync(notes.filePath, 'utf8');
    assert.ok(saved.includes('# 近期开发背景记录（共 1 条）'));
    assert.ok(saved.includes('`src/a.js`'));
    assert.equal(saved.includes('file://'), false);
    assert.equal(saved.includes('\u200B'), false);
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('htmlToGfmMarkdown converts tables, fenced code blocks with language, and asset images', () => {
  const html = `
    <h2>架构规范</h2>
    <p>核心模块如下：</p>
    <table>
      <thead><tr><th>模块</th><th>职责</th></tr></thead>
      <tbody><tr><td>sender</td><td>发送图文</td></tr></tbody>
    </table>
    <pre><code class="language-ts">const ok: boolean = true;</code></pre>
    <p><img src="./assets/turn-123-1.png" alt="UI 设计图"></p>
  `;
  const md = htmlToGfmMarkdown(html);
  assert.ok(md.includes('## 架构规范'));
  assert.ok(md.includes('| 模块 | 职责 |'));
  assert.ok(md.includes('| sender | 发送图文 |'));
  assert.ok(md.includes('```ts\nconst ok: boolean = true;\n```'));
  assert.ok(md.includes('![UI 设计图](./assets/turn-123-1.png)'));
});

test('writeHarvestArtifacts writes assets, timestamped spec, and latest-spec.md', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-harvest-'));
  try {
    const pngBase64 = Buffer.from('fake-image-payload').toString('base64');
    const saved = writeHarvestArtifacts(
      tmpDir,
      '# 终版规范\n\n![设计图](./assets/turn-100-1.png)\n',
      [
        { type: 'image', filename: 'turn-100-1.png', base64: pngBase64 },
        { type: 'svg', filename: 'turn-100-2.svg', svgText: '<svg xmlns="http://www.w3.org/2000/svg"></svg>', pngFilename: 'turn-100-2.png', pngBase64 },
      ],
      new Date('2026-12-19T10:20:30')
    );

    assert.equal(saved.specFilename, 'spec-20261219-102030.md');
    assert.ok(fs.existsSync(saved.specPath));
    assert.ok(fs.existsSync(saved.latestSpecPath));
    const savedSpecText = fs.readFileSync(saved.specPath, 'utf8');
    assert.equal(savedSpecText, fs.readFileSync(saved.latestSpecPath, 'utf8'));
    assert.ok(savedSpecText.includes('<!-- HIGEMINI_HANDOFF_INDEX_START -->'), 'Harvested spec must include Handoff Index header');
    assert.ok(savedSpecText.includes('- **Source-Spec**: `.antigravity/specs/spec-20261219-102030.md`'));
    assert.ok(savedSpecText.includes('Images: `.antigravity/specs/assets/turn-100-1.png`, `.antigravity/specs/assets/turn-100-2.png`'));
    assert.ok(fs.existsSync(path.join(tmpDir, 'assets', 'turn-100-1.png')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'assets', 'turn-100-2.svg')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'assets', 'turn-100-2.png')));

    const cmd = formatHandoffCommand(PROMPTS, saved.specRelPath, saved.assetRelPaths);
    assert.equal(cmd, '/apply-gemini @.antigravity/specs/spec-20261219-102030.md 请按规范执行');

    const withCanvas = writeHarvestArtifacts(
      tmpDir,
      '# 主回复\n',
      [],
      new Date('2026-12-19T13:40:00'),
      { title: 'prototype.html', ext: 'html', content: '<!DOCTYPE html><html></html>' }
    );
    assert.equal(withCanvas.canvasFilename, 'canvas-20261219-134000.html');
    assert.ok(fs.existsSync(withCanvas.canvasPath));
    assert.ok(fs.existsSync(path.join(tmpDir, 'latest-canvas.html')));
    const specWithCanvas = fs.readFileSync(withCanvas.specPath, 'utf8');
    assert.ok(specWithCanvas.includes('Canvas: `.antigravity/specs/canvas-20261219-134000.html`'), 'Handoff Index must list Canvas artifact');
    assert.ok(specWithCanvas.includes('关联 Canvas 原型产物'), 'Spec must note linked Canvas artifact in header');
    assert.ok(specWithCanvas.includes('.antigravity/specs/canvas-20261219-134000.html'));
    assert.equal(fs.readFileSync(withCanvas.latestSpecPath, 'utf8'), specWithCanvas);
    const cmdCanvas = formatHandoffCommand(PROMPTS, withCanvas.specRelPath, [], withCanvas.canvasRelPath);
    assert.equal(cmdCanvas, '/apply-gemini @.antigravity/specs/spec-20261219-134000.md 请按规范执行');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('writeSendDebugSnapshot and appendBridgeLog persist diagnostics under global HI_GEMINI_GLOBAL_DIR without touching workspace', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-debug-log-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-debug-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;
  try {
    const globalPaths = getGlobalBridgePaths();
    writeSendDebugSnapshot(tmpWs, {
      status: 'failed',
      intentModeId: 'ui_review',
      userInput: '测试草稿',
      error: 'Click intercepted',
    });
    appendBridgeLog(tmpWs, 'ERROR', 'sendPrompt failed', { error: 'Click intercepted' });

    assert.equal(fs.existsSync(path.join(tmpWs, '.antigravity')), false, 'Diagnostics must NOT create workspace .antigravity/');
    assert.ok(fs.existsSync(globalPaths.lastSendDebugPath));
    const snap = JSON.parse(fs.readFileSync(globalPaths.lastSendDebugPath, 'utf8'));
    assert.equal(snap.status, 'failed');
    assert.equal(snap.userInput, '测试草稿');
    assert.equal(snap.error, 'Click intercepted');

    assert.ok(fs.existsSync(globalPaths.logPath));
    const line = fs.readFileSync(globalPaths.logPath, 'utf8').trim();
    const parsedLog = JSON.parse(line);
    assert.equal(parsedLog.level, 'ERROR');
    assert.equal(parsedLog.message, 'sendPrompt failed');
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('findBindingByChatId enforces strict 1:1 chatId transfer and persists transcriptPath', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-bind-map-'));
  try {
    setSessionBinding(tmpWs, 'conv-111111', 'https://gemini.google.com/app/chatAAA', {
      transcriptPath: '/logs/conv1.jsonl',
      sendCount: 2,
    });
    setSessionBinding(tmpWs, 'conv-222222', 'https://gemini.google.com/app/chatBBB', {
      transcriptPath: '/logs/conv2.jsonl',
      sendCount: 1,
    });

    const unique = findBindingByChatId(tmpWs, 'chatAAA');
    assert.ok(unique);
    assert.equal(unique.conversationId, 'conv-111111');
    assert.equal(unique.transcriptPath, '/logs/conv1.jsonl');
    assert.equal(findBindingByChatId(tmpWs, 'missingChat'), null);

    // Strict 1:1: binding conv-333333 to chatBBB transfers ownership away from conv-222222
    setSessionBinding(tmpWs, 'conv-333333', 'https://gemini.google.com/app/chatBBB', {
      transcriptPath: '/logs/conv3.jsonl',
      sendCount: 0,
    });
    const transferred = findBindingByChatId(tmpWs, 'chatBBB');
    assert.equal(transferred?.conversationId, 'conv-333333');
    assert.equal(transferred?.transcriptPath, '/logs/conv3.jsonl');

    const all = listSessionBindings(tmpWs);
    assert.equal(all.length, 2);
    assert.ok(all.every((b) => typeof b.shortId === 'string' && b.shortId.length === 6));
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('resolveDirectiveMode and session binding persist lastSentPreset across first send, follow-up, preset switch, and rebind', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-preset-state-'));
  try {
    // 1. First turn (unbound) -> include directive, not a switch
    const firstState = resolveDirectiveMode(null, 'planning');
    assert.equal(firstState.shouldIncludeDirective, true);
    assert.equal(firstState.isPresetSwitch, false);

    setSessionBinding(tmpWs, 'conv-preset-1', 'https://gemini.google.com/app/chatP1', {
      sendCount: 1,
      lastSentPreset: 'planning',
    });
    const afterFirst = getSessionBinding(tmpWs, 'conv-preset-1');
    assert.equal(afterFirst.lastSentPreset, 'planning');

    // 2. Same-preset follow-up -> suppress directive
    const sameState = resolveDirectiveMode(afterFirst, 'planning');
    assert.equal(sameState.shouldIncludeDirective, false);
    assert.equal(sameState.isPresetSwitch, false);

    const samePrompt = buildPrompt(PROMPTS, {
      intentModeId: 'planning',
      userInput: '再细化一下第三步',
      includeDirective: sameState.shouldIncludeDirective,
      isPresetSwitch: sameState.isPresetSwitch,
    });
    assert.equal(samePrompt, '再细化一下第三步');

    // Increment without preset keeps existing lastSentPreset (e.g. raw summarize send)
    incrementSessionSendCount(tmpWs, 'conv-preset-1');
    assert.equal(getSessionBinding(tmpWs, 'conv-preset-1').lastSentPreset, 'planning');

    // 3. Switch preset -> re-include transitional directive and persist new preset
    const switchState = resolveDirectiveMode(getSessionBinding(tmpWs, 'conv-preset-1'), 'ui_review');
    assert.equal(switchState.shouldIncludeDirective, true);
    assert.equal(switchState.isPresetSwitch, true);

    const switchPrompt = buildPrompt(PROMPTS, {
      intentModeId: 'ui_review',
      userInput: '帮我走查这个弹窗排版',
      includeDirective: switchState.shouldIncludeDirective,
      isPresetSwitch: switchState.isPresetSwitch,
      hasImageAttachments: false,
    });
    assert.ok(switchPrompt.includes('接下来想切到UI/交互走查视角'));
    assert.ok(switchPrompt.includes('结合当前界面'));

    incrementSessionSendCount(tmpWs, 'conv-preset-1', 'ui_review');
    assert.equal(getSessionBinding(tmpWs, 'conv-preset-1').lastSentPreset, 'ui_review');

    // 4. Rebind to a different chatId -> resets lastSentPreset to null
    setSessionBinding(tmpWs, 'conv-preset-1', 'https://gemini.google.com/app/chatP2', {
      chatId: 'chatP2',
    });
    assert.equal(getSessionBinding(tmpWs, 'conv-preset-1').lastSentPreset, null);

    // 5. Clear binding -> gone
    clearSessionBinding(tmpWs, 'conv-preset-1');
    assert.equal(getSessionBinding(tmpWs, 'conv-preset-1'), null);
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('countAttachments scopes preview/loading queries to inputAreaContainer and filters visible elements', () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  assert.ok(Array.isArray(selectors.gemini?.inputAreaContainer));
  assert.ok(selectors.gemini.inputAreaContainer.includes('input-area-v2'));

  const senderSrc = fs.readFileSync(path.resolve(__dirname, '../src/gemini-sender.mjs'), 'utf8');
  const start = senderSrc.indexOf('async function countAttachments');
  const end = senderSrc.indexOf('async function waitForAttachmentsSettled');
  assert.ok(start >= 0 && end > start);
  const fnBody = senderSrc.slice(start, end);
  assert.ok(fnBody.includes('inputAreaContainer'));
  assert.ok(fnBody.includes('root.querySelectorAll'));
  assert.ok(fnBody.includes('isVisible(el)'));
  assert.equal(fnBody.includes('document.querySelectorAll'), false);
});

test('buildManifestGuidanceSuffix and buildPrompt weave Canvas prototype specs and layerOrder gently', () => {
  const manifest = {
    uiPrototype: {
      enabled: true,
      carrier: 'gemini-canvas',
      viewports: ['Desktop 1440x900', 'Mobile 390x844'],
      requiredStates: ['Default', 'Loading', 'Empty', 'Error'],
      designTokensSummary: '暖纸感浅色基线与等宽数字',
      antiPatterns: ['霓虹渐变', '指令式喊单'],
    },
    executionWorkflow: {
      layerOrder: ['core', 'backend', 'contracts', 'frontend'],
    },
  };

  const canvasGuidance = buildManifestGuidanceSuffix({
    intentModeId: 'ui_review',
    geminiTool: 'canvas',
    manifest,
  });
  assert.ok(canvasGuidance.includes('Desktop 1440x900 / Mobile 390x844'));
  assert.ok(canvasGuidance.includes('Default、Loading、Empty、Error'));
  assert.ok(canvasGuidance.includes('暖纸感浅色基线与等宽数字'));
  assert.ok(canvasGuidance.includes('霓虹渐变、指令式喊单'));

  const firstPlanPrompt = buildPrompt(PROMPTS, {
    intentModeId: 'planning',
    userInput: '设计期权链筛选页',
    geminiTool: 'canvas',
    manifest,
    includeDirective: true,
  });
  assert.ok(firstPlanPrompt.includes('core → backend → contracts → frontend'));
  assert.ok(firstPlanPrompt.includes('零后端依赖的单页预览'));

  // Same-preset follow-up with Canvas toggled on still gets gentle Canvas spec clause
  const followUpCanvas = buildPrompt(PROMPTS, {
    intentModeId: 'ui_review',
    userInput: '把筛选栏再紧凑一点',
    geminiTool: 'canvas',
    manifest,
    includeDirective: false,
  });
  assert.ok(followUpCanvas.includes('零后端依赖的单页预览'));
  assert.equal(followUpCanvas.includes('core → backend'), false);

  // Disabled UI prototype omits Canvas clause cleanly
  const disabledManifest = { ...manifest, uiPrototype: { ...manifest.uiPrototype, enabled: false } };
  assert.equal(buildManifestGuidanceSuffix({ intentModeId: 'ui_review', geminiTool: 'canvas', manifest: disabledManifest }), '');

  // Single-module convergence guardrail inside layerOrder clause
  assert.ok(firstPlanPrompt.includes('未触及的其他层级直接跳过'));
  assert.ok(firstPlanPrompt.includes('实际触及的模块子集'));
  assert.ok(firstPlanPrompt.includes('无需强行凑清单'));

  // Free-chat mode (`intentModeId: 'none'` or omitted) injects ZERO directive, layerOrder, or Canvas clause
  assert.equal(resolveDirectiveMode({ sendCount: 2, lastSentPreset: 'planning' }, 'none').shouldIncludeDirective, false);
  assert.equal(resolveDirectiveMode({ sendCount: 2, lastSentPreset: 'none' }, 'planning').shouldIncludeDirective, true);
  assert.equal(resolveDirectiveMode({ sendCount: 2, lastSentPreset: 'none' }, 'planning').isPresetSwitch, false);
  assert.equal(buildManifestGuidanceSuffix({ intentModeId: 'none', geminiTool: 'canvas', manifest }), '');
  assert.equal(
    buildPrompt(PROMPTS, {
      intentModeId: 'none',
      userInput: '帮忙检查下这几家是否合理，是否可以继续推进',
      geminiTool: 'canvas',
      manifest,
      includeDirective: true,
    }),
    '帮忙检查下这几家是否合理，是否可以继续推进'
  );
  assert.equal(
    buildPrompt(PROMPTS, {
      userInput: '纯自由提问',
      manifest,
    }),
    '纯自由提问'
  );
  assert.equal(
    buildPrompt(PROMPTS, {
      intentModeId: 'none',
      userInput: '结合附件看看',
      contextAttachedFilename: 'recent-dev-notes-999.md',
      turnCount: 2,
      manifest,
    }),
    '结合附件看看\n\n（我把近期 2 条相关的开发背景记录整理在了附件 `recent-dev-notes-999.md` 里，供你参考。）'
  );
});

test('activateGeminiTool expands More tools submenu on hover, clicks menuitemcheckbox Canvas, and skips toggle when already checked', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));

  const createMockGeminiPage = ({ initialCanvasChecked = 'false', expandOn = 'hover' } = {}) => {
    const state = {
      menuOpen: false,
      submenuOpen: false,
      canvasChecked: initialCanvasChecked,
      events: [],
    };

    const makeLocator = (selector) => {
      const isVisible = () => {
        if (selector === "button[aria-label*='Upload & tools']") return true;
        if (state.menuOpen && /More tools/.test(selector) && /menuitem|button/.test(selector)) return true;
        if (
          state.submenuOpen
          && /Canvas/.test(selector)
          && selector.includes('menuitemcheckbox')
        ) {
          return true;
        }
        return false;
      };
      return {
        first() { return this; },
        async count() { return isVisible() ? 1 : 0; },
        async isVisible() { return isVisible(); },
        async hover() {
          state.events.push(`hover:${selector}`);
          if (expandOn === 'hover' && state.menuOpen && /More tools/.test(selector)) {
            state.submenuOpen = true;
          }
        },
        async click() {
          state.events.push(`click:${selector}`);
          if (selector === "button[aria-label*='Upload & tools']") {
            state.menuOpen = true;
          } else if (/More tools/.test(selector) && expandOn === 'click') {
            state.submenuOpen = true;
          } else if (/Canvas/.test(selector) && state.submenuOpen) {
            state.canvasChecked = state.canvasChecked === 'true' ? 'false' : 'true';
            state.menuOpen = false;
            state.submenuOpen = false;
          }
        },
        async evaluate(fn) {
          const fakeEl = {
            getAttribute(name) {
              if (/Canvas/.test(selector) && name === 'aria-checked') return state.canvasChecked;
              return null;
            },
            click() {
              state.events.push(`eval-click:${selector}`);
              if (/Canvas/.test(selector) && state.submenuOpen) {
                state.canvasChecked = state.canvasChecked === 'true' ? 'false' : 'true';
              }
            },
          };
          return fn(fakeEl);
        },
      };
    };

    const page = {
      locator: (sel) => makeLocator(sel),
      keyboard: {
        async press(key) {
          state.events.push(`press:${key}`);
          if (key === 'Escape') {
            if (state.submenuOpen) state.submenuOpen = false;
            else state.menuOpen = false;
          }
        },
      },
    };
    return { page, state };
  };

  // Case A: Canvas inside More tools submenu (hover to expand), unchecked -> clicks Canvas
  const caseA = createMockGeminiPage({ initialCanvasChecked: 'false', expandOn: 'hover' });
  const okA = await activateGeminiTool(caseA.page, 'canvas', selectors);
  assert.equal(okA, true);
  assert.equal(caseA.state.canvasChecked, 'true');
  assert.ok(caseA.state.events.some((e) => e.startsWith('hover:') && e.includes('More tools')));
  assert.ok(caseA.state.events.some((e) => e.startsWith('click:') && e.includes('Canvas')));

  // Case B: Canvas already checked -> returns true WITHOUT toggling it off, presses Escape to close menu
  const caseB = createMockGeminiPage({ initialCanvasChecked: 'true', expandOn: 'hover' });
  const okB = await activateGeminiTool(caseB.page, 'canvas', selectors);
  assert.equal(okB, true);
  assert.equal(caseB.state.canvasChecked, 'true');
  assert.equal(caseB.state.events.some((e) => e.includes('click:') && e.includes('Canvas')), false);
  assert.ok(caseB.state.events.includes('press:Escape'));
});

test('extractCanvasFromDom harvests inline-preview via Monaco models and selectors strip inline Canvas noise', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  assert.ok(selectors.gemini.responseNoise.includes('inline-preview'));
  assert.ok(selectors.gemini.responseNoise.includes('immersive-entry-chip'));
  assert.ok(selectors.gemini.canvasPanel.includes('inline-preview'));
  assert.ok(selectors.gemini.canvasTitle.includes('.title-container .title'));

  // Pure extension inference helper
  assert.equal(inferCanvasExtension({ title: 'demo.tsx', langId: 'javascript', isCode: true, rawText: '' }), 'tsx');
  assert.equal(inferCanvasExtension({ title: 'Hi Gemini Canvas Smoke Test', langId: 'html', isCode: true, rawText: '' }), 'html');
  assert.equal(inferCanvasExtension({ title: 'Component', langId: 'typescript', isCode: true, rawText: '' }), 'ts');
  assert.equal(inferCanvasExtension({ title: 'Script', langId: 'javascript', isCode: true, rawText: '' }), 'js');
  assert.equal(inferCanvasExtension({ title: 'Styles', langId: 'css', isCode: true, rawText: '' }), 'css');
  assert.equal(inferCanvasExtension({ title: 'Tool', langId: 'python', isCode: true, rawText: '' }), 'py');
  assert.equal(inferCanvasExtension({ title: 'Spec', langId: 'markdown', isCode: false, rawText: '' }), 'md');
  assert.equal(inferCanvasExtension({ title: 'Smoke', isCode: true, rawText: '<!DOCTYPE html><html></html>' }), 'html');

  // Simulate inline-preview with hidden <xap-code-editor> and live window.monaco model
  const htmlCode = '<!DOCTYPE html>\n<html><body>Hi Gemini Canvas Smoke Test</body></html>';
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  try {
    const fakeTitleEl = { textContent: 'Hi Gemini Canvas Smoke Test', value: undefined };
    const fakeHiddenEditor = {
      tagName: 'XAP-CODE-EDITOR',
      className: 'code-content hidden',
      innerText: '<Loading...',
      innerHTML: '',
    };
    const fakePanel = {
      tagName: 'INLINE-PREVIEW',
      className: 'ng-star-inserted',
      getBoundingClientRect: () => ({ width: 612, height: 808 }),
      querySelector: (sel) => {
        if (sel === '.title-container .title') return fakeTitleEl;
        if (sel === 'xap-code-editor') return fakeHiddenEditor;
        return null;
      },
    };
    globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1' });
    globalThis.window = { getComputedStyle: globalThis.getComputedStyle };
    globalThis.document = {
      querySelectorAll: (sel) => (sel === 'inline-preview' ? [fakePanel] : []),
      querySelector: () => null,
    };
    globalThis.window = {
      monaco: {
        editor: {
          getModels: () => [
            { getValue: () => htmlCode, getLanguageId: () => 'html' },
          ],
        },
      },
    };
    const mockPage = {
      evaluate: async (fn, arg) => fn(arg),
    };
    const extracted = await extractCanvasFromDom(mockPage, selectors);
    assert.ok(extracted);
    assert.equal(extracted.title, 'Hi Gemini Canvas Smoke Test');
    assert.equal(extracted.ext, 'html');
    assert.equal(extracted.isCode, true);
    assert.equal(extracted.rawText, htmlCode);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.getComputedStyle = prevGetComputedStyle;
  }
});

test('deactivateActiveGeminiTools clears sticky tool chips and respects keepTool', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  assert.ok(Array.isArray(selectors.gemini.activeToolCloseButton));
  assert.ok(selectors.gemini.activeToolCloseButton.includes("toolbox-drawer button[aria-label*='close' i]"));

  const createMockChipPage = (initialChips) => {
    let chips = [...initialChips];
    const clicked = [];
    const page = {
      locator: (sel) => {
        const matches = () => {
          if (!/toolbox-drawer/.test(sel)) return [];
          return chips.map((chip, idx) => ({ chip, idx }));
        };
        return {
          async count() { return matches().length; },
          nth(i) {
            return {
              async isVisible() { return Boolean(matches()[i]); },
              async evaluate(fn) {
                const entry = matches()[i];
                if (!entry) return '';
                const fakeEl = {
                  getAttribute: (name) => (name === 'aria-label' ? entry.chip.ariaLabel : null),
                  closest: () => ({ textContent: entry.chip.label }),
                  click: () => {
                    clicked.push(entry.chip.ariaLabel);
                    chips = chips.filter((c) => c !== entry.chip);
                  },
                };
                return fn(fakeEl);
              },
              async click() {
                const entry = matches()[i];
                if (!entry) return;
                clicked.push(entry.chip.ariaLabel);
                chips = chips.filter((c) => c !== entry.chip);
              },
            };
          },
          first() { return this.nth(0); },
        };
      },
    };
    return { page, clicked, remaining: () => chips };
  };

  // Clears Canvas when no keepTool specified
  const p1 = createMockChipPage([{ label: 'Canvas', ariaLabel: 'close Canvas' }]);
  const cleared1 = await deactivateActiveGeminiTools(p1.page, selectors);
  assert.equal(cleared1, 1);
  assert.deepEqual(p1.clicked, ['close Canvas']);
  assert.equal(p1.remaining().length, 0);

  // Immediately returns 0 when no sticky chips exist
  const clearedEmpty = await deactivateActiveGeminiTools(p1.page, selectors);
  assert.equal(clearedEmpty, 0);

  // Respects keepTool: closes Deep research while keeping Canvas
  const p2 = createMockChipPage([
    { label: 'Canvas', ariaLabel: 'close Canvas' },
    { label: 'Deep research', ariaLabel: 'close Deep research' },
  ]);
  const cleared2 = await deactivateActiveGeminiTools(p2.page, selectors, { keepTool: 'canvas' });
  assert.equal(cleared2, 1);
  assert.deepEqual(p2.clicked, ['close Deep research']);
  assert.deepEqual(p2.remaining().map((c) => c.label), ['Canvas']);
});

test('extractCanvasFromDom clicks Code tab to lazy-load Monaco when Preview mode has no models yet, then restores Preview', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  assert.ok(Array.isArray(selectors.gemini.canvasCodeTabButton));
  assert.ok(Array.isArray(selectors.gemini.canvasPreviewTabButton));
  assert.ok(selectors.gemini.canvasContent.includes('.view-lines'));

  const htmlCode = '<!DOCTYPE html>\n<html><body>Lazy Monaco Smoke Test</body></html>';
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  try {
    const events = [];
    const fakeTitleEl = { textContent: 'Hi Gemini Canvas Smoke Test', value: undefined };
    const fakeHiddenEditor = {
      tagName: 'XAP-CODE-EDITOR',
      className: 'code-content hidden',
      innerText: '<Loading...',
      innerHTML: '',
    };
    const fakePanel = {
      tagName: 'INLINE-PREVIEW',
      className: 'ng-star-inserted',
      getBoundingClientRect: () => ({ width: 612, height: 808 }),
      querySelector: (sel) => {
        if (sel === '.title-container .title') return fakeTitleEl;
        if (sel === 'xap-code-editor') return fakeHiddenEditor;
        return null;
      },
    };
    globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1' });
    globalThis.window = { getComputedStyle: globalThis.getComputedStyle };
    globalThis.document = {
      querySelectorAll: (sel) => (sel === 'inline-preview' ? [fakePanel] : []),
      querySelector: () => null,
    };
    // Monaco starts undefined until Code tab is clicked
    globalThis.window = {};

    const makeTabBtn = (kind) => ({
      async count() { return 1; },
      first() { return this; },
      async isVisible() { return true; },
      async click() {
        events.push(`click:${kind}`);
        if (kind === 'code') {
          globalThis.window = {
            monaco: {
              editor: {
                getModels: () => [
                  { getValue: () => htmlCode, getLanguageId: () => 'html' },
                ],
              },
            },
          };
        }
      },
      async evaluate(fn) {
        return fn({ click: () => {} });
      },
    });

    const mockPage = {
      evaluate: async (fn, arg) => fn(arg),
      locator: (sel) => ({
        last() { return this; },
        first() { return this; },
        locator(subSel) {
          if (subSel.includes('Code') || subSel.includes('代码')) return makeTabBtn('code');
          if (subSel.includes('Preview') || subSel.includes('预览')) return makeTabBtn('preview');
          return {
            async count() { return 0; },
            first() { return this; },
            async isVisible() { return false; },
          };
        },
      }),
    };

    const extracted = await extractCanvasFromDom(mockPage, selectors);
    assert.ok(extracted);
    assert.equal(extracted.title, 'Hi Gemini Canvas Smoke Test');
    assert.equal(extracted.ext, 'html');
    assert.equal(extracted.isCode, true);
    assert.equal(extracted.rawText, htmlCode);
    assert.deepEqual(events, ['click:code', 'click:preview']);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.getComputedStyle = prevGetComputedStyle;
  }
});

test('extractCanvasFromDom scopes Canvas detection strictly to the latest model-response turn', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  try {
    const staleHtml = '<!DOCTYPE html><html><body>Stale Turn 1 Canvas</body></html>';
    const freshHtml = '<!DOCTYPE html><html><body>Turn 2 Prototype</body></html>';
    const makePanel = (title) => ({
      tagName: 'INLINE-PREVIEW',
      className: 'ng-star-inserted',
      getBoundingClientRect: () => ({ width: 612, height: 808 }),
      querySelector: (sel) => (sel === '.title-container .title' ? { textContent: title } : null),
    });

    const stalePanel = makePanel('Hi Gemini Canvas Smoke Test');
    const freshPanel = makePanel('Turn 2 Prototype');

    const turn1 = {
      querySelectorAll: (sel) => (sel === 'inline-preview' ? [stalePanel] : []),
      querySelector: (sel) => (sel === 'inline-preview' ? stalePanel : null),
    };
    const turn2Empty = {
      querySelectorAll: () => [],
      querySelector: () => null,
    };
    const turn2WithCanvas = {
      querySelectorAll: (sel) => (sel === 'inline-preview' ? [freshPanel] : []),
      querySelector: (sel) => (sel === 'inline-preview' ? freshPanel : null),
    };

    globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1' });
    const mockPage = { evaluate: async (fn, arg) => fn(arg) };

    // Case A: turn1 has stale Canvas + live Monaco model, turn2 is pure text -> must return null
    globalThis.document = {
      querySelectorAll: (sel) => {
        if (sel === 'model-response') return [turn1, turn2Empty];
        if (sel === 'inline-preview') return [stalePanel];
        return [];
      },
      querySelector: () => null,
    };
    globalThis.window = {
      monaco: {
        editor: {
          getModels: () => [{ getValue: () => staleHtml, getLanguageId: () => 'html' }],
        },
      },
    };
    const staleResult = await extractCanvasFromDom(mockPage, selectors);
    assert.equal(staleResult, null, 'Must NOT harvest stale Canvas from an earlier turn');

    // Case B: turn2 itself contains a Canvas -> extracts turn2 Canvas normally
    globalThis.document = {
      querySelectorAll: (sel) => {
        if (sel === 'model-response') return [turn1, turn2WithCanvas];
        if (sel === 'inline-preview') return [stalePanel, freshPanel];
        return [];
      },
      querySelector: () => null,
    };
    globalThis.window = {
      monaco: {
        editor: {
          getModels: () => [
            { getValue: () => staleHtml, getLanguageId: () => 'html' },
            { getValue: () => freshHtml, getLanguageId: () => 'html' },
          ],
        },
      },
    };
    const freshResult = await extractCanvasFromDom(mockPage, selectors);
    assert.ok(freshResult);
    assert.equal(freshResult.title, 'Turn 2 Prototype');
    assert.equal(freshResult.rawText, freshHtml);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.getComputedStyle = prevGetComputedStyle;
  }
});

test('reconcileGeminiToolState focuses collapsed input first, clears stale chips, reuses matching chip, and switches tools cleanly', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));

  const createCollapsiblePage = (initialChips = []) => {
    let chips = [...initialChips];
    let focused = false;
    let menuOpen = false;
    let submenuOpen = false;
    const events = [];

    const inputLocator = {
      async click() {
        events.push('focus:input');
        focused = true;
      },
      async evaluate(fn) {
        return fn({ focus: () => { focused = true; } });
      },
    };

    const page = {
      locator: (sel) => {
        if (/toolbox-drawer/.test(sel)) {
          const visibleChips = () => (focused ? chips : []);
          return {
            async count() { return visibleChips().length; },
            nth(i) {
              return {
                async isVisible() { return focused && Boolean(chips[i]); },
                async evaluate(fn) {
                  const chip = chips[i];
                  if (!chip) return null;
                  const fakeEl = {
                    disabled: false,
                    getAttribute: (name) => {
                      if (name === 'aria-label') return chip.ariaLabel;
                      if (name === 'aria-disabled') return 'false';
                      return null;
                    },
                    closest: () => ({ textContent: chip.label }),
                    click: () => {
                      events.push(`close:${chip.ariaLabel}`);
                      chips = chips.filter((c) => c !== chip);
                    },
                  };
                  return fn(fakeEl);
                },
                async click() {
                  const chip = chips[i];
                  if (!chip) return;
                  events.push(`close:${chip.ariaLabel}`);
                  chips = chips.filter((c) => c !== chip);
                },
              };
            },
            first() { return this.nth(0); },
          };
        }

        const isVisible = () => {
          if (sel === "button[aria-label*='Upload & tools']") return true;
          if (menuOpen && /More tools/.test(sel) && /menuitem|button/.test(sel)) return true;
          if (submenuOpen && /Canvas/.test(sel) && sel.includes('menuitemcheckbox')) return true;
          return false;
        };
        return {
          first() { return this; },
          async count() { return isVisible() ? 1 : 0; },
          async isVisible() { return isVisible(); },
          async hover() {
            events.push(`hover:${sel}`);
            if (menuOpen && /More tools/.test(sel)) submenuOpen = true;
          },
          async click() {
            events.push(`click:${sel}`);
            if (sel === "button[aria-label*='Upload & tools']") {
              menuOpen = true;
            } else if (/Canvas/.test(sel) && submenuOpen) {
              chips.push({ label: 'Canvas', ariaLabel: 'close Canvas' });
              menuOpen = false;
              submenuOpen = false;
            }
          },
          async evaluate(fn) {
            return fn({
              getAttribute: () => 'false',
              click: () => {},
            });
          },
        };
      },
      keyboard: {
        async press(key) {
          events.push(`press:${key}`);
          menuOpen = false;
          submenuOpen = false;
        },
      },
    };
    return { page, inputLocator, events, remaining: () => chips };
  };

  // Case A: Normal send after sticky Canvas on collapsed/unfocused input -> focuses first, then clears Canvas
  const caseA = createCollapsiblePage([{ label: 'Canvas', ariaLabel: 'close Canvas' }]);
  const resA = await reconcileGeminiToolState(caseA.page, caseA.inputLocator, '', selectors, { focusSettleMs: 0 });
  assert.deepEqual(resA, { toolActivated: false, reused: false, cleared: 1 });
  assert.equal(caseA.events[0], 'focus:input');
  assert.ok(caseA.events.includes('close:close Canvas'));
  assert.equal(caseA.remaining().length, 0);

  // Case B: Same tool already active -> reuses chip without opening Upload & tools menu
  const caseB = createCollapsiblePage([{ label: 'Canvas', ariaLabel: 'close Canvas' }]);
  const resB = await reconcileGeminiToolState(caseB.page, caseB.inputLocator, 'canvas', selectors, { focusSettleMs: 0 });
  assert.deepEqual(resB, { toolActivated: true, reused: true, cleared: 0 });
  assert.equal(caseB.events.some((e) => e.includes('Upload & tools')), false);
  assert.deepEqual(caseB.remaining().map((c) => c.label), ['Canvas']);

  // Case C: Switching tool (Deep research active -> requesting canvas) -> clears Deep research, then activates Canvas
  const caseC = createCollapsiblePage([{ label: 'Deep research', ariaLabel: 'close Deep research' }]);
  const resC = await reconcileGeminiToolState(caseC.page, caseC.inputLocator, 'canvas', selectors, { focusSettleMs: 0 });
  assert.deepEqual(resC, { toolActivated: true, reused: false, cleared: 1 });
  assert.equal(caseC.events[0], 'focus:input');
  assert.ok(caseC.events.includes('close:close Deep research'));
  assert.ok(caseC.events.some((e) => e.startsWith('hover:') && e.includes('More tools')));
  assert.deepEqual(caseC.remaining().map((c) => c.label), ['Canvas']);
});

test('htmlToGfmMarkdown collapses multi-paragraph table cells into valid single-line GFM rows', () => {
  const html = [
    '<table>',
    '<thead><tr><th><p>维度</p></th><th><p>node:test</p></th><th><p>Vitest</p></th></tr></thead>',
    '<tbody>',
    '<tr><td><p>启动速度</p></td><td><p>约 1.2 s</p><p>零依赖</p></td><td><p>约 1.5 s | 含 worker</p></td></tr>',
    '</tbody>',
    '</table>',
  ].join('');

  const md = htmlToGfmMarkdown(html).trim();
  const lines = md.split('\n');
  assert.equal(lines.length, 3, `Expected 3 single-line GFM table rows, got:\n${md}`);
  for (const line of lines) {
    assert.ok(line.startsWith('| ') && line.endsWith(' |'), `Broken GFM table row: ${line}`);
  }
  assert.ok(lines[2].includes('约 1.2 s 零依赖'));
  assert.ok(lines[2].includes('约 1.5 s \\| 含 worker'));
});

test('extractLastResponseFromDom harvests visible deep-research-immersive-panel as primary spec and extractCanvasFromDom ignores it', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  assert.ok(Array.isArray(selectors.gemini.deepResearchPanel));
  assert.ok(selectors.gemini.deepResearchPanel.includes('deep-research-immersive-panel'));
  assert.ok(selectors.gemini.responseNoise.includes('deep-research-source-lists'));
  assert.ok(selectors.gemini.responseNoise.includes('sources-carousel-inline'));
  assert.ok(selectors.gemini.responseNoise.includes('thinking-panel'));

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  try {
    const reportHtml = '<h1>调研报告</h1><p>核心结论</p>';
    const chatHtml = "<p>I've completed your research.</p>";
    const makeClone = (html) => ({
      innerHTML: html,
      querySelectorAll: () => [],
    });
    const drMarkdownEl = {
      cloneNode: () => makeClone(reportHtml),
      querySelectorAll: () => [],
      innerText: '调研报告\n核心结论',
    };
    const drPanelEl = {
      tagName: 'DEEP-RESEARCH-IMMERSIVE-PANEL',
      className: 'ng-star-inserted',
      getBoundingClientRect: () => ({ width: 672, height: 782 }),
      matches: (sel) => sel === 'deep-research-immersive-panel',
      querySelector: (sel) => (sel === '.markdown' || sel === 'message-content .markdown' ? drMarkdownEl : null),
      querySelectorAll: () => [],
    };
    const outerImmersiveEl = {
      tagName: 'IMMERSIVE-PANEL',
      className: 'ng-trigger',
      getBoundingClientRect: () => ({ width: 672, height: 782 }),
      matches: (sel) => sel === 'immersive-panel',
      querySelector: (sel) => (sel === 'deep-research-immersive-panel' ? drPanelEl : null),
      querySelectorAll: (sel) => (sel === 'deep-research-immersive-panel' ? [drPanelEl] : []),
    };
    const chatMarkdownEl = {
      cloneNode: () => makeClone(chatHtml),
      querySelectorAll: () => [],
      innerText: "I've completed your research.",
    };
    const modelRespEl = {
      querySelector: (sel) => (sel === '.markdown' || sel === 'message-content .markdown' ? chatMarkdownEl : null),
      querySelectorAll: (sel) => (sel === 'immersive-panel' ? [outerImmersiveEl] : []),
    };

    globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1' });
    globalThis.window = { getComputedStyle: globalThis.getComputedStyle };
    globalThis.document = {
      querySelectorAll: (sel) => {
        if (sel === 'deep-research-immersive-panel') return [drPanelEl];
        if (sel === 'immersive-panel') return [outerImmersiveEl];
        if (sel === 'model-response') return [modelRespEl];
        return [];
      },
      querySelector: () => null,
    };

    const mockPage = { evaluate: async (fn, arg) => fn(arg) };
    const harvested = await extractLastResponseFromDom(mockPage, selectors);
    assert.equal(harvested.source, 'deep_research_panel');
    assert.ok(harvested.html.includes('调研报告'));
    assert.equal(harvested.html.includes("I've completed your research."), false);

    const canvas = await extractCanvasFromDom(mockPage, selectors);
    assert.equal(canvas, null, 'Deep Research panel must NOT be misclassified as a Canvas artifact');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.getComputedStyle = prevGetComputedStyle;
  }
});

test('ensureDeepResearchPanelReady handles already_open, auto-opens completed card, blocks in_progress, and skips plain follow-ups', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  assert.ok(Array.isArray(selectors.gemini.deepResearchCard));
  assert.ok(selectors.gemini.deepResearchCard.includes('gem-processing-card'));
  assert.ok(Array.isArray(selectors.gemini.deepResearchOpenButton));
  assert.ok(selectors.gemini.deepResearchOpenButton.includes('gem-button.open-button button'));

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  try {
    const createScenarioPage = ({ panelOpen = false, lastCard = null, olderCard = null, openLoadsPanel = true } = {}) => {
      let isOpen = panelOpen;
      const clicked = [];
      const drMarkdownEl = { innerText: '完整调研报告内容' };
      const drPanelEl = {
        tagName: 'DEEP-RESEARCH-IMMERSIVE-PANEL',
        getBoundingClientRect: () => ({ width: 672, height: 782 }),
        querySelector: (sel) => (sel === '.markdown' || sel === 'message-content .markdown' ? drMarkdownEl : null),
      };
      const makeCardEl = (card) => (card ? {
        className: card.completed ? 'ng-star-inserted completed' : 'ng-star-inserted',
        querySelector: (sel) => (card.completed && /open-button/.test(sel) ? { tagName: 'BUTTON' } : null),
      } : null);
      const turn1El = {
        querySelectorAll: (sel) => (sel === 'gem-processing-card' && olderCard ? [makeCardEl(olderCard)] : []),
      };
      const turn2El = {
        querySelectorAll: (sel) => (sel === 'gem-processing-card' && lastCard ? [makeCardEl(lastCard)] : []),
      };

      globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1' });
      globalThis.window = { getComputedStyle: globalThis.getComputedStyle };
      globalThis.document = {
        querySelectorAll: (sel) => {
          if (sel === 'deep-research-immersive-panel') return isOpen ? [drPanelEl] : [];
          if (sel === 'model-response') return olderCard ? [turn1El, turn2El] : [turn2El];
          return [];
        },
        querySelector: () => null,
      };

      const makeOpenBtn = (hasBtn) => ({
        first() { return this; },
        async count() { return hasBtn ? 1 : 0; },
        async isVisible() { return hasBtn; },
        async click() {
          clicked.push('open');
          if (openLoadsPanel) isOpen = true;
        },
        async evaluate(fn) {
          return fn({
            click() {
              clicked.push('open');
              if (openLoadsPanel) isOpen = true;
            },
          });
        },
      });

      const page = {
        evaluate: async (fn, arg) => fn(arg),
        locator: (sel) => ({
          last() { return this; },
          first() { return this; },
          locator: (subSel) => makeOpenBtn(Boolean(lastCard?.completed) && /open/i.test(subSel)),
        }),
      };
      return { page, clicked };
    };

    // State 1: Panel already open -> returns already_open without clicking
    const s1 = createScenarioPage({ panelOpen: true, lastCard: { completed: true } });
    assert.deepEqual(await ensureDeepResearchPanelReady(s1.page, selectors, { timeoutMs: 200, pollMs: 10 }), { status: 'already_open' });
    assert.deepEqual(s1.clicked, []);

    // State 2: Completed card outside -> clicks Open and waits for panel markdown
    const s2 = createScenarioPage({ panelOpen: false, lastCard: { completed: true }, openLoadsPanel: true });
    assert.deepEqual(await ensureDeepResearchPanelReady(s2.page, selectors, { timeoutMs: 500, pollMs: 10 }), { status: 'opened' });
    assert.deepEqual(s2.clicked, ['open']);

    // State 3: In-progress card -> rejects with clear message
    const s3 = createScenarioPage({ panelOpen: false, lastCard: { completed: false } });
    await assert.rejects(
      () => ensureDeepResearchPanelReady(s3.page, selectors, { timeoutMs: 200, pollMs: 10 }),
      /Deep Research 仍在研究中/
    );
    assert.deepEqual(s3.clicked, []);

    // State 4: Plain follow-up after an older completed card -> returns none without opening older card
    const s4 = createScenarioPage({ panelOpen: false, lastCard: null, olderCard: { completed: true } });
    assert.deepEqual(await ensureDeepResearchPanelReady(s4.page, selectors, { timeoutMs: 200, pollMs: 10 }), { status: 'none' });
    assert.deepEqual(s4.clicked, []);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.getComputedStyle = prevGetComputedStyle;
  }
});


test('resolveSafeWorkspaceAttachments validates sandbox, splits media vs docs (SVG on doc channel), and rejects restricted files', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-safe-att-ws-'));
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-safe-att-out-'));
  try {
    const csvFile = path.join(tmpWs, 'stats.csv');
    const mdFile = path.join(tmpWs, 'report.md');
    const pngFile = path.join(tmpWs, 'chart.png');
    const svgFile = path.join(tmpWs, 'diagram.svg');
    const envFile = path.join(tmpWs, '.env');
    const bigFile = path.join(tmpWs, 'big.csv');
    const outFile = path.join(tmpOut, 'outside.csv');

    fs.writeFileSync(csvFile, 'a,b\n1,2\n', 'utf8');
    fs.writeFileSync(mdFile, '# Report\n', 'utf8');
    fs.writeFileSync(pngFile, Buffer.from([137, 80, 78, 71]));
    fs.writeFileSync(svgFile, '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');
    fs.writeFileSync(envFile, 'TOKEN=abc\n', 'utf8');
    fs.writeFileSync(bigFile, 'x'.repeat(64), 'utf8');
    fs.writeFileSync(outFile, 'ext\n', 'utf8');

    const resolved = resolveSafeWorkspaceAttachments(tmpWs, [
      'stats.csv',
      './stats.csv',
      'report.md',
      'chart.png',
      'diagram.svg',
    ]);
    assert.equal(resolved.length, 4, 'Duplicate stats.csv must be deduplicated');
    assert.equal(resolved.find((r) => r.relPath === 'stats.csv')?.isMedia, false);
    assert.equal(resolved.find((r) => r.relPath === 'report.md')?.isMedia, false);
    assert.equal(resolved.find((r) => r.relPath === 'chart.png')?.isMedia, true);
    assert.equal(resolved.find((r) => r.relPath === 'chart.png')?.isImage, true);
    assert.equal(resolved.find((r) => r.relPath === 'diagram.svg')?.isMedia, false, 'SVG must stay on doc channel');

    assert.throws(() => resolveSafeWorkspaceAttachments(tmpWs, ['../outside.csv']), /不允许附带/);
    assert.throws(() => resolveSafeWorkspaceAttachments(tmpWs, [outFile]), /不允许附带/);
    assert.throws(() => resolveSafeWorkspaceAttachments(tmpWs, ['.env']), /不允许附带/);
    assert.throws(() => resolveSafeWorkspaceAttachments(tmpWs, ['missing.csv']), /不存在/);
    assert.throws(() => resolveSafeWorkspaceAttachments(tmpWs, ['big.csv'], { maxBytes: 32 }), /超过 20MB/);
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('sendToGemini uploads workspaceAttachmentPaths via setInputFiles and enforces 10-attachment slot cap', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-send-ws-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-send-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;

  try {
    const csvPath = path.join(tmpWs, 'q4-stats.csv');
    const pngPath = path.join(tmpWs, 'chart.png');
    fs.writeFileSync(csvPath, 'a,b\n1,2\n', 'utf8');
    fs.writeFileSync(pngPath, Buffer.from([137, 80, 78, 71]));

    const transcriptPath = path.join(tmpWs, 'transcript.jsonl');
    fs.writeFileSync(
      transcriptPath,
      [
        JSON.stringify({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>导出报告</USER_REQUEST>' }),
        JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', response: '已生成 q4-stats.csv' }),
      ].join('\n') + '\n',
      'utf8'
    );

    const setFilesCalls = [];
    let previewCount = 0;

    const makeLocator = (sel) => ({
      first() { return this; },
      async count() {
        if (sel.includes("input[type='file']")) return 1;
        if (sel.includes('contenteditable') || sel.includes('send-button')) return 1;
        return 0;
      },
      async isVisible() { return true; },
      async click() {},
      async evaluate() { return false; },
      async setInputFiles(files) {
        setFilesCalls.push({ sel, files });
        previewCount += files.length;
      },
    });

    const page = {
      url: () => 'https://gemini.google.com/app/chatRef1',
      isClosed: () => false,
      context: () => ({
        newCDPSession: async () => ({
          send: async () => {},
          detach: async () => {},
        }),
      }),
      keyboard: { insertText: async () => {}, press: async () => {} },
      locator: (sel) => makeLocator(sel),
      evaluate: async () => ({ previewCount, loadingCount: 0, scoped: true }),
    };

    const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
    const config = {
      modeB: { appUrl: 'https://gemini.google.com/app' },
      sender: {
        autoSubmit: true,
        contextAsFileThreshold: 0,
        navigationTimeoutMs: 2000,
        imageUploadTimeoutMs: 2000,
        newUrlCaptureTimeoutMs: 2000,
        uploadSettleBufferMs: 0,
        minNetworkObserveMs: 0,
        preSendPauseMs: 0,
        networkPostSendWatchMs: 0,
        fallbackInterChannelDelayMs: 0,
      },
      transcript: { minTurns: 0, maxTurns: 10 },
    };

    const res = await sendToGemini(
      page,
      {
        intentModeId: 'planning',
        userInput: '帮我分析这份 CSV 报表',
        turns: 1,
        workspaceAttachmentPaths: ['q4-stats.csv', 'chart.png'],
      },
      {
        workspaceRoot: tmpWs,
        config,
        selectors,
        promptsConfig: PROMPTS,
        activeSession: { conversationId: 'conv-ref-test', transcriptPath },
        skipSessionRouting: true,
        sddManifest: null,
        writeClipboardText: async () => true,
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.uploadChannel, 'input_files');
    assert.equal(res.attachmentCount, 3, 'Expected context notes + q4-stats.csv + chart.png');

    const docCall = setFilesCalls.find((c) => c.sel.includes('.pdf'));
    const mediaCall = setFilesCalls.find((c) => c.sel.includes('video/*'));
    assert.ok(docCall, 'Expected doc channel setInputFiles call');
    assert.ok(mediaCall, 'Expected media channel setInputFiles call');
    assert.ok(docCall.files.some((f) => f.endsWith('q4-stats.csv')), 'CSV must be uploaded on doc channel');
    assert.ok(docCall.files.some((f) => path.basename(f).startsWith('recent-dev-notes-')), 'Transcript notes must offload to doc channel');
    assert.ok(mediaCall.files.some((f) => f.endsWith('chart.png')), 'PNG must be uploaded on media channel');

    // Enforce 10-attachment total slot cap
    const elevenAttachments = Array.from({ length: 9 }, (_, i) => ({
      name: `img-${i}.png`,
      mimeType: 'image/png',
      base64: Buffer.from('x').toString('base64'),
      isImage: true,
    }));
    await assert.rejects(
      () => sendToGemini(
        page,
        {
          intentModeId: 'planning',
          userInput: '超限测试',
          turns: 0,
          attachments: elevenAttachments,
          workspaceAttachmentPaths: ['q4-stats.csv', 'chart.png'],
        },
        {
          workspaceRoot: tmpWs,
          config,
          selectors,
          promptsConfig: PROMPTS,
          activeSession: null,
          skipSessionRouting: true,
          sddManifest: null,
          writeClipboardText: async () => true,
        }
      ),
      /单次最多附带 10 个附件/
    );
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('classifyGeminiNetworkUrl identifies upload endpoints, StreamGenerate, and ignores unrelated requests', () => {
  assert.equal(classifyGeminiNetworkUrl('https://push.clients6.google.com/upload/', 'POST'), 'upload');
  assert.equal(classifyGeminiNetworkUrl('https://content-push.googleapis.com/upload?upload_id=secret', 'PUT'), 'upload');
  assert.equal(classifyGeminiNetworkUrl('https://gemini.google.com/_/BardChatUi/upload?authuser=0', 'POST'), 'upload');
  assert.equal(classifyGeminiNetworkUrl('https://push.clients6.google.com/upload/', 'GET'), null);
  assert.equal(
    classifyGeminiNetworkUrl('https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/ProcessFile?f.sid=1', 'POST'),
    'upload'
  );
  assert.equal(
    classifyGeminiNetworkUrl('https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?bl=boq', 'POST'),
    'stream_generate'
  );
  assert.equal(
    classifyGeminiNetworkUrl('https://geminiweb-pa.clients6.google.com/v1/processSession?alt=protojson', 'POST'),
    'stream_generate'
  );
  assert.equal(
    classifyGeminiNetworkUrl('https://geminiweb-pa.clients6.google.com/v1/processSession?gsessionid=abc', 'GET'),
    null
  );
  assert.equal(
    classifyGeminiNetworkUrl('https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=abc', 'POST'),
    null
  );
  assert.equal(classifyGeminiNetworkUrl('https://gemini.google.com/app', 'GET'), null);
});

test('countAttachments deduplicates nested preview elements and tracks attachmentError selectors', () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  assert.ok(selectors.gemini.attachmentPreview.includes('.new-file-preview-container'));
  assert.ok(selectors.gemini.attachmentPreview.includes("[data-test-id='uploaded-file']"));
  assert.ok(Array.isArray(selectors.gemini.attachmentError) && selectors.gemini.attachmentError.length > 0);
  assert.ok(selectors.gemini.uploadFilesMenuItem.includes('images-files-uploader button:not(.hidden-local-file-image-selector-button)'));

  const senderSrc = fs.readFileSync(path.resolve(__dirname, '../src/gemini-sender.mjs'), 'utf8');
  const start = senderSrc.indexOf('async function countAttachments');
  const end = senderSrc.indexOf('async function waitForAttachmentsSettled');
  assert.ok(start >= 0 && end > start);
  const fnBody = senderSrc.slice(start, end);
  assert.ok(fnBody.includes('attachmentError'));
  assert.ok(fnBody.includes('topLevelPreviews'));
  assert.ok(fnBody.includes('hasMatchedAncestor'));
  assert.equal(fnBody.includes('document.querySelectorAll'), false);
});

test('sendToGemini uses native filechooser single batch, triple stability gate, trusted send, and writes sanitized last_send_network.json', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-fc-ws-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-fc-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;

  try {
    const csvPath = path.join(tmpWs, 'q4-stats.csv');
    const pngPath = path.join(tmpWs, 'chart.png');
    fs.writeFileSync(csvPath, 'a,b\n1,2\n', 'utf8');
    fs.writeFileSync(pngPath, Buffer.from([137, 80, 78, 71]));

    const transcriptPath = path.join(tmpWs, 'transcript.jsonl');
    fs.writeFileSync(
      transcriptPath,
      [
        JSON.stringify({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>导出报告</USER_REQUEST>' }),
        JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', response: '已生成 q4-stats.csv' }),
      ].join('\n') + '\n',
      'utf8'
    );

    const events = [];
    const listenerCounts = { request: 0, response: 0, requestfinished: 0, requestfailed: 0 };
    const handlers = { request: new Set(), response: new Set(), requestfinished: new Set(), requestfailed: new Set() };
    const emit = (type, payload) => {
      for (const fn of [...handlers[type]]) fn(payload);
    };

    const fileChooserCalls = [];
    let menuOpen = false;
    let previewCount = 0;
    let uploadFinished = false;
    let sendSawUploadFinished = false;
    let untrustedClickCalled = false;
    let syntheticInputEventDispatched = false;
    let streamReq = null;

    const makeLocator = (sel) => ({
      first() { return this; },
      async count() {
        if (sel === "button[aria-label*='Upload & tools']") return 1;
        if (menuOpen && sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') return 1;
        if (sel.includes('contenteditable') || sel === 'button.send-button') return 1;
        return 0;
      },
      async isVisible() {
        if (sel === "button[aria-label*='Upload & tools']") return true;
        if (menuOpen && sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') return true;
        if (sel.includes('contenteditable') || sel === 'button.send-button') return true;
        return false;
      },
      async click() {
        events.push(`click:${sel}`);
        if (sel === "button[aria-label*='Upload & tools']") {
          menuOpen = true;
        } else if (sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') {
          menuOpen = false;
        } else if (sel === 'button.send-button') {
          sendSawUploadFinished = uploadFinished;
          streamReq = {
            url: () => 'https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?token=SECRET_STREAM',
            method: () => 'POST',
            failure: () => null,
          };
          emit('request', streamReq);
        }
      },
      async evaluate(fn) {
        const fakeEl = {
          disabled: false,
          getAttribute: () => 'false',
          focus: () => {},
          click: () => { untrustedClickCalled = true; },
          dispatchEvent: () => { syntheticInputEventDispatched = true; },
        };
        return fn(fakeEl);
      },
    });

    const page = {
      url: () => 'https://gemini.google.com/app/chatTripleGate',
      isClosed: () => false,
      on(type, fn) {
        handlers[type].add(fn);
        listenerCounts[type] += 1;
      },
      off(type, fn) {
        handlers[type].delete(fn);
        listenerCounts[type] -= 1;
      },
      async waitForEvent(eventName) {
        assert.equal(eventName, 'filechooser');
        return {
          async setFiles(files) {
            fileChooserCalls.push(files);
            // Simulate DOM preview appearing IMMEDIATELY before Scotty upload POST finishes (post-spinner race)
            previewCount += files.length;
            const uploadReq = {
              url: () => 'https://push.clients6.google.com/upload/?upload_id=SECRET_UPLOAD_ID&authuser=0',
              method: () => 'POST',
              failure: () => null,
            };
            emit('request', uploadReq);
            setTimeout(() => {
              emit('response', { request: () => uploadReq, status: () => 200 });
              uploadFinished = true;
              emit('requestfinished', uploadReq);
            }, 80);
          },
        };
      },
      context: () => ({
        newCDPSession: async () => ({
          send: async (method, params) => {
            events.push(`cdp:${method}:${params?.text?.length || 0}`);
          },
          detach: async () => {},
        }),
      }),
      keyboard: {
        insertText: async (text) => { events.push(`kbd:insert:${text.length}`); },
        press: async (key) => { events.push(`key:${key}`); },
      },
      locator: (sel) => makeLocator(sel),
      evaluate: async () => ({ previewCount, loadingCount: 0, errorCount: 0, scoped: true }),
    };

    const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
    const config = {
      modeB: { appUrl: 'https://gemini.google.com/app' },
      sender: {
        autoSubmit: true,
        contextAsFileThreshold: 0,
        navigationTimeoutMs: 2000,
        imageUploadTimeoutMs: 4000,
        newUrlCaptureTimeoutMs: 2000,
        uploadSettleBufferMs: 20,
        minNetworkObserveMs: 120,
        preSendPauseMs: 20,
        networkPostSendWatchMs: 5000,
        enableNetworkDebugLog: true,
      },
      transcript: { minTurns: 0, maxTurns: 10 },
    };

    const res = await sendToGemini(
      page,
      {
        intentModeId: 'none',
        userInput: '验证三重稳态门禁与原生上传',
        turns: 1,
        workspaceAttachmentPaths: ['q4-stats.csv', 'chart.png'],
      },
      {
        workspaceRoot: tmpWs,
        config,
        selectors,
        promptsConfig: PROMPTS,
        activeSession: { conversationId: 'conv-fc-test', transcriptPath },
        skipSessionRouting: true,
        syncGlobal: true,
        sddManifest: null,
        writeClipboardText: async () => true,
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.uploadChannel, 'filechooser');
    assert.equal(fileChooserCalls.length, 1, 'All attachments must be injected in ONE single filechooser batch');
    assert.equal(fileChooserCalls[0].length, 3);
    assert.ok(fileChooserCalls[0].some((f) => path.basename(f).startsWith('recent-dev-notes-')));
    assert.ok(fileChooserCalls[0].some((f) => f.endsWith('q4-stats.csv')));
    assert.ok(fileChooserCalls[0].some((f) => f.endsWith('chart.png')));
    assert.equal(sendSawUploadFinished, true, 'Send button must NOT be clicked until upload requestfinished');
    assert.equal(untrustedClickCalled, false, 'Must NEVER fall back to untrusted el.click()');
    assert.equal(syntheticInputEventDispatched, false, 'Must NOT dispatch synthetic input/change events');

    const selectAllIdx = events.findIndex((e) => e === 'key:Meta+a' || e === 'key:Control+a');
    const backspaceIdx = events.findIndex((e) => e === 'key:Backspace');
    const pasteIdx = events.findIndex((e) => e === 'key:Meta+v' || e === 'key:Control+v');
    assert.ok(selectAllIdx >= 0 && backspaceIdx > selectAllIdx && pasteIdx > backspaceIdx, 'Must clear residual text before clipboard paste');

    assert.equal(fs.existsSync(path.join(tmpWs, '.antigravity')), false, 'Must NOT create workspace .antigravity/');
    const { lastSendNetworkPath } = getGlobalBridgePaths();
    assert.ok(fs.existsSync(lastSendNetworkPath));

    // Complete the StreamGenerate lifecycle -> should persist status 200 and detach all listeners
    assert.ok(streamReq);
    emit('response', { request: () => streamReq, status: () => 200 });
    emit('requestfinished', streamReq);

    const netDiag = JSON.parse(fs.readFileSync(lastSendNetworkPath, 'utf8'));
    assert.equal(netDiag.status, 'stream_finished');
    assert.equal(netDiag.milestones.pendingUploadsAtSendClick, 0);
    assert.equal(netDiag.uploads.length, 1);
    assert.equal(netDiag.uploads[0].status, 200);
    assert.equal(netDiag.uploads[0].url, 'https://push.clients6.google.com/upload/');
    assert.equal(JSON.stringify(netDiag).includes('SECRET_UPLOAD_ID'), false, 'Must strip upload query secrets');
    assert.equal(JSON.stringify(netDiag).includes('SECRET_STREAM'), false, 'Must strip stream query secrets');
    assert.equal(netDiag.streamGenerates.length, 1);
    assert.equal(netDiag.streamGenerates[0].status, 200);
    assert.deepEqual(listenerCounts, { request: 0, response: 0, requestfinished: 0, requestfailed: 0 });
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('sendToGemini fails fast on upload network error without clicking send and detaches listeners', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-fail-ws-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-fail-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;

  try {
    const csvPath = path.join(tmpWs, 'broken.csv');
    fs.writeFileSync(csvPath, 'a,b\n1,2\n', 'utf8');

    const handlers = { request: new Set(), response: new Set(), requestfinished: new Set(), requestfailed: new Set() };
    const listenerCounts = { request: 0, response: 0, requestfinished: 0, requestfailed: 0 };
    const emit = (type, payload) => {
      for (const fn of [...handlers[type]]) fn(payload);
    };

    let menuOpen = false;
    let sendClicked = false;

    const makeLocator = (sel) => ({
      first() { return this; },
      async count() {
        if (sel === "button[aria-label*='Upload & tools']") return 1;
        if (menuOpen && sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') return 1;
        if (sel.includes('contenteditable') || sel === 'button.send-button') return 1;
        return 0;
      },
      async isVisible() {
        if (sel === "button[aria-label*='Upload & tools']") return true;
        if (menuOpen && sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') return true;
        if (sel.includes('contenteditable') || sel === 'button.send-button') return true;
        return false;
      },
      async click() {
        if (sel === "button[aria-label*='Upload & tools']") menuOpen = true;
        else if (sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') menuOpen = false;
        else if (sel === 'button.send-button') sendClicked = true;
      },
      async evaluate() { return false; },
    });

    const page = {
      url: () => 'https://gemini.google.com/app/chatUploadFail',
      isClosed: () => false,
      on(type, fn) {
        handlers[type].add(fn);
        listenerCounts[type] += 1;
      },
      off(type, fn) {
        handlers[type].delete(fn);
        listenerCounts[type] -= 1;
      },
      async waitForEvent() {
        return {
          async setFiles() {
            const req = {
              url: () => 'https://push.clients6.google.com/upload/?id=secret',
              method: () => 'POST',
              failure: () => ({ errorText: 'net::ERR_FAILED' }),
            };
            emit('request', req);
            emit('response', { request: () => req, status: () => 500 });
            emit('requestfinished', req);
          },
        };
      },
      context: () => ({ newCDPSession: async () => ({ send: async () => {}, detach: async () => {} }) }),
      keyboard: { insertText: async () => {}, press: async () => {} },
      locator: (sel) => makeLocator(sel),
      evaluate: async () => ({ previewCount: 1, loadingCount: 0, errorCount: 0, scoped: true }),
    };

    const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
    const config = {
      modeB: { appUrl: 'https://gemini.google.com/app' },
      sender: {
        autoSubmit: true,
        contextAsFileThreshold: 0,
        navigationTimeoutMs: 2000,
        imageUploadTimeoutMs: 2000,
        newUrlCaptureTimeoutMs: 2000,
        uploadSettleBufferMs: 0,
        minNetworkObserveMs: 0,
        preSendPauseMs: 0,
        networkPostSendWatchMs: 0,
        enableNetworkDebugLog: true,
      },
      transcript: { minTurns: 0, maxTurns: 10 },
    };

    await assert.rejects(
      () => sendToGemini(
        page,
        { intentModeId: 'none', userInput: '测试上传失败中止', turns: 0, workspaceAttachmentPaths: ['broken.csv'] },
        {
          workspaceRoot: tmpWs,
          config,
          selectors,
          promptsConfig: PROMPTS,
          activeSession: null,
          skipSessionRouting: true,
          sddManifest: null,
          writeClipboardText: async () => true,
        }
      ),
      /附件上传网络请求失败/
    );

    assert.equal(sendClicked, false, 'Must abort without clicking send on upload failure');
    assert.deepEqual(listenerCounts, { request: 0, response: 0, requestfinished: 0, requestfailed: 0 });
    const { lastSendNetworkPath } = getGlobalBridgePaths();
    const netDiag = JSON.parse(fs.readFileSync(lastSendNetworkPath, 'utf8'));
    assert.equal(netDiag.status, 'failed');
    assert.equal(netDiag.diagnosis, 'upload_failed');
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('sendToGemini holds gate across Scotty HTTP 308 resume chunks, waits for ProcessFile 200, and tracks overlapping processSession calls', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-308-ws-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-308-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;

  try {
    const csvPath = path.join(tmpWs, 'large-report.csv');
    fs.writeFileSync(csvPath, 'col1,col2\n1,2\n', 'utf8');

    const handlers = { request: new Set(), response: new Set(), requestfinished: new Set(), requestfailed: new Set() };
    const listenerCounts = { request: 0, response: 0, requestfinished: 0, requestfailed: new Set().size };
    const emit = (type, payload) => {
      for (const fn of [...handlers[type]]) fn(payload);
    };

    let menuOpen = false;
    let previewCount = 0;
    let chunk2Done = false;
    let processFileDone = false;
    let sendSawFinal200AndProcessFile = false;
    let ps1 = null;
    let ps2 = null;

    const makeLocator = (sel) => ({
      first() { return this; },
      async count() {
        if (sel === "button[aria-label*='Upload & tools']") return 1;
        if (menuOpen && sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') return 1;
        if (sel.includes('contenteditable') || sel === 'button.send-button') return 1;
        return 0;
      },
      async isVisible() {
        if (sel === "button[aria-label*='Upload & tools']") return true;
        if (menuOpen && sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') return true;
        if (sel.includes('contenteditable') || sel === 'button.send-button') return true;
        return false;
      },
      async click() {
        if (sel === "button[aria-label*='Upload & tools']") {
          menuOpen = true;
        } else if (sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') {
          menuOpen = false;
        } else if (sel === 'button.send-button') {
          sendSawFinal200AndProcessFile = chunk2Done && processFileDone;
          ps1 = {
            url: () => 'https://geminiweb-pa.clients6.google.com/v1/processSession?alt=protojson',
            method: () => 'POST',
            failure: () => null,
          };
          ps2 = {
            url: () => 'https://geminiweb-pa.clients6.google.com/v1/processSession?alt=protojson',
            method: () => 'POST',
            failure: () => null,
          };
          emit('request', ps1);
          emit('request', ps2);
        }
      },
      async evaluate() { return false; },
    });

    const page = {
      url: () => 'https://gemini.google.com/app/chatScotty308',
      isClosed: () => false,
      on(type, fn) {
        handlers[type].add(fn);
        listenerCounts[type] += 1;
      },
      off(type, fn) {
        handlers[type].delete(fn);
        listenerCounts[type] -= 1;
      },
      async waitForEvent() {
        return {
          async setFiles(files) {
            previewCount += files.length;
            // Chunk 1 finishes immediately with HTTP 308 Resume Incomplete
            const chunk1 = {
              url: () => 'https://push.clients6.google.com/upload/?upload_id=chunked',
              method: () => 'POST',
              failure: () => null,
            };
            emit('request', chunk1);
            emit('response', { request: () => chunk1, status: () => 308 });
            emit('requestfinished', chunk1);

            // Chunk 2 finalizes 80ms later with HTTP 200
            setTimeout(() => {
              const chunk2 = {
                url: () => 'https://push.clients6.google.com/upload/?upload_id=chunked',
                method: () => 'POST',
                failure: () => null,
              };
              emit('request', chunk2);
              emit('response', { request: () => chunk2, status: () => 200 });
              chunk2Done = true;
              emit('requestfinished', chunk2);

              // ProcessFile starts 10ms later and finishes 50ms later with HTTP 200
              setTimeout(() => {
                const pfReq = {
                  url: () => 'https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/ProcessFile?f.sid=SECRET',
                  method: () => 'POST',
                  failure: () => null,
                };
                emit('request', pfReq);
                setTimeout(() => {
                  emit('response', { request: () => pfReq, status: () => 200 });
                  processFileDone = true;
                  emit('requestfinished', pfReq);
                }, 50);
              }, 10);
            }, 80);
          },
        };
      },
      context: () => ({ newCDPSession: async () => ({ send: async () => {}, detach: async () => {} }) }),
      keyboard: { insertText: async () => {}, press: async () => {} },
      locator: (sel) => makeLocator(sel),
      evaluate: async () => ({ previewCount, loadingCount: 0, errorCount: 0, scoped: true }),
    };

    const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
    const config = {
      modeB: { appUrl: 'https://gemini.google.com/app' },
      sender: {
        autoSubmit: true,
        contextAsFileThreshold: 0,
        navigationTimeoutMs: 2000,
        imageUploadTimeoutMs: 4000,
        newUrlCaptureTimeoutMs: 2000,
        uploadSettleBufferMs: 40,
        minNetworkObserveMs: 120,
        preSendPauseMs: 10,
        networkPostSendWatchMs: 5000,
        enableNetworkDebugLog: true,
      },
      transcript: { minTurns: 0, maxTurns: 10 },
    };

    const res = await sendToGemini(
      page,
      { intentModeId: 'none', userInput: '验证 308 分片门禁与 ProcessFile', turns: 0, workspaceAttachmentPaths: ['large-report.csv'] },
      {
        workspaceRoot: tmpWs,
        config,
        selectors,
        promptsConfig: PROMPTS,
        activeSession: null,
        skipSessionRouting: true,
        syncGlobal: true,
        sddManifest: null,
        writeClipboardText: async () => true,
      }
    );

    assert.equal(res.ok, true);
    assert.equal(sendSawFinal200AndProcessFile, true, 'Must NOT send during HTTP 308 gap or while ProcessFile is pending');

    const { lastSendNetworkPath } = getGlobalBridgePaths();
    // While ps1 & ps2 are open, last_send_network.json already records them
    const midDiag = JSON.parse(fs.readFileSync(lastSendNetworkPath, 'utf8'));
    assert.equal(midDiag.status, 'sent_watching_stream');
    assert.equal(midDiag.streamGenerates.length, 2);

    // Finishing ps1 alone must NOT detach listeners while ps2 is still active
    emit('response', { request: () => ps1, status: () => 200 });
    emit('requestfinished', ps1);
    assert.equal(listenerCounts.request, 1, 'Must keep listening while second processSession is active');

    const afterPs1Diag = JSON.parse(fs.readFileSync(lastSendNetworkPath, 'utf8'));
    assert.equal(afterPs1Diag.status, 'sent_watching_stream');

    // Finishing ps2 completes watch and detaches all listeners
    emit('response', { request: () => ps2, status: () => 200 });
    emit('requestfinished', ps2);
    assert.deepEqual(listenerCounts, { request: 0, response: 0, requestfinished: 0, requestfailed: 0 });

    const finalDiag = JSON.parse(fs.readFileSync(lastSendNetworkPath, 'utf8'));
    assert.equal(finalDiag.status, 'stream_finished');
    assert.equal(finalDiag.milestones.pendingUploadsAtSendClick, 0);
    assert.equal(finalDiag.uploads.length, 3);
    assert.deepEqual(finalDiag.uploads.map((u) => u.status), [308, 200, 200]);
    assert.ok(finalDiag.uploads[2].url.endsWith('/ProcessFile'));
    assert.equal(JSON.stringify(finalDiag).includes('SECRET'), false);
    assert.equal(finalDiag.streamGenerates.length, 2);
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('createSendNetworkMonitor tracks DOM TTFT and flags refusal fallback while ignoring GET processSession heartbeats', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ttft-ws-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ttft-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;

  try {
    const handlers = { request: new Set(), response: new Set(), requestfinished: new Set(), requestfailed: new Set() };
    const listenerCounts = { request: 0, response: 0, requestfinished: 0, requestfailed: 0 };
    const emit = (type, payload) => {
      for (const fn of [...handlers[type]]) fn(payload);
    };

    let responseCount = 1;
    let lastSnippet = '';
    const page = {
      isClosed: () => false,
      on(type, fn) {
        handlers[type].add(fn);
        listenerCounts[type] += 1;
      },
      off(type, fn) {
        handlers[type].delete(fn);
        listenerCounts[type] -= 1;
      },
      async evaluate() {
        return {
          supported: true,
          responseCount,
          textLength: lastSnippet.length,
          snippet: lastSnippet,
          stopBtnVisible: false,
        };
      },
    };

    const monitor = createSendNetworkMonitor(page, {
      workspaceRoot: tmpWs,
      conversationId: 'conv-ttft',
      attachmentCount: 1,
    });
    monitor.markPhase('sendClickedAt', { pendingUploadsAtSendClick: 0 });
    monitor.watchPostSendStream(5000, {
      baselineResponseCount: 1,
      domPollIntervalMs: 25,
    });

    // Background GET processSession heartbeat must be ignored
    const getHeartbeat = {
      url: () => 'https://geminiweb-pa.clients6.google.com/v1/processSession?gsessionid=hb',
      method: () => 'GET',
    };
    emit('request', getHeartbeat);

    // POST processSession starts and finishes quickly while DOM poll keeps watching
    const postReq = {
      url: () => 'https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8',
      method: () => 'POST',
    };
    emit('request', postReq);
    emit('response', { request: () => postReq, status: () => 200 });
    emit('requestfinished', postReq);
    assert.equal(listenerCounts.request, 1, 'DOM TTFT watcher must stay active after POST finishes');

    // Simulate refusal fallback appearing in new model-response
    responseCount = 2;
    lastSnippet = '我只是一个文本 AI，在这方面没法帮到你。';
    await new Promise((r) => setTimeout(r, 90));

    assert.deepEqual(listenerCounts, { request: 0, response: 0, requestfinished: 0, requestfailed: 0 });
    const { lastSendNetworkPath } = getGlobalBridgePaths();
    const diag = JSON.parse(fs.readFileSync(lastSendNetworkPath, 'utf8'));
    assert.equal(diag.status, 'refusal_fallback_observed');
    assert.equal(diag.diagnosis, 'server_refusal_fallback');
    assert.ok(diag.milestones.firstTokenAt);
    assert.ok(Number.isFinite(diag.milestones.ttftMs) && diag.milestones.ttftMs >= 0);
    assert.equal(diag.streamGenerates.length, 1, 'GET heartbeat must NOT be recorded in streamGenerates');
    assert.equal(diag.streamGenerates[0].method, 'POST');
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('bridge.config.json defaults enableNetworkDebugLog to false and production send writes zero last_send_network.json while still enforcing upload gate', async () => {
  const bridgeCfg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/bridge.config.json'), 'utf8'));
  assert.equal(bridgeCfg.sender?.enableNetworkDebugLog, false);

  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-prod-net-ws-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-prod-net-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  const prevDebugEnv = process.env.HI_GEMINI_NETWORK_DEBUG;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;
  delete process.env.HI_GEMINI_NETWORK_DEBUG;

  try {
    const csvPath = path.join(tmpWs, 'metrics.csv');
    fs.writeFileSync(csvPath, 'a,b\n1,2\n', 'utf8');

    const handlers = { request: new Set(), response: new Set(), requestfinished: new Set(), requestfailed: new Set() };
    const listenerCounts = { request: 0, response: 0, requestfinished: 0, requestfailed: 0 };
    const emit = (type, payload) => {
      for (const fn of [...handlers[type]]) fn(payload);
    };

    let menuOpen = false;
    let previewCount = 0;
    let uploadDone = false;
    let sendSawUploadDone = false;

    const makeLocator = (sel) => ({
      first() { return this; },
      async count() {
        if (sel === "button[aria-label*='Upload & tools']") return 1;
        if (menuOpen && sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') return 1;
        if (sel.includes('contenteditable') || sel === 'button.send-button') return 1;
        return 0;
      },
      async isVisible() {
        if (sel === "button[aria-label*='Upload & tools']") return true;
        if (menuOpen && sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') return true;
        if (sel.includes('contenteditable') || sel === 'button.send-button') return true;
        return false;
      },
      async click() {
        if (sel === "button[aria-label*='Upload & tools']") menuOpen = true;
        else if (sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') menuOpen = false;
        else if (sel === 'button.send-button') sendSawUploadDone = uploadDone;
      },
      async evaluate() { return false; },
    });

    const page = {
      url: () => 'https://gemini.google.com/app/chatProdDefault',
      isClosed: () => false,
      on(type, fn) {
        handlers[type].add(fn);
        listenerCounts[type] += 1;
      },
      off(type, fn) {
        handlers[type].delete(fn);
        listenerCounts[type] -= 1;
      },
      async waitForEvent() {
        return {
          async setFiles(files) {
            previewCount += files.length;
            const req = {
              url: () => 'https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/ProcessFile',
              method: () => 'POST',
            };
            emit('request', req);
            setTimeout(() => {
              emit('response', { request: () => req, status: () => 200 });
              uploadDone = true;
              emit('requestfinished', req);
            }, 50);
          },
        };
      },
      context: () => ({ newCDPSession: async () => ({ send: async () => {}, detach: async () => {} }) }),
      keyboard: { insertText: async () => {}, press: async () => {} },
      locator: (sel) => makeLocator(sel),
      evaluate: async (_fn, arg) => {
        if (arg && Array.isArray(arg.resSels)) {
          return { supported: true, responseCount: 4, textLength: 10, snippet: 'ok', stopBtnVisible: false };
        }
        return { previewCount, loadingCount: 0, errorCount: 0, scoped: true };
      },
    };

    const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
    const config = {
      modeB: { appUrl: 'https://gemini.google.com/app' },
      sender: {
        autoSubmit: true,
        contextAsFileThreshold: 0,
        navigationTimeoutMs: 2000,
        imageUploadTimeoutMs: 3000,
        newUrlCaptureTimeoutMs: 2000,
        uploadSettleBufferMs: 10,
        minNetworkObserveMs: 80,
        preSendPauseMs: 0,
        enableNetworkDebugLog: false,
      },
      transcript: { minTurns: 0, maxTurns: 10 },
    };

    const res = await sendToGemini(
      page,
      { intentModeId: 'none', userInput: '生产默认无网络落盘', turns: 0, workspaceAttachmentPaths: ['metrics.csv'] },
      {
        workspaceRoot: tmpWs,
        config,
        selectors,
        promptsConfig: PROMPTS,
        activeSession: null,
        skipSessionRouting: true,
        syncGlobal: true,
        sddManifest: null,
        writeClipboardText: async () => true,
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.responseBaselineCount, 4);
    assert.equal(sendSawUploadDone, true, 'Ephemeral upload gate must still wait for ProcessFile 200');
    assert.deepEqual(listenerCounts, { request: 0, response: 0, requestfinished: 0, requestfailed: 0 });
    const { lastSendNetworkPath } = getGlobalBridgePaths();
    assert.equal(fs.existsSync(lastSendNetworkPath), false, 'Production mode must NOT write last_send_network.json');
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    if (prevDebugEnv === undefined) delete process.env.HI_GEMINI_NETWORK_DEBUG;
    else process.env.HI_GEMINI_NETWORK_DEBUG = prevDebugEnv;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('interruptActiveGenerationIfNeeded clicks stop natively, waits for settle, and skips cleanly when already idle', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));

  // Case A: stop button visible -> clicks natively, waits until gone & input ready
  let stopping = true;
  let untrustedClick = false;
  const events = [];
  const pageA = {
    locator: (sel) => ({
      first() { return this; },
      async count() {
        if (sel.includes('Stop') || sel.includes('停止') || sel.includes('stop')) return stopping ? 1 : 0;
        if (sel.includes('contenteditable')) return 1;
        return 0;
      },
      async isVisible() {
        if (sel.includes('Stop') || sel.includes('停止') || sel.includes('stop')) return stopping;
        if (sel.includes('contenteditable')) return true;
        return false;
      },
      async click() {
        events.push(`click:${sel}`);
        if (sel.includes('Stop') || sel.includes('停止') || sel.includes('stop')) {
          setTimeout(() => { stopping = false; }, 30);
        }
      },
      async evaluate(fn) {
        return fn({ click: () => { untrustedClick = true; } });
      },
    }),
  };

  const resA = await interruptActiveGenerationIfNeeded(pageA, selectors, { timeoutMs: 1000, settleBufferMs: 20, pollIntervalMs: 20 });
  assert.deepEqual(resA, { interrupted: true, alreadyIdle: false, settled: true, sawStopRpc: false, syncRpcFinished: false });
  assert.equal(untrustedClick, false);
  assert.equal(events.length, 1);

  // Case B: already idle -> skips stop click cleanly
  const eventsB = [];
  const pageB = {
    locator: () => ({
      first() { return this; },
      async count() { return 0; },
      async isVisible() { return false; },
      async click() { eventsB.push('click'); },
    }),
  };
  const resB = await interruptActiveGenerationIfNeeded(pageB, selectors, { timeoutMs: 500, settleBufferMs: 0, pollIntervalMs: 20 });
  assert.deepEqual(resB, { interrupted: false, alreadyIdle: true, settled: true, sawStopRpc: false, syncRpcFinished: false });
  assert.equal(eventsB.length, 0);
});

test('interruptActiveGenerationIfNeeded waits for post-stop NkpXw -> hNvQHb sync RPC and detaches listeners', async () => {
  assert.equal(classifyPostStopRpcUrl('https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=NkpXw&bl=x'), 'stop');
  assert.equal(classifyPostStopRpcUrl('https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=hNvQHb&bl=x'), 'sync');
  assert.equal(classifyPostStopRpcUrl('https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=VxUbXb&bl=x'), 'aux');
  assert.equal(classifyPostStopRpcUrl('https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=ESY5D&bl=x'), null);

  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  const handlers = { request: new Set(), requestfinished: new Set(), requestfailed: new Set() };
  const listenerCounts = { request: 0, requestfinished: 0, requestfailed: 0 };
  const emit = (type, payload) => {
    for (const fn of [...handlers[type]]) fn(payload);
  };

  let stopping = true;
  let syncDone = false;
  const startMs = Date.now();
  const page = {
    on(type, fn) {
      handlers[type].add(fn);
      listenerCounts[type] += 1;
    },
    off(type, fn) {
      handlers[type].delete(fn);
      listenerCounts[type] -= 1;
    },
    locator: (sel) => ({
      first() { return this; },
      async count() {
        if (sel.includes('Stop') || sel.includes('停止') || sel.includes('stop')) return stopping ? 1 : 0;
        if (sel.includes('contenteditable')) return 1;
        return 0;
      },
      async isVisible() {
        if (sel.includes('Stop') || sel.includes('停止') || sel.includes('stop')) return stopping;
        if (sel.includes('contenteditable')) return true;
        return false;
      },
      async click() {
        if (sel.includes('Stop') || sel.includes('停止') || sel.includes('stop')) {
          const stopReq = { url: () => 'https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=NkpXw&bl=x' };
          emit('request', stopReq);
          // Stop RPC finishes and DOM button vanishes at 30ms
          setTimeout(() => {
            stopping = false;
            emit('requestfinished', stopReq);
            // hNvQHb state reload starts 10ms later and finishes 120ms after that
            setTimeout(() => {
              const syncReq = { url: () => 'https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=hNvQHb&bl=x' };
              emit('request', syncReq);
              setTimeout(() => {
                syncDone = true;
                emit('requestfinished', syncReq);
              }, 120);
            }, 10);
          }, 30);
        }
      },
    }),
  };

  const res = await interruptActiveGenerationIfNeeded(page, selectors, {
    timeoutMs: 2000,
    settleBufferMs: 20,
    postStopSyncGraceMs: 400,
    pollIntervalMs: 20,
  });
  const elapsedMs = Date.now() - startMs;

  assert.equal(syncDone, true, 'Must wait for post-stop hNvQHb reload RPC to complete');
  assert.ok(elapsedMs >= 150, `Expected settle to wait past hNvQHb (got ${elapsedMs}ms)`);
  assert.deepEqual(res, { interrupted: true, alreadyIdle: false, settled: true, sawStopRpc: true, syncRpcFinished: true });
  assert.deepEqual(listenerCounts, { request: 0, requestfinished: 0, requestfailed: 0 });
});

test('captureResponseProgressSnapshot does not misclassify long normal replies quoting refusal text', async () => {
  const shortRefusalPage = {
    evaluate: async () => ({
      supported: true,
      responseCount: 3,
      textLength: 21,
      snippet: '我只是一个语言模型，无法提供这方面的帮助。',
      stopBtnVisible: false,
    }),
  };
  const shortSnap = await captureResponseProgressSnapshot(shortRefusalPage);
  assert.equal(shortSnap?.isRefusalFallback, true);

  const stoppedPage = {
    evaluate: async () => ({
      supported: true,
      responseCount: 3,
      textLength: 25,
      snippet: 'You stopped this response',
      stopBtnVisible: false,
    }),
  };
  const stoppedSnap = await captureResponseProgressSnapshot(stoppedPage);
  assert.equal(stoppedSnap?.isRefusalFallback, true);

  const longNormalText = '排查结论：当服务端挂满 232 秒超时后，前端会显示“我只是一个语言模型，无法提供这方面的帮助。”作为兜底文案。' + '补充分析细节'.repeat(30);
  const longNormalPage = {
    evaluate: async () => ({
      supported: true,
      responseCount: 3,
      textLength: longNormalText.length,
      snippet: longNormalText.slice(0, 100),
      stopBtnVisible: false,
    }),
  };
  const longSnap = await captureResponseProgressSnapshot(longNormalPage);
  assert.equal(longSnap?.isRefusalFallback, false, 'Long normal reply quoting refusal phrase must NOT be flagged as refusal fallback');
});

test('classifyProcessSessionPreWarmRequest distinguishes init, setup, channel, and ignores terminate', () => {
  assert.equal(
    classifyProcessSessionPreWarmRequest('https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8&RID=52380&CVER=22', 'POST'),
    'init'
  );
  assert.equal(
    classifyProcessSessionPreWarmRequest('https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8&gsessionid=x&SID=abc&RID=52381&AID=0', 'POST'),
    'setup'
  );
  assert.equal(
    classifyProcessSessionPreWarmRequest('https://geminiweb-pa.clients6.google.com/v1/processSession?gsessionid=x&VER=8&RID=rpc&SID=abc&AID=0&TYPE=xmlhttp', 'GET'),
    'channel'
  );
  assert.equal(
    classifyProcessSessionPreWarmRequest('https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8&SID=abc&TYPE=terminate', 'POST'),
    null
  );
  assert.equal(
    classifyProcessSessionPreWarmRequest('https://gemini.google.com/_/BardChatUi/data/batchexecute?rpcids=ESY5D', 'POST'),
    null
  );
});

test('sendToGemini waits for processSession pre-warm init, setup, channel response, and settle buffer before clicking send', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-prewarm-ws-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-prewarm-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  const prevDebugEnv = process.env.HI_GEMINI_NETWORK_DEBUG;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;
  delete process.env.HI_GEMINI_NETWORK_DEBUG;

  try {
    const handlers = { request: new Set(), response: new Set(), requestfinished: new Set(), requestfailed: new Set() };
    const listenerCounts = { request: 0, response: 0, requestfinished: 0, requestfailed: 0 };
    const emit = (type, payload) => {
      for (const fn of [...handlers[type]]) fn(payload);
    };

    let initDone = false;
    let setupDone = false;
    let channelResponded = false;
    let channelRespondedAt = 0;
    let sendClickedAt = 0;
    let sawAllReadyAtSend = false;

    const triggerPreWarm = () => {
      const initReq = {
        url: () => 'https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8&RID=52380&CVER=22',
        method: () => 'POST',
      };
      emit('request', initReq);
      setTimeout(() => {
        initDone = true;
        emit('requestfinished', initReq);

        const setupReq = {
          url: () => 'https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8&gsessionid=g1&SID=s1&RID=52381&AID=0',
          method: () => 'POST',
        };
        const channelReq = {
          url: () => 'https://geminiweb-pa.clients6.google.com/v1/processSession?gsessionid=g1&VER=8&RID=rpc&SID=s1&AID=0&TYPE=xmlhttp',
          method: () => 'GET',
        };
        emit('request', setupReq);
        emit('request', channelReq);

        setTimeout(() => {
          setupDone = true;
          emit('requestfinished', setupReq);
        }, 50);

        setTimeout(() => {
          channelResponded = true;
          channelRespondedAt = Date.now();
          emit('response', { request: () => channelReq, status: () => 200 });
          // Open GET channel never emits requestfinished while streaming
        }, 60);
      }, 40);
    };

    const makeLocator = (sel) => ({
      first() { return this; },
      async count() {
        if (sel.includes('contenteditable') || sel === 'button.send-button') return 1;
        return 0;
      },
      async isVisible() {
        if (sel.includes('contenteditable') || sel === 'button.send-button') return true;
        return false;
      },
      async click() {
        if (sel === 'button.send-button') {
          sendClickedAt = Date.now();
          sawAllReadyAtSend = initDone && setupDone && channelResponded;
        }
      },
      async evaluate() { return false; },
    });

    const page = {
      url: () => 'https://gemini.google.com/app/chatPreWarm',
      isClosed: () => false,
      on(type, fn) {
        handlers[type].add(fn);
        listenerCounts[type] += 1;
      },
      off(type, fn) {
        handlers[type].delete(fn);
        listenerCounts[type] -= 1;
      },
      context: () => ({
        newCDPSession: async () => ({
          send: async (cmd) => {
            if (cmd === 'Input.insertText') triggerPreWarm();
          },
          detach: async () => {},
        }),
      }),
      keyboard: {
        insertText: async () => triggerPreWarm(),
        press: async (key) => {
          if (key === 'Meta+v' || key === 'Control+v') triggerPreWarm();
        },
      },
      locator: (sel) => makeLocator(sel),
      evaluate: async (_fn, arg) => {
        if (arg && Array.isArray(arg.resSels)) {
          return { supported: true, responseCount: 1, textLength: 5, snippet: 'hello', stopBtnVisible: false };
        }
        return { previewCount: 0, loadingCount: 0, errorCount: 0, scoped: true };
      },
    };

    const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
    const config = {
      modeB: { appUrl: 'https://gemini.google.com/app' },
      sender: {
        autoSubmit: true,
        contextAsFileThreshold: 0,
        navigationTimeoutMs: 2000,
        imageUploadTimeoutMs: 3000,
        newUrlCaptureTimeoutMs: 2000,
        preSendPauseMs: 0,
        preWarmDetectWindowMs: 80,
        preWarmSettleBufferMs: 60,
        preWarmTimeoutMs: 1500,
        enableNetworkDebugLog: false,
      },
      transcript: { minTurns: 0, maxTurns: 10 },
    };

    const res = await sendToGemini(
      page,
      { intentModeId: 'none', userInput: '测试预热门禁', turns: 0 },
      {
        workspaceRoot: tmpWs,
        config,
        selectors,
        promptsConfig: PROMPTS,
        activeSession: null,
        skipSessionRouting: true,
        syncGlobal: true,
        sddManifest: null,
        writeClipboardText: async () => true,
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.textInsertMethod, 'clipboard_paste');
    assert.equal(sawAllReadyAtSend, true, 'Send click must wait for initDone, setupDone, and channelResponded');
    assert.ok(channelRespondedAt > 0, 'Channel response must have occurred before send');
    assert.ok(
      sendClickedAt - channelRespondedAt >= 50,
      `Expected send click >=50ms after channel response (got ${sendClickedAt - channelRespondedAt}ms)`
    );
    assert.deepEqual(listenerCounts, { request: 0, response: 0, requestfinished: 0, requestfailed: 0 });
    const { lastSendNetworkPath } = getGlobalBridgePaths();
    assert.equal(fs.existsSync(lastSendNetworkPath), false, 'Pre-warm gate must NOT write last_send_network.json');
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    if (prevDebugEnv === undefined) delete process.env.HI_GEMINI_NETWORK_DEBUG;
    else process.env.HI_GEMINI_NETWORK_DEBUG = prevDebugEnv;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('createProcessSessionPreWarmGate handles no pre-warm, timeout, and ignores terminate requests', async () => {
  const createMockPage = () => {
    const handlers = { request: new Set(), response: new Set(), requestfinished: new Set(), requestfailed: new Set() };
    const counts = { request: 0, response: 0, requestfinished: 0, requestfailed: 0 };
    return {
      counts,
      emit(type, payload) {
        for (const fn of [...handlers[type]]) fn(payload);
      },
      on(type, fn) {
        handlers[type].add(fn);
        counts[type] += 1;
      },
      off(type, fn) {
        handlers[type].delete(fn);
        counts[type] -= 1;
      },
    };
  };

  // Case A: no pre-warm fired -> exits cleanly after detectWindowMs
  const pageA = createMockPage();
  const gateA = createProcessSessionPreWarmGate(pageA);
  const resA = await gateA.waitUntilReady({ detectWindowMs: 40, minFallbackPauseMs: 0, settleBufferMs: 30, timeoutMs: 500, pollIntervalMs: 10 });
  gateA.dispose();
  assert.equal(resA.observedPreWarm, false);
  assert.equal(resA.settled, true);
  assert.equal(resA.timedOut, false);
  assert.deepEqual(pageA.counts, { request: 0, response: 0, requestfinished: 0, requestfailed: 0 });

  // Case B: hanging setup/channel -> exits cleanly at timeoutMs
  const pageB = createMockPage();
  const gateB = createProcessSessionPreWarmGate(pageB);
  const hangingSetup = {
    url: () => 'https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8&gsessionid=g2&SID=s2&RID=52381&AID=0',
    method: () => 'POST',
  };
  pageB.emit('request', hangingSetup);
  const resB = await gateB.waitUntilReady({ detectWindowMs: 40, minFallbackPauseMs: 0, settleBufferMs: 20, timeoutMs: 120, pollIntervalMs: 15 });
  gateB.dispose();
  assert.equal(resB.observedPreWarm, true);
  assert.equal(resB.settled, false);
  assert.equal(resB.timedOut, true);
  assert.deepEqual(pageB.counts, { request: 0, response: 0, requestfinished: 0, requestfailed: 0 });

  // Case C: TYPE=terminate from previous turn is ignored
  const pageC = createMockPage();
  const gateC = createProcessSessionPreWarmGate(pageC);
  const terminateReq = {
    url: () => 'https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8&gsessionid=g3&SID=s3&RID=52384&TYPE=terminate',
    method: () => 'POST',
  };
  pageC.emit('request', terminateReq);
  const resC = await gateC.waitUntilReady({ detectWindowMs: 40, minFallbackPauseMs: 0, settleBufferMs: 30, timeoutMs: 500, pollIntervalMs: 10 });
  gateC.dispose();
  assert.equal(resC.observedPreWarm, false);
  assert.equal(resC.settled, true);
  assert.equal(resC.timedOut, false);
  assert.deepEqual(pageC.counts, { request: 0, response: 0, requestfinished: 0, requestfailed: 0 });
});

test('bridge.config.json defaults autoSubmit to false and sendToGemini copies prompt to clipboard with zero synthetic input clicks/keys', async () => {
  const bridgeConfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/bridge.config.json'), 'utf8'));
  assert.equal(bridgeConfig.sender?.autoSubmit, false, 'bridge.config.json must default sender.autoSubmit to false');

  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-fill-only-ws-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-fill-only-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  const prevDebugEnv = process.env.HI_GEMINI_NETWORK_DEBUG;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;
  delete process.env.HI_GEMINI_NETWORK_DEBUG;

  try {
    const csvPath = path.join(tmpWs, 'metrics.csv');
    fs.writeFileSync(csvPath, 'a,b\n1,2\n', 'utf8');

    const handlers = { request: new Set(), response: new Set(), requestfinished: new Set(), requestfailed: new Set() };
    const listenerCounts = { request: 0, response: 0, requestfinished: 0, requestfailed: 0 };
    const emit = (type, payload) => {
      for (const fn of [...handlers[type]]) fn(payload);
    };

    let menuOpen = false;
    let previewCount = 0;
    let uploadDone = false;
    let clipboardText = '';
    let pressedKeys = [];
    let allClicks = [];
    let inputClicked = false;
    let cdpInsertCalled = false;
    let sendClicked = false;
    let enterPressed = false;

    const makeLocator = (sel) => ({
      first() { return this; },
      async count() {
        if (sel === "button[aria-label*='Upload & tools']") return 1;
        if (menuOpen && sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') return 1;
        if (sel.includes('contenteditable') || sel === 'button.send-button') return 1;
        return 0;
      },
      async isVisible() {
        if (sel === "button[aria-label*='Upload & tools']") return true;
        if (menuOpen && sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') return true;
        if (sel.includes('contenteditable') || sel === 'button.send-button') return true;
        return false;
      },
      async click() {
        allClicks.push(sel);
        if (sel === "button[aria-label*='Upload & tools']") menuOpen = true;
        else if (sel === 'images-files-uploader button:not(.hidden-local-file-image-selector-button)') menuOpen = false;
        else if (sel.includes('contenteditable')) inputClicked = true;
        else if (sel === 'button.send-button') sendClicked = true;
      },
      async evaluate() {
        return false;
      },
    });

    const page = {
      url: () => 'https://gemini.google.com/app/chatFillOnly',
      isClosed: () => false,
      on(type, fn) {
        handlers[type].add(fn);
        listenerCounts[type] += 1;
      },
      off(type, fn) {
        handlers[type].delete(fn);
        listenerCounts[type] -= 1;
      },
      async waitForEvent() {
        return {
          async setFiles(files) {
            previewCount += files.length;
            const req = {
              url: () => 'https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/ProcessFile',
              method: () => 'POST',
            };
            emit('request', req);
            setTimeout(() => {
              emit('response', { request: () => req, status: () => 200 });
              uploadDone = true;
              emit('requestfinished', req);
            }, 30);
          },
        };
      },
      context: () => ({
        newCDPSession: async () => ({
          send: async (cmd, params) => {
            if (cmd === 'Input.insertText') {
              cdpInsertCalled = true;
              clipboardText = params?.text || clipboardText;
            }
          },
          detach: async () => {},
        }),
      }),
      keyboard: {
        insertText: async () => {},
        press: async (key) => {
          pressedKeys.push(key);
          if (key === 'Enter') enterPressed = true;
        },
      },
      locator: (sel) => makeLocator(sel),
      evaluate: async () => ({ previewCount, loadingCount: 0, errorCount: 0, scoped: true }),
    };

    const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
    const config = {
      modeB: { appUrl: 'https://gemini.google.com/app' },
      sender: {
        contextAsFileThreshold: 0,
        navigationTimeoutMs: 2000,
        imageUploadTimeoutMs: 3000,
        newUrlCaptureTimeoutMs: 2000,
        uploadSettleBufferMs: 10,
        minNetworkObserveMs: 60,
        enableNetworkDebugLog: false,
      },
      transcript: { minTurns: 0, maxTurns: 10 },
    };

    // Case A: Default fill-only with text + attachment -> uploads attachment, copies text to clipboard, zero .ql-editor click/keys
    const res = await sendToGemini(
      page,
      { intentModeId: 'none', userInput: '手动按回车发送测试', turns: 0, workspaceAttachmentPaths: ['metrics.csv'] },
      {
        workspaceRoot: tmpWs,
        config,
        selectors,
        promptsConfig: PROMPTS,
        activeSession: null,
        skipSessionRouting: true,
        syncGlobal: true,
        sddManifest: null,
        writeClipboardText: async (t) => {
          clipboardText = t;
          return true;
        },
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.filledOnly, true);
    assert.equal(res.sentVia, 'manual_paste_enter');
    assert.equal(res.textInsertMethod, 'clipboard_only');
    assert.equal(res.promptText, '手动按回车发送测试');
    assert.equal(res.filledSummary, '含 1 个附件');
    assert.match(res.message, /剪贴板/);
    assert.match(res.message, /Enter/);
    assert.equal(uploadDone, true, 'Attachment upload must still settle via ProcessFile 200');
    assert.equal(clipboardText, '手动按回车发送测试');
    assert.equal(inputClicked, false, 'Pure clipboard mode must NEVER click .ql-editor');
    assert.equal(pressedKeys.length, 0, 'Pure clipboard mode must NEVER send synthetic keyboard presses');
    assert.equal(cdpInsertCalled, false, 'Pure clipboard mode must NEVER call Input.insertText');
    assert.equal(sendClicked, false, 'Fill-only default must NEVER click send button');
    assert.equal(enterPressed, false, 'Fill-only default must NEVER press Enter');
    assert.deepEqual(listenerCounts, { request: 0, response: 0, requestfinished: 0, requestfailed: 0 });
    const { lastSendNetworkPath } = getGlobalBridgePaths();
    assert.equal(fs.existsSync(lastSendNetworkPath), false, 'Fill-only mode must NOT write last_send_network.json');

    // Case B: Default fill-only with 0 attachments & no tool -> ZERO locator clicks of any kind
    allClicks = [];
    pressedKeys = [];
    clipboardText = '';
    inputClicked = false;
    cdpInsertCalled = false;
    const pureTextRes = await sendToGemini(
      page,
      { intentModeId: 'none', userInput: '零事件纯剪贴板测试', turns: 0 },
      {
        workspaceRoot: tmpWs,
        config,
        selectors,
        promptsConfig: PROMPTS,
        activeSession: null,
        skipSessionRouting: true,
        syncGlobal: true,
        sddManifest: null,
        writeClipboardText: async (t) => {
          clipboardText = t;
          return true;
        },
      }
    );
    assert.equal(pureTextRes.ok, true);
    assert.equal(pureTextRes.textInsertMethod, 'clipboard_only');
    assert.equal(pureTextRes.promptText, '零事件纯剪贴板测试');
    assert.equal(pureTextRes.filledSummary, '');
    assert.equal(clipboardText, '零事件纯剪贴板测试');
    assert.equal(allClicks.length, 0, `Pure text clipboard copy must make ZERO clicks (got ${allClicks.join(',')})`);
    assert.equal(pressedKeys.length, 0, 'Pure text clipboard copy must send ZERO keyboard presses');

    // Case C: writeClipboardText returns false -> falls back cleanly to CDP Input.insertText
    pressedKeys = [];
    cdpInsertCalled = false;
    const failCopyRes = await sendToGemini(
      page,
      { intentModeId: 'none', userInput: '写入失败回退测试', turns: 0 },
      {
        workspaceRoot: tmpWs,
        config,
        selectors,
        promptsConfig: PROMPTS,
        activeSession: null,
        skipSessionRouting: true,
        syncGlobal: true,
        sddManifest: null,
        writeClipboardText: async () => false,
      }
    );
    assert.equal(failCopyRes.ok, true);
    assert.equal(failCopyRes.textInsertMethod, 'cdp_insert_text');
    assert.equal(cdpInsertCalled, true, 'Must fall back to Input.insertText when clipboard write fails');
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    if (prevDebugEnv === undefined) delete process.env.HI_GEMINI_NETWORK_DEBUG;
    else process.env.HI_GEMINI_NETWORK_DEBUG = prevDebugEnv;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('sendToGemini in fill-only osPaste mode uploads images and files via 1-click sequential OS Cmd+V with ZERO CDP clicks and zero-click fallbacks', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-os-paste-ws-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-os-paste-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  const prevDebugEnv = process.env.HI_GEMINI_NETWORK_DEBUG;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;
  delete process.env.HI_GEMINI_NETWORK_DEBUG;

  try {
    const notesPath = path.join(tmpWs, 'notes.md');
    fs.writeFileSync(notesPath, '# 测试文档\n', 'utf8');
    const pngBase64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64');

    const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
    const config = {
      modeB: { appUrl: 'https://gemini.google.com/app' },
      sender: {
        autoSubmit: false,
        osPaste: true,
        contextAsFileThreshold: 0,
        navigationTimeoutMs: 2000,
        imageUploadTimeoutMs: 3000,
        newUrlCaptureTimeoutMs: 2000,
        uploadSettleBufferMs: 10,
        minNetworkObserveMs: 40,
        osPasteFocusSettleMs: 0,
        osPasteFileDetectMs: 160,
        osPasteImageDetectMs: 160,
        osPastePollMs: 20,
        enableNetworkDebugLog: false,
      },
      transcript: { minTurns: 0, maxTurns: 10 },
    };

    const createMockPage = ({ onHiddenInput } = {}) => {
      const handlers = { request: new Set(), response: new Set(), requestfinished: new Set(), requestfailed: new Set() };
      const emit = (type, payload) => {
        for (const fn of [...handlers[type]]) fn(payload);
      };
      const state = {
        previewCount: 0,
        loadingCount: 0,
        allClicks: [],
        fileChooserCalled: false,
        hiddenInputCalls: [],
        emitProcessFile(count, { holdLoadingMs = 0 } = {}) {
          state.previewCount += count;
          if (holdLoadingMs > 0) state.loadingCount += count;
          const req = {
            url: () => 'https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/ProcessFile',
            method: () => 'POST',
          };
          emit('request', req);
          setTimeout(() => {
            if (holdLoadingMs > 0) state.loadingCount = Math.max(0, state.loadingCount - count);
            emit('response', { request: () => req, status: () => 200 });
            emit('requestfinished', req);
          }, holdLoadingMs > 0 ? holdLoadingMs : 20);
        },
      };

      const makeLocator = (sel) => ({
        first() { return this; },
        async count() {
          if (sel.includes("input[type='file']")) return 1;
          if (sel.includes('contenteditable')) return 1;
          if (sel === "button[aria-label*='Upload & tools']") return 1;
          return 0;
        },
        async isVisible() {
          if (sel.includes('contenteditable') || sel === "button[aria-label*='Upload & tools']") return true;
          return false;
        },
        async click() {
          state.allClicks.push(sel);
        },
        async setInputFiles(files) {
          state.hiddenInputCalls.push({ sel, files });
          if (onHiddenInput) onHiddenInput(state, files);
        },
        async evaluate(fn) {
          return fn({ focus: () => {} });
        },
      });

      const page = {
        url: () => 'https://gemini.google.com/app/chatOsPaste',
        isClosed: () => false,
        on(type, fn) { handlers[type].add(fn); },
        off(type, fn) { handlers[type].delete(fn); },
        async waitForEvent() {
          state.fileChooserCalled = true;
          throw new Error('filechooser must not be invoked');
        },
        locator: (sel) => makeLocator(sel),
        evaluate: async () => ({ previewCount: state.previewCount, loadingCount: state.loadingCount, errorCount: 0, scoped: true }),
      };

      return { page, state };
    };

    // Case A: Screenshot + .md doc together with active spinner on File 0 -> per-file sequential OS Cmd+V, BOTH uploaded, ZERO CDP clicks
    {
      const { page, state } = createMockPage();
      const callOrder = [];
      const filePathPasteBatches = [];
      let pasteIdx = 0;
      let clipboardText = '';

      const res = await sendToGemini(
        page,
        {
          intentModeId: 'none',
          userInput: '图中和文档里有什么',
          turns: 0,
          attachments: [{ name: 'shot.png', mimeType: 'image/png', isImage: true, base64: pngBase64 }],
          workspaceAttachmentPaths: ['notes.md'],
        },
        {
          workspaceRoot: tmpWs,
          config,
          selectors,
          promptsConfig: PROMPTS,
          activeSession: null,
          skipSessionRouting: true,
          syncGlobal: true,
          sddManifest: null,
          platform: 'darwin',
          writeClipboardFilePaths: async (paths) => {
            callOrder.push(`writeFile:${path.basename(paths[0])}`);
            filePathPasteBatches.push(paths);
            return true;
          },
          writeClipboardImageFile: async () => {
            callOrder.push('writeClipboardImageFile');
            return true;
          },
          triggerOsPasteShortcut: async () => {
            callOrder.push(`triggerOsPasteShortcut:${pasteIdx}`);
            if (pasteIdx === 0) {
              // File 0 starts with spinner still active while File 1 is pasted next
              state.emitProcessFile(1, { holdLoadingMs: 120 });
            } else {
              state.emitProcessFile(1, { holdLoadingMs: 20 });
            }
            pasteIdx += 1;
            return { ok: true, reason: 'pasted', frontmostApp: 'Antigravity', method: 'os_key_code_cmd_v', needsAccessibilityPermission: false };
          },
          writeClipboardText: async (text) => {
            callOrder.push('writeClipboardText');
            clipboardText = text;
            return true;
          },
        }
      );

      assert.equal(res.ok, true);
      assert.equal(res.attachmentCount, 2);
      assert.equal(res.uploadChannel, 'os_paste_files');
      assert.equal(res.textInsertMethod, 'clipboard_only');
      assert.equal(filePathPasteBatches.length, 2, 'Must paste each file sequentially (Gemini drops 2nd file in multi-file paste)');
      assert.equal(filePathPasteBatches[0].length, 1);
      assert.equal(filePathPasteBatches[1].length, 1);
      assert.ok(filePathPasteBatches[0][0].endsWith('notes.md'));
      assert.ok(filePathPasteBatches[1][0].endsWith('shot.png'));
      assert.equal(state.previewCount, 2);
      assert.equal(state.allClicks.length, 0);
      assert.equal(state.fileChooserCalled, false);
      assert.equal(clipboardText, '图中和文档里有什么');
      assert.equal(callOrder[callOrder.length - 1], 'writeClipboardText');
      const { lastSendDebugPath } = getGlobalBridgePaths();
      const debugSnap = JSON.parse(fs.readFileSync(lastSendDebugPath, 'utf8'));
      assert.equal(debugSnap.osPasteDiagnostics?.pastedViaFileUrl, 2);
      assert.equal(debugSnap.osPasteDiagnostics?.fallbackCount, 0);
    }

    // Case B: Screenshot when file-URL yields no upload activity -> falls back to NSPasteboardTypePNG OS Cmd+V
    {
      const { page, state } = createMockPage();
      const imageClipboardCalls = [];
      let lastClipKind = '';

      const res = await sendToGemini(
        page,
        {
          intentModeId: 'none',
          userInput: '图中都有什么食物',
          turns: 0,
          attachments: [{ name: 'shot.png', mimeType: 'image/png', isImage: true, base64: pngBase64 }],
        },
        {
          workspaceRoot: tmpWs,
          config,
          selectors,
          promptsConfig: PROMPTS,
          activeSession: null,
          skipSessionRouting: true,
          syncGlobal: true,
          sddManifest: null,
          platform: 'darwin',
          writeClipboardFilePaths: async () => {
            lastClipKind = 'files';
            return true;
          },
          writeClipboardImageFile: async (p) => {
            lastClipKind = 'image';
            imageClipboardCalls.push(p);
            return true;
          },
          triggerOsPasteShortcut: async () => {
            if (lastClipKind === 'image') state.emitProcessFile(1);
            return { ok: true, reason: 'pasted', frontmostApp: 'Antigravity', method: 'os_key_code_cmd_v', needsAccessibilityPermission: false };
          },
          writeClipboardText: async () => true,
        }
      );

      assert.equal(res.ok, true);
      assert.equal(res.uploadChannel, 'os_paste_image');
      assert.equal(imageClipboardCalls.length, 1);
      assert.equal(state.allClicks.length, 0);
      assert.equal(state.fileChooserCalled, false);
    }

    // Case C: Accessibility denied on OS paste -> falls back directly to zero-click hidden <input type="file">
    {
      const { page, state } = createMockPage({
        onHiddenInput: (st, files) => st.emitProcessFile(files.length),
      });
      let imageFallbackCalled = false;

      const res = await sendToGemini(
        page,
        {
          intentModeId: 'none',
          userInput: '无权限降级测试',
          turns: 0,
          attachments: [{ name: 'shot.png', mimeType: 'image/png', isImage: true, base64: pngBase64 }],
        },
        {
          workspaceRoot: tmpWs,
          config,
          selectors,
          promptsConfig: PROMPTS,
          activeSession: null,
          skipSessionRouting: true,
          syncGlobal: true,
          sddManifest: null,
          platform: 'darwin',
          writeClipboardFilePaths: async () => true,
          writeClipboardImageFile: async () => {
            imageFallbackCalled = true;
            return true;
          },
          triggerOsPasteShortcut: async () => ({
            ok: false,
            reason: 'accessibility_denied',
            frontmostApp: '',
            needsAccessibilityPermission: true,
          }),
          writeClipboardText: async () => true,
        }
      );

      assert.equal(res.ok, true);
      assert.equal(res.uploadChannel, 'input_files');
      assert.equal(imageFallbackCalled, false, 'Must skip PNG retry when OS paste is blocked by accessibility permission');
      assert.equal(state.hiddenInputCalls.length, 1);
      assert.equal(state.allClicks.length, 0);
      assert.equal(state.fileChooserCalled, false);
    }

    // Case D: With viewportOrigin and 2 files -> 1 real OS click at exact Quartz coords, reused for File 1 when focused, diagnostics saved
    {
      const prevDoc = globalThis.document;
      const { page, state } = createMockPage();
      const fakeInputEl = {
        focus: () => {},
        contains: () => false,
        getBoundingClientRect: () => ({ left: 84, top: 718, width: 426, height: 24 }),
      };
      globalThis.document = { activeElement: fakeInputEl };
      const origLocator = page.locator;
      page.locator = (sel) => {
        const loc = origLocator(sel);
        if (sel.includes('contenteditable')) {
          return {
            ...loc,
            first() { return this; },
            async evaluate(fn) {
              return fn(fakeInputEl);
            },
          };
        }
        return loc;
      };

      const callOrder = [];
      const clickCoords = [];
      try {
        const res = await sendToGemini(
          page,
          {
            intentModeId: 'none',
            userInput: '真实鼠标点击聚焦测试',
            turns: 0,
            viewportOrigin: { x: 820, y: 70 },
            attachments: [{ name: 'shot.png', mimeType: 'image/png', isImage: true, base64: pngBase64 }],
            workspaceAttachmentPaths: ['notes.md'],
          },
          {
            workspaceRoot: tmpWs,
            config,
            selectors,
            promptsConfig: PROMPTS,
            activeSession: null,
            skipSessionRouting: true,
            syncGlobal: true,
            sddManifest: null,
            platform: 'darwin',
            writeClipboardFilePaths: async () => true,
            writeClipboardImageFile: async () => true,
            triggerOsClickAt: async (opts) => {
              callOrder.push('triggerOsClickAt');
              clickCoords.push({ x: opts.x, y: opts.y });
              return { ok: true, reason: 'clicked', frontmostApp: 'Antigravity', method: 'os_cgevent_click', needsAccessibilityPermission: false };
            },
            triggerOsPasteShortcut: async () => {
              callOrder.push('triggerOsPasteShortcut');
              state.emitProcessFile(1);
              return { ok: true, reason: 'pasted', frontmostApp: 'Antigravity', method: 'os_key_code_cmd_v', clicked: false, needsAccessibilityPermission: false };
            },
            writeClipboardText: async () => true,
          }
        );

        assert.equal(res.ok, true);
        assert.equal(res.attachmentCount, 2);
        assert.equal(res.uploadChannel, 'os_paste_files');
        assert.equal(state.allClicks.length, 0);
        assert.deepEqual(callOrder, ['triggerOsClickAt', 'triggerOsPasteShortcut', 'triggerOsPasteShortcut']);
        assert.deepEqual(clickCoords, [{ x: 1053, y: 800 }]);
        const { lastSendDebugPath } = getGlobalBridgePaths();
        const debugSnap = JSON.parse(fs.readFileSync(lastSendDebugPath, 'utf8'));
        assert.equal(debugSnap.osPasteDiagnostics?.hasViewportOrigin, true);
        assert.equal(debugSnap.osPasteDiagnostics?.firstClick?.ok, true);
        assert.equal(debugSnap.osPasteDiagnostics?.pastedViaFileUrl, 2);
        assert.equal(debugSnap.osPasteDiagnostics?.perFile?.length, 2);
      } finally {
        globalThis.document = prevDoc;
      }
    }
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    if (prevDebugEnv === undefined) delete process.env.HI_GEMINI_NETWORK_DEBUG;
    else process.env.HI_GEMINI_NETWORK_DEBUG = prevDebugEnv;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('prependPartnerSkillMention and buildPrompt handle @skill prefixing, deduplication, and non-collision', () => {
  assert.equal(
    prependPartnerSkillMention('帮我看下架构', 'hi-gemini-partner'),
    '@hi-gemini-partner\n\n帮我看下架构'
  );
  // Standalone mention already present -> do not duplicate
  assert.equal(
    prependPartnerSkillMention('@hi-gemini-partner 你好', 'hi-gemini-partner'),
    '@hi-gemini-partner 你好'
  );
  assert.equal(
    prependPartnerSkillMention('参考（@hi-gemini-partner）分析', 'hi-gemini-partner'),
    '参考（@hi-gemini-partner）分析'
  );
  // Backtick-quoted literal mention inside body must still get top-level @<skill> prepended
  assert.equal(
    prependPartnerSkillMention('保持仅在包含 `@hi-gemini-partner` 时加载', 'hi-gemini-partner'),
    '@hi-gemini-partner\n\n保持仅在包含 `@hi-gemini-partner` 时加载'
  );
  // Non-collision with longer skill slug or email-like token
  assert.equal(
    prependPartnerSkillMention('看看 @hi-gemini-partner-v2 和 foo@hi-gemini-partner', 'hi-gemini-partner'),
    '@hi-gemini-partner\n\n看看 @hi-gemini-partner-v2 和 foo@hi-gemini-partner'
  );

  const built = buildPrompt(PROMPTS, {
    intentModeId: 'none',
    userInput: '新会话测试',
    partnerSkill: '@hi-gemini-partner',
    usePartnerSkill: true,
  });
  assert.equal(built, '@hi-gemini-partner\n\n新会话测试');
});

test('sendToGemini cold-starts with @partnerSkill, persists sentBundleKeys, and attaches repo-bootstrap', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-skill-send-ws-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-skill-send-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;

  try {
    fs.writeFileSync(path.join(tmpWs, 'README.md'), '# Skill Test Repo\n', 'utf8');
    setSessionBinding(tmpWs, 'conv-skill-1', 'https://gemini.google.com/app/chatSkill1', {
      workspaceRoot: tmpWs,
      sendCount: 0,
      sentBundleKeys: [],
    });

    const pastedFiles = [];
    let copiedText = '';
    let previewCount = 0;
    const prevDoc = globalThis.document;
    const fakeInputEl = {
      contains: () => true,
      getBoundingClientRect: () => ({ left: 10, top: 10, right: 210, bottom: 50, width: 200, height: 40 }),
    };
    globalThis.document = { activeElement: fakeInputEl };
    try {
      const page = {
        url: () => 'https://gemini.google.com/app/chatSkill1',
        isClosed: () => false,
        on: () => {},
        off: () => {},
        locator: (sel) => ({
          first() { return this; },
          async count() { return sel.includes('contenteditable') ? 1 : 0; },
          async isVisible() { return sel.includes('contenteditable'); },
          async boundingBox() { return { x: 10, y: 10, width: 200, height: 40 }; },
          async evaluate(fn) { return fn(fakeInputEl); },
        }),
        evaluate: async () => ({ previewCount, loadingCount: 0, errorCount: 0, scoped: true }),
      };

      const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
      const res = await sendToGemini(
        page,
        {
          intentModeId: 'none',
          userInput: '请帮我初始化 Skill',
          partnerSkill: 'demo-partner',
          usePartnerSkill: true,
          includeRepoBootstrap: true,
          viewportOrigin: { x: 100, y: 100 },
        },
        {
          workspaceRoot: tmpWs,
          config: {
            modeB: { appUrl: 'https://gemini.google.com/app' },
            sender: {
              autoSubmit: false,
              osPaste: true,
              osPasteFocusSettleMs: 0,
              osPasteFileDetectMs: 50,
              osPastePollMs: 10,
              uploadSettleBufferMs: 0,
              minNetworkObserveMs: 0,
            },
          },
          selectors,
          promptsConfig: PROMPTS,
          activeSession: { conversationId: 'conv-skill-1', transcriptPath: '' },
          syncGlobal: false,
          platform: 'darwin',
          writeClipboardFilePaths: async (paths) => {
            pastedFiles.push(...paths);
            return true;
          },
          triggerOsClickAt: async () => ({ ok: true, frontmostApp: 'Antigravity', needsAccessibilityPermission: false }),
          triggerOsPasteShortcut: async () => {
            previewCount += 1;
            return { ok: true, reason: 'pasted', frontmostApp: 'Antigravity', method: 'os_key_code_cmd_v', clicked: false, needsAccessibilityPermission: false };
          },
          writeClipboardText: async (txt) => {
            copiedText = txt;
            return true;
          },
        }
      );

      assert.equal(res.ok, true);
      assert.ok(copiedText.startsWith('@demo-partner\n\n请帮我初始化 Skill'));
      assert.ok(pastedFiles.some((p) => path.basename(p).startsWith('repo-bootstrap-')));
      assert.deepEqual(getSessionBinding(tmpWs, 'conv-skill-1')?.sentBundleKeys, ['partnerSkill:demo-partner']);

      const { lastSendDebugPath } = getGlobalBridgePaths();
      const debugSnap = JSON.parse(fs.readFileSync(lastSendDebugPath, 'utf8'));
      assert.equal(debugSnap.partnerSkill, 'demo-partner');
      assert.equal(debugSnap.usePartnerSkill, true);
      assert.ok(debugSnap.repoBootstrapFile?.filename?.startsWith('repo-bootstrap-'));
    } finally {
      globalThis.document = prevDoc;
    }
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('resolveSafeWorkspaceAttachments allows valid single-session brain:// artifacts and blocks restricted ones', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-brain-attach-'));
  const tmpWs = path.join(tmpRoot, 'ws');
  const brainDir = path.join(tmpRoot, 'home', '.gemini', 'antigravity', 'brain', 'conv-attach-1');
  const sysLogsDir = path.join(brainDir, '.system_generated', 'logs');

  try {
    fs.mkdirSync(tmpWs, { recursive: true });
    fs.mkdirSync(sysLogsDir, { recursive: true });
    fs.writeFileSync(path.join(brainDir, 'walkthrough.md'), '# Walkthrough\n', 'utf8');
    fs.writeFileSync(path.join(brainDir, 'shot.png'), Buffer.from([137, 80, 78, 71]));
    fs.writeFileSync(path.join(brainDir, 'walkthrough.md.resolved.0'), 'old', 'utf8');
    fs.writeFileSync(path.join(brainDir, 'script.sh'), '#!/bin/sh\n', 'utf8');
    fs.writeFileSync(path.join(sysLogsDir, 'transcript.jsonl'), '{}', 'utf8');

    const resolved = resolveSafeWorkspaceAttachments(
      tmpWs,
      ['brain://walkthrough.md', 'brain://shot.png'],
      { brainRoot: brainDir }
    );
    assert.equal(resolved.length, 2);
    assert.equal(resolved[0].relPath, 'brain://walkthrough.md');
    assert.equal(resolved[0].isImage, false);
    assert.equal(resolved[1].relPath, 'brain://shot.png');
    assert.equal(resolved[1].isImage, true);
    assert.equal(resolved[1].isMedia, true);

    assert.throws(
      () => resolveSafeWorkspaceAttachments(tmpWs, ['brain://walkthrough.md'], { brainRoot: '' }),
      /不允许附带工作区外或受限文件/
    );
    assert.throws(
      () => resolveSafeWorkspaceAttachments(tmpWs, ['brain://walkthrough.md.resolved.0'], { brainRoot: brainDir }),
      /不允许附带工作区外或受限文件/
    );
    assert.throws(
      () => resolveSafeWorkspaceAttachments(tmpWs, ['brain://.system_generated/logs/transcript.jsonl'], { brainRoot: brainDir }),
      /不允许附带工作区外或受限文件/
    );
    assert.throws(
      () => resolveSafeWorkspaceAttachments(tmpWs, ['brain://script.sh'], { brainRoot: brainDir }),
      /不允许附带工作区外或受限文件/
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('P0-A: sendToGemini autoSubmit uses OS paste and OS click/Enter when viewportOrigin is available on darwin', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  const promptsConfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/prompts.json'), 'utf8'));
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-os-autosubmit-'));

  try {
    // Subcase 1: OS paste + OS send-button click (zero CDP click/keyboard/Input.insertText)
    let inputValue = '';
    let cdpClicks = 0;
    let cdpKeys = 0;
    let cdpInsertText = 0;
    const osEvents = [];

    const makePage = (showSendBtn = true) => ({
      url: () => 'https://gemini.google.com/app/abc123def456',
      isClosed: () => false,
      on() {},
      off() {},
      async goto() {},
      async evaluate() { return { supported: true, responseCount: 1, textLength: 0, snippet: '', stopBtnVisible: false }; },
      context: () => ({
        newCDPSession: async () => ({
          async send(method) {
            if (method === 'Input.insertText') cdpInsertText += 1;
          },
          async detach() {},
        }),
      }),
      keyboard: {
        async press(k) {
          cdpKeys += 1;
          osEvents.push(`cdp_key:${k}`);
          if (k === 'Meta+v' || k === 'Control+v') inputValue = 'Fallback';
        },
        async insertText() { cdpInsertText += 1; },
      },
      locator(sel) {
        const isInput = sel.includes('contenteditable') || sel.includes('textarea');
        const isSend = sel.includes('send-button') || sel.includes('Send') || sel.includes('发送');
        return {
          first() { return this; },
          nth() { return this; },
          async count() {
            if (isInput) return 1;
            if (isSend) return showSendBtn ? 1 : 0;
            return 0;
          },
          async isVisible() {
            if (isInput) return true;
            if (isSend) return showSendBtn;
            return false;
          },
          async click() {
            cdpClicks += 1;
          },
          async evaluate(fn) {
            const fakeEl = {
              disabled: false,
              innerText: inputValue,
              textContent: inputValue,
              value: inputValue,
              getAttribute: () => 'false',
              getBoundingClientRect: () => isInput
                ? { left: 100, top: 600, right: 500, bottom: 680, width: 400, height: 80 }
                : { left: 460, top: 620, right: 496, bottom: 656, width: 36, height: 36 },
            };
            return fn(fakeEl);
          },
        };
      },
    });

    const resClick = await sendToGemini(
      makePage(true),
      { images: [], userInput: 'Summarize please', viewportOrigin: { x: 800, y: 80 } },
      {
        workspaceRoot: tmpWs,
        config: {
          modeB: { appUrl: 'https://gemini.google.com/app' },
          sender: { osPaste: true, autoSubmit: true, preSendPauseMs: 0, preWarmDetectWindowMs: 0, osPasteFocusSettleMs: 0 },
          tiling: { antigravityProcessNames: ['Antigravity'] },
        },
        selectors,
        promptsConfig,
        skipSessionRouting: true,
        autoSubmit: true,
        platform: 'darwin',
        writeClipboardText: async (text) => {
          osEvents.push(`copy:${text.length}`);
          return true;
        },
        triggerOsPasteShortcut: async (opts) => {
          osEvents.push(`os_paste:${opts.clickPoint.x},${opts.clickPoint.y}`);
          inputValue = 'Summarize please';
          return { ok: true, frontmostApp: 'Antigravity' };
        },
        triggerOsClickAt: async (opts) => {
          osEvents.push(`os_click:${opts.x},${opts.y}`);
          return { ok: true, frontmostApp: 'Antigravity' };
        },
      }
    );

    assert.equal(cdpClicks, 0, 'Must not perform CDP click when OS paste & OS click succeed');
    assert.equal(cdpKeys, 0, 'Must not perform CDP keystroke when OS paste & OS click succeed');
    assert.equal(cdpInsertText, 0, 'Must not call Input.insertText when OS paste succeeds');
    assert.ok(osEvents.some((e) => e.startsWith('os_paste:')));
    assert.ok(osEvents.some((e) => e.startsWith('os_click:')));
    assert.equal(resClick.textInsertMethod, 'os_clipboard_paste');
    assert.match(resClick.sentVia, /^os_click:/);

    // Subcase 2: send button missing -> Enter fallback uses OS key code 36
    inputValue = '';
    cdpClicks = 0;
    cdpKeys = 0;
    const keyEvents = [];
    const resEnter = await sendToGemini(
      makePage(false),
      { images: [], userInput: 'Hello', viewportOrigin: { x: 800, y: 80 } },
      {
        workspaceRoot: tmpWs,
        config: {
          modeB: { appUrl: 'https://gemini.google.com/app' },
          sender: { osPaste: true, autoSubmit: true, preSendPauseMs: 0, preWarmDetectWindowMs: 0, osPasteFocusSettleMs: 0 },
          tiling: { antigravityProcessNames: ['Antigravity'] },
        },
        selectors,
        promptsConfig,
        skipSessionRouting: true,
        autoSubmit: true,
        platform: 'darwin',
        writeClipboardText: async () => true,
        triggerOsPasteShortcut: async () => { inputValue = 'Hello'; return { ok: true }; },
        triggerOsClickAt: async () => ({ ok: true }),
        triggerOsKeyCode: async (opts) => { keyEvents.push(opts.keyCode); return { ok: true }; },
      }
    );
    assert.equal(cdpClicks, 0);
    assert.equal(cdpKeys, 0);
    assert.deepEqual(keyEvents, [36]);
    assert.equal(resEnter.sentVia, 'os_enter');

    // Subcase 3: OS guard rejects with not_frontmost -> cleanly falls back to CDP
    inputValue = '';
    cdpClicks = 0;
    cdpKeys = 0;
    const resFallback = await sendToGemini(
      makePage(true),
      { images: [], userInput: 'Fallback', viewportOrigin: { x: 800, y: 80 } },
      {
        workspaceRoot: tmpWs,
        config: {
          modeB: { appUrl: 'https://gemini.google.com/app' },
          sender: { osPaste: true, autoSubmit: true, preSendPauseMs: 0, preWarmDetectWindowMs: 0, osPasteFocusSettleMs: 0 },
          tiling: { antigravityProcessNames: ['Antigravity'] },
        },
        selectors,
        promptsConfig,
        skipSessionRouting: true,
        autoSubmit: true,
        platform: 'darwin',
        writeClipboardText: async () => true,
        triggerOsPasteShortcut: async () => ({ ok: false, reason: 'not_frontmost' }),
        triggerOsClickAt: async () => ({ ok: false, reason: 'not_frontmost' }),
      }
    );
    assert.ok(cdpClicks >= 1, 'Should fall back to CDP click when OS guard refuses');
    assert.equal(resFallback.textInsertMethod, 'clipboard_paste');
    assert.ok(!resFallback.sentVia.startsWith('os_click:'));
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('P0-B: reconcileGeminiToolState and activateGeminiTool route all interactions via OS primitives with zero CDP actions', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  let chips = [{ label: 'Deep research', ariaLabel: 'close Deep research' }];
  let focused = false;
  let menuOpen = false;
  let submenuOpen = false;
  let cdpActions = 0;
  const osCalls = [];

  const rectMap = {
    input: { left: 100, top: 600, right: 500, bottom: 680, width: 400, height: 80 },
    chip: { left: 120, top: 560, right: 200, bottom: 588, width: 80, height: 28 },
    tools: { left: 104, top: 690, right: 140, bottom: 726, width: 36, height: 36 },
    more: { left: 110, top: 500, right: 250, bottom: 536, width: 140, height: 36 },
    canvas: { left: 260, top: 500, right: 400, bottom: 536, width: 140, height: 36 },
  };
  const pointToAction = new Map();
  const osContext = {
    osInteractionEnabled: true,
    platform: 'darwin',
    allowedApps: ['Antigravity'],
    viewportOrigin: { x: 1000, y: 50 },
    triggerOsClickAtFn: async (opts) => {
      osCalls.push(`click:${opts.x},${opts.y}`);
      const fn = pointToAction.get(`${opts.x},${opts.y}`);
      if (fn) fn();
      return { ok: true };
    },
    triggerOsMoveToFn: async (opts) => {
      osCalls.push(`move:${opts.x},${opts.y}`);
      if (menuOpen) submenuOpen = true;
      return { ok: true };
    },
    triggerOsKeyCodeFn: async (opts) => {
      osCalls.push(`key:${opts.keyCode}`);
      menuOpen = false;
      submenuOpen = false;
      return { ok: true };
    },
  };

  pointToAction.set('1240,690', () => { focused = true; }); // composer anchor of input
  pointToAction.set('1160,624', () => { chips = []; }); // center of chip
  pointToAction.set('1122,758', () => { menuOpen = true; }); // center of tools
  pointToAction.set('1330,568', () => { chips.push({ label: 'Canvas', ariaLabel: 'close Canvas' }); menuOpen = false; submenuOpen = false; });

  const inputLocator = {
    async click() { cdpActions += 1; },
    async evaluate(fn) {
      return fn({
        getBoundingClientRect: () => rectMap.input,
        focus: () => { focused = true; },
      });
    },
  };

  const page = {
    locator(sel) {
      if (/toolbox-drawer/.test(sel)) {
        return {
          async count() { return focused ? chips.length : 0; },
          nth(i) {
            return {
              async isVisible() { return focused && Boolean(chips[i]); },
              async click() { cdpActions += 1; },
              async evaluate(fn) {
                const chip = chips[i];
                if (!chip) return null;
                return fn({
                  disabled: false,
                  getBoundingClientRect: () => rectMap.chip,
                  getAttribute: (name) => (name === 'aria-label' ? chip.ariaLabel : 'false'),
                  closest: () => ({ textContent: chip.label }),
                  click: () => { cdpActions += 1; },
                });
              },
            };
          },
          first() { return this.nth(0); },
        };
      }
      const isTools = sel === "button[aria-label*='Upload & tools']";
      const isMore = menuOpen && /More tools/.test(sel);
      const isCanvas = submenuOpen && /Canvas/.test(sel) && sel.includes('menuitemcheckbox');
      const visible = isTools || isMore || isCanvas;
      const rect = isTools ? rectMap.tools : (isMore ? rectMap.more : rectMap.canvas);
      return {
        first() { return this; },
        async count() { return visible ? 1 : 0; },
        async isVisible() { return visible; },
        async hover() { cdpActions += 1; },
        async click() { cdpActions += 1; },
        async evaluate(fn) {
          return fn({
            getBoundingClientRect: () => rect,
            getAttribute: () => 'false',
            click: () => { cdpActions += 1; },
          });
        },
      };
    },
    keyboard: {
      async press() { cdpActions += 1; },
    },
  };

  const res = await reconcileGeminiToolState(page, inputLocator, 'canvas', selectors, {
    focusSettleMs: 0,
    menuOpenSettleMs: 0,
    osContext,
  });
  assert.deepEqual(res, { toolActivated: true, reused: false, cleared: 1 });
  assert.equal(cdpActions, 0, 'Must perform zero CDP clicks/hovers/keys when OS primitives succeed');
  assert.ok(osCalls.includes('click:1240,690'), 'Should focus composer via OS click');
  assert.ok(osCalls.includes('click:1160,624'), 'Should close stale chip via OS click');
  assert.ok(osCalls.includes('click:1122,758'), 'Should open Upload & tools via OS click');
  assert.ok(osCalls.some((c) => c.startsWith('move:')), 'Should hover More tools via OS move');
  assert.ok(osCalls.includes('click:1330,568'), 'Should activate Canvas via OS click');

  // Verify Escape dismissal routes via OS keyCode 53 when tool is unavailable
  menuOpen = false;
  submenuOpen = false;
  const pageMiss = {
    locator(sel) {
      const isTools = sel === "button[aria-label*='Upload & tools']";
      return {
        first() { return this; },
        async count() { return isTools ? 1 : 0; },
        async isVisible() { return isTools; },
        async click() { cdpActions += 1; },
        async evaluate(fn) { return fn({ getBoundingClientRect: () => rectMap.tools, getAttribute: () => 'false' }); },
      };
    },
    keyboard: { async press() { cdpActions += 1; } },
  };
  const missOk = await activateGeminiTool(pageMiss, 'canvas', selectors, { menuOpenSettleMs: 0, osContext });
  assert.equal(missOk, false);
  assert.equal(cdpActions, 0);
  assert.ok(osCalls.includes('key:53'), 'Should dismiss open menu via OS Escape (keyCode 53)');
});

test('P1-A: interruptActiveGenerationIfNeeded clicks Stop button via OS click when osContext allows', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  let stopping = true;
  let cdpClicks = 0;
  const osClicks = [];

  const page = {
    locator: (sel) => ({
      first() { return this; },
      async count() {
        if (sel.includes('Stop') || sel.includes('停止') || sel.includes('stop')) return stopping ? 1 : 0;
        if (sel.includes('contenteditable')) return 1;
        return 0;
      },
      async isVisible() {
        if (sel.includes('Stop') || sel.includes('停止') || sel.includes('stop')) return stopping;
        if (sel.includes('contenteditable')) return true;
        return false;
      },
      async click() { cdpClicks += 1; },
      async evaluate(fn) {
        return fn({ getBoundingClientRect: () => ({ left: 460, top: 620, right: 496, bottom: 656, width: 36, height: 36 }) });
      },
    }),
  };

  const res = await interruptActiveGenerationIfNeeded(page, selectors, {
    timeoutMs: 1000,
    settleBufferMs: 10,
    pollIntervalMs: 20,
    osContext: {
      osInteractionEnabled: true,
      platform: 'darwin',
      allowedApps: ['Antigravity'],
      viewportOrigin: { x: 800, y: 80 },
      triggerOsClickAtFn: async (opts) => {
        osClicks.push([opts.x, opts.y]);
        setTimeout(() => { stopping = false; }, 20);
        return { ok: true };
      },
    },
  });

  assert.deepEqual(res, { interrupted: true, alreadyIdle: false, settled: true, sawStopRpc: false, syncRpcFinished: false });
  assert.equal(cdpClicks, 0);
  assert.deepEqual(osClicks, [[1278, 718]]);
});

test('P1-B: navigateToNewGeminiChat matches capitalized New Chat selector, skips off-screen sidebar button, and falls back to goto', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  assert.ok(
    selectors.gemini.newChatButton.some((s) => /New chat'\s*i\]/i.test(s)),
    'selectors.json newChatButton must match "New Chat" case-insensitively'
  );

  // Case 1: 0th match is collapsed off-screen sidebar button; 1st match is visible top-right button
  let currentUrl = 'https://gemini.google.com/app/d4952d1f6bade4da';
  let gotoCount = 0;
  let cdpClicks = 0;
  const osClicks = [];
  const candidates = [
    { left: -280, top: 14, right: -244, bottom: 50, width: 36, height: 36 },
    { left: 503, top: 14, right: 539, bottom: 50, width: 36, height: 36 },
  ];

  const prevWindow = globalThis.window;
  globalThis.window = { innerWidth: 587, innerHeight: 782 };
  try {
    const page = {
      url: () => currentUrl,
      async goto(url) { gotoCount += 1; currentUrl = url; },
      locator(sel) {
        const isFirst = sel === "button[aria-label*='New chat' i]";
        return {
          async count() { return isFirst ? candidates.length : 0; },
          nth(i) {
            const r = candidates[i];
            return {
              async isVisible() { return true; },
              async click() { cdpClicks += 1; },
              async evaluate(fn) { return fn({ getBoundingClientRect: () => r }); },
            };
          },
          first() { return this.nth(0); },
        };
      },
    };

    const res = await navigateToNewGeminiChat(page, selectors, {
      appUrl: 'https://gemini.google.com/app',
      buttonTimeoutMs: 100,
      settleTimeoutMs: 300,
      postClickSettleMs: 0,
      pollIntervalMs: 20,
      osContext: {
        osInteractionEnabled: true,
        platform: 'darwin',
        allowedApps: ['Antigravity'],
        viewportOrigin: { x: 800, y: 80 },
        triggerOsClickAtFn: async (opts) => {
          osClicks.push([opts.x, opts.y]);
          setTimeout(() => { currentUrl = 'https://gemini.google.com/app'; }, 20);
          return { ok: true };
        },
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.method, 'os_cgevent_click');
    assert.deepEqual(osClicks, [[1321, 112]]); // 800 + 503 + 18, 80 + 14 + 18
    assert.equal(cdpClicks, 0);
    assert.equal(gotoCount, 0);

    // Case 2: URL does not clear chatId after click -> falls back to page.goto
    currentUrl = 'https://gemini.google.com/app/d4952d1f6bade4da';
    const resFallback = await navigateToNewGeminiChat(page, selectors, {
      appUrl: 'https://gemini.google.com/app',
      buttonTimeoutMs: 100,
      settleTimeoutMs: 60,
      postClickSettleMs: 0,
      pollIntervalMs: 20,
      osContext: {
        osInteractionEnabled: true,
        platform: 'darwin',
        allowedApps: ['Antigravity'],
        viewportOrigin: { x: 800, y: 80 },
        triggerOsClickAtFn: async () => ({ ok: true }),
      },
    });
    assert.equal(resFallback.method, 'page_goto');
    assert.equal(gotoCount, 1);
  } finally {
    globalThis.window = prevWindow;
  }
});

test('P2: extractCanvasFromDom and ensureDeepResearchPanelReady click tabs and Open button via OS click', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));

  // Subcase 1: Canvas Code/Preview tabs
  let modelsLoaded = false;
  let canvasCdpClicks = 0;
  const canvasOsClicks = [];
  const canvasPage = {
    async evaluate(_fn, arg) {
      if (arg?.mSels && modelsLoaded) {
        return {
          data: { title: 'Demo.html', language: 'html', rawText: '<h1>Hi</h1>', rawHtml: '', isCode: true },
          panelFound: true,
          panelSelector: 'inline-preview',
          panelInLastResponse: true,
          modelSelector: 'model-response',
        };
      }
      return {
        data: null,
        panelFound: true,
        panelSelector: 'inline-preview',
        panelInLastResponse: true,
        modelSelector: 'model-response',
      };
    },
    locator() {
      const makeNode = (subSel = '') => {
        const isCode = /Code|代码/.test(subSel);
        const isPreview = /Preview|预览/.test(subSel);
        const rect = isCode
          ? { left: 200, top: 120, right: 280, bottom: 152, width: 80, height: 32 }
          : { left: 290, top: 120, right: 370, bottom: 152, width: 80, height: 32 };
        return {
          last() { return this; },
          first() { return this; },
          locator(childSel) { return makeNode(childSel); },
          async count() { return (isCode || isPreview) ? 1 : 0; },
          async isVisible() { return isCode || isPreview; },
          async click() { canvasCdpClicks += 1; },
          async evaluate(fn) { return fn({ getBoundingClientRect: () => rect }); },
        };
      };
      return makeNode();
    },
  };

  const canvasRes = await extractCanvasFromDom(canvasPage, selectors, {
    osContext: {
      osInteractionEnabled: true,
      platform: 'darwin',
      allowedApps: ['Antigravity'],
      viewportOrigin: { x: 800, y: 80 },
      triggerOsClickAtFn: async (opts) => {
        canvasOsClicks.push([opts.x, opts.y]);
        if (opts.x === 1040) modelsLoaded = true;
        return { ok: true };
      },
    },
  });
  assert.ok(canvasRes && canvasRes.title === 'Demo.html');
  assert.equal(canvasCdpClicks, 0);
  assert.deepEqual(canvasOsClicks, [[1040, 216], [1130, 216]]);

  // Subcase 2: Deep Research Open button
  let panelOpen = false;
  let drCdpClicks = 0;
  const drOsClicks = [];
  const drPage = {
    async evaluate() {
      return panelOpen
        ? { state: 'panel_open', hasContent: true, modelSelector: 'model-response' }
        : { state: 'card_completed', hasContent: false, modelSelector: 'model-response' };
    },
    locator() {
      return {
        last() { return this; },
        locator() {
          return {
            first() { return this; },
            async count() { return 1; },
            async isVisible() { return true; },
            async click() { drCdpClicks += 1; },
            async evaluate(fn) {
              return fn({ getBoundingClientRect: () => ({ left: 160, top: 400, right: 260, bottom: 440, width: 100, height: 40 }) });
            },
          };
        },
      };
    },
  };

  const drRes = await ensureDeepResearchPanelReady(drPage, selectors, {
    timeoutMs: 300,
    pollMs: 10,
    osContext: {
      osInteractionEnabled: true,
      platform: 'darwin',
      allowedApps: ['Antigravity'],
      viewportOrigin: { x: 800, y: 80 },
      triggerOsClickAtFn: async (opts) => {
        drOsClicks.push([opts.x, opts.y]);
        panelOpen = true;
        return { ok: true };
      },
    },
  });
  assert.deepEqual(drRes, { status: 'opened' });
  assert.equal(drCdpClicks, 0);
  assert.deepEqual(drOsClicks, [[1010, 500]]);
});

test('sendToGemini focuses collapsed composer via OS click first so plain send clears sticky Deep Research chip and re-focuses before paste', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  const promptsConfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/prompts.json'), 'utf8'));
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-dr-clear-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-dr-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  const prevDoc = globalThis.document;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;

  try {
    let chips = [{ label: 'Deep research', ariaLabel: 'close Deep research' }];
    let focused = false;
    let previewCount = 0;
    let cdpClicks = 0;
    const callOrder = [];
    let clipboardText = '';
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/X1sAAAAASUVORK5CYII=';

    const fakeInputEl = {
      focus: () => { focused = true; },
      contains: () => false,
      getBoundingClientRect: () => ({ left: 84, top: 718, width: 426, height: 24 }),
    };
    const chipRect = { left: 120, top: 680, right: 200, bottom: 708, width: 80, height: 28 };
    globalThis.document = {
      get activeElement() {
        return focused ? fakeInputEl : null;
      },
    };

    const page = {
      url: () => 'https://gemini.google.com/app/abc123def456',
      isClosed: () => false,
      on() {},
      off() {},
      async goto() {},
      async evaluate() { return { previewCount, loadingCount: 0, errorCount: 0 }; },
      keyboard: {
        async press() { cdpClicks += 1; },
        async insertText() { cdpClicks += 1; },
      },
      locator(sel) {
        if (/toolbox-drawer/.test(sel)) {
          return {
            async count() { return focused ? chips.length : 0; },
            nth(i) {
              return {
                async isVisible() { return focused && Boolean(chips[i]); },
                async click() { cdpClicks += 1; },
                async evaluate(fn) {
                  const chip = chips[i];
                  if (!chip) return null;
                  return fn({
                    disabled: false,
                    getBoundingClientRect: () => chipRect,
                    getAttribute: (name) => (name === 'aria-label' ? chip.ariaLabel : 'false'),
                    closest: () => ({ textContent: chip.label }),
                    click: () => { cdpClicks += 1; },
                  });
                },
              };
            },
            first() { return this.nth(0); },
          };
        }
        const isInput = sel.includes('contenteditable') || sel.includes('textarea');
        const isPreview = sel.includes('uploader-file-preview');
        return {
          first() { return this; },
          nth() { return this; },
          async count() {
            if (isInput) return 1;
            if (isPreview) return previewCount;
            return 0;
          },
          async isVisible() { return isInput; },
          async click() { cdpClicks += 1; },
          async evaluate(fn) { return fn(fakeInputEl); },
        };
      },
    };

    const res = await sendToGemini(
      page,
      {
        intentModeId: 'none',
        geminiTool: '',
        userInput: '普通提问',
        viewportOrigin: { x: 820, y: 70 },
        attachments: [{ name: 'shot.png', mimeType: 'image/png', isImage: true, base64: pngBase64 }],
      },
      {
        workspaceRoot: tmpWs,
        config: {
          modeB: { appUrl: 'https://gemini.google.com/app' },
          sender: { osPaste: true, autoSubmit: false, osPasteFocusSettleMs: 10, osPasteFileDetectMs: 200, osPastePollMs: 20 },
          tiling: { antigravityProcessNames: ['Antigravity'] },
        },
        selectors,
        promptsConfig,
        skipSessionRouting: true,
        syncGlobal: true,
        platform: 'darwin',
        writeClipboardFilePaths: async () => true,
        writeClipboardImageFile: async () => true,
        writeClipboardText: async (text) => {
          clipboardText = text;
          return true;
        },
        triggerOsClickAt: async (opts) => {
          if (opts.x === 1053 && opts.y === 800) {
            callOrder.push('os_click:composer');
            focused = true;
            return { ok: true, reason: 'clicked', frontmostApp: 'Antigravity' };
          }
          if (opts.x === 980 && opts.y === 764) {
            callOrder.push('os_click:chip');
            chips = [];
            focused = false; // simulate tool chip close stealing focus from .ql-editor
            return { ok: true, reason: 'clicked', frontmostApp: 'Antigravity' };
          }
          return { ok: false, reason: 'unexpected_coords' };
        },
        triggerOsPasteShortcut: async () => {
          callOrder.push('os_paste');
          previewCount = 1;
          return { ok: true, reason: 'pasted', frontmostApp: 'Antigravity' };
        },
      }
    );

    assert.equal(res.ok, true);
    assert.equal(chips.length, 0, 'Sticky Deep Research chip must be cleared on plain fill-only send');
    assert.equal(cdpClicks, 0, 'Must perform zero CDP clicks/keys on .ql-editor or chip');
    assert.deepEqual(callOrder, [
      'os_click:composer',
      'os_click:chip',
      'os_click:composer',
      'os_paste',
    ]);
    assert.equal(clipboardText, '普通提问');
  } finally {
    globalThis.document = prevDoc;
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('sendToGemini autoSubmit skips redundant mouse move before OS text paste when composer is already focused', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  const promptsConfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/prompts.json'), 'utf8'));
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-no-refocus-'));
  const prevDoc = globalThis.document;

  try {
    let inputValue = '';
    const osClicks = [];
    const pasteClickPoints = [];
    const fakeInputEl = {
      innerText: '',
      textContent: '',
      value: '',
      contains: () => false,
      getBoundingClientRect: () => ({ left: 100, top: 600, right: 500, bottom: 680, width: 400, height: 80 }),
    };
    globalThis.document = { activeElement: fakeInputEl };

    const page = {
      url: () => 'https://gemini.google.com/app/abc123def456',
      isClosed: () => false,
      on() {},
      off() {},
      async goto() {},
      async evaluate() { return { supported: true, responseCount: 1, textLength: 0, snippet: '', stopBtnVisible: false }; },
      keyboard: {
        async press() { throw new Error('Unexpected CDP key press'); },
        async insertText() { throw new Error('Unexpected CDP insertText'); },
      },
      locator(sel) {
        const isInput = sel.includes('contenteditable') || sel.includes('textarea');
        const isSend = sel.includes('send-button') || sel.includes('Send') || sel.includes('发送');
        return {
          first() { return this; },
          nth() { return this; },
          async count() { return (isInput || isSend) ? 1 : 0; },
          async isVisible() { return isInput || isSend; },
          async click() { throw new Error('Unexpected CDP click'); },
          async evaluate(fn) {
            if (isInput) {
              fakeInputEl.innerText = inputValue;
              fakeInputEl.textContent = inputValue;
              fakeInputEl.value = inputValue;
              return fn(fakeInputEl);
            }
            return fn({
              disabled: false,
              getAttribute: () => 'false',
              getBoundingClientRect: () => ({ left: 460, top: 620, right: 496, bottom: 656, width: 36, height: 36 }),
            });
          },
        };
      },
    };

    const res = await sendToGemini(
      page,
      { images: [], userInput: 'Direct paste', viewportOrigin: { x: 800, y: 80 } },
      {
        workspaceRoot: tmpWs,
        config: {
          modeB: { appUrl: 'https://gemini.google.com/app' },
          sender: { osPaste: true, autoSubmit: true, preSendPauseMs: 0, preWarmDetectWindowMs: 0, osPasteFocusSettleMs: 0 },
          tiling: { antigravityProcessNames: ['Antigravity'] },
        },
        selectors,
        promptsConfig,
        skipSessionRouting: true,
        autoSubmit: true,
        platform: 'darwin',
        writeClipboardText: async () => true,
        triggerOsClickAt: async (opts) => {
          osClicks.push([opts.x, opts.y]);
          return { ok: true, frontmostApp: 'Antigravity' };
        },
        triggerOsPasteShortcut: async (opts) => {
          pasteClickPoints.push(opts.clickPoint);
          inputValue = 'Direct paste';
          return { ok: true, frontmostApp: 'Antigravity' };
        },
      }
    );

    assert.equal(res.textInsertMethod, 'os_clipboard_paste');
    assert.deepEqual(pasteClickPoints, [null], 'Must omit clickPoint before text paste when composer is already focused');
    assert.equal(osClicks.length, 2, 'Expected 1 OS click on composer + 1 OS click on send button');
    assert.deepEqual(osClicks[0], [1040, 720]); // composer anchor
    assert.deepEqual(osClicks[1], [1278, 718]); // send button center
  } finally {
    globalThis.document = prevDoc;
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('deliverHandoff pre-fills left-pane Antigravity input via pure CDP bringToFront, click, Input.insertText, and focus', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  const promptsConfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/prompts.json'), 'utf8'));
  const prevWindow = globalThis.window;
  const events = [];
  const inserted = [];

  globalThis.window = {
    focus() { events.push('window:focus'); },
  };

  try {
    const antigravityPage = {
      isClosed: () => false,
      async bringToFront() { events.push('bringToFront'); },
      context: () => ({
        newCDPSession: async () => ({
          async send(method, params) {
            events.push(`cdp:${method}`);
            if (method === 'Input.insertText') inserted.push(params.text);
          },
          async detach() {},
        }),
      }),
      locator(sel) {
        const isLexical = sel.includes('data-lexical-editor');
        return {
          first() { return this; },
          async count() { return isLexical ? 1 : 0; },
          async isVisible() { return isLexical; },
          async click() { events.push('cdp:click'); },
          async evaluate(fn) {
            const fakeEl = {
              dispatchEvent: (ev) => { events.push(`dom:${ev?.type || 'event'}`); },
              focus: () => { events.push('el:focus'); },
            };
            return fn(fakeEl);
          },
        };
      },
    };

    const res = await deliverHandoff(
      {
        specRelPath: '.antigravity/specs/spec-test.md',
        specFilename: 'spec-test.md',
        assetRelPaths: [],
        imageCount: 0,
      },
      { mode: 'A', antigravityPage },
      { sender: { osPaste: true } },
      selectors,
      promptsConfig
    );

    assert.equal(res.deliveredVia, 'mode_a_cdp');
    assert.deepEqual(events, [
      'bringToFront',
      'cdp:click',
      'cdp:Input.insertText',
      'dom:input',
      'window:focus',
      'el:focus',
    ]);
    assert.equal(inserted.length, 1);
    assert.ok(inserted[0].includes('spec-test.md'));
  } finally {
    globalThis.window = prevWindow;
  }
});

test('deliverHandoff recovers from stale/splash/null/closed antigravityPage via runtime.browser and routes by conversationId/title', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  const promptsConfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/prompts.json'), 'utf8'));
  const prevWindow = globalThis.window;
  globalThis.window = { focus() {} };

  const makeMockPage = (url, { closed = false, title = '', hasInput = false, onInsert = null } = {}) => ({
    url: () => url,
    isClosed: () => closed,
    title: async () => title,
    bringToFront: async () => {},
    context: () => ({
      newCDPSession: async () => ({
        async send(method, params) {
          if (method === 'Input.insertText' && onInsert) onInsert(params.text);
        },
        async detach() {},
      }),
    }),
    locator(sel) {
      const matched = hasInput && sel.includes('data-lexical-editor');
      return {
        first() { return this; },
        async count() { return matched ? 1 : 0; },
        async isVisible() { return matched; },
        async click() {},
        async evaluate(fn) {
          return fn({ dispatchEvent() {}, focus() {} });
        },
      };
    },
  });

  const harvest = {
    specRelPath: '.antigravity/specs/spec-recover.md',
    specFilename: 'spec-recover.md',
    assetRelPaths: [],
    imageCount: 0,
  };

  try {
    // 1. Stale splash page, null, and closed page all recover to the live workbench page
    for (const badInitial of ['splash', 'null', 'closed']) {
      const inserted = [];
      const splashPage = makeMockPage('data:text/html;charset=utf-8,%3Csvg%3E%3C/svg%3E');
      const blankPage = makeMockPage('about:blank');
      const colabPage = makeMockPage('https://colab.research.google.com/drive/abc', { hasInput: true });
      const closedPage = makeMockPage('http://127.0.0.1:52419/c/conv-old-9999', { closed: true, hasInput: true });
      const livePage = makeMockPage('http://127.0.0.1:52419/c/conv-live-1234?project=p1', {
        title: 'Task - HiGemini - Antigravity',
        hasInput: true,
        onInsert: (text) => inserted.push(text),
      });
      const runtime = {
        mode: 'A',
        antigravityPage: badInitial === 'splash' ? splashPage : (badInitial === 'closed' ? closedPage : null),
        browser: {
          isConnected: () => true,
          contexts: () => [{ pages: () => [splashPage, blankPage, colabPage, livePage] }],
        },
      };
      const res = await deliverHandoff(harvest, runtime, { sender: { osPaste: true } }, selectors, promptsConfig);
      assert.equal(res.deliveredVia, 'mode_a_cdp', `expected mode_a_cdp recovery for ${badInitial}`);
      assert.equal(runtime.antigravityPage, livePage, `expected runtime.antigravityPage updated for ${badInitial}`);
      assert.equal(inserted.length, 1);
      assert.ok(inserted[0].includes('spec-recover.md'));
    }

    // 2. Multi-window exact conversation routing
    const insertedOther = [];
    const insertedTarget = [];
    const otherWin = makeMockPage('http://127.0.0.1:52419/c/conv-other-1111?project=p1', {
      hasInput: true,
      onInsert: (text) => insertedOther.push(text),
    });
    const targetWin = makeMockPage('http://127.0.0.1:52419/c/conv-target-2222?project=p2', {
      hasInput: true,
      onInsert: (text) => insertedTarget.push(text),
    });
    const multiRuntime = {
      mode: 'A',
      antigravityPage: otherWin,
      browser: {
        isConnected: () => true,
        contexts: () => [{ pages: () => [otherWin, targetWin] }],
      },
    };
    const multiRes = await deliverHandoff(
      harvest,
      multiRuntime,
      { sender: { osPaste: true } },
      selectors,
      promptsConfig,
      { conversationId: 'conv-target-2222' }
    );
    assert.equal(multiRes.deliveredVia, 'mode_a_cdp');
    assert.equal(multiRuntime.antigravityPage, targetWin);
    assert.equal(insertedOther.length, 0);
    assert.equal(insertedTarget.length, 1);

    // 3. Localhost dev preview vs Antigravity home page
    const insertedDev = [];
    const insertedHome = [];
    const devPreview = makeMockPage('http://localhost:3000/', {
      title: 'My Vite App',
      hasInput: true,
      onInsert: (text) => insertedDev.push(text),
    });
    const agHome = makeMockPage('http://127.0.0.1:52419/', {
      title: 'Home - Antigravity',
      hasInput: true,
      onInsert: (text) => insertedHome.push(text),
    });
    const homeRuntime = {
      mode: 'A',
      antigravityPage: null,
      browser: {
        isConnected: () => true,
        contexts: () => [{ pages: () => [devPreview, agHome] }],
      },
    };
    const homeRes = await deliverHandoff(harvest, homeRuntime, { sender: { osPaste: true } }, selectors, promptsConfig);
    assert.equal(homeRes.deliveredVia, 'mode_a_cdp');
    assert.equal(homeRuntime.antigravityPage, agHome);
    assert.equal(insertedDev.length, 0);
    assert.equal(insertedHome.length, 1);
  } finally {
    globalThis.window = prevWindow;
  }
});

test('sendToGemini marks accessibilityTrusted=false and degradedReason=accessibility_untrusted when TCC is denied or untrusted', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  const promptsConfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/prompts.json'), 'utf8'));
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-a11y-degrade-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-a11y-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;

  try {
    const fakeInputEl = {
      getBoundingClientRect: () => ({ left: 84, top: 718, width: 426, height: 24 }),
    };
    const makePage = () => ({
      url: () => 'https://gemini.google.com/app/abc123def456',
      isClosed: () => false,
      on() {},
      off() {},
      async goto() {},
      async evaluate() { return { previewCount: 0, loadingCount: 0, errorCount: 0 }; },
      locator(sel) {
        const isInput = sel.includes('contenteditable') || sel.includes('textarea');
        return {
          first() { return this; },
          nth() { return this; },
          async count() { return isInput ? 1 : 0; },
          async isVisible() { return isInput; },
          async click() {},
          async evaluate(fn) { return fn(fakeInputEl); },
        };
      },
    });

    // Subcase 1: Initial OS click returns accessibility_denied
    const res1 = await sendToGemini(
      makePage(),
      { intentModeId: 'none', userInput: '测试降级', viewportOrigin: { x: 820, y: 70 } },
      {
        workspaceRoot: tmpWs,
        config: { modeB: { appUrl: 'https://gemini.google.com/app' }, sender: { osPaste: true, autoSubmit: false, osPasteFocusSettleMs: 0 } },
        selectors,
        promptsConfig,
        skipSessionRouting: true,
        syncGlobal: true,
        platform: 'darwin',
        writeClipboardText: async () => true,
        triggerOsClickAt: async () => ({ ok: false, reason: 'accessibility_denied', needsAccessibilityPermission: true }),
      }
    );
    assert.equal(res1.accessibilityTrusted, false);
    assert.equal(res1.degradedReason, 'accessibility_untrusted');

    const { lastSendDebugPath } = getGlobalBridgePaths();
    const debugSnap1 = JSON.parse(fs.readFileSync(lastSendDebugPath, 'utf8'));
    assert.equal(debugSnap1.accessibilityTrusted, false);
    assert.equal(debugSnap1.degradedReason, 'accessibility_untrusted');

    // Subcase 2: Daemon reports deps.accessibilityTrusted === false
    const res2 = await sendToGemini(
      makePage(),
      { intentModeId: 'none', userInput: '测试无权限状态' },
      {
        workspaceRoot: tmpWs,
        config: { modeB: { appUrl: 'https://gemini.google.com/app' }, sender: { osPaste: true, autoSubmit: false } },
        selectors,
        promptsConfig,
        skipSessionRouting: true,
        syncGlobal: true,
        platform: 'darwin',
        accessibilityTrusted: false,
        writeClipboardText: async () => true,
      }
    );
    assert.equal(res2.accessibilityTrusted, false);
    assert.equal(res2.degradedReason, 'accessibility_untrusted');
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('buildPrompt and sendToGemini support text-free free-chat log-only fills without filler text and reject truly empty sends', async () => {
  const selectors = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/selectors.json'), 'utf8'));
  const promptsConfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/prompts.json'), 'utf8'));

  // buildPrompt: free mode + empty userInput + attached context -> empty string (no unsolicited filler)
  assert.equal(
    buildPrompt(promptsConfig, {
      intentModeId: 'none',
      userInput: '',
      contextAttachedFilename: 'recent-dev-notes-999.md',
      turnCount: 2,
    }),
    ''
  );
  // buildPrompt: free mode + empty userInput + partnerSkill -> @skill only
  assert.equal(
    buildPrompt(promptsConfig, {
      intentModeId: 'none',
      userInput: '',
      contextAttachedFilename: 'recent-dev-notes-999.md',
      turnCount: 2,
      partnerSkill: 'hi-gemini-partner',
      usePartnerSkill: true,
    }),
    '@hi-gemini-partner'
  );
  // buildPrompt: free mode + non-empty userInput -> preserves reference sentence
  assert.equal(
    buildPrompt(promptsConfig, {
      intentModeId: 'none',
      userInput: '看下日志',
      contextAttachedFilename: 'recent-dev-notes-999.md',
      turnCount: 2,
    }),
    '看下日志\n\n（我把近期 2 条相关的开发背景记录整理在了附件 `recent-dev-notes-999.md` 里，供你参考。）'
  );

  // sendToGemini end-to-end with empty userInput + 2 transcript turns
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-empty-ctx-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'hg-empty-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;

  try {
    const transcriptPath = path.join(tmpWs, 'transcript.jsonl');
    fs.writeFileSync(
      transcriptPath,
      [
        JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\n排查登录接口 500 错误\n</USER_REQUEST>' }),
        JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '已定位到 token 校验逻辑缺失。' }),
        JSON.stringify({ step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\n补上单测并回归验证\n</USER_REQUEST>' }),
        JSON.stringify({ step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', content: '单测已全部通过。' }),
      ].join('\n') + '\n',
      'utf8'
    );
    const emptyTranscriptPath = path.join(tmpWs, 'empty.jsonl');
    fs.writeFileSync(emptyTranscriptPath, '', 'utf8');

    const fakeInputEl = {
      getBoundingClientRect: () => ({ left: 84, top: 718, width: 426, height: 24 }),
    };
    const makePage = () => ({
      url: () => 'https://gemini.google.com/app/abc123def456',
      isClosed: () => false,
      on() {},
      off() {},
      async goto() {},
      async evaluate() { return { previewCount: 0, loadingCount: 0, errorCount: 0 }; },
      locator(sel) {
        const isInput = sel.includes('contenteditable') || sel.includes('textarea');
        const isFileInput = sel.includes("input[type='file']");
        return {
          first() { return this; },
          nth() { return this; },
          async count() { return (isInput || isFileInput) ? 1 : 0; },
          async isVisible() { return isInput; },
          async click() {},
          async setInputFiles() {},
          async evaluate(fn) { return fn(fakeInputEl); },
        };
      },
    });

    const res = await sendToGemini(
      makePage(),
      { intentModeId: 'none', userInput: '', turns: 2 },
      {
        workspaceRoot: tmpWs,
        config: { modeB: { appUrl: 'https://gemini.google.com/app' }, sender: { osPaste: false, autoSubmit: false, contextAsFileThreshold: 0 } },
        selectors,
        promptsConfig,
        activeSession: { conversationId: 'conv-empty-ctx', transcriptPath },
        skipSessionRouting: true,
        syncGlobal: true,
        writeClipboardText: async () => true,
      }
    );
    assert.equal(res.ok, true);
    assert.equal(res.promptText, '');
    assert.equal(res.attachmentCount, 1);

    await assert.rejects(
      () => sendToGemini(
        makePage(),
        { intentModeId: 'none', userInput: '', turns: 2 },
        {
          workspaceRoot: tmpWs,
          config: { modeB: { appUrl: 'https://gemini.google.com/app' }, sender: { osPaste: false, autoSubmit: false } },
          selectors,
          promptsConfig,
          activeSession: { conversationId: 'conv-truly-empty', transcriptPath: emptyTranscriptPath },
          skipSessionRouting: true,
          syncGlobal: true,
        }
      ),
      /暂无可附带的近期日志/
    );
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});
