#!/usr/bin/env node
/**
 * Installs the Hi Gemini global plugin bundle into ~/.gemini/config/plugins/hi-gemini/
 * and writes bin/paths.env with the resolved NVM-safe Node binary and repo paths.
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

function parseDestArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dest' && argv[i + 1]) return path.resolve(argv[i + 1]);
    if (argv[i].startsWith('--dest=')) return path.resolve(argv[i].slice('--dest='.length));
  }
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'hi-gemini');
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function escapeSh(val) {
  return String(val).replace(/(["\\$`])/g, '\\$1');
}

const destDir = parseDestArg(process.argv.slice(2));
if (!fs.existsSync(PLUGIN_SRC)) {
  throw new Error(`Plugin source not found at ${PLUGIN_SRC}`);
}

fs.rmSync(destDir, { recursive: true, force: true });
copyDir(PLUGIN_SRC, destDir);

const binDir = path.join(destDir, 'bin');
fs.mkdirSync(binDir, { recursive: true });
const pathsEnv = [
  `HI_GEMINI_NODE_BIN="${escapeSh(process.execPath)}"`,
  `HI_GEMINI_BRIDGE_ROOT="${escapeSh(BRIDGE_ROOT)}"`,
  `HI_GEMINI_WORKSPACE_ROOT="${escapeSh(WORKSPACE_ROOT)}"`,
].join('\n') + '\n';
fs.writeFileSync(path.join(binDir, 'paths.env'), pathsEnv, 'utf8');

for (const script of ['start-mcp-app.sh', 'run-hook.sh']) {
  const full = path.join(binDir, script);
  if (fs.existsSync(full)) fs.chmodSync(full, 0o755);
}

console.log(`Installed Hi Gemini global plugin to: ${destDir}`);
console.log(`  HI_GEMINI_NODE_BIN=${process.execPath}`);
console.log(`  HI_GEMINI_BRIDGE_ROOT=${BRIDGE_ROOT}`);
console.log(`  HI_GEMINI_WORKSPACE_ROOT=${WORKSPACE_ROOT}`);
