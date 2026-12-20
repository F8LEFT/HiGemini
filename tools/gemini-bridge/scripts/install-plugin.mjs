#!/usr/bin/env node
/**
 * Installs the Hi Gemini global plugin bundle into ~/.gemini/config/plugins/hi-gemini/
 * and writes bin/paths.env with the resolved NVM-safe Node binary and bridge paths.
 *
 * Modes:
 * - Default (dev / repo checkout): points HI_GEMINI_BRIDGE_ROOT at local tools/gemini-bridge
 *   so edits in the repo take effect immediately.
 * - Standalone (`--standalone` or auto-detected via `.release-bundle` marker file):
 *   copies the bridge runtime (including node_modules) into `<destDir>/bridge/` and sets
 *   HI_GEMINI_WORKSPACE_ROOT="", allowing the extracted release directory to be deleted.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BRIDGE_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(BRIDGE_ROOT, '../..');
const PLUGIN_SRC = path.join(WORKSPACE_ROOT, 'plugin', 'hi-gemini');
const RELEASE_MARKER = path.join(WORKSPACE_ROOT, '.release-bundle');

const STANDALONE_BRIDGE_ITEMS = [
  'package.json',
  'config',
  'hud',
  path.join('mcp-app', 'dist'),
  'scripts',
  'src',
  'node_modules',
];

function parseArgs(argv) {
  let destDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'hi-gemini');
  let standalone = fs.existsSync(RELEASE_MARKER);
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dest' && argv[i + 1]) {
      destDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i].startsWith('--dest=')) {
      destDir = path.resolve(argv[i].slice('--dest='.length));
    } else if (argv[i] === '--standalone') {
      standalone = true;
    } else if (argv[i] === '--dev' || argv[i] === '--no-standalone') {
      standalone = false;
    }
  }
  return { destDir, standalone };
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(from);
      fs.symlinkSync(target, to);
    } else if (entry.isDirectory()) {
      copyDir(from, to);
    } else {
      fs.copyFileSync(from, to);
    }
  }
}

function copyBridgeRuntime(srcBridgeRoot, dstBridgeRoot) {
  fs.mkdirSync(dstBridgeRoot, { recursive: true });
  for (const rel of STANDALONE_BRIDGE_ITEMS) {
    const from = path.join(srcBridgeRoot, rel);
    if (!fs.existsSync(from)) continue;
    const to = path.join(dstBridgeRoot, rel);
    const stat = fs.statSync(from);
    if (stat.isDirectory()) {
      copyDir(from, to);
    } else {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  }
}

function escapeSh(val) {
  return String(val).replace(/(["\\$`])/g, '\\$1');
}

const { destDir, standalone } = parseArgs(process.argv.slice(2));
if (!fs.existsSync(PLUGIN_SRC)) {
  throw new Error(`Plugin source not found at ${PLUGIN_SRC}`);
}

fs.rmSync(destDir, { recursive: true, force: true });
copyDir(PLUGIN_SRC, destDir);

let resolvedBridgeRoot = BRIDGE_ROOT;
let resolvedWorkspaceRoot = WORKSPACE_ROOT;

if (standalone) {
  const standaloneBridgeDir = path.join(destDir, 'bridge');
  copyBridgeRuntime(BRIDGE_ROOT, standaloneBridgeDir);
  resolvedBridgeRoot = standaloneBridgeDir;
  resolvedWorkspaceRoot = '';
}

const binDir = path.join(destDir, 'bin');
fs.mkdirSync(binDir, { recursive: true });
const pathsEnv = [
  `HI_GEMINI_NODE_BIN="${escapeSh(process.execPath)}"`,
  `HI_GEMINI_BRIDGE_ROOT="${escapeSh(resolvedBridgeRoot)}"`,
  `HI_GEMINI_WORKSPACE_ROOT="${escapeSh(resolvedWorkspaceRoot)}"`,
].join('\n') + '\n';
fs.writeFileSync(path.join(binDir, 'paths.env'), pathsEnv, 'utf8');

for (const script of ['start-mcp-app.sh', 'run-hook.sh']) {
  const full = path.join(binDir, script);
  if (fs.existsSync(full)) fs.chmodSync(full, 0o755);
}

console.log(`Installed Hi Gemini global plugin (${standalone ? 'standalone' : 'dev'}) to: ${destDir}`);
console.log(`  HI_GEMINI_NODE_BIN=${process.execPath}`);
console.log(`  HI_GEMINI_BRIDGE_ROOT=${resolvedBridgeRoot}`);
console.log(`  HI_GEMINI_WORKSPACE_ROOT=${resolvedWorkspaceRoot}`);
