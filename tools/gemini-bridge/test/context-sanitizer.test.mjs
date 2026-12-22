import test from 'node:test';
import assert from 'node:assert/strict';
import {
  neutralizeHandoffPrompt,
  normalizeLocalPath,
  sanitizeContextForWeb,
  stripZeroWidthChars,
} from '../src/context-sanitizer.mjs';
import { formatTurnsForPrompt } from '../src/transcript-parser.mjs';

test('stripZeroWidthChars removes invisible obfuscation chars while keeping newlines and indentation', () => {
  const dirty = '\u200B- **原因**：\u200C说明\n  \u200D- 缩进项\uFEFF\u202E!\n\tTab项';
  const clean = stripZeroWidthChars(dirty);
  assert.equal(clean, '- **原因**：说明\n  - 缩进项!\n\tTab项');
  assert.equal(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/.test(clean), false);
});

test('normalizeLocalPath relativizes workspace paths and masks OS usernames', () => {
  assert.equal(
    normalizeLocalPath('file:///Users/alice/Proj/tools/src/index.mjs#L12-L20', {
      workspaceRoot: '/Users/alice/Proj',
      homeDir: '/Users/alice',
    }),
    'tools/src/index.mjs#L12-L20'
  );
  assert.equal(
    normalizeLocalPath('/Users/alice/Desktop/notes.md', {
      workspaceRoot: '/Users/alice/Proj',
      homeDir: '/Users/alice',
    }),
    '~/Desktop/notes.md'
  );
  assert.equal(
    normalizeLocalPath('file:///C:/Users/bob/Desktop/app.ts#L5', {
      workspaceRoot: '',
      homeDir: '/Users/alice',
    }),
    '~/Desktop/app.ts#L5'
  );
});

test('sanitizeContextForWeb scrubs file://, customization://, vscode://, bare absolute paths, and preserves https://', () => {
  const raw = [
    '\u200B- 参考 [index.mjs](file:///Users/alice/Proj/tools/src/index.mjs#L12-L20)',
    '- 插件页 [Hi Gemini](customization://hi-gemini) 与 [打开](vscode://file/Users/alice/Proj/a.ts)',
    '- 官网 [Gemini](https://gemini.google.com/app) 保持不变',
    '- 裸路径 /Users/alice/Proj/README.md 与 /Users/alice/.gemini/hi-gemini/sessions.json',
    '- Windows 路径 C:\\Users\\bob\\Desktop\\demo.txt',
  ].join('\n');

  const out = sanitizeContextForWeb(raw, {
    workspaceRoot: '/Users/alice/Proj',
    homeDir: '/Users/alice',
  });

  assert.ok(out.includes('`tools/src/index.mjs#L12-L20`'));
  assert.ok(out.includes('`Hi Gemini`'));
  assert.ok(out.includes('`打开`'));
  assert.ok(out.includes('[Gemini](https://gemini.google.com/app)'));
  assert.ok(out.includes('README.md'));
  assert.ok(out.includes('~/.gemini/hi-gemini/sessions.json'));
  assert.ok(out.includes('~/Desktop/demo.txt'));
  assert.equal(out.includes('file://'), false);
  assert.equal(out.includes('customization://'), false);
  assert.equal(out.includes('vscode://'), false);
  assert.equal(out.includes('/Users/alice'), false);
  assert.equal(out.includes('C:\\Users\\bob'), false);
  assert.equal(out.includes('\u200B'), false);
});

test('formatTurnsForPrompt emits neutral blockquote dev notes without roleplay headers or XML', () => {
  const formatted = formatTurnsForPrompt(
    [
      {
        user: '\u200B检查 [index.mjs](file:///Users/alice/Proj/src/index.mjs)',
        assistant: '第一行\n\u200B- 结论 [Hi Gemini](customization://hi-gemini)',
      },
    ],
    { workspaceRoot: '/Users/alice/Proj' }
  );
  assert.ok(formatted.includes('> **记录 1**'));
  assert.ok(formatted.includes('> - **背景诉求**：'));
  assert.ok(formatted.includes('> - **阶段结论**：'));
  assert.ok(formatted.includes('`src/index.mjs`'));
  assert.ok(formatted.includes('`Hi Gemini`'));
  assert.equal(formatted.includes('**用户**：'), false);
  assert.equal(formatted.includes('**Antigravity**：'), false);
  assert.equal(formatted.includes('\u200B'), false);
});

