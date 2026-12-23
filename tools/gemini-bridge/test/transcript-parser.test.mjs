import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyTurnTag,
  computeRefPriorityTier,
  extractHandoffTopic,
  extractTurnFileReferences,
  formatTurnsForPrompt,
  listRecentTurnCandidates,
  parseTranscriptRecord,
  rankReferencedFilesAcrossTurns,
  readRecentTurns,
  resolveSessionBrainRoot,
  resolveTranscriptBudget,
  sanitizeMessageText,
  truncateHeadTail,
  truncateMarkdownAware,
  validateWorkspaceFileSandbox,
} from '../src/transcript-parser.mjs';

test('parseTranscriptRecord extracts USER_REQUEST and strips metadata', () => {
  const rec = {
    step_index: 0,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    content: '<USER_REQUEST>\n请帮我重构登录表单\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal time: 2026\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>model</USER_SETTINGS_CHANGE>',
  };
  const parsed = parseTranscriptRecord(rec);
  assert.deepEqual(parsed, {
    role: 'user',
    text: '请帮我重构登录表单',
    stepIndex: 0,
    createdAt: null,
  });
});

test('parseTranscriptRecord skips thinking, tool_calls, and GENERIC tool output', () => {
  assert.equal(
    parseTranscriptRecord({
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      thinking: 'secret internal reasoning',
      tool_calls: [{ name: 'run_command', args: { CommandLine: 'ls' } }],
    }),
    null
  );
  assert.equal(
    parseTranscriptRecord({
      source: 'MODEL',
      type: 'GENERIC',
      exit_code: 1,
      content: 'Error: command failed\n    at foo (a.js:10:2)',
    }),
    null
  );
  const reply = parseTranscriptRecord({
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    thinking: 'do not include me',
    content: '已完成登录表单重构并补充校验逻辑。',
  });
  assert.equal(reply.role, 'assistant');
  assert.equal(reply.text, '已完成登录表单重构并补充校验逻辑。');
  assert.ok(!reply.text.includes('do not include me'));
});

test('sanitizeMessageText removes stack traces, diff blocks, and long code blocks', () => {
  const input = [
    '遇到如下问题：',
    'TypeError: Cannot read properties of undefined',
    '    at handleSubmit (/app/login.js:42:13)',
    '    at HTMLFormElement.dispatch (/app/dom.js:18:5)',
    '```diff',
    '- const a = 1;',
    '+ const a = 2;',
    '```',
    '```js',
    ...Array.from({ length: 30 }, (_, i) => `const line${i} = ${i};`),
    '```',
    '最终决定使用受控组件。',
  ].join('\n');

  const out = sanitizeMessageText(input);
  assert.ok(out.includes('[报错堆栈已省略]'));
  assert.ok(out.includes('[Diff 已省略]'));
  assert.ok(out.includes('[代码片段已省略]'));
  assert.ok(!out.includes('const line10 = 10;'));
  assert.ok(out.includes('最终决定使用受控组件。'));
});

test('sanitizeMessageText preserves short CSS/DOM blocks up to 25 lines and 800 chars when keepCodeBlocks is false', () => {
  const shortCss = [
    '.ag-pill {',
    ...Array.from({ length: 23 }, (_, i) => `  --prop-${i}: ${i}px;`),
    '}',
  ].join('\n');
  const exact25Block = `样式调整如下：\n\`\`\`css\n${shortCss}\n\`\`\``;
  const kept = sanitizeMessageText(exact25Block, { keepCodeBlocks: false });
  assert.ok(kept.includes('--prop-22: 22px;'), '25-line CSS snippet under 800 chars must be preserved');
  assert.ok(!kept.includes('[代码片段已省略]'));

  const block26Lines = `\`\`\`css\n${Array.from({ length: 26 }, (_, i) => `.c${i} { gap: ${i}px; }`).join('\n')}\n\`\`\``;
  assert.equal(sanitizeMessageText(block26Lines, { keepCodeBlocks: false }), '[代码片段已省略]');

  const blockOver800Chars = `\`\`\`css\n${Array.from({ length: 10 }, (_, i) => `.very-long-selector-name-${i} { padding: 12px 16px; margin: 4px 8px; border-radius: 10px; background: rgba(255,255,255,0.8); }`).join('\n')}\n\`\`\``;
  assert.equal(sanitizeMessageText(blockOver800Chars, { keepCodeBlocks: false }), '[代码片段已省略]');
});

test('truncateHeadTail keeps head and tail within limit', () => {
  const longText = `HEAD_MARKER ${'中'.repeat(1200)} TAIL_MARKER`;
  const truncated = truncateHeadTail(longText, 800);
  assert.ok(truncated.includes('HEAD_MARKER'));
  assert.ok(truncated.includes('TAIL_MARKER'));
  assert.ok(truncated.includes('> *(…中间细节略…)*'));
  assert.equal(truncated.includes('中间省略'), false);
  assert.ok(truncated.length < longText.length);
});

