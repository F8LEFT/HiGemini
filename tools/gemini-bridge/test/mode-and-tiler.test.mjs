import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  CDP_CONNECT_OPTIONS,
  buildModeBSpawnArgs,
  isAntigravityWorkbenchUrl,
  pickAntigravityPage,
  probeCdp,
  rankAntigravityPages,
  resolveModeAndConnect,
  resolveModeBProfileDir,
} from '../src/mode-resolver.mjs';
import { cocoaToQuartzRect, computeSplitRects } from '../src/window-tiler.mjs';
import { getGlobalBridgePaths } from '../src/session-store.mjs';

test('probeCdp detects open CDP endpoint and times out/fails cleanly on closed port', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/json/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ Browser: 'TestChrome/1.0', webSocketDebuggerUrl: 'ws://127.0.0.1:1234/devtools/browser/abc' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const okRes = await probeCdp('127.0.0.1', port, 800);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.browser, 'TestChrome/1.0');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const failRes = await probeCdp('127.0.0.1', port, 300);
  assert.equal(failRes.ok, false);
});

test('buildModeBSpawnArgs unifies legacy/default profileDir to global chrome-profile without --enable-automation', () => {
  const expectedGlobalProfile = getGlobalBridgePaths().chromeProfileDir;
  assert.equal(
    resolveModeBProfileDir({ modeB: { profileDir: '.antigravity/bridge/chrome-profile' } }, '/tmp/ws'),
    expectedGlobalProfile
  );
  assert.equal(
    resolveModeBProfileDir({ modeB: { profileDir: '~/.gemini/hi-gemini/chrome-profile' } }, '/tmp/ws'),
    expectedGlobalProfile
  );

  const config = {
    modeB: {
      port: 19223,
      appUrl: 'https://gemini.google.com/app',
      profileDir: '.antigravity/bridge/chrome-profile',
    },
    tiling: { leftRatio: 0.55, rightRatio: 0.45 },
  };
  const args = buildModeBSpawnArgs(config, '/tmp/ws', { x: 0, y: 25, w: 1440, h: 875 });
  assert.ok(args.some((a) => a === `--user-data-dir=${expectedGlobalProfile}`));
  assert.ok(args.includes('--remote-debugging-port=19223'));
  assert.ok(args.includes('--remote-debugging-address=127.0.0.1'));
  assert.ok(args.includes('--app=https://gemini.google.com/app'));
  assert.ok(args.includes('--window-position=792,25'));
  assert.ok(args.includes('--window-size=648,875'));
  assert.ok(!args.some((a) => a.includes('enable-automation')));
});

test('resolveModeAndConnect enters waiting_mode_a instead of spawning Chrome when allowAutoFallbackModeB is false', async () => {
  const config = {
    allowAutoFallbackModeB: false,
    modeA: { host: '127.0.0.1', port: 19891, probeTimeoutMs: 250 },
    modeB: { host: '127.0.0.1', port: 19892, appUrl: 'https://gemini.google.com/app' },
    tiling: { enabled: true, autoOnLaunch: false },
  };
  const res = await resolveModeAndConnect(config, '/tmp/ws');
  assert.equal(res.mode, 'waiting_mode_a');
  assert.equal(res.browser, null);
  assert.equal(res.childProcess, null);
});

test('cocoaToQuartzRect and computeSplitRects calculate exact 55/45 split bounds', () => {
  const workArea = cocoaToQuartzRect({ x: 0, y: 0, w: 1440, h: 870 }, 900);
  assert.deepEqual(workArea, { x: 0, y: 30, w: 1440, h: 870 });

  const { left, right } = computeSplitRects(workArea, 0.55, 0.45);
  assert.deepEqual(left, { x: 0, y: 30, w: 792, h: 870 });
  assert.deepEqual(right, { x: 792, y: 30, w: 648, h: 870 });
  assert.equal(left.w + right.w, workArea.w);
});

test('mode-resolver never calls context.newPage() inside Mode A branch', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.resolve(dir, '../src/mode-resolver.mjs'), 'utf8');
  const start = src.indexOf('// --- Attempt Mode A first ---');
  const end = src.indexOf('// --- Fallback to Mode B');
  assert.ok(start >= 0 && end > start, 'Expected Mode A / Mode B section markers');
  const modeASection = src
    .slice(start, end)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '');
  assert.ok(!/\.newPage\s*\(/.test(modeASection), 'Mode A must never call newPage() in Electron');
});

