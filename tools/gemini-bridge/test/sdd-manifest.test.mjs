import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SDD_MANIFEST_SCHEMA_VERSION,
  classifyChangedFilesByManifest,
  loadWorkspaceSddManifest,
  matchGlobPattern,
  normalizePartnerSkillName,
  sanitizeManifestRelPath,
  validateAndNormalizeSddManifest,
} from '../src/sdd-manifest-schema.mjs';
import {
  SDD_BLUEPRINT_PATH,
  SDD_INIT_RECOMMENDED_PROMPT,
  buildSddInitPayload,
  createSddInitAttachmentFile,
  inspectWorkspaceRepo,
} from '../src/repo-inspector.mjs';
import {
  getSessionBinding,
  incrementSessionSendCount,
  setSessionBinding,
} from '../src/session-store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('sdd-blueprint.md exists and includes all required sections and valid Schema v1.0 example', () => {
  assert.ok(fs.existsSync(SDD_BLUEPRINT_PATH), 'sdd-blueprint.md must exist in config/');
  const content = fs.readFileSync(SDD_BLUEPRINT_PATH, 'utf8');
  for (const heading of [
    '跨项目不变的五条元定律',
    '六大动态配置槽位',
    '项目形态裁剪矩阵',
    '两阶段交互编译协议',
    'Pass 1',
    'Pass 2',
    'sdd-manifest.json',
    '开发落地清单',
  ]) {
    assert.ok(content.includes(heading), `Blueprint missing section: ${heading}`);
  }

  const jsonMatch = content.match(/```json\n([\s\S]*?)\n```/);
  assert.ok(jsonMatch, 'Blueprint must embed a JSON Schema v1.0 example block');
  const parsed = JSON.parse(jsonMatch[1]);
  assert.equal(parsed.schemaVersion, SDD_MANIFEST_SCHEMA_VERSION);
  assert.ok(parsed.contextBundles?.constitution);
  assert.ok(parsed.monitoredPaths?.l4Constitution);
  assert.ok(parsed.uiPrototype);
  assert.ok(parsed.executionWorkflow);
});

test('sanitizeManifestRelPath blocks traversal, absolute paths, protocols, globs, and secrets', () => {
  assert.deepEqual(sanitizeManifestRelPath('./docs\\constitution.md'), { ok: true, path: 'docs/constitution.md', reason: '' });
  assert.equal(sanitizeManifestRelPath('core/src/**', { allowGlob: true }).ok, true);
  assert.equal(sanitizeManifestRelPath('core/src/**', { allowGlob: false }).ok, false);

  for (const bad of [
    '../secret.md',
    'docs/../../etc/passwd',
    '/etc/passwd',
    'C:\\Users\\alice\\notes.md',
    'file:///tmp/a.md',
    '.env',
    '.env.local',
    'config/server.pem',
    'config/my-secret.json',
    'auth/credentials.json',
    'keys/id_rsa',
    'a\u0000b.md',
  ]) {
    assert.equal(sanitizeManifestRelPath(bad, { allowGlob: true }).ok, false, `Expected rejection for: ${bad}`);
  }
});

