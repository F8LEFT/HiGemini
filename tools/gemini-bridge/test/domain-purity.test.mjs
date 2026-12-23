import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorkspaceSddManifest } from '../src/sdd-manifest-schema.mjs';
import { createPageOperationGuard } from '../src/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bridgeRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(bridgeRoot, '../..');

const PURE_CORE_FILES = [
  'src/context-sanitizer.mjs',
  'src/transcript-parser.mjs',
  'src/sdd-manifest-schema.mjs',
  'src/repo-inspector.mjs',
  'src/handoff-indexer.mjs',
];

const FORBIDDEN_CORE_IMPORTS = [
  'playwright-core',
  'playwright',
  './session-store.mjs',
  './mode-resolver.mjs',
  './gemini-sender.mjs',
  './antigravity-injector.mjs',
  './window-tiler.mjs',
  './clipboard-helper.mjs',
  './index.mjs',
];

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

test('L1 pure core modules do not import Playwright, daemon orchestrators, or session-store', () => {
  const violations = [];

  for (const relPath of PURE_CORE_FILES) {
    const fullPath = path.join(bridgeRoot, relPath);
    assert.ok(fs.existsSync(fullPath), `Expected L1 pure module to exist: ${relPath}`);
    const cleanSource = stripJsComments(fs.readFileSync(fullPath, 'utf8'));

    const importSpecs = [
      ...cleanSource.matchAll(/\bimport\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g),
      ...cleanSource.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g),
    ].map((m) => m[1]);

    for (const spec of importSpecs) {
      if (
        FORBIDDEN_CORE_IMPORTS.includes(spec) ||
        spec.startsWith('playwright')
      ) {
        violations.push(`${relPath} -> forbidden import "${spec}"`);
      }
    }
  }

  assert.deepEqual(violations, [], `L1 Pure Core dependency violations:\n${violations.join('\n')}`);
});

test('hud/hud.js strictly complies with Gemini Trusted Types CSP (no innerHTML/outerHTML/DOMParser)', () => {
  const hudJsPath = path.join(bridgeRoot, 'hud/hud.js');
  assert.ok(fs.existsSync(hudJsPath), 'Expected hud/hud.js to exist');
  const cleanSource = stripJsComments(fs.readFileSync(hudJsPath, 'utf8'));

  const forbiddenPatterns = [
    { name: 'innerHTML', regex: /\.\s*innerHTML\b/ },
    { name: 'outerHTML', regex: /\.\s*outerHTML\b/ },
    { name: 'insertAdjacentHTML', regex: /\.\s*insertAdjacentHTML\b/ },
    { name: 'DOMParser', regex: /\bDOMParser\b/ },
  ];

  const hits = forbiddenPatterns
    .filter(({ regex }) => regex.test(cleanSource))
    .map(({ name }) => name);

  assert.deepEqual(hits, [], `Trusted Types violation in hud/hud.js: ${hits.join(', ')}`);
});

test('AGENTS.md stays within the <= 30-line context budget and .agents/sdd-manifest.json is valid with existing bundles', () => {
  const agentsPath = path.join(repoRoot, 'AGENTS.md');
  const manifestPath = path.join(repoRoot, '.agents/sdd-manifest.json');

  assert.ok(fs.existsSync(agentsPath), 'Expected root AGENTS.md to exist');
  assert.ok(fs.existsSync(manifestPath), 'Expected .agents/sdd-manifest.json to exist');

  const agentsLines = fs.readFileSync(agentsPath, 'utf8').trimEnd().split(/\r?\n/);
  assert.ok(
    agentsLines.length <= 30,
    `AGENTS.md must stay <= 30 lines (current: ${agentsLines.length})`
  );

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.schemaVersion, '1.0');
  assert.equal(manifest.uiPrototype?.enabled, false);
  assert.equal(manifest.partnerSkill, 'hi-gemini-partner');

  const loaded = loadWorkspaceSddManifest(repoRoot, { checkExistence: true });
  assert.equal(loaded.initialized, true);
  assert.deepEqual(loaded.errors, []);
  assert.deepEqual(loaded.warnings, []);
  assert.equal(loaded.manifest.partnerSkill, 'hi-gemini-partner');
  assert.equal(loaded.manifest.contextBundles.constitution.files.length, 3);
  assert.equal(loaded.manifest.contextBundles.specTemplates.files.length, 2);
  assert.equal(loaded.manifest.contextBundles.design, undefined);
});

test('createPageOperationGuard prevents concurrent ops on the same page while isolating distinct pages and releasing on error', async () => {
  const guard = createPageOperationGuard();
  const pageA = { id: 'A' };
  const pageB = { id: 'B' };

  let releaseA;
  const barrierA = new Promise((resolve) => {
    releaseA = resolve;
  });

  const opA = guard.runExclusive(pageA, 'send', async () => {
    await barrierA;
    return 'sent-A';
  });

  assert.equal(guard.getActiveOp(pageA), 'send');

  await assert.rejects(
    () => guard.runExclusive(pageA, 'harvest', async () => 'harvested-A'),
    /正在执行发送操作/
  );

  // Separate page must run concurrently without interference
  const resB = await guard.runExclusive(pageB, 'harvest', async () => 'harvested-B');
  assert.equal(resB, 'harvested-B');
  assert.equal(guard.getActiveOp(pageB), null);

  releaseA();
  assert.equal(await opA, 'sent-A');
  assert.equal(guard.getActiveOp(pageA), null);

  // Lock must release cleanly even when the operation throws
  await assert.rejects(
    () => guard.runExclusive(pageA, 'harvest', async () => {
      throw new Error('boom');
    }),
    /boom/
  );
  assert.equal(guard.getActiveOp(pageA), null);
  assert.equal(await guard.runExclusive(pageA, 'send', async () => 'ok-after-error'), 'ok-after-error');
});

