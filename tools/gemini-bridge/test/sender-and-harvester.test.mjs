import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifestGuidanceSuffix, buildPrompt, createContextNotesFile, extractGeminiChatId, resolveDirectiveMode, shouldOffloadContextAsFile } from '../src/gemini-sender.mjs';
import { htmlToGfmMarkdown, writeHarvestArtifacts } from '../src/gemini-harvester.mjs';
import { formatHandoffCommand } from '../src/antigravity-injector.mjs';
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
    assert.equal(fs.readFileSync(saved.specPath, 'utf8'), fs.readFileSync(saved.latestSpecPath, 'utf8'));
    assert.ok(fs.existsSync(path.join(tmpDir, 'assets', 'turn-100-1.png')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'assets', 'turn-100-2.svg')));
    assert.ok(fs.existsSync(path.join(tmpDir, 'assets', 'turn-100-2.png')));

    const cmd = formatHandoffCommand(PROMPTS, saved.specRelPath, saved.assetRelPaths);
    assert.ok(cmd.includes('@.antigravity/specs/spec-20261219-102030.md'));
    assert.ok(cmd.includes('@.antigravity/specs/assets/turn-100-1.png'));
    assert.ok(cmd.includes('@.antigravity/specs/assets/turn-100-2.png'));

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
    assert.ok(specWithCanvas.includes('关联 Canvas 原型产物'), 'Spec must note linked Canvas artifact in header');
    assert.ok(specWithCanvas.includes('.antigravity/specs/canvas-20261219-134000.html'));
    assert.equal(fs.readFileSync(withCanvas.latestSpecPath, 'utf8'), specWithCanvas);
    const cmdCanvas = formatHandoffCommand(PROMPTS, withCanvas.specRelPath, [], withCanvas.canvasRelPath);
    assert.ok(cmdCanvas.includes('@.antigravity/specs/canvas-20261219-134000.html'));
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
});
