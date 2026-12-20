#!/usr/bin/env node
import { resolveDefaultWorkspaceRoot, runPreflightCheck, startBridge } from '../src/index.mjs';

function parseArgs(argv) {
  const opts = {
    workspaceRoot: resolveDefaultWorkspaceRoot(),
    mode: null,
    noTile: false,
    check: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--no-tile') {
      opts.noTile = true;
    } else if (arg === '--workspace' && argv[i + 1]) {
      opts.workspaceRoot = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--workspace=')) {
      opts.workspaceRoot = arg.slice('--workspace='.length);
    } else if (arg === '--mode' && argv[i + 1]) {
      opts.mode = argv[i + 1].toUpperCase();
      i += 1;
    } else if (arg.startsWith('--mode=')) {
      opts.mode = arg.slice('--mode='.length).toUpperCase();
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: ag-bridge [options]

Options:
  --workspace <path>  Override workspace root path
  --mode <A|B>        Force Mode A (built-in CDP 19222) or Mode B (Chrome App 19223)
  --no-tile           Skip automatic side-by-side window tiling in Mode B
  --check             Run preflight diagnostic check without launching browser
  -h, --help          Show this help message
`);
      process.exit(0);
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.check) {
    const report = await runPreflightCheck(opts.workspaceRoot);
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  await startBridge(opts);
}

main().catch((err) => {
  console.error(`[gemini-bridge] Fatal: ${err?.message || err}`);
  process.exit(1);
});
