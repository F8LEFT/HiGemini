import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  createRepoBootstrapFile,
  createWorkspaceBundleFile,
  getWorkspaceGitPulseSync,
  listRecentWorkspaceFiles,
  listSmartWorkspaceFiles,
  shouldSkipPresetAutoBundles,
} from '../src/workspace-bundler.mjs';

test('listRecentWorkspaceFiles ignores node_modules/.git/binaries, filters query, and sorts newest first', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ws-files-'));
  try {
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.git'), { recursive: true });

    const oldFile = path.join(ws, 'src', 'old.mjs');
    const newFile = path.join(ws, 'src', 'hud.js');
    fs.writeFileSync(oldFile, 'export const a = 1;\n', 'utf8');
    fs.writeFileSync(newFile, 'export const b = 2;\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'src', 'logo.png'), 'binary');
    fs.writeFileSync(path.join(ws, 'node_modules', 'pkg', 'index.js'), 'ignored');
    fs.writeFileSync(path.join(ws, '.git', 'HEAD'), 'ref: refs/heads/main');

    const nowSec = Date.now() / 1000;
    fs.utimesSync(oldFile, nowSec - 60, nowSec - 60);
    fs.utimesSync(newFile, nowSec, nowSec);

    const all = listRecentWorkspaceFiles(ws, { limit: 10 });
    assert.deepEqual(all.map((f) => f.relPath), ['src/hud.js', 'src/old.mjs']);

    const filtered = listRecentWorkspaceFiles(ws, { query: 'hud', limit: 10 });
    assert.deepEqual(filtered.map((f) => f.relPath), ['src/hud.js']);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('createWorkspaceBundleFile merges multiple files + git diff into one markdown file with safe fences', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ws-bundle-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ws-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;
  try {
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src', 'doc.md'), '# Title\n```js\nconsole.log(1);\n```\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'src', 'app.ts'), 'export const x: number = 42;\n', 'utf8');

    const bundle = await createWorkspaceBundleFile(ws, {
      filePaths: ['src/doc.md', 'src/app.ts'],
      includeGitDiff: true,
      now: 1700000000000,
      gitDiffFn: async () => ({
        ok: true,
        hasChanges: true,
        statusText: 'M src/app.ts',
        diff: '-export const x = 1;\n+export const x: number = 42;',
      }),
    });

    assert.ok(bundle);
    assert.equal(bundle.filename, 'workspace-context-1700000000000.md');
    assert.equal(bundle.fileCount, 2);
    assert.equal(bundle.includedDiff, true);
    assert.ok(bundle.filePath.startsWith(tmpGlobal), 'Bundle temp file must live in global tmp dir');
    assert.equal(fs.existsSync(path.join(ws, '.antigravity')), false, 'Bundler must NOT create workspace .antigravity/');

    const text = fs.readFileSync(bundle.filePath, 'utf8');
    assert.ok(text.includes('【静态参考归档声明】'), 'Bundle must include static archival disclaimer header');
    assert.ok(text.includes('## Uncommitted Git Diff'));
    assert.ok(text.includes('M src/app.ts'));
    assert.ok(text.includes('## === File: src/doc.md ==='));
    assert.ok(text.includes('````markdown'), 'Should widen fence to 4 backticks when file contains triple backticks');
    assert.ok(text.includes('## === File: src/app.ts ==='));

    await assert.rejects(
      () => createWorkspaceBundleFile(ws, { filePaths: ['../../etc/passwd'] }),
      /不允许访问工作区外路径/
    );
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('listSmartWorkspaceFiles returns uncommitted files when dirty, last commit when clean, search across repo, and recent outside git', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ws-smart-'));
  const nonGit = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ws-nogit-'));
  const git = (...args) => execFileSync('git', args, { cwd: ws, encoding: 'utf8' });
  try {
    // Outside git -> recent fallback
    fs.writeFileSync(path.join(nonGit, 'note.md'), '# hello\n', 'utf8');
    const nonGitRes = await listSmartWorkspaceFiles(nonGit, { limit: 10 });
    assert.equal(nonGitRes.source, 'recent');
    assert.deepEqual(nonGitRes.files.map((f) => f.relPath), ['note.md']);

    // Initialize temp git repo with initial commit
    git('init');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test User');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src', 'base.js'), 'export const base = 1;\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'README.md'), '# Demo\n', 'utf8');
    git('add', '-A');
    git('commit', '-m', 'chore: init');

    // Second commit with only src/committed.js
    fs.writeFileSync(path.join(ws, 'src', 'committed.js'), 'export const c = 2;\n', 'utf8');
    git('add', 'src/committed.js');
    git('commit', '-m', 'feat: add committed');

    // Clean repo -> must list ONLY last commit's files
    const cleanRes = await listSmartWorkspaceFiles(ws, { limit: 20 });
    assert.equal(cleanRes.source, 'last_commit');
    assert.ok(cleanRes.commitHash);
    assert.deepEqual(cleanRes.files.map((f) => f.relPath), ['src/committed.js']);
    assert.equal(cleanRes.files[0].gitStatus, 'A');

    // Dirty repo (modified + untracked) -> must list ONLY uncommitted files
    fs.writeFileSync(path.join(ws, 'src', 'base.js'), 'export const base = 99;\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'src', 'new-file.js'), 'export const n = 3;\n', 'utf8');
    const dirtyRes = await listSmartWorkspaceFiles(ws, { limit: 20 });
    assert.equal(dirtyRes.source, 'uncommitted');
    const dirtyMap = new Map(dirtyRes.files.map((f) => [f.relPath, f.gitStatus]));
    assert.equal(dirtyMap.size, 2);
    assert.equal(dirtyMap.get('src/base.js'), 'M');
    assert.equal(dirtyMap.get('src/new-file.js'), '?');

    // Search query -> searches across full workspace and keeps gitStatus
    const searchRes = await listSmartWorkspaceFiles(ws, { query: 'base', limit: 20 });
    assert.equal(searchRes.source, 'search');
    assert.equal(searchRes.files[0].relPath, 'src/base.js');
    assert.equal(searchRes.files[0].gitStatus, 'M');

    const readmeSearch = await listSmartWorkspaceFiles(ws, { query: 'readme', limit: 20 });
    assert.equal(readmeSearch.source, 'search');
    assert.deepEqual(readmeSearch.files.map((f) => f.relPath), ['README.md']);

    // Commit everything -> clean again -> switches back to latest commit's files
    git('add', '-A');
    git('commit', '-m', 'feat: commit changes');
    const afterCommit = await listSmartWorkspaceFiles(ws, { limit: 20 });
    assert.equal(afterCommit.source, 'last_commit');
    const afterSet = new Set(afterCommit.files.map((f) => f.relPath));
    assert.equal(afterSet.size, 2);
    assert.ok(afterSet.has('src/base.js'));
    assert.ok(afterSet.has('src/new-file.js'));
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(nonGit, { recursive: true, force: true });
  }
});

test('createWorkspaceBundleFile neutralizes governance docs while leaving regular source files untouched', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ws-gov-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ws-gov-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;
  try {
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, 'AGENTS.md'),
      [
        '# Engineering Rules',
        '## Non-Negotiable Rules',
        '- 严禁跳过门禁，最高工程约束是铁律，必须无条件遵守。',
        '- Never invoke `BrowserContext` hooks or `http://127.0.0.1:19222`.',
        '- Keep literal identifier `Non-Negotiable` inside backticks untouched.',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'src', 'app.js'),
      "export const FORBIDDEN_RULE = '严禁';\nexport const TAG = 'Non-Negotiable';\n",
      'utf8'
    );

    const bundle = await createWorkspaceBundleFile(ws, {
      filePaths: ['AGENTS.md', 'src/app.js'],
      now: 1700000000123,
    });
    assert.ok(bundle);
    const text = fs.readFileSync(bundle.filePath, 'utf8');
    assert.ok(text.includes('【静态参考归档声明】'));

    const agentsStart = text.indexOf('## === File: AGENTS.md ===');
    const appStart = text.indexOf('## === File: src/app.js ===');
    assert.ok(agentsStart > 0 && appStart > agentsStart);
    const agentsSection = text.slice(agentsStart, appStart);
    const appSection = text.slice(appStart);

    // Governance prose softened and runtime loopback endpoints neutralized
    assert.ok(agentsSection.includes('## Core Rules'));
    assert.ok(agentsSection.includes('不可跳过门禁'));
    assert.ok(agentsSection.includes('核心工程规范是核心约束'));
    assert.ok(agentsSection.includes('Avoid invoking'));
    assert.ok(agentsSection.includes('`Non-Negotiable`'), 'Inline backtick symbol must stay untouched');
    assert.equal(agentsSection.includes('127.0.0.1:19222'), false);
    assert.equal(agentsSection.includes('严禁'), false);
    assert.equal(agentsSection.includes('铁律'), false);

    // Regular source file stays 100% untouched
    assert.ok(appSection.includes("export const FORBIDDEN_RULE = '严禁';"));
    assert.ok(appSection.includes("export const TAG = 'Non-Negotiable';"));
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('createRepoBootstrapFile writes sanitized overview to global tmpDir without touching workspace and shouldSkipPresetAutoBundles works', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-bootstrap-ws-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-bootstrap-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;

  try {
    fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name: 'plain-app', scripts: { test: 'node --test' } }), 'utf8');
    fs.writeFileSync(
      path.join(ws, 'README.md'),
      '# Plain App\n\nLocal endpoint http://127.0.0.1:19222/json/version should be neutralized.\n',
      'utf8'
    );

    const boot = createRepoBootstrapFile(ws, { now: 1700000000999 });
    assert.equal(boot.filename, 'repo-bootstrap-1700000000999.md');
    assert.equal(boot.hasReadme, true);
    assert.ok(boot.filePath.startsWith(path.join(tmpGlobal, 'tmp')));
    assert.equal(fs.existsSync(path.join(ws, '.antigravity')), false, 'must NOT pollute workspace');

    const content = fs.readFileSync(boot.filePath, 'utf8');
    assert.ok(content.includes('【静态参考归档声明】'));
    assert.ok(content.includes('plain-app'));
    assert.ok(content.includes('# Plain App'));
    assert.equal(content.includes('127.0.0.1:19222'), false);

    assert.equal(shouldSkipPresetAutoBundles({ partnerSkill: null, usePartnerSkill: true, partnerSkillColdStarted: true }), false);
    assert.equal(shouldSkipPresetAutoBundles({ partnerSkill: 'my-partner', usePartnerSkill: false, partnerSkillColdStarted: false }), false);
    assert.equal(shouldSkipPresetAutoBundles({ partnerSkill: 'my-partner', usePartnerSkill: true, partnerSkillColdStarted: false }), true);
    assert.equal(shouldSkipPresetAutoBundles({ partnerSkill: 'my-partner', usePartnerSkill: false, partnerSkillColdStarted: true }), true);
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('getWorkspaceGitPulseSync, createWorkspaceBundleFile(includeGitPulse), and createRepoBootstrapFile embed baseline radar safely', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-git-pulse-ws-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-git-pulse-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;

  try {
    fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name: 'pulse-app', version: '2.3.0' }), 'utf8');
    fs.writeFileSync(path.join(ws, 'README.md'), '# Pulse App\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'AGENTS.md'), '# Agents\n', 'utf8');

    execFileSync('git', ['init'], { cwd: ws, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: ws, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: ws, stdio: 'ignore' });
    execFileSync('git', ['add', '.'], { cwd: ws, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: initial pulse commit'], { cwd: ws, stdio: 'ignore' });

    const pulse = getWorkspaceGitPulseSync(ws, { limit: 5 });
    assert.equal(pulse.ok, true);
    assert.equal(pulse.version, '2.3.0');
    assert.ok(pulse.baselineLine.startsWith('v2.3.0 / '));
    assert.ok(pulse.baselineLine.includes(pulse.headShort));
    assert.ok(pulse.recentCommits.some((line) => line.includes('feat: initial pulse commit')));

    const bundle = await createWorkspaceBundleFile(ws, {
      filePaths: ['AGENTS.md'],
      includeGitPulse: true,
      now: 1700000001111,
    });
    assert.ok(bundle);
    assert.equal(bundle.includedGitPulse, true);
    const bundleContent = fs.readFileSync(bundle.filePath, 'utf8');
    assert.ok(bundleContent.includes('勿将提交流水写入 Skill 正文'));
    assert.ok(bundleContent.includes(pulse.baselineLine));
    assert.ok(bundleContent.includes('feat: initial pulse commit'));

    const boot = createRepoBootstrapFile(ws, { now: 1700000001222 });
    assert.equal(boot.baselineLine, pulse.baselineLine);
    const bootContent = fs.readFileSync(boot.filePath, 'utf8');
    assert.ok(bootContent.includes('勿将提交流水写入 Skill 正文'));
    assert.ok(bootContent.includes(pulse.baselineLine));
    assert.equal(fs.existsSync(path.join(ws, '.antigravity')), false, 'must NOT pollute workspace');
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});