test('readRecentTurns reads backward across multiple chunks and supports N=0 / N=3', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-transcript-'));
  const filePath = path.join(tmpDir, 'transcript.jsonl');
  try {
    const records = [];
    for (let i = 1; i <= 5; i += 1) {
      records.push({
        step_index: i * 3,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: `<USER_REQUEST>\n第 ${i} 轮用户需求 ${'x'.repeat(200)}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>`,
      });
      records.push({
        step_index: i * 3 + 1,
        source: 'MODEL',
        type: 'GENERIC',
        exit_code: 0,
        content: 'stdout noise from terminal command',
      });
      records.push({
        step_index: i * 3 + 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        thinking: 'hidden thinking',
        response: `第 ${i} 轮最终结论`,
      });
    }
    fs.writeFileSync(filePath, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

    assert.deepEqual(readRecentTurns(filePath, 0), []);
    const turns = readRecentTurns(filePath, 3, { chunkSize: 512 });
    assert.equal(turns.length, 3);
    assert.ok(turns[0].user.includes('第 3 轮用户需求'));
    assert.equal(turns[0].assistant, '第 3 轮最终结论');
    assert.ok(turns[2].user.includes('第 5 轮用户需求'));
    assert.equal(turns[2].assistant, '第 5 轮最终结论');

    const formatted = formatTurnsForPrompt(turns);
    assert.ok(formatted.includes('> **记录 1**'));
    assert.ok(formatted.includes('> - **背景诉求**：'));
    assert.ok(!formatted.includes('stdout noise'));
    assert.ok(!formatted.includes('hidden thinking'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolveTranscriptBudget selects standard / deep / full tiers dynamically', () => {
  const cfg = {
    deepIntentModes: ['architecture', 'debugging'],
    budgets: {
      standard: { latestTurnChars: 3500, olderTurnChars: 1500, totalMaxChars: 8000, keepCodeBlocks: false },
      deep: { latestTurnChars: 6000, olderTurnChars: 2500, totalMaxChars: 15000, keepCodeBlocks: true },
      full: { latestTurnChars: 25000, olderTurnChars: 25000, totalMaxChars: 25000, keepCodeBlocks: true },
    },
  };

  assert.equal(resolveTranscriptBudget(cfg, { intentModeId: 'planning', density: 'auto' }).tier, 'standard');
  assert.equal(resolveTranscriptBudget(cfg, { intentModeId: 'ui_review', density: 'auto' }).tier, 'standard');
  assert.equal(resolveTranscriptBudget(cfg, { intentModeId: 'architecture', density: 'auto' }).tier, 'deep');
  assert.equal(resolveTranscriptBudget(cfg, { intentModeId: 'debugging', density: 'auto' }).tier, 'deep');
  assert.equal(resolveTranscriptBudget(cfg, { intentModeId: 'planning', density: 'full' }).tier, 'full');
  assert.equal(resolveTranscriptBudget(cfg, { intentModeId: 'planning', density: 'full' }).totalMaxChars, 25000);
});

test('truncateMarkdownAware preserves headings, never cuts mid-filename, and closes code fences', () => {
  const doc = [
    '### 1. 概述',
    '开头说明文字。',
    '```js',
    'const first = "alpha";',
    '```',
    '### 2. 核心根因',
    '这里是中间的详细分析 ' + '说明'.repeat(120),
    '### 3. 修复建议',
    '```js',
    'const patched = "tools/gemini-bridge/src/gemini-sender.mjs";',
    '```',
    '修改 tools/gemini-bridge/src/gemini-sender.mjs 完成加固。',
    '结尾结论。',
  ].join('\n');

  const out = truncateMarkdownAware(doc, 240);
  assert.ok(out.includes('> *(…中间细节略，章节要点：'), `Expected natural outline marker in:\n${out}`);
  assert.ok(out.includes('2. 核心根因'), `Expected heading highlight in:\n${out}`);
  assert.equal(out.includes('中间省略'), false, `Unexpected mechanical marker in:\n${out}`);
  assert.equal(out.includes('字符'), false, `Unexpected char count in:\n${out}`);
  assert.ok(out.includes('tools/gemini-bridge/src/gemini-sender.mjs'));
  assert.ok(out.includes('结尾结论。'));
  const fenceCount = (out.match(/^```/gm) || []).length;
  assert.equal(fenceCount % 2, 0, 'Markdown code fences must remain balanced');
});

test('readRecentTurns folds bridge handoff imperative directives into neutral notes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-handoff-'));
  const filePath = path.join(tmpDir, 'transcript.jsonl');
  try {
    const records = [
      {
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>请结合最新定稿的设计规范 @.antigravity/specs/spec-20261219-171530.md 与配套设计图 @.antigravity/specs/assets/turn-1-1.png ，严格按照其中的【开发落地清单】直接定位代码文件并完成修改。</USER_REQUEST>',
      },
      {
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        response: '已完成修改并通过单测。',
      },
    ];
    fs.writeFileSync(filePath, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

    const turns = readRecentTurns(filePath, 2);
    assert.equal(turns.length, 1);
    assert.equal(turns[0].user, '应用设计规范 spec-20261219-171530.md（含 1 张配套设计图）并执行落地清单');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('readRecentTurns applies recency weighting and enforces totalMaxChars', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-tier-'));
  const filePath = path.join(tmpDir, 'transcript.jsonl');
  try {
    const records = [];
    for (let i = 1; i <= 3; i += 1) {
      records.push({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: `<USER_REQUEST>第${i}轮 ${'u'.repeat(120)}</USER_REQUEST>`,
      });
      records.push({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        response: Array.from({ length: 40 }, (_, k) => `第${i}轮行${k}：${'内容'.repeat(20)}`).join('\n'),
      });
    }
    fs.writeFileSync(filePath, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

    const turns = readRecentTurns(filePath, 3, {
      budget: { latestTurnChars: 1200, olderTurnChars: 350, totalMaxChars: 2400, keepCodeBlocks: false },
    });
    assert.ok(turns.length >= 2);
    const latest = turns[turns.length - 1];
    const older = turns[0];
    assert.ok(latest.assistant.length > older.assistant.length, 'Latest turn should get larger budget than older turns');
    const total = turns.reduce((s, t) => s + t.user.length + t.assistant.length, 0);
    assert.ok(total <= 2600, `Expected total length near cap, got ${total}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('listRecentTurnCandidates returns newest-first candidates and flags trivial commit turns', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-cand-'));
  const filePath = path.join(tmpDir, 'transcript.jsonl');
  try {
    const records = [];
    for (let i = 1; i <= 12; i += 1) {
      const userMsg = i === 11
        ? '提交代码'
        : i === 12
          ? '请结合最新定稿的设计规范 @.antigravity/specs/spec-20261219-181840.md 完成修改。'
          : `第 ${i} 轮设计讨论：优化状态流转逻辑`;
      records.push({
        step_index: i * 2,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: `<USER_REQUEST>${userMsg}</USER_REQUEST>`,
      });
      records.push({
        step_index: i * 2 + 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        response: `第 ${i} 轮结论说明。`,
      });
    }
    fs.writeFileSync(filePath, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

    const candidates = listRecentTurnCandidates(filePath, { maxCandidates: 10 });
    assert.equal(candidates.length, 10);
    assert.equal(candidates[0].isLatest, true);
    assert.equal(candidates[0].turnNumber, 10);
    assert.equal(candidates[0].id, 'step-24');
    assert.deepEqual(candidates[0].tag, { type: 'handoff', label: '回传' });
    assert.equal(candidates[0].isTrivial, false);
    assert.ok(candidates[0].userTitle.includes('spec-181840'));
    assert.equal(candidates[1].id, 'step-22');
    assert.deepEqual(candidates[1].tag, { type: 'commit', label: '提交' });
    assert.equal(candidates[1].isTrivial, true, 'Commit turn must be flagged as trivial');
    assert.equal(candidates[2].id, 'step-20');
    assert.equal(candidates[2].isTrivial, false);
    assert.ok(candidates[0].charCount > 0 && candidates[0].sanitizedFullText.includes('第 12 轮结论说明'));

    // Non-contiguous ID selection skips the middle commit turn and keeps chronological order
    const picked = readRecentTurns(filePath, 2, {
      selectedTurnIds: ['step-24', 'step-20'],
    });
    assert.equal(picked.length, 2);
    assert.equal(picked[0].id, 'step-20');
    assert.equal(picked[1].id, 'step-24');

    // Empty selectedTurnIds returns empty array
    assert.deepEqual(readRecentTurns(filePath, 3, { selectedTurnIds: [] }), []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('classifyTurnTag assigns priority semantic tags and extracts handoff topics & commit hashes', () => {
  assert.deepEqual(classifyTurnTag('应用设计规范 spec-20261219-184031.md 并执行落地清单'), {
    tag: { type: 'handoff', label: '回传' },
    isTrivial: false,
  });
  assert.deepEqual(classifyTurnTag('/apply-gemini'), {
    tag: { type: 'handoff', label: '回传' },
    isTrivial: false,
  });
  assert.deepEqual(classifyTurnTag('提交代码'), {
    tag: { type: 'commit', label: '提交' },
    isTrivial: true,
  });
  assert.deepEqual(classifyTurnTag('好的'), {
    tag: { type: 'confirm', label: '确认' },
    isTrivial: true,
  });
  assert.deepEqual(classifyTurnTag('为什么报错？'), {
    tag: { type: 'debug', label: '排错' },
    isTrivial: false,
  });
  assert.deepEqual(classifyTurnTag('当前程序的两个mode是怎样的，开发到什么程度了'), {
    tag: { type: 'discuss', label: '探讨' },
    isTrivial: false,
  });
  assert.deepEqual(classifyTurnTag('把列表背景改成白色圆角卡片'), {
    tag: null,
    isTrivial: false,
  });

  // extractHandoffTopic picks meaningful heading/bold item over boilerplate "先提交"
  const replyWithSections = [
    '已按规范完成全部 3 个模块：',
    '1. **模块 1：先提交「按轮勾选摘要」**',
    '2. **模块 2：关闭 Mode B 静默自动降级**',
    '- **验证与运行状态**：58/58 通过',
  ].join('\n');
  assert.equal(extractHandoffTopic(replyWithSections), '关闭 Mode B 静默自动降级');
  assert.equal(extractHandoffTopic(''), '');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-tags-'));
  const filePath = path.join(tmpDir, 'transcript.jsonl');
  try {
    const records = [
      {
        step_index: 1,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>请结合最新定稿的设计规范 @.antigravity/specs/spec-20261219-184031.md 完成修改。</USER_REQUEST>',
      },
      {
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        response: replyWithSections,
      },
      {
        step_index: 3,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>提交代码</USER_REQUEST>',
      },
      {
        step_index: 4,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        response: '已提交：\n- **Commit**: `9af48cc` — feat(mode)',
      },
      {
        step_index: 5,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>应用设计规范 spec-20261219-199999.md 并执行落地清单</USER_REQUEST>',
      },
      {
        step_index: 6,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        response: 'OK',
      },
    ];
    fs.writeFileSync(filePath, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

    const cands = listRecentTurnCandidates(filePath, { maxCandidates: 5 });
    // Newest first: step-5 (fallback handoff), step-3 (commit with hash), step-1 (handoff with topic)
    assert.deepEqual(cands[0].tag, { type: 'handoff', label: '回传' });
    assert.ok(cands[0].userTitle.includes('spec-20261219-199999.md'));
    assert.deepEqual(cands[1].tag, { type: 'commit', label: '提交' });
    assert.equal(cands[1].userTitle, '提交代码 (9af48cc)');
    assert.deepEqual(cands[2].tag, { type: 'handoff', label: '回传' });
    assert.equal(cands[2].userTitle, '关闭 Mode B 静默自动降级 · spec-184031');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('classifyTurnTag prioritizes debug over gate and protects red-line/escalation turns from trivial stripping', () => {
  const keywords = {
    domainRedLines: ['noDefaults', 'filing_date'],
    l3L4Escalation: ['breaking change', '修改契约'],
    gateCommands: ['npm test', 'pytest', 'make lint'],
  };

  // Passing gate run -> gate (non-trivial)
  const gatePass = classifyTurnTag('跑一下 npm test', {
    assistantText: '全部通过：72/72 pass, fail 0',
    monitoredKeywords: keywords,
  });
  assert.deepEqual(gatePass, { tag: { type: 'gate', label: '门禁' }, isTrivial: false });

  // Failing gate run -> debug takes priority over gate!
  const gateFail = classifyTurnTag('跑一下 npm test', {
    assistantText: 'AssertionError: expected true to equal false, fail 1',
    monitoredKeywords: keywords,
  });
  assert.deepEqual(gateFail, { tag: { type: 'debug', label: '排错' }, isTrivial: false });

  // Short commit/confirm mentioning domain red line -> keeps tag but forces isTrivial: false
  const redLineConfirm = classifyTurnTag('确认', {
    assistantText: '已保留 noDefaults: true 避免篡改主题',
    monitoredKeywords: keywords,
  });
  assert.deepEqual(redLineConfirm, { tag: { type: 'confirm', label: '确认' }, isTrivial: false });

  const escalationCommit = classifyTurnTag('提交代码', {
    assistantText: '本次涉及修改契约，请留意下游 SDK',
    monitoredKeywords: keywords,
  });
  assert.deepEqual(escalationCommit, { tag: { type: 'commit', label: '提交' }, isTrivial: false });

  // Ordinary commit without red lines stays trivial
  const normalCommit = classifyTurnTag('提交代码', {
    assistantText: '已提交 docs/README.md',
    monitoredKeywords: keywords,
  });
  assert.deepEqual(normalCommit, { tag: { type: 'commit', label: '提交' }, isTrivial: true });
});

test('extractTurnFileReferences parses raw links/backticks/@refs, enforces Fail-Closed sandbox, and prioritizes reports over code', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-refs-ws-'));
  const tmpOutside = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-refs-out-'));
  try {
    const reportsDir = path.join(tmpWs, 'reports');
    const docsDir = path.join(tmpWs, 'docs');
    const chartsDir = path.join(tmpWs, 'charts');
    const srcDir = path.join(tmpWs, 'src');
    const nodeModulesDir = path.join(tmpWs, 'node_modules', 'pkg');
    const specsDir = path.join(tmpWs, '.antigravity', 'specs');
    for (const d of [reportsDir, docsDir, chartsDir, srcDir, nodeModulesDir, specsDir]) {
      fs.mkdirSync(d, { recursive: true });
    }

    const csvPath = path.join(reportsDir, 'q4-stats.csv');
    const mdPath = path.join(docsDir, 'perf-report.md');
    const pngPath = path.join(chartsDir, 'plot.png');
    const txtPath = path.join(docsDir, 'notes.txt');
    const codePath = path.join(srcDir, 'worker.mjs');
    const envPath = path.join(tmpWs, '.env');
    const envLocalPath = path.join(tmpWs, '.env.local');
    const keyPath = path.join(tmpWs, 'id_rsa');
    const secretPath = path.join(tmpWs, 'secrets.json');
    const nmPath = path.join(nodeModulesDir, 'index.js');
    const latestSpecPath = path.join(specsDir, 'latest-spec.md');
    const bigPath = path.join(reportsDir, 'huge.csv');
    const outsidePath = path.join(tmpOutside, 'external.csv');
    const escapeLinkPath = path.join(reportsDir, 'escape-link.csv');

    fs.writeFileSync(csvPath, 'col,val\na,1\n', 'utf8');
    fs.writeFileSync(mdPath, '# Perf Report\n', 'utf8');
    fs.writeFileSync(pngPath, Buffer.from([137, 80, 78, 71]));
    fs.writeFileSync(txtPath, 'notes\n', 'utf8');
    fs.writeFileSync(codePath, 'export const x = 1;\n', 'utf8');
    fs.writeFileSync(envPath, 'SECRET=1\n', 'utf8');
    fs.writeFileSync(envLocalPath, 'SECRET=2\n', 'utf8');
    fs.writeFileSync(keyPath, 'PRIVATE KEY\n', 'utf8');
    fs.writeFileSync(secretPath, '{"token":"x"}\n', 'utf8');
    fs.writeFileSync(nmPath, 'module.exports = {};\n', 'utf8');
    fs.writeFileSync(latestSpecPath, '# latest\n', 'utf8');
    fs.writeFileSync(bigPath, '0123456789abcdef0123456789abcdef', 'utf8');
    fs.writeFileSync(outsidePath, 'secret,1\n', 'utf8');
    fs.symlinkSync(outsidePath, escapeLinkPath);

    const rawText = [
      '先看了代码 [worker.mjs](src/worker.mjs)，并顺手提到不可点击代码 `src/worker.mjs` 之外的 `src/unclickable.mjs`，随后导出报告：',
      `- [stats](file://${csvPath}#L10-L25)`,
      `- [summary](docs/perf-report.md#L1-L5)`,
      '- 图表：`charts/plot.png`，备注：@docs/notes.txt',
      `- 越界绝对路径：[ext](file://${outsidePath})`,
      '- 越界相对路径：`../' + path.basename(tmpOutside) + '/external.csv`',
      '- 符号链接逃逸：`reports/escape-link.csv`',
      '- 敏感文件：`.env` `.env.local` `id_rsa` `secrets.json`',
      '- 忽略与桥接产物：`node_modules/pkg/index.js` `.antigravity/specs/latest-spec.md`',
      '- 目录：`reports`',
      '- 不存在：`reports/missing.csv`',
    ].join('\n');

    fs.writeFileSync(path.join(srcDir, 'unclickable.mjs'), 'export const y = 2;\n', 'utf8');

    const refs = extractTurnFileReferences(rawText, { workspaceRoot: tmpWs });
    assert.deepEqual(
      refs.map((r) => ({ relPath: r.relPath, category: r.category, clickable: r.clickable, priorityTier: r.priorityTier })),
      [
        { relPath: 'reports/q4-stats.csv', category: 'report', clickable: true, priorityTier: 0 },
        { relPath: 'docs/notes.txt', category: 'doc', clickable: true, priorityTier: 1 },
        { relPath: 'docs/perf-report.md', category: 'doc', clickable: true, priorityTier: 1 },
        { relPath: 'charts/plot.png', category: 'media', clickable: false, priorityTier: 1 },
        { relPath: 'src/worker.mjs', category: 'code', clickable: true, priorityTier: 2 },
      ]
    );
    assert.ok(refs.every((r) => r.sizeBytes > 0 && r.ext.startsWith('.')));

    // Oversized rejection via maxBytes
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'reports/huge.csv', { maxBytes: 16 }).reason, 'too_large');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'reports/huge.csv', { maxBytes: 64 }).ok, true);
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'reports').reason, 'not_a_file');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'reports/escape-link.csv').reason, 'outside_workspace');

    // listRecentTurnCandidates extracts BEFORE context-sanitizer strips file:// URIs
    const transcriptPath = path.join(tmpWs, 'transcript.jsonl');
    const records = [
      {
        step_index: 1,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        content: '<USER_REQUEST>帮我统计一下数据并看看 @docs/notes.txt</USER_REQUEST>',
      },
      {
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        response: `已完成统计，详见 [stats.csv](file://${csvPath}#L1-L20)、[worker.mjs](src/worker.mjs) 与未链接 \`src/unclickable.mjs\`。`,
      },
    ];
    fs.writeFileSync(transcriptPath, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

    const candidates = listRecentTurnCandidates(transcriptPath, { workspaceRoot: tmpWs, maxCandidates: 5 });
    assert.equal(candidates.length, 1);
    assert.ok(!candidates[0].sanitizedFullText.includes('file://'), 'Sanitized preview must still strip file:// URIs');
    assert.equal(candidates[0].rawAssistant, undefined, 'rawAssistant must not leak into candidate payload');
    assert.deepEqual(
      candidates[0].referencedFiles.map((r) => r.relPath),
      ['reports/q4-stats.csv', 'docs/notes.txt', 'src/worker.mjs']
    );
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpOutside, { recursive: true, force: true });
  }
});

test('extractTurnFileReferences strips fenced code blocks, downgrades engineering JSON/test files, and respects excludedRelPaths', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-refs-noise-'));
  try {
    fs.mkdirSync(path.join(tmpWs, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, 'test'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, 'config'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, 'reports'), { recursive: true });

    fs.writeFileSync(path.join(tmpWs, 'src', 'index.mjs'), 'export {};\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'src', 'foo.mjs'), 'export {};\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'test', 'foo.test.mjs'), 'import test from "node:test";\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'package.json'), '{"name":"demo"}\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'config', 'prompts.json'), '{}\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'config', 'selectors.json'), '{}\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'reports', 'metrics.json'), '{"p99":12}\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'docs', 'constitution.md'), '# Constitution\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'README.md'), '# Readme\n', 'utf8');
    fs.mkdirSync(path.join(tmpWs, '.antigravity', 'specs', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(tmpWs, 'reports', 'in-fence.csv'), 'a,b\n1,2\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, '.antigravity', 'specs', 'spec-20261222-140052.md'), '# Spec\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, '.antigravity', 'specs', 'canvas-20261222-140052.html'), '<html></html>\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, '.antigravity', 'specs', 'assets', 'turn-1.png'), Buffer.from([137, 80, 78, 71]));

    const text = [
      '```bash',
      'node --check src/index.mjs',
      'cat `reports/in-fence.csv`',
      '[fenced](reports/in-fence.csv)',
      '```',
      '请结合 @.antigravity/specs/spec-20261222-140052.md 与 [canvas](.antigravity/specs/canvas-20261222-140052.html) 和 [img](.antigravity/specs/assets/turn-1.png)。',
      '修改了 `src/foo.mjs`、`test/foo.test.mjs`、`package.json`、`config/prompts.json`、`config/selectors.json`。',
      '也参考了 `docs/constitution.md` 和 `README.md`。',
      '点击查看 [package.json](package.json)、[foo.test.mjs](test/foo.test.mjs) 和 `reports/metrics.json`。',
    ].join('\n');

    const refs = extractTurnFileReferences(text, {
      workspaceRoot: tmpWs,
      excludedRelPaths: ['docs/constitution.md'],
    });
    assert.deepEqual(
      refs.map((r) => ({ relPath: r.relPath, category: r.category, priorityTier: r.priorityTier, isConfig: r.isConfig, isTest: r.isTest })),
      [
        { relPath: 'reports/metrics.json', category: 'report', priorityTier: 1, isConfig: false, isTest: false },
        { relPath: 'test/foo.test.mjs', category: 'code', priorityTier: 3, isConfig: false, isTest: true },
        { relPath: 'package.json', category: 'code', priorityTier: 3, isConfig: true, isTest: false },
      ]
    );
    assert.equal(computeRefPriorityTier({ clickable: false, category: 'code', isTest: false, isConfig: false }), 4);
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'package.json').category, 'code');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'reports/metrics.json').category, 'report');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, '.antigravity/specs/spec-20261222-140052.md').reason, 'ignored_path');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, '.antigravity/specs/canvas-20261222-140052.html').reason, 'ignored_path');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, '.antigravity/specs/assets/turn-1.png').reason, 'ignored_path');
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('rankReferencedFilesAcrossTurns applies strict 4-tuple lexicographical sorting and upgrades cross-turn clickability', () => {
  const turns = [
    {
      turnNumber: 8,
      referencedFiles: [
        { relPath: 'reports/old.csv', ext: '.csv', sizeBytes: 100, category: 'report', clickable: true, isTest: false, isConfig: false, isUserAt: false, mentionOrder: 10 },
        { relPath: 'reports/upgraded.csv', ext: '.csv', sizeBytes: 120, category: 'report', clickable: true, isTest: false, isConfig: false, isUserAt: false, mentionOrder: 20 },
      ],
    },
    {
      turnNumber: 10,
      referencedFiles: [
        { relPath: 'reports/new.csv', ext: '.csv', sizeBytes: 200, category: 'report', clickable: true, isTest: false, isConfig: false, isUserAt: false, mentionOrder: 10 },
        { relPath: 'reports/upgraded.csv', ext: '.csv', sizeBytes: 120, category: 'report', clickable: false, isTest: false, isConfig: false, isUserAt: false, mentionOrder: 50 },
        { relPath: 'reports/inline.csv', ext: '.csv', sizeBytes: 90, category: 'report', clickable: false, isTest: false, isConfig: false, isUserAt: false, mentionOrder: 30 },
        { relPath: 'docs/guide.md', ext: '.md', sizeBytes: 300, category: 'doc', clickable: true, isTest: false, isConfig: false, isUserAt: false, mentionOrder: 40 },
        { relPath: 'docs/user-at.md', ext: '.md', sizeBytes: 300, category: 'doc', clickable: true, isTest: false, isConfig: false, isUserAt: true, mentionOrder: 5 },
        { relPath: 'src/core.mjs', ext: '.mjs', sizeBytes: 500, category: 'code', clickable: true, isTest: false, isConfig: false, isUserAt: false, mentionOrder: 60 },
        { relPath: 'test/core.test.mjs', ext: '.mjs', sizeBytes: 400, category: 'code', clickable: true, isTest: true, isConfig: false, isUserAt: false, mentionOrder: 70 },
      ],
    },
  ];

  const ranked = rankReferencedFilesAcrossTurns(turns);
  assert.deepEqual(
    ranked.map((r) => ({ relPath: r.relPath, priorityTier: r.priorityTier, turnNumber: r.turnNumber, clickable: r.clickable })),
    [
      // P0: turn 10 clickable CSVs (upgraded.csv kept clickable from #8 and took turn 10 from #10)
      { relPath: 'reports/upgraded.csv', priorityTier: 0, turnNumber: 10, clickable: true },
      { relPath: 'reports/new.csv', priorityTier: 0, turnNumber: 10, clickable: true },
      // P0: turn 8 clickable CSV
      { relPath: 'reports/old.csv', priorityTier: 0, turnNumber: 8, clickable: true },
      // P1: same turn 10 -> clickable beats inline_code; within clickable, user @file beats assistant link
      { relPath: 'docs/user-at.md', priorityTier: 1, turnNumber: 10, clickable: true },
      { relPath: 'docs/guide.md', priorityTier: 1, turnNumber: 10, clickable: true },
      { relPath: 'reports/inline.csv', priorityTier: 1, turnNumber: 10, clickable: false },
      // P2: clickable non-test code
      { relPath: 'src/core.mjs', priorityTier: 2, turnNumber: 10, clickable: true },
      // P3: clickable test file
      { relPath: 'test/core.test.mjs', priorityTier: 3, turnNumber: 10, clickable: true },
    ]
  );
  assert.deepEqual(ranked[0].turnNumbers, [10, 8]);
});