test('validateAndNormalizeSddManifest validates required fields, strips unsafe paths, and prunes disabled UI', () => {
  const invalid = validateAndNormalizeSddManifest({
    schemaVersion: '2.0',
    projectName: '',
    archetype: 'unknown-type',
  });
  assert.equal(invalid.valid, false);
  assert.equal(invalid.manifest, null);
  assert.ok(invalid.errors.length >= 3);

  const res = validateAndNormalizeSddManifest(
    {
      schemaVersion: '1.0',
      projectName: 'DemoBackend',
      archetype: 'backend-or-data',
      stackSummary: 'Python FastAPI + DuckDB',
      contextBundles: {
        constitution: {
          label: '核心宪章',
          files: ['AGENTS.md', '../escape.md', '.env.local', 'docs/constitution.md', 'AGENTS.md'],
          defaultForPresets: ['architecture'],
        },
        design: {
          label: '设计系统',
          files: ['docs/design-system.md'],
          defaultForPresets: ['ui_review'],
        },
        emptyCapsule: {
          label: '空胶囊',
          files: ['../nope.md', '/abs/path.md'],
        },
      },
      monitoredPaths: {
        l4Constitution: ['AGENTS.md', 'docs/**', '.env*'],
        pureCoreDomain: ['core/src/**'],
        contracts: ['contracts/openapi.json'],
        migrations: ['migrations/*.sql'],
      },
      uiPrototype: {
        enabled: false,
        carrier: 'app-route',
        routePattern: 'apps/web/src/app/prototype/*/page.tsx',
      },
      executionWorkflow: {
        layerOrder: ['core', 'backend'],
        contractSyncCmd: 'make openapi',
        verifyCommands: ['pytest'],
      },
    },
    {
      workspaceRoot: '/tmp/fake-ws',
      checkExistence: true,
      fileExists: (_, rel) => rel === 'AGENTS.md' || rel === 'docs/constitution.md',
    }
  );

  assert.equal(res.valid, true);
  assert.equal(res.manifest.uiPrototype.enabled, false);
  assert.equal(res.manifest.uiPrototype.carrier, 'none');
  assert.equal(res.manifest.uiPrototype.routePattern, null);
  assert.deepEqual(res.manifest.contextBundles.constitution.files, ['AGENTS.md', 'docs/constitution.md']);
  assert.equal(res.manifest.contextBundles.design, undefined, 'Missing design bundle must be pruned when UI is disabled');
  assert.equal(res.manifest.contextBundles.emptyCapsule, undefined, 'Empty bundle must be dropped');
  assert.deepEqual(res.manifest.monitoredPaths.l4Constitution, ['AGENTS.md', 'docs/**']);
  assert.ok(res.warnings.length >= 4);
});