test('sanitizeContextForWeb avoids nested double backticks and handles placeholder file:// paths', () => {
  const raw = [
    '- 已包裹 `[index.mjs](file:///Users/demo/proj/src/index.mjs#L12)` 与 `[Hi Gemini](customization://hi-gemini)`',
    '- 占位 `[label](file:///...path...#Lxx)` 与普通 [doc](file:///...path...#Lxx)',
    '```md',
    '示例代码 [index.mjs](file:///Users/demo/proj/src/index.mjs#L12)',
    '```',
    '- 业务路径保留 tools/gemini-bridge/src/gemini-sender.mjs',
  ].join('\n');

  const out = sanitizeContextForWeb(raw, {
    workspaceRoot: '/Users/demo/proj',
    homeDir: '/Users/demo',
  });

  assert.equal(/(?<!`)``(?!`)/.test(out), false, `Unexpected double backticks in:\n${out}`);
  assert.ok(out.includes('`src/index.mjs#L12`'));
  assert.ok(out.includes('`Hi Gemini`'));
  assert.ok(out.includes('`label`'));
  assert.ok(out.includes('`doc`'));
  assert.equal(out.includes('/...path...#Lxx'), false);
  assert.ok(out.includes('示例代码 src/index.mjs#L12'));
  assert.ok(out.includes('tools/gemini-bridge/src/gemini-sender.mjs'));
  assert.equal(
    normalizeLocalPath('file:///...path...#Lxx'),
    '...path...#Lxx'
  );
});

test('neutralizeHandoffPrompt folds imperative spec handoff directives and /apply-gemini', () => {
  const withTwoAssets = '请结合最新定稿的设计规范 @.antigravity/specs/spec-20261219-171530.md 与配套设计图 @.antigravity/specs/assets/turn-1-1.png @.antigravity/specs/assets/turn-1-2.svg ，严格按照其中的【开发落地清单】直接定位代码文件并完成修改。';
  assert.equal(
    neutralizeHandoffPrompt(withTwoAssets),
    '应用设计规范 spec-20261219-171530.md（含 2 张配套设计图）并执行落地清单'
  );

  const noAssets = '请结合设计规范 .antigravity/specs/spec-20261219-170334.md 修改代码。';
  assert.equal(
    neutralizeHandoffPrompt(noAssets),
    '应用设计规范 spec-20261219-170334.md 并执行落地清单'
  );

  assert.equal(
    neutralizeHandoffPrompt('/apply-gemini'),
    '应用最新定稿设计规范并执行落地清单'
  );

  assert.equal(
    neutralizeHandoffPrompt('/apply-gemini @.antigravity/specs/spec-20261222-160500.md'),
    '应用设计规范 spec-20261222-160500.md 并执行落地清单'
  );

  const longNote = '请额外确保兼容窄屏 45% 宽度与深浅色主题切换并补充边界单测覆盖所有异常场景以及回滚路径验证';
  assert.equal(
    neutralizeHandoffPrompt(`/apply-gemini @.antigravity/specs/spec-20261222-160500.md ${longNote}`),
    `应用设计规范 spec-20261222-160500.md 并执行落地清单（补充：${longNote}）`
  );

  const formatted = formatTurnsForPrompt([{ user: withTwoAssets, assistant: '已完成。' }]);
  assert.ok(formatted.includes('应用设计规范 spec-20261219-171530.md（含 2 张配套设计图）并执行落地清单'));
  assert.equal(formatted.includes('严格按照其中的'), false);
});

test('sanitizeContextForWeb neutralizes PIDs, loopback endpoints, and host DOM probing phrasing', () => {
  const raw = [
    '- 守护进程 PID 35803 已启动 (pid: 40109)，调试口 http://127.0.0.1:19222/json/version ，控制口 127.0.0.1:19224',
    '- 做了实时 Gemini DOM 检查与实时 Gemini 页面探查',
    '- 正常业务文件 tools/gemini-bridge/src/gemini-sender.mjs 与 https://gemini.google.com/app 不变',
  ].join('\n');

  const out = sanitizeContextForWeb(raw, {
    workspaceRoot: '/Users/demo/proj',
    homeDir: '/Users/demo',
  });

  assert.equal(/35803|40109/.test(out), false, `PID leaked in:\n${out}`);
  assert.equal(/127\.0\.0\.1:1922[24]/.test(out), false, `Loopback address leaked in:\n${out}`);
  assert.ok(out.includes('守护进程已就绪'));
  assert.ok(out.includes('本地调试端口'));
  assert.ok(out.includes('本地控制端点'));
  assert.ok(out.includes('目标页面视图结构'));
  assert.ok(out.includes('输入容器状态检查'));
  assert.equal(out.includes('实时 Gemini DOM'), false);
  assert.equal(out.includes('实时 Gemini 页面探查'), false);
  assert.ok(out.includes('tools/gemini-bridge/src/gemini-sender.mjs'));
  assert.ok(out.includes('https://gemini.google.com/app'));
});