test('plugin/hi-gemini contracts, JSON manifests, entry scripts, and skills are valid and present', () => {
  const pluginRoot = path.join(repoRoot, 'plugin/hi-gemini');
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(pluginRoot, rel), 'utf8'));

  const pluginJson = readJson('plugin.json');
  assert.equal(pluginJson.name, 'hi-gemini');
  assert.ok(typeof pluginJson.version === 'string' && pluginJson.version.length > 0);

  const hooksJson = readJson('hooks.json');
  const syncGroup = hooksJson['hi-gemini-session-sync'];
  assert.ok(syncGroup && typeof syncGroup === 'object' && !Array.isArray(syncGroup));
  assert.ok(Array.isArray(syncGroup.SessionStart) && syncGroup.SessionStart.length > 0);
  assert.ok(Array.isArray(syncGroup.PreInvocation) && syncGroup.PreInvocation.length > 0);
  assert.ok(Array.isArray(syncGroup.Stop) && syncGroup.Stop.length > 0);

  const mcpJson = readJson('mcp_config.json');
  assert.ok(mcpJson.mcpServers?.['hi-gemini'] && typeof mcpJson.mcpServers['hi-gemini'] === 'object');

  const requiredFiles = [
    'hooks/sync_session.mjs',
    'bin/run-hook.sh',
    'bin/start-mcp-app.sh',
    'skills/hi-gemini/SKILL.md',
    'skills/apply-gemini/SKILL.md',
  ];
  for (const rel of requiredFiles) {
    assert.ok(fs.existsSync(path.join(pluginRoot, rel)), `Expected plugin file to exist: plugin/hi-gemini/${rel}`);
  }
});

test('version declarations stay aligned across plugin shell, bridge runtime, MCP App, and README', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(bridgeRoot, 'package.json'), 'utf8'));
  const expected = pkg.version;
  assert.ok(typeof expected === 'string' && /^\d+\.\d+\.\d+/.test(expected));

  const pluginJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'plugin/hi-gemini/plugin.json'), 'utf8'));
  assert.equal(pluginJson.version, expected, 'plugin/hi-gemini/plugin.json version drift');

  const lock = JSON.parse(fs.readFileSync(path.join(bridgeRoot, 'package-lock.json'), 'utf8'));
  assert.equal(lock.version, expected, 'package-lock.json root version drift');
  assert.equal(lock.packages?.['']?.version, expected, 'package-lock.json packages[""] version drift');

  const serverSrc = fs.readFileSync(path.join(bridgeRoot, 'src/mcp-app-server.mjs'), 'utf8');
  assert.ok(serverSrc.includes(`version: '${expected}'`), `src/mcp-app-server.mjs missing version: '${expected}'`);

  const clientSrc = fs.readFileSync(path.join(bridgeRoot, 'mcp-app/client.mjs'), 'utf8');
  assert.ok(clientSrc.includes(`version: '${expected}'`), `mcp-app/client.mjs missing version: '${expected}'`);

  const launcherClientSrc = fs.readFileSync(path.join(bridgeRoot, 'mcp-app/launcher-client.mjs'), 'utf8');
  assert.ok(launcherClientSrc.includes(`version: '${expected}'`), `mcp-app/launcher-client.mjs missing version: '${expected}'`);

  const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
  assert.ok(readme.includes(`version-${expected}-`), `README.md badge missing version-${expected}-`);
});

test('completed milestones >= 002 in specs/README.md have matching specs/<NNN-*>/spec.md archives', () => {
  const specsDir = path.join(repoRoot, 'specs');
  const readme = fs.readFileSync(path.join(specsDir, 'README.md'), 'utf8');
  const entries = fs.readdirSync(specsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  const missing = [];
  for (const line of readme.split(/\r?\n/)) {
    const m = line.match(/^\|\s*\*\*(\d{3})\*\*\s*\|[^|]+\|[^|]+\|\s*([^|]+)\|/);
    if (!m) continue;
    const id = m[1];
    const status = m[2];
    if (Number(id) < 2 || !status.includes('已完成')) continue;
    const matchingDir = entries.find((name) => name.startsWith(`${id}-`));
    const specFile = matchingDir ? path.join(specsDir, matchingDir, 'spec.md') : '';
    if (!matchingDir || !fs.existsSync(specFile)) {
      missing.push(`${id} (expected specs/${id}-<slug>/spec.md)`);
    }
  }

  assert.deepEqual(missing, [], `Missing L3 spec archive(s): ${missing.join(', ')}`);
});