test('daemon index.mjs listens for CDP disconnected events and exposes cdpConnected health status', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.resolve(dir, '../src/index.mjs'), 'utf8');
  assert.ok(src.includes("browser.on('disconnected'"), 'Must listen for CDP disconnect');
  assert.ok(src.includes('browser.isConnected'), 'Must check browser.isConnected()');
  assert.ok(src.includes('cdpConnected:'), 'Health endpoint must expose cdpConnected');
  assert.ok(src.includes('ensureCdpConnected'), 'Must auto-reconnect after client restart');
});

test('CDP_CONNECT_OPTIONS disables Playwright default media/theme overrides', async () => {
  assert.equal(CDP_CONNECT_OPTIONS.noDefaults, true);
  assert.equal(Object.isFrozen(CDP_CONNECT_OPTIONS), true);

  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.resolve(dir, '../src/mode-resolver.mjs'), 'utf8');
  const calls = src.match(/chromium\.connectOverCDP\([^)]*\)/g) || [];
  assert.equal(calls.length, 2, 'Expected exactly two connectOverCDP call sites (Mode A and Mode B)');
  for (const call of calls) {
    assert.ok(
      call.includes('CDP_CONNECT_OPTIONS'),
      `connectOverCDP call must pass CDP_CONNECT_OPTIONS: ${call}`
    );
  }
});

test('isAntigravityWorkbenchUrl and pickAntigravityPage skip splash, blank, Gemini, and external tabs', () => {
  const mkPage = (url, closed = false) => ({
    url: () => url,
    isClosed: () => closed,
  });

  // Accepted URLs
  assert.equal(isAntigravityWorkbenchUrl('http://127.0.0.1:52419/c/a3636c5b-8587-4b36-903e-f1b7d6d79e4f?project=abc'), true);
  assert.equal(isAntigravityWorkbenchUrl('http://localhost:52419/'), true);
  assert.equal(isAntigravityWorkbenchUrl('vscode-file://vscode-app/workbench.html'), true);
  assert.equal(isAntigravityWorkbenchUrl('file:///Applications/Antigravity.app/index.html'), true);

  // Rejected URLs
  assert.equal(isAntigravityWorkbenchUrl('https://gemini.google.com/app/987ead1dc289d737'), false);
  assert.equal(isAntigravityWorkbenchUrl('https://accounts.google.com/signin'), false);
  assert.equal(isAntigravityWorkbenchUrl('data:text/html,<!doctype html><html></html>'), false);
  assert.equal(isAntigravityWorkbenchUrl('about:blank'), false);
  assert.equal(isAntigravityWorkbenchUrl('blob:https://example.com/123'), false);
  assert.equal(isAntigravityWorkbenchUrl('devtools://devtools/bundled/inspector.html'), false);
  assert.equal(isAntigravityWorkbenchUrl('chrome-extension://abcdef/popup.html'), false);
  assert.equal(isAntigravityWorkbenchUrl('https://colab.research.google.com/drive/13OFyUKPF'), false);
  assert.equal(isAntigravityWorkbenchUrl(''), false);

  const geminiPage = mkPage('https://gemini.google.com/app/987ead1dc289d737');
  const backdropPage = mkPage('data:text/html,<!doctype html><html style="background:%23F5F7FF"></html>');
  const blankPage = mkPage('about:blank');
  const splashPage = mkPage('data:text/html;charset=utf-8,%3Csvg%3E%3C/svg%3E');
  const colabPage = mkPage('https://colab.research.google.com/drive/13OFyUKPFtNcwQ6NPIVbcOH3rEBy3EodK');
  const workbenchPage = mkPage('http://127.0.0.1:52419/c/a3636c5b-8587-4b36-903e-f1b7d6d79e4f?project=5e197275');

  const electronPages = [geminiPage, backdropPage, blankPage, splashPage, colabPage, workbenchPage];
  assert.equal(pickAntigravityPage(electronPages), workbenchPage);
  assert.deepEqual(rankAntigravityPages(electronPages), [workbenchPage]);

  // Multi-window conversation matching
  const convA = mkPage('http://127.0.0.1:52419/c/conv-aaaa1111?project=p1');
  const convB = mkPage('http://127.0.0.1:52419/c/conv-bbbb2222?project=p2');
  assert.equal(pickAntigravityPage([convA, convB], { conversationId: 'conv-bbbb2222' }), convB);
  assert.equal(pickAntigravityPage([convA, convB], { conversationId: 'conv-aaaa1111' }), convA);

  // Startup before workbench exists
  assert.equal(pickAntigravityPage([geminiPage, backdropPage, blankPage, splashPage, colabPage]), null);
});