test('extractTurnFileReferences skips .agents/.claude/.cursor and SDD spec archives without blocking sandbox validation', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-refs-agents-specs-'));
  try {
    fs.mkdirSync(path.join(tmpWs, '.agents', 'skills', 'sdd-feature'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, 'specs', '_templates'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, 'specs', '002-demo'), { recursive: true });

    fs.writeFileSync(path.join(tmpWs, '.agents', 'sdd-manifest.json'), '{}\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, '.agents', 'skills', 'sdd-feature', 'SKILL.md'), '# Skill\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, '.claude', 'notes.md'), '# Notes\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'specs', '_templates', 'spec.md'), '# Template\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'specs', '002-demo', 'spec.md'), '# Archived\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'specs', '002-demo', 'plan.md'), '# Plan\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'specs', 'latency-stats.csv'), 'p99,12\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, 'specs', 'api-v2.md'), '# API v2\n', 'utf8');

    const text = [
      '更新了 [manifest](.agents/sdd-manifest.json)、[skill](.agents/skills/sdd-feature/SKILL.md) 和 [claude](.claude/notes.md)。',
      '模板 [tpl](specs/_templates/spec.md)、归档 [arch](specs/002-demo/spec.md) 与 [plan](specs/002-demo/plan.md)。',
      '业务产物 [stats](specs/latency-stats.csv) 与 [api](specs/api-v2.md)。',
    ].join('\n');

    // SDD-initialized workspace skips .agents/.claude + specs/_templates + specs/NNN-*/{spec,plan,tasks}.md
    const sddRefs = extractTurnFileReferences(text, { workspaceRoot: tmpWs, sddInitialized: true });
    assert.deepEqual(
      sddRefs.map((r) => r.relPath),
      ['specs/latency-stats.csv', 'specs/api-v2.md']
    );

    // Non-SDD workspace still skips .agents/.claude, keeps all specs/ files
    const nonSddRefs = extractTurnFileReferences(text, { workspaceRoot: tmpWs, sddInitialized: false });
    assert.deepEqual(
      nonSddRefs.map((r) => r.relPath),
      [
        'specs/latency-stats.csv',
        'specs/api-v2.md',
        'specs/002-demo/plan.md',
        'specs/002-demo/spec.md',
        'specs/_templates/spec.md',
      ]
    );

    // Underlying sandbox MUST still allow .agents/* so handoff-indexer can index L4 edits
    assert.equal(validateWorkspaceFileSandbox(tmpWs, '.agents/sdd-manifest.json').ok, true);
    assert.equal(validateWorkspaceFileSandbox(tmpWs, '.agents/skills/sdd-feature/SKILL.md').ok, true);
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('single-session brain artifact whitelist enforces 3-layer filtering and blocks cross-session/traversal/symlink escapes', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-brain-sandbox-'));
  const tmpWs = path.join(tmpRoot, 'ws');
  const fakeHome = path.join(tmpRoot, 'home');
  const cid = 'conv-active-123';
  const otherCid = 'conv-other-999';
  const brainDir = path.join(fakeHome, '.gemini', 'antigravity', 'brain', cid);
  const otherBrainDir = path.join(fakeHome, '.gemini', 'antigravity', 'brain', otherCid);
  const logsDir = path.join(brainDir, '.system_generated', 'logs');
  const transcriptPath = path.join(logsDir, 'transcript.jsonl');

  try {
    fs.mkdirSync(tmpWs, { recursive: true });
    fs.mkdirSync(logsDir, { recursive: true });
    fs.mkdirSync(path.join(brainDir, 'browser_sandbox'), { recursive: true });
    fs.mkdirSync(path.join(brainDir, '.hidden_dir'), { recursive: true });
    fs.mkdirSync(path.join(brainDir, 'reports'), { recursive: true });
    fs.mkdirSync(otherBrainDir, { recursive: true });

    fs.writeFileSync(transcriptPath, `${JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>hi</USER_REQUEST>' })}\n`, 'utf8');
    fs.writeFileSync(path.join(otherBrainDir, 'walkthrough.md'), '# Other\n', 'utf8');

    // Allowed artifact types (all 10 extensions)
    const allowedFiles = [
      'walkthrough.md',
      'notes.txt',
      'reports/summary.json',
      'reports/metrics.csv',
      'shot.png',
      'photo.jpg',
      'alt.jpeg',
      'ui.webp',
      'diagram.svg',
      'audit.pdf',
    ];
    for (const rel of allowedFiles) {
      fs.writeFileSync(path.join(brainDir, rel), 'ok', 'utf8');
    }

    // Layer 1: denied subdirs / hidden / sensitive
    fs.writeFileSync(path.join(brainDir, 'browser_sandbox', 'shot.png'), 'nope', 'utf8');
    fs.writeFileSync(path.join(brainDir, '.hidden.md'), 'nope', 'utf8');
    fs.writeFileSync(path.join(brainDir, '.hidden_dir', 'a.md'), 'nope', 'utf8');
    fs.writeFileSync(path.join(brainDir, '.env'), 'SECRET=1', 'utf8');
    fs.writeFileSync(path.join(brainDir, 'credentials.json'), '{}', 'utf8');

    // Symlink escaping brainDir into otherBrainDir
    const escapeLink = path.join(brainDir, 'escape.md');
    fs.symlinkSync(path.join(otherBrainDir, 'walkthrough.md'), escapeLink);

    // Layer 2: excluded sidecar snapshots
    for (const badSidecar of [
      'walkthrough.md.metadata.json',
      'walkthrough.md.resolved',
      'walkthrough.md.resolved.0',
      'report.tmp',
      'state.lock',
    ]) {
      fs.writeFileSync(path.join(brainDir, badSidecar), 'sidecar', 'utf8');
    }

    // Layer 3: disallowed extensions
    for (const badExt of ['run.sh', 'script.js', 'trace.jsonl', 'archive.zip', 'page.html']) {
      fs.writeFileSync(path.join(brainDir, badExt), 'disallowed', 'utf8');
    }

    // 1. resolveSessionBrainRoot resolves strictly from transcriptPath or conversationId
    assert.equal(resolveSessionBrainRoot({ transcriptPath, homeDir: fakeHome }), brainDir);
    assert.equal(resolveSessionBrainRoot({ conversationId: cid, homeDir: fakeHome }), brainDir);
    assert.equal(resolveSessionBrainRoot({ conversationId: '../evil', homeDir: fakeHome }), '');
    assert.equal(resolveSessionBrainRoot({ transcriptPath: path.join(tmpWs, 't.jsonl'), homeDir: fakeHome }), '');

    // 2. All 10 allowed extensions pass via brain://, absolute, file://, and ~/
    const opts = { brainRoot: brainDir, homeDir: fakeHome };
    for (const rel of allowedFiles) {
      const viaBrain = validateWorkspaceFileSandbox(tmpWs, `brain://${rel}`, opts);
      assert.equal(viaBrain.ok, true, `Expected brain://${rel} allowed`);
      assert.equal(viaBrain.relPath, `brain://${rel}`);
      assert.equal(viaBrain.source, 'brain');
    }
    const viaAbs = validateWorkspaceFileSandbox(tmpWs, path.join(brainDir, 'walkthrough.md'), opts);
    assert.equal(viaAbs.ok, true);
    assert.equal(viaAbs.relPath, 'brain://walkthrough.md');

    const viaFileUri = validateWorkspaceFileSandbox(tmpWs, `file://${path.join(brainDir, 'walkthrough.md')}`, opts);
    assert.equal(viaFileUri.ok, true);
    assert.equal(viaFileUri.relPath, 'brain://walkthrough.md');

    const viaTilde = validateWorkspaceFileSandbox(tmpWs, `~/.gemini/antigravity/brain/${cid}/walkthrough.md`, opts);
    assert.equal(viaTilde.ok, true);
    assert.equal(viaTilde.relPath, 'brain://walkthrough.md');

    // 3. Bare relative path MUST NOT fall through to brainRoot
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'walkthrough.md', opts).ok, false);

    // 4. Cross-session path & no-brainRoot fail closed
    assert.equal(validateWorkspaceFileSandbox(tmpWs, path.join(otherBrainDir, 'walkthrough.md'), opts).reason, 'outside_workspace');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'brain://walkthrough.md').reason, 'outside_workspace');

    // 5. Layer 1 denials
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'brain://.system_generated/logs/transcript.jsonl', opts).reason, 'ignored_path');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, transcriptPath, opts).reason, 'ignored_path');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'brain://browser_sandbox/shot.png', opts).reason, 'ignored_path');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'brain://.hidden.md', opts).reason, 'ignored_path');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'brain://.hidden_dir/a.md', opts).reason, 'ignored_path');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'brain://.env', opts).reason, 'ignored_path');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'brain://../conv-other-999/walkthrough.md', opts).reason, 'outside_workspace');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'brain://credentials.json', opts).reason, 'sensitive_file');
    assert.equal(validateWorkspaceFileSandbox(tmpWs, 'brain://escape.md', opts).reason, 'outside_workspace');

    // 6. Layer 2 denials
    for (const sidecar of [
      'walkthrough.md.metadata.json',
      'walkthrough.md.resolved',
      'walkthrough.md.resolved.0',
      'report.tmp',
      'state.lock',
    ]) {
      assert.equal(validateWorkspaceFileSandbox(tmpWs, `brain://${sidecar}`, opts).reason, 'brain_sidecar', sidecar);
    }

    // 7. Layer 3 denials + maxBytes cap
    for (const badExt of ['run.sh', 'script.js', 'trace.jsonl', 'archive.zip', 'page.html']) {
      assert.equal(validateWorkspaceFileSandbox(tmpWs, `brain://${badExt}`, opts).reason, 'disallowed_brain_ext', badExt);
    }
    assert.equal(
      validateWorkspaceFileSandbox(tmpWs, 'brain://walkthrough.md', { ...opts, maxBytes: 1 }).reason,
      'too_large'
    );

    // 8. extractTurnFileReferences & listRecentTurnCandidates auto-derive brainRoot from transcriptPath
    const turnText = [
      `报告已生成：[walkthrough.md](file://${path.join(brainDir, 'walkthrough.md')})`,
      `附带快照 [snap](file://${path.join(brainDir, 'walkthrough.md.resolved.0')})`,
      `元数据 [meta](brain://walkthrough.md.metadata.json)`,
      `日志 [log](file://${transcriptPath})`,
      `跨会话 [other](file://${path.join(otherBrainDir, 'walkthrough.md')})`,
      `结构数据 \`brain://reports/summary.json\``,
    ].join('\n');
    const extracted = extractTurnFileReferences(turnText, {
      workspaceRoot: tmpWs,
      brainRoot: brainDir,
      homeDir: fakeHome,
    });
    assert.deepEqual(
      extracted.map((r) => r.relPath).sort(),
      ['brain://reports/summary.json', 'brain://walkthrough.md']
    );

    fs.writeFileSync(
      transcriptPath,
      [
        JSON.stringify({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>出个报告</USER_REQUEST>' }),
        JSON.stringify({ source: 'MODEL', type: 'PLANNER_RESPONSE', content: turnText }),
      ].join('\n') + '\n',
      'utf8'
    );
    const candidates = listRecentTurnCandidates(transcriptPath, { workspaceRoot: tmpWs, maxCandidates: 5 });
    assert.deepEqual(
      candidates[0].referencedFiles.map((r) => r.relPath).sort(),
      ['brain://reports/summary.json', 'brain://walkthrough.md']
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