test('loadWorkspaceSddManifest handles missing, corrupted, and valid manifests gracefully', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sdd-manifest-'));
  try {
    // Missing manifest -> initialized: false without throwing
    const missing = loadWorkspaceSddManifest(tmpDir);
    assert.equal(missing.initialized, false);
    assert.equal(missing.manifest, null);
    assert.equal(missing.errors.length, 0);

    // Corrupted JSON -> initialized: false with error message
    fs.mkdirSync(path.join(tmpDir, '.agents'), { recursive: true });
    const manifestPath = path.join(tmpDir, '.agents', 'sdd-manifest.json');
    fs.writeFileSync(manifestPath, '{broken json', 'utf8');
    const broken = loadWorkspaceSddManifest(tmpDir);
    assert.equal(broken.initialized, false);
    assert.equal(broken.manifest, null);
    assert.ok(broken.errors.length > 0);

    // Valid manifest with real disk existence check
    fs.writeFileSync(path.join(tmpDir, 'AGENTS.md'), '# Rules\n', 'utf8');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: '1.0',
        projectName: 'SampleRepo',
        archetype: 'plugin-or-cli',
        contextBundles: {
          constitution: {
            label: '核心宪章',
            files: ['AGENTS.md', 'docs/missing.md'],
            defaultForPresets: ['architecture'],
          },
        },
        monitoredPaths: {
          l4Constitution: ['AGENTS.md'],
          pureCoreDomain: ['src/core/**'],
        },
        uiPrototype: { enabled: false, carrier: 'none' },
      }),
      'utf8'
    );
    const loaded = loadWorkspaceSddManifest(tmpDir);
    assert.equal(loaded.initialized, true);
    assert.equal(loaded.manifest.projectName, 'SampleRepo');
    assert.deepEqual(loaded.manifest.contextBundles.constitution.files, ['AGENTS.md']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('matchGlobPattern and classifyChangedFilesByManifest accurately flag risk categories', () => {
  assert.equal(matchGlobPattern('core/src/math/ev.py', 'core/src/**'), true);
  assert.equal(matchGlobPattern('core/other/ev.py', 'core/src/**'), false);
  assert.equal(matchGlobPattern('AGENTS.md', '**/AGENTS.md'), true);
  assert.equal(matchGlobPattern('packages/a/AGENTS.md', '**/AGENTS.md'), true);
  assert.equal(matchGlobPattern('migrations/001.sql', 'migrations/*.sql'), true);
  assert.equal(matchGlobPattern('migrations/sub/001.sql', 'migrations/*.sql'), false);

  const manifest = {
    monitoredPaths: {
      l4Constitution: ['AGENTS.md', 'docs/constitution.md'],
      pureCoreDomain: ['tools/gemini-bridge/src/sdd-manifest-schema.mjs', 'core/src/**'],
      contracts: ['contracts/openapi.json'],
      migrations: ['migrations/*.sql'],
    },
  };

  const lowRisk = classifyChangedFilesByManifest(['README.md', 'hud/hud.css'], manifest);
  assert.equal(lowRisk.touchesL4Constitution, false);
  assert.equal(lowRisk.touchesPureCore, false);
  assert.equal(lowRisk.touchesContracts, false);
  assert.equal(lowRisk.touchesMigrations, false);
  assert.equal(lowRisk.matchedRules.length, 0);

  const highRisk = classifyChangedFilesByManifest(
    [
      { relPath: 'docs/constitution.md' },
      'core/src/engine/pricing.py',
      'contracts/openapi.json',
      'migrations/002_init.sql',
    ],
    manifest
  );
  assert.equal(highRisk.touchesL4Constitution, true);
  assert.equal(highRisk.touchesPureCore, true);
  assert.equal(highRisk.touchesContracts, true);
  assert.equal(highRisk.touchesMigrations, true);
  assert.equal(highRisk.matchedRules.length, 4);
});

test('inspectWorkspaceRepo detects greenfield workspaces, typical Node/Python repos, and HiGemini under 3000 chars', () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sdd-empty-'));
  const mixedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sdd-mixed-'));
  try {
    // 1. Greenfield workspace
    const green = inspectWorkspaceRepo(emptyDir);
    assert.equal(green.isGreenfield, true);
    assert.ok(green.fingerprintMarkdown.includes('Greenfield Workspace'));

    // 2. Typical Node + Python workspace (with ignored node_modules / .git)
    fs.mkdirSync(path.join(mixedDir, 'node_modules', 'ignored-pkg'), { recursive: true });
    fs.mkdirSync(path.join(mixedDir, '.git'), { recursive: true });
    fs.mkdirSync(path.join(mixedDir, '.github', 'workflows'), { recursive: true });
    fs.mkdirSync(path.join(mixedDir, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(mixedDir, 'backend'), { recursive: true });
    fs.writeFileSync(
      path.join(mixedDir, 'package.json'),
      JSON.stringify({ name: 'demo-app', scripts: { test: 'node --test' }, dependencies: { zod: '^3.0.0' } }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(mixedDir, 'backend', 'pyproject.toml'),
      '[project]\nname = "demo-api"\ndependencies = ["fastapi>=0.110"]\n[tool.ruff]\nline-length = 100\n[tool.pytest.ini_options]\n',
      'utf8'
    );
    fs.writeFileSync(path.join(mixedDir, 'Makefile'), '.PHONY: test\ntest:\n\tpytest\nlint:\n\truff check\n', 'utf8');
    fs.writeFileSync(path.join(mixedDir, '.github', 'workflows', 'ci.yml'), 'name: CI\njobs:\n  unit:\n    runs-on: ubuntu-latest\n', 'utf8');
    fs.writeFileSync(path.join(mixedDir, 'AGENTS.md'), '# Rules\n', 'utf8');
    fs.writeFileSync(path.join(mixedDir, 'docs', 'constitution.md'), '# Constitution\n', 'utf8');

    const mixed = inspectWorkspaceRepo(mixedDir);
    assert.equal(mixed.isGreenfield, false);
    assert.equal(mixed.fingerprintMarkdown.includes('node_modules'), false);
    assert.ok(mixed.fingerprintMarkdown.includes('demo-app'));
    assert.ok(mixed.fingerprintMarkdown.includes('demo-api'));
    assert.ok(mixed.fingerprintMarkdown.includes('ruff'));
    assert.ok(mixed.fingerprintMarkdown.includes('`test`'));
    assert.ok(mixed.fingerprintMarkdown.includes('unit'));
    assert.ok(mixed.fingerprintMarkdown.includes('AGENTS.md: yes'));
    assert.ok(mixed.fingerprintMarkdown.length < 3000);

    // 3. Current HiGemini workspace via buildSddInitPayload
    const hiGeminiRoot = path.resolve(__dirname, '../../..');
    const payload = buildSddInitPayload(hiGeminiRoot);
    assert.equal(payload.blueprintAvailable, true);
    assert.equal(payload.blueprintFilename, 'sdd-blueprint.md');
    assert.equal(payload.fingerprintFilename, 'repo-fingerprint.md');
    assert.ok(payload.fingerprintMarkdown.length > 0 && payload.fingerprintMarkdown.length < 3000);
    assert.ok(payload.fingerprintMarkdown.includes('tools/gemini-bridge/package.json'));
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
    fs.rmSync(mixedDir, { recursive: true, force: true });
  }
});

test('sdd-manifest-schema.mjs and repo-inspector.mjs remain pure (no Playwright/HUD/tiler imports)', () => {
  for (const rel of ['../src/sdd-manifest-schema.mjs', '../src/repo-inspector.mjs']) {
    const src = fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
    assert.equal(src.includes('playwright-core'), false, `${rel} must not import playwright-core`);
    assert.equal(src.includes('hud-injector'), false, `${rel} must not import hud-injector`);
    assert.equal(src.includes('window-tiler'), false, `${rel} must not import window-tiler`);
  }
});

test('createSddInitAttachmentFile writes merged blueprint + fingerprint to global tmpDir without touching workspace', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sdd-init-ws-'));
  const tmpGlobal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sdd-init-global-'));
  const prevGlobal = process.env.HI_GEMINI_GLOBAL_DIR;
  process.env.HI_GEMINI_GLOBAL_DIR = tmpGlobal;
  try {
    fs.writeFileSync(path.join(tmpWs, 'package.json'), JSON.stringify({ name: 'init-demo', scripts: { test: 'node --test' } }), 'utf8');
    const att = createSddInitAttachmentFile(tmpWs, { now: 1700000001234 });
    assert.equal(att.filename, 'sdd-init-context-1700000001234.md');
    assert.equal(att.mimeType, 'text/markdown');
    assert.equal(att.isImage, false);
    assert.ok(att.filePath.startsWith(tmpGlobal), 'Must store init attachment inside global tmpDir');
    assert.equal(fs.existsSync(path.join(tmpWs, '.antigravity')), false, 'Must NOT pollute workspace');
    assert.equal(att.recommendedPrompt, SDD_INIT_RECOMMENDED_PROMPT);
    const decoded = Buffer.from(att.base64, 'base64').toString('utf8');
    assert.ok(decoded.includes('init-demo'));
    assert.ok(decoded.includes('SDD Meta-Blueprint'));
  } finally {
    if (prevGlobal === undefined) delete process.env.HI_GEMINI_GLOBAL_DIR;
    else process.env.HI_GEMINI_GLOBAL_DIR = prevGlobal;
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(tmpGlobal, { recursive: true, force: true });
  }
});

test('session binding tracks sentBundleKeys incrementally and resets on chatId rebind', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sdd-sent-bundles-'));
  try {
    setSessionBinding(tmpWs, 'conv-sdd-1', 'https://gemini.google.com/app/chatS1', {
      sendCount: 1,
      lastSentPreset: 'architecture',
      sentBundleKeys: ['constitution'],
    });
    assert.deepEqual(getSessionBinding(tmpWs, 'conv-sdd-1').sentBundleKeys, ['constitution']);

    // Same-preset follow-up with no new bundles keeps existing sentBundleKeys
    incrementSessionSendCount(tmpWs, 'conv-sdd-1', 'architecture', []);
    assert.deepEqual(getSessionBinding(tmpWs, 'conv-sdd-1').sentBundleKeys, ['constitution']);

    // Switch to ui_review adds design bundle without duplicating constitution
    incrementSessionSendCount(tmpWs, 'conv-sdd-1', 'ui_review', ['design', 'constitution']);
    assert.deepEqual(getSessionBinding(tmpWs, 'conv-sdd-1').sentBundleKeys, ['constitution', 'design']);

    // Rebind to a new chatId resets both lastSentPreset and sentBundleKeys
    setSessionBinding(tmpWs, 'conv-sdd-1', 'https://gemini.google.com/app/chatS2', {
      chatId: 'chatS2',
    });
    const rebound = getSessionBinding(tmpWs, 'conv-sdd-1');
    assert.equal(rebound.lastSentPreset, null);
    assert.deepEqual(rebound.sentBundleKeys, []);
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('normalizePartnerSkillName validates lowercase slugs and validateAndNormalizeSddManifest handles optional partnerSkill', () => {
  assert.equal(normalizePartnerSkillName('hi-gemini-partner'), 'hi-gemini-partner');
  assert.equal(normalizePartnerSkillName('@hi-gemini-partner'), 'hi-gemini-partner');
  assert.equal(normalizePartnerSkillName('user:hi-gemini-partner'), 'hi-gemini-partner');
  assert.equal(normalizePartnerSkillName('  @user:my-app-2  '), 'my-app-2');
  assert.equal(normalizePartnerSkillName('a'), 'a');

  // Fail closed on invalid formats (no silent lowercasing)
  assert.equal(normalizePartnerSkillName(''), null);
  assert.equal(normalizePartnerSkillName(null), null);
  assert.equal(normalizePartnerSkillName(123), null);
  assert.equal(normalizePartnerSkillName('HiGemini-Partner'), null);
  assert.equal(normalizePartnerSkillName('bad_slug'), null);
  assert.equal(normalizePartnerSkillName('-leading-dash'), null);
  assert.equal(normalizePartnerSkillName('trailing-dash-'), null);
  assert.equal(normalizePartnerSkillName('double--dash'), null);
  assert.equal(normalizePartnerSkillName('../traversal'), null);
  assert.equal(normalizePartnerSkillName('has space'), null);
  assert.equal(normalizePartnerSkillName('a'.repeat(65)), null);
  assert.equal(normalizePartnerSkillName('a'.repeat(64)), 'a'.repeat(64));

  const base = {
    schemaVersion: '1.0',
    projectName: 'Demo',
    archetype: 'plugin-or-cli',
    uiPrototype: { enabled: false, carrier: 'none' },
  };

  // Omitted stays backward-compatible with null and zero warnings
  const omitted = validateAndNormalizeSddManifest(base);
  assert.equal(omitted.valid, true);
  assert.equal(omitted.manifest.partnerSkill, null);
  assert.deepEqual(omitted.warnings, []);

  // Valid value normalized cleanly
  const valid = validateAndNormalizeSddManifest({ ...base, partnerSkill: '@user:demo-partner' });
  assert.equal(valid.valid, true);
  assert.equal(valid.manifest.partnerSkill, 'demo-partner');
  assert.deepEqual(valid.warnings, []);

  // Invalid value fails closed to null with explicit warning
  const invalid = validateAndNormalizeSddManifest({ ...base, partnerSkill: 'Bad_Skill' });
  assert.equal(invalid.valid, true);
  assert.equal(invalid.manifest.partnerSkill, null);
  assert.ok(invalid.warnings.some((w) => w.includes('partnerSkill')));
});
