import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildHandoffIndexHeader,
  extractTargetPathsFromSpec,
  HANDOFF_INDEX_END,
  HANDOFF_INDEX_START,
  locateSymbolAnchors,
  prependOrReplaceHandoffIndex,
} from '../src/handoff-indexer.mjs';

test('locateSymbolAnchors prefers definition lines and caps results at 6', () => {
  const sample = [
    '// reference call: neutralizeHandoffPrompt()',
    'const first = 1;',
    'export function neutralizeHandoffPrompt(text) {',
    '  return text;',
    '}',
    'const a = 1;',
    'function symTwo() {}',
    'function symThree() {}',
    'function symFour() {}',
    'function symFive() {}',
    'function symSix() {}',
    'function symSeven() {}',
  ].join('\n');

  const anchors = locateSymbolAnchors(sample, [
    'neutralizeHandoffPrompt',
    'symTwo',
    'symThree',
    'symFour',
    'symFive',
    'symSix',
    'symSeven',
  ]);
  assert.equal(anchors.length, 6);
  assert.equal(anchors[0], 'neutralizeHandoffPrompt@L3');
  assert.equal(anchors[1], 'symTwo@L7');
});

test('extractTargetPathsFromSpec classifies [MODIFY]/[NEW], attaches SDD risk tags/anchors, and enforces Fail-Closed sandbox', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-indexer-'));
  try {
    fs.mkdirSync(path.join(tmpWs, 'tools', 'gemini-bridge', 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, 'plugin', 'hi-gemini', 'skills', 'apply-gemini'), { recursive: true });

    const existingSrc = path.join(tmpWs, 'tools', 'gemini-bridge', 'src', 'context-sanitizer.mjs');
    fs.writeFileSync(
      existingSrc,
      ['export function foo() {}', 'export function neutralizeHandoffPrompt(text) {', '  return text;', '}'].join('\n'),
      'utf8'
    );
    const existingSkill = path.join(tmpWs, 'plugin', 'hi-gemini', 'skills', 'apply-gemini', 'SKILL.md');
    fs.writeFileSync(existingSkill, '# Apply Gemini\nline2\n', 'utf8');
    fs.writeFileSync(path.join(tmpWs, '.env'), 'SECRET=1\n', 'utf8');

    const manifest = {
      archetype: 'plugin-or-cli',
      monitoredPaths: {
        pureCoreDomain: ['tools/gemini-bridge/src/context-sanitizer.mjs'],
        contracts: ['plugin/hi-gemini/**'],
      },
      executionWorkflow: {
        layerOrder: ['pure-core', 'state-and-daemon'],
        verifyCommands: ['npm test'],
      },
    };

    const specMd = [
      '# 规范标题',
      '正文里提到的忽略路径：`docs/ignored-in-intro.md`',
      '## 【开发落地清单】',
      '- 修改 `tools/gemini-bridge/src/context-sanitizer.mjs` 中的 `neutralizeHandoffPrompt` 函数。',
      '- 重写 `plugin/hi-gemini/skills/apply-gemini/SKILL.md`。',
      '- 新建 `tools/gemini-bridge/src/handoff-indexer.mjs`。',
      '- 越界与敏感反例：`../outside.mjs`、`.env`、`.env.local`、`id_rsa`、`.antigravity/specs/latest-spec.md`、`src/*.mjs`。',
    ].join('\n');

    const targets = extractTargetPathsFromSpec(specMd, { workspaceRoot: tmpWs, manifest });
    assert.deepEqual(
      targets.map((t) => ({ status: t.status, relPath: t.relPath, tags: t.tags })),
      [
        { status: 'MODIFY', relPath: 'tools/gemini-bridge/src/context-sanitizer.mjs', tags: ['核心域'] },
        { status: 'MODIFY', relPath: 'plugin/hi-gemini/skills/apply-gemini/SKILL.md', tags: ['契约'] },
        { status: 'NEW', relPath: 'tools/gemini-bridge/src/handoff-indexer.mjs', tags: [] },
      ]
    );
    assert.equal(targets[0].lineCount, 4);
    assert.deepEqual(targets[0].anchors, ['neutralizeHandoffPrompt@L2']);

    const header = buildHandoffIndexHeader({
      workspaceRoot: tmpWs,
      sourceSpecRelPath: '.antigravity/specs/spec-20261222-160500.md',
      canvasRelPath: '.antigravity/specs/canvas-20261222-160500.html',
      assetRelPaths: ['.antigravity/specs/assets/turn-1.png'],
      markdown: specMd,
      manifest,
    });
    assert.ok(header.startsWith(HANDOFF_INDEX_START));
    assert.ok(header.endsWith(HANDOFF_INDEX_END));
    assert.ok(header.includes('- **Source-Spec**: `.antigravity/specs/spec-20261222-160500.md`'));
    assert.ok(header.includes('Canvas: `.antigravity/specs/canvas-20261222-160500.html`'));
    assert.ok(header.includes('Images: `.antigravity/specs/assets/turn-1.png`'));
    assert.ok(header.includes('`initialized=true`'));
    assert.ok(header.includes('`layerOrder=pure-core -> state-and-daemon`'));
    assert.ok(header.includes('`[MODIFY]` `tools/gemini-bridge/src/context-sanitizer.mjs`'));
    assert.ok(header.includes('`neutralizeHandoffPrompt@L2`'));
    assert.ok(header.includes('`[NEW]` `tools/gemini-bridge/src/handoff-indexer.mjs` (do NOT search workspace)'));

    // Idempotent prepend/replace
    const once = prependOrReplaceHandoffIndex(specMd, header);
    const twice = prependOrReplaceHandoffIndex(once, header);
    assert.equal(once, twice);
    assert.equal(twice.split(HANDOFF_INDEX_START).length - 1, 1);

    // Non-SDD header omits Verify-Gates and emits initialized=false
    const nonSddHeader = buildHandoffIndexHeader({
      workspaceRoot: tmpWs,
      sourceSpecRelPath: '.antigravity/specs/spec-20261222-160500.md',
      markdown: specMd,
      manifest: null,
    });
    assert.ok(nonSddHeader.includes('`initialized=false`'));
    assert.equal(nonSddHeader.includes('Verify-Gates'), false);
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('strip/prepend preserves fenced index examples and slices strictly at markdown heading with clean symbol filtering', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-indexer-edge-'));
  try {
    fs.mkdirSync(path.join(tmpWs, 'tools', 'gemini-bridge', 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpWs, 'docs'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpWs, 'tools', 'gemini-bridge', 'src', 'real-target.mjs'),
      [
        'const el = { classList: {} };',
        'export function targetHelper() { return true; }',
        'const sel = "#ag-ref-bar";',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(path.join(tmpWs, 'docs', 'prose-only.md'), '# Intro\n', 'utf8');

    const bodyWithExample = [
      '# 说明',
      '规则：优先扫描 `【开发落地清单】` 标题之后的文本，跳过 `docs/prose-only.md`。',
      '```markdown',
      HANDOFF_INDEX_START,
      '## 🧭 HiGemini Handoff Index',
      '- **Source-Spec**: `.antigravity/specs/example.md`',
      HANDOFF_INDEX_END,
      '```',
      '## 二、 【开发落地清单】',
      '- 修改 `tools/gemini-bridge/src/real-target.mjs` 中的 `targetHelper`、`#ag-ref-bar`、`.class`、`.env`、`find`、`glob`、`grep`、`handoff`。',
    ].join('\n');

    const header = buildHandoffIndexHeader({
      workspaceRoot: tmpWs,
      sourceSpecRelPath: '.antigravity/specs/spec-20261222-143643.md',
      markdown: bodyWithExample,
      manifest: null,
    });
    const once = prependOrReplaceHandoffIndex(bodyWithExample, header);
    const twice = prependOrReplaceHandoffIndex(once, header);
    assert.equal(once, twice, 'Replacing leading header must stay idempotent');
    assert.equal(twice.split(HANDOFF_INDEX_START).length - 1, 2, 'Leading header + fenced example must both be preserved');
    assert.ok(twice.includes('.antigravity/specs/example.md'), 'Fenced code block example must remain intact');

    const targets = extractTargetPathsFromSpec(bodyWithExample, { workspaceRoot: tmpWs, manifest: null });
    assert.deepEqual(
      targets.map((t) => t.relPath),
      ['tools/gemini-bridge/src/real-target.mjs'],
      'Must slice at markdown heading rather than inline backtick mention'
    );
    assert.deepEqual(targets[0].anchors, ['targetHelper@L2', '#ag-ref-bar@L3']);
    assert.equal(
      locateSymbolAnchors('const x = el.classList;\n', ['.class']).length,
      0,
      'Selector boundary must reject .class matching .classList'
    );
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});
