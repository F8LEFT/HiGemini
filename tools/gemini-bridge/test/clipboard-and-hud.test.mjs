import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkAccessibilityPermission, checkNewClipboardImage, computeSha256, forceReadClipboardImage, readClipboardSnapshot, requestAccessibilityPermission, triggerOsClickAt, triggerOsKeyCode, triggerOsMoveTo, triggerOsPasteShortcut, writeClipboardFilePaths, writeClipboardImageFile } from '../src/clipboard-helper.mjs';
import { parseHtmlToAst } from '../src/hud-injector.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const HUD_DIR = path.resolve(__dirname, '../hud');

test('checkNewClipboardImage deduplicates via SHA-256 and forceReadClipboardImage updates hash', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-clip-'));
  const hashFile = path.join(tmpDir, 'clipboard_hash.txt');
  try {
    const imgA = Buffer.from('fake-png-bytes-A');
    const imgB = Buffer.from('fake-png-bytes-B');
    const readerA = async () => ({ buffer: imgA, base64: imgA.toString('base64'), mimeType: 'image/png', name: 'a.png' });
    const readerB = async () => ({ buffer: imgB, base64: imgB.toString('base64'), mimeType: 'image/png', name: 'b.png' });
    const readerEmpty = async () => null;

    // Empty clipboard
    const emptyRes = await checkNewClipboardImage(hashFile, readerEmpty);
    assert.equal(emptyRes.hasImage, false);
    assert.equal(emptyRes.isNew, false);

    // First image -> new
    const first = await checkNewClipboardImage(hashFile, readerA);
    assert.equal(first.hasImage, true);
    assert.equal(first.isNew, true);
    assert.equal(first.hash, computeSha256(imgA));

    // Same image -> ignored
    const dup = await checkNewClipboardImage(hashFile, readerA);
    assert.equal(dup.hasImage, true);
    assert.equal(dup.isNew, false);
    assert.equal(dup.image, null);

    // Force read image B -> updates hash so subsequent auto-check ignores B
    const forced = await forceReadClipboardImage(hashFile, readerB);
    assert.equal(forced.hasImage, true);
    assert.equal(forced.hash, computeSha256(imgB));

    const dupB = await checkNewClipboardImage(hashFile, readerB);
    assert.equal(dupB.isNew, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('readClipboardSnapshot is stateless, performs zero disk I/O, and returns full payload', async () => {
  const empty = await readClipboardSnapshot(async () => null);
  assert.equal(empty.hasImage, false);
  assert.equal(empty.hash, '');
  assert.equal(empty.dataUrl, '');
  assert.equal(empty.size, 0);
  assert.equal(empty.image, null);

  const img = Buffer.from('stateless-png-bytes');
  const snap = await readClipboardSnapshot(async () => ({
    buffer: img,
    base64: img.toString('base64'),
    mimeType: 'image/png',
    name: 'shot.png',
  }));
  assert.equal(snap.hasImage, true);
  assert.equal(snap.hash, computeSha256(img));
  assert.equal(snap.mimeType, 'image/png');
  assert.equal(snap.size, img.length);
  assert.equal(snap.dataUrl, `data:image/png;base64,${img.toString('base64')}`);
  assert.ok(snap.image && snap.image.hash === snap.hash && snap.image.dataUrl === snap.dataUrl);
});

test('parseHtmlToAst parses hud.html cleanly with zero <script> tags and all required controls', () => {
  const html = fs.readFileSync(path.join(HUD_DIR, 'hud.html'), 'utf8');
  const ast = parseHtmlToAst(html);

  const ids = new Set();
  const tags = new Set();
  function walk(node) {
    if (!node || node.type !== 'element') return;
    tags.add(node.tag);
    if (node.attrs?.id) ids.add(node.attrs.id);
    for (const child of node.children || []) walk(child);
  }
  walk(ast);

  assert.ok(!tags.has('script'));
  for (const requiredId of [
    'ag-backdrop',
    'ag-pill-bar',
    'ag-session-menu-btn',
    'ag-status-text',
    'ag-status-text-short',
    'ag-session-popover',
    'ag-popover-meta',
    'ag-bind-btn',
    'ag-new-chat-btn',
    'ag-tile-btn',
    'ag-toggle-drawer-btn',
    'ag-summarize-toggle',
    'ag-harvest-btn',
    'ag-minimize-btn',
    'ag-orb-btn',
    'ag-gen-subpill',
    'ag-subpill-status',
    'ag-subpill-action',
    'ag-subpill-dismiss',
    'ag-toast',
    'ag-drawer',
    'ag-drag-overlay',
    'ag-intent-pills',
    'ag-context-inline',
    'ag-include-context',
    'ag-turns-stepper',
    'ag-turns-dec',
    'ag-turns-val',
    'ag-turns-inc',
    'ag-turns-unit',
    'ag-custom-turns-badge',
    'ag-custom-turns-text',
    'ag-density-toggle',
    'ag-preview-btn',
    'ag-preview-box',
    'ag-tp-status',
    'ag-tp-strip-trivial-btn',
    'ag-tp-clear-btn',
    'ag-tp-reset-btn',
    'ag-tp-close-btn',
    'ag-tp-list',
    'ag-mode-hint',
    'ag-prompt-input',
    'ag-paste-clip-btn',
    'ag-file-input',
    'ag-workspace-btn',
    'ag-workspace-popover',
    'ag-ws-sdd-init',
    'ag-ws-sdd-init-btn',
    'ag-ws-sdd-bundles',
    'ag-ws-sdd-risk',
    'ag-ws-sdd-bundle-row',
    'ag-ws-ref-section',
    'ag-ws-ref-list',
    'ag-ref-bar',
    'ag-ref-bar-chips',
    'ag-ref-more-btn',
    'ag-git-diff-check',
    'ag-ws-search',
    'ag-ws-file-list',
    'ag-tool-canvas',
    'ag-tool-research',
    'ag-thumbs',
    'ag-image-hint',
    'ag-collapse-btn',
    'ag-send-btn',
    'ag-thumb-preview',
    'ag-path-tooltip',
    'ag-lightbox',
    'ag-lightbox-img',
    'ag-lightbox-close',
  ]) {
    assert.ok(ids.has(requiredId), `Missing expected HUD element #${requiredId}`);
  }
  assert.ok(!ids.has('ag-tp-footer'), '#ag-tp-footer should be merged into #ag-tp-status in header');
  assert.ok(!ids.has('ag-retry-plain-btn'), '#ag-retry-plain-btn should be removed from drawer now that sub-pill handles retry');
  assert.ok(!/id="ag-file-input"[^>]*accept="image\/\*"/.test(html), '#ag-file-input must not restrict to image/*');

  // Verify #ag-thumb-preview and #ag-lightbox live at .ag-shell root, NOT nested inside #ag-drawer
  const drawerNode = (ast.children || []).find((n) => n.attrs?.id === 'ag-shell') || ast;
  const rootChildren = [];
  function collectChildrenOfShell(node) {
    if (!node || node.type !== 'element') return;
    if (node.attrs?.class === 'ag-shell') {
      rootChildren.push(...(node.children || []));
      return;
    }
    for (const c of node.children || []) collectChildrenOfShell(c);
  }
  collectChildrenOfShell(drawerNode);
  const directShellIds = new Set(rootChildren.map((n) => n.attrs?.id).filter(Boolean));
  assert.ok(directShellIds.has('ag-thumb-preview'), '#ag-thumb-preview must be a direct child of .ag-shell');
  assert.ok(directShellIds.has('ag-gen-subpill'), '#ag-gen-subpill must be a direct child of .ag-shell');
  assert.ok(directShellIds.has('ag-path-tooltip'), '#ag-path-tooltip must be a direct child of .ag-shell');
  assert.ok(directShellIds.has('ag-lightbox'), '#ag-lightbox must be a direct child of .ag-shell');

  const metaIdx = html.indexOf('class="ag-meta-row"');
  const pickerIdx = html.indexOf('id="ag-preview-box"');
  const refBarIdx = html.indexOf('id="ag-ref-bar"');
  const textareaIdx = html.indexOf('id="ag-prompt-input"');
  assert.ok(
    metaIdx > 0 && pickerIdx > metaIdx && refBarIdx > pickerIdx && textareaIdx > refBarIdx,
    '#ag-preview-box and #ag-ref-bar must sit in order between .ag-meta-row and #ag-prompt-input'
  );
});

test('hud.js has valid JS syntax, zero innerHTML/DOMParser, click-through host, and no DOM offset injection', () => {
  const jsPath = path.join(HUD_DIR, 'hud.js');
  const cssPath = path.join(HUD_DIR, 'hud.css');
  const content = fs.readFileSync(jsPath, 'utf8');
  const css = fs.readFileSync(cssPath, 'utf8');
  const codeOnly = content
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '');
  assert.ok(!/\.innerHTML\s*=/.test(codeOnly), 'hud.js must not assign innerHTML');
  assert.ok(!/\bDOMParser\b/.test(codeOnly), 'hud.js must not use DOMParser');
  assert.ok(!/padding-top\s*:/.test(codeOnly), 'hud.js must not inject any padding-top into Gemini DOM');
  assert.ok(codeOnly.includes("host.style.pointerEvents = 'none'"), 'hud.js must set pointerEvents: none on host');
  assert.ok(codeOnly.includes('classList.remove(OFFSET_BODY_CLASS)'), 'hud.js must clean up legacy offset class');
  assert.ok(/\.ag-pill-bar\s*\{[^}]*top:\s*58px/.test(css), 'hud.css must place .ag-pill-bar at top: 58px');
  assert.ok(
    /\.ag-thumb-preview\s*\{[^}]*position:\s*fixed[^}]*pointer-events:\s*none[^}]*z-index:\s*2147483646/.test(css),
    'hud.css must style .ag-thumb-preview as fixed pointer-events: none with z-index 2147483646'
  );
  assert.ok(
    /\.ag-lightbox\s*\{[^}]*position:\s*fixed[^}]*z-index:\s*2147483647/.test(css),
    'hud.css must style .ag-lightbox as fixed with z-index 2147483647'
  );
  assert.ok(codeOnly.includes("rpc('readClipboardSnapshot'"), 'hud.js must use readClipboardSnapshot');
  assert.ok(codeOnly.includes('seenClipboardHashes'), 'hud.js must track seenClipboardHashes');
  assert.ok(codeOnly.includes('dismissedHashes'), 'hud.js must track dismissedHashes');
  assert.ok(codeOnly.includes('clearInterval'), 'hud.js must clear clipboard polling interval');
  assert.ok(codeOnly.includes('visibilitychange'), 'hud.js must react to visibilitychange');
  assert.ok(codeOnly.includes('openLightbox') && codeOnly.includes('closeLightbox'), 'hud.js must support lightbox open/close');
  assert.ok(codeOnly.includes('selectedTurnIds'), 'hud.js must support selectedTurnIds');
  assert.ok(codeOnly.includes('applySelectionSet'), 'hud.js must compute contiguous vs custom turn selection');
  assert.ok(codeOnly.includes('renderTurnPicker'), 'hud.js must render interactive turn picker rows');
  assert.ok(codeOnly.includes('syncContextControls'), 'hud.js must sync top-bar 3-state controls');
  assert.ok(codeOnly.includes('ag-tp-strip-trivial-btn'), 'hud.js must wire strip-trivial button');
  assert.ok(codeOnly.includes('ag-tp-preview-pill'), 'hud.js must render combined preview pill');
  assert.ok(codeOnly.includes('ag-tp-tag'), 'hud.js must render left-aligned semantic tags');
  assert.ok(/\.ag-tp-list\s*\{[^}]*max-height:\s*148px/.test(css), 'hud.css must cap .ag-tp-list max-height at 148px');
  assert.ok(/\.ag-tp-row\[data-trivial="true"\]:not\(\[data-checked="true"\]\)\s*\{[^}]*opacity:\s*0\.55/.test(css), 'hud.css must dim unchecked trivial rows to 0.55');
  assert.ok(css.includes('.ag-tp-tag') && css.includes('.ag-tp-preview-pill'), 'hud.css must define .ag-tp-tag and .ag-tp-preview-pill');
  assert.ok(css.includes('.ag-tp-tag[data-tag="gate"]'), 'hud.css must style gate semantic tag');
  assert.ok(css.includes('.ag-ws-risk-badge'), 'hud.css must style workspace risk badges');
  assert.ok(
    /\.ag-ws-popover\s*\{[^}]*top:\s*calc\(100%\s*\+\s*8px\)/.test(css)
    && !/\.ag-ws-popover\s*\{[^}]*bottom:\s*calc\(100%\s*\+\s*8px\)/.test(css),
    '.ag-ws-popover must expand downward (top: calc(100% + 8px)) to avoid top viewport clipping'
  );
  assert.ok(
    /\.ag-path-tooltip\s*\{[^}]*position:\s*fixed[^}]*pointer-events:\s*none/.test(css),
    'hud.css must style .ag-path-tooltip as fixed pointer-events: none'
  );
  assert.ok(codeOnly.includes('showPathTooltip') && codeOnly.includes('hidePathTooltip'), 'hud.js must wire full-path hover tooltip');
  assert.ok(codeOnly.includes('positionWsPopover'), 'hud.js must clamp @ 项目 popover within viewport bounds');
  assert.ok(codeOnly.includes('prepareSddInit') && codeOnly.includes('sentBundleKeys'), 'hud.js must wire SDD init and incremental bundle keys');
  assert.ok(codeOnly.includes('selectedRefAttachments'), 'hud.js must maintain selectedRefAttachments state');
  assert.ok(codeOnly.includes('workspaceAttachmentPaths'), 'hud.js must send workspaceAttachmentPaths');
  assert.ok(codeOnly.includes('toggleRefAttachment'), 'hud.js must wire toggleRefAttachment');
  assert.ok(codeOnly.includes('renderRefQuickBar'), 'hud.js must render input-area quick bar');
  assert.ok(codeOnly.includes('renderWsRefSection'), 'hud.js must render @ 项目 referenced-files section');
  assert.ok(codeOnly.includes('ag-tp-ref-bar'), 'hud.js must render expanded turn reference chips');
  assert.ok(codeOnly.includes('单次最多附带 10 个附件'), 'hud.js must enforce 10-attachment toast cap');
  assert.ok(codeOnly.includes('computeHudRefPriorityTier'), 'hud.js must mirror 4-tuple priority tier computation');
  assert.ok(codeOnly.includes('data-compact') && codeOnly.includes('data-clickable'), 'hud.js must gate compact P2 quick-bar and clickable indicators');
  assert.ok(codeOnly.includes("intentModeId: 'none'"), 'hud.js must default intentModeId to none (free-chat)');
  assert.ok(codeOnly.includes('autoAddedBundleKeys'), 'hud.js must track autoAddedBundleKeys for toggle-off cleanup');
  assert.ok(codeOnly.includes("state.intentModeId = 'none'"), 'hud.js must reset intentModeId back to none on toggle-off / send');
  assert.ok(codeOnly.includes("selectIntentMode('architecture', { toggle: false })"), 'hud.js SDD init must force-enable architecture without toggling off');
  assert.ok(codeOnly.includes('自由提问'), 'hud.js must explain free-chat mode when no template is selected');
  assert.ok(codeOnly.includes('handleRetryPlain') && codeOnly.includes('lastSentUserInput'), 'hud.js must wire plain-text retry button');
  assert.ok(codeOnly.includes('startGenerationWatchdog') && codeOnly.includes('stopGenerationWatchdog'), 'hud.js must manage bounded generation watchdog');
  assert.ok(codeOnly.includes('probeGeminiGenerationDom') && codeOnly.includes('interruptActiveGeneration'), 'hud.js must probe DOM read-only and request native interrupt');
  assert.ok(codeOnly.includes('WATCHDOG_GRACE_MS') && codeOnly.includes('WATCHDOG_WARN_MS') && codeOnly.includes('WATCHDOG_MAX_MS'), 'hud.js must define watchdog timing thresholds');
  assert.ok(!css.includes('.ag-retry-plain-btn'), 'hud.css must remove .ag-retry-plain-btn after moving retry to sub-pill');
  assert.ok(/\.ag-gen-subpill\s*\{[^}]*top:\s*100px[^}]*pointer-events:\s*auto/.test(css), 'hud.css must position .ag-gen-subpill at top: 100px with pointer-events: auto');
  assert.ok(css.includes('[data-stage="warning"]') && css.includes('[data-stage="recovery"]'), 'hud.css must style warning and recovery sub-pill stages');
  assert.ok(css.includes('.ag-shell[data-expanded="true"] .ag-gen-subpill') && css.includes('.ag-shell[data-minimized="true"] .ag-gen-subpill'), 'hud.css must hide sub-pill when expanded or minimized');
  assert.ok(css.includes('.ag-ref-bar') && css.includes('.ag-ws-ref-section') && css.includes('.ag-file-chip.ref-file'), 'hud.css must style quick-attach surfaces');
  assert.ok(css.includes('.ag-ref-bar[data-compact="true"]') && css.includes('.ag-ws-ref-src'), 'hud.css must style compact P2 quick-bar and clickable source badges');
  execFileSync(process.execPath, ['--check', jsPath]);
});

test('prompts.json defines compactLabel, placeholder, modeHint, and modeDirective for all 4 intent modes', () => {
  const promptsPath = path.resolve(__dirname, '../config/prompts.json');
  const prompts = JSON.parse(fs.readFileSync(promptsPath, 'utf8'));
  assert.equal(prompts.intentModes.length, 4);
  const directives = new Set();
  for (const mode of prompts.intentModes) {
    assert.ok(typeof mode.compactLabel === 'string' && mode.compactLabel.trim().length > 0, `Missing compactLabel for ${mode.id}`);
    assert.ok(typeof mode.placeholder === 'string' && mode.placeholder.trim().length > 0, `Missing placeholder for ${mode.id}`);
    assert.ok(typeof mode.modeHint === 'string' && mode.modeHint.trim().length > 0, `Missing modeHint for ${mode.id}`);
    assert.ok(typeof mode.modeDirective === 'string' && mode.modeDirective.trim().length > 0, `Missing modeDirective for ${mode.id}`);
    directives.add(mode.modeDirective);
  }
  assert.equal(directives.size, 4, 'All 4 intent modes must have distinct modeDirective strings');
});

test('hud-injector and index strictly isolate target pages without BrowserContext hooks', () => {
  const injectorSrc = fs.readFileSync(path.resolve(__dirname, '../src/hud-injector.mjs'), 'utf8');
  const injectorCode = injectorSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '');
  assert.ok(!injectorCode.includes('addInitScript'), 'hud-injector must not call addInitScript');
  assert.ok(!injectorCode.includes('context.exposeBinding'), 'hud-injector must not call context.exposeBinding');
  assert.ok(injectorCode.includes('ensureHudBindingOnPage'), 'hud-injector must export ensureHudBindingOnPage');
  assert.ok(injectorCode.includes('page.exposeBinding'), 'hud-injector must bind strictly per Gemini page');

  const indexSrc = fs.readFileSync(path.resolve(__dirname, '../src/index.mjs'), 'utf8');
  const indexCode = indexSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '');
  assert.ok(!indexCode.includes('attachHudToContext'), 'index.mjs must not use attachHudToContext');
  assert.ok(!indexCode.includes('addInitScript'), 'index.mjs must not call addInitScript');
  assert.ok(indexCode.includes('isHostOrInternalPageUrl'), 'index.mjs must filter host/internal pages');
});

test('hud.js handleSend collapses overlay before RPC and does not set sent label in finally', () => {
  const jsPath = path.join(HUD_DIR, 'hud.js');
  const content = fs.readFileSync(jsPath, 'utf8');
  const handleSendMatch = content.match(/async function handleSend\(\)\s*\{([\s\S]*?)\n  \}\n\n  async function handleHarvest/);
  assert.ok(handleSendMatch, 'handleSend function not found');
  const body = handleSendMatch[1];

  const collapseIdx = body.indexOf('setExpanded(false)');
  const rpcIdx = body.indexOf("rpc('sendPrompt'");
  assert.ok(collapseIdx > 0 && rpcIdx > collapseIdx, 'setExpanded(false) must run before rpc(sendPrompt)');

  const finallyIdx = body.indexOf('} finally {');
  assert.ok(finallyIdx > 0, 'finally block missing in handleSend');
  const finallyBlock = body.slice(finallyIdx);
  assert.ok(!finallyBlock.includes('已发送') && !finallyBlock.includes('已填充'), 'finally block must not unconditionally set 已发送/已填充');
  assert.ok(body.includes('res.filledOnly'), 'handleSend must check res.filledOnly before starting generation watchdog');
  assert.ok(!content.includes("document.execCommand('insertText'"), 'hud.js must NOT use execCommand insertText (trips Gemini BotGuard)');
  assert.ok(content.includes('function focusGeminiComposerDom') && content.includes('async function pasteIntoGeminiComposerViaOs'), 'hud.js must define pure-DOM focus and OS-paste helpers');
  assert.ok(content.includes("rpc('triggerOsPaste'"), 'hud.js must invoke triggerOsPaste RPC');
  assert.ok(content.includes('function captureViewportOrigin') && content.includes('function getGeminiComposerScreenPoint'), 'hud.js must calibrate viewport origin and compute composer screen point');
  assert.ok(body.includes('viewportOrigin:'), 'handleSend must pass viewportOrigin in sendPrompt RPC');
  assert.ok(content.includes('clickPoint,'), 'hud.js must pass clickPoint into triggerOsPaste RPC');
  assert.ok(body.includes('pasteIntoGeminiComposerViaOs('), 'handleSend must call pasteIntoGeminiComposerViaOs when filledOnly is true');
});

test('triggerOsClickAt validates coordinates, enforces frontmost & window bounds guards, and maps accessibility errors', async () => {
  for (const plat of ['linux', 'win32']) {
    let called = false;
    const res = await triggerOsClickAt({
      x: 1050,
      y: 780,
      platform: plat,
      execFile: async () => { called = true; return { stdout: 'OK:Antigravity\n' }; },
    });
    assert.equal(called, false, `execFile must not be called on ${plat}`);
    assert.deepEqual(res, {
      ok: false,
      reason: 'unsupported_platform',
      frontmostApp: '',
      needsAccessibilityPermission: false,
    });
  }

  for (const bad of [{ x: NaN, y: 100 }, { x: 100, y: undefined }]) {
    let called = false;
    const res = await triggerOsClickAt({
      ...bad,
      platform: 'darwin',
      execFile: async () => { called = true; return { stdout: 'OK:Antigravity\n' }; },
    });
    assert.equal(called, false);
    assert.deepEqual(res, {
      ok: false,
      reason: 'invalid_coordinates',
      frontmostApp: '',
      needsAccessibilityPermission: false,
    });
  }

  let capturedCmd = '';
  let capturedArgs = [];
  const okRes = await triggerOsClickAt({
    x: 1050.4,
    y: 779.6,
    allowedApps: ['Antigravity'],
    platform: 'darwin',
    execFile: async (cmd, args) => {
      capturedCmd = cmd;
      capturedArgs = args;
      return { stdout: 'OK:Antigravity\n' };
    },
  });
  assert.equal(capturedCmd, 'osascript');
  assert.deepEqual(capturedArgs.slice(0, 3), ['-l', 'JavaScript', '-e']);
  assert.ok(capturedArgs[3].includes('CGEventCreateMouseEvent'));
  assert.ok(capturedArgs[3].includes('CGEventPost'));
  assert.ok(capturedArgs[3].includes('delay(0.012)') && capturedArgs[3].includes('delay(0.03)'), 'JXA must use global delay()');
  assert.ok(!capturedArgs[3].includes('app.delay('), 'JXA must NOT call app.delay()');
  assert.deepEqual(capturedArgs.slice(4), ['1050', '780', 'Antigravity']);
  assert.deepEqual(okRes, {
    ok: true,
    reason: 'clicked',
    frontmostApp: 'Antigravity',
    method: 'os_cgevent_click',
    needsAccessibilityPermission: false,
  });

  assert.deepEqual(
    await triggerOsClickAt({
      x: 100,
      y: 100,
      platform: 'darwin',
      execFile: async () => ({ stdout: 'NOT_FRONTMOST:Google Chrome\n' }),
    }),
    {
      ok: false,
      reason: 'not_frontmost',
      frontmostApp: 'Google Chrome',
      needsAccessibilityPermission: false,
    }
  );

  assert.deepEqual(
    await triggerOsClickAt({
      x: 100,
      y: 100,
      platform: 'darwin',
      execFile: async () => ({ stdout: 'OUT_OF_BOUNDS:Antigravity\n' }),
    }),
    {
      ok: false,
      reason: 'out_of_bounds',
      frontmostApp: 'Antigravity',
      needsAccessibilityPermission: false,
    }
  );

  for (const execFile of [
    async () => ({ stdout: 'ACCESSIBILITY_DENIED\n' }),
    async () => { const e = new Error('(-1002) not allowed'); e.stderr = e.message; throw e; },
    async () => { const e = new Error('assistive access (-1719)'); e.stderr = e.message; throw e; },
  ]) {
    const denied = await triggerOsClickAt({ x: 100, y: 100, platform: 'darwin', execFile });
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, 'accessibility_denied');
    assert.equal(denied.needsAccessibilityPermission, true);
  }
});

test('triggerOsPasteShortcut clicks clickPoint first and supports selectAllBeforePaste', async () => {
  const order = [];
  let keyScript = '';
  const okRes = await triggerOsPasteShortcut({
    platform: 'darwin',
    allowedApps: ['Antigravity'],
    clickPoint: { x: 960, y: 760 },
    selectAllBeforePaste: true,
    focusAfterClickMs: 0,
    triggerOsClickAtFn: async (opts) => {
      order.push(`click:${opts.x},${opts.y}`);
      return { ok: true, reason: 'clicked', frontmostApp: 'Antigravity', method: 'os_cgevent_click', needsAccessibilityPermission: false };
    },
    execFile: async (cmd, args) => {
      order.push('keystroke');
      keyScript = args[1];
      return { stdout: 'OK:Antigravity\n' };
    },
  });
  assert.deepEqual(order, ['click:960,760', 'keystroke']);
  assert.ok(keyScript.includes('key code 0 using command down'));
  assert.ok(keyScript.includes('key code 9 using command down'));
  assert.deepEqual(okRes, {
    ok: true,
    reason: 'pasted',
    frontmostApp: 'Antigravity',
    method: 'os_click_and_cmd_v',
    clicked: true,
    needsAccessibilityPermission: false,
  });

  // Aborting on click failure must NOT send any keystroke
  for (const reason of ['out_of_bounds', 'not_frontmost', 'accessibility_denied']) {
    let keyCalled = false;
    const aborted = await triggerOsPasteShortcut({
      platform: 'darwin',
      clickPoint: { x: 10, y: 10 },
      focusAfterClickMs: 0,
      triggerOsClickAtFn: async () => ({
        ok: false,
        reason,
        frontmostApp: 'Antigravity',
        needsAccessibilityPermission: reason === 'accessibility_denied',
      }),
      execFile: async () => {
        keyCalled = true;
        return { stdout: 'OK:Antigravity\n' };
      },
    });
    assert.equal(keyCalled, false, `Must NOT send keystroke when click fails with ${reason}`);
    assert.equal(aborted.ok, false);
    assert.equal(aborted.reason, reason);
  }
});

test('triggerOsPasteShortcut enforces frontmost app guard, maps macOS accessibility errors, and degrades on non-darwin', async () => {
  // Non-darwin platforms must degrade without invoking execFile
  for (const plat of ['linux', 'win32']) {
    let called = false;
    const res = await triggerOsPasteShortcut({
      platform: plat,
      execFile: async () => { called = true; return { stdout: 'OK:Antigravity\n' }; },
    });
    assert.equal(called, false, `execFile must not be called on ${plat}`);
    assert.deepEqual(res, {
      ok: false,
      reason: 'unsupported_platform',
      frontmostApp: '',
      needsAccessibilityPermission: false,
    });
  }

  // macOS success with frontmost allowlist passed via argv
  let capturedCmd = '';
  let capturedArgs = [];
  const okRes = await triggerOsPasteShortcut({
    platform: 'darwin',
    allowedApps: ['Antigravity', '  ', 'Electron'],
    execFile: async (cmd, args) => {
      capturedCmd = cmd;
      capturedArgs = args;
      return { stdout: 'OK:Antigravity\n' };
    },
  });
  assert.equal(capturedCmd, 'osascript');
  assert.equal(capturedArgs[0], '-e');
  assert.ok(capturedArgs[1].includes('key code 9 using command down'));
  assert.deepEqual(capturedArgs.slice(2), ['Antigravity', 'Electron']);
  assert.deepEqual(okRes, {
    ok: true,
    reason: 'pasted',
    frontmostApp: 'Antigravity',
    method: 'os_key_code_cmd_v',
    clicked: false,
    needsAccessibilityPermission: false,
  });

  // macOS not frontmost -> refuses paste
  const nonFrontRes = await triggerOsPasteShortcut({
    platform: 'darwin',
    allowedApps: ['Antigravity'],
    execFile: async () => ({ stdout: 'NOT_FRONTMOST:WeChat\n' }),
  });
  assert.deepEqual(nonFrontRes, {
    ok: false,
    reason: 'not_frontmost',
    frontmostApp: 'WeChat',
    needsAccessibilityPermission: false,
  });

  // macOS accessibility permission denied (Chinese + English + -25211)
  for (const errMsg of [
    'execution error: osascript 不允许发送按键。 (1002)',
    'System Events got an error: osascript is not allowed assistive access. (-1719)',
    'Error (-25211): UI scripting disabled',
  ]) {
    const denied = await triggerOsPasteShortcut({
      platform: 'darwin',
      execFile: async () => {
        const err = new Error(errMsg);
        err.stderr = errMsg;
        throw err;
      },
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, 'accessibility_denied', `Expected accessibility_denied for: ${errMsg}`);
    assert.equal(denied.needsAccessibilityPermission, true);
  }

  // Generic osascript failure
  const failRes = await triggerOsPasteShortcut({
    platform: 'darwin',
    execFile: async () => { throw new Error('boom timeout'); },
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.reason, 'osascript_failed');
  assert.equal(failRes.needsAccessibilityPermission, false);
});

test('bridge.config.json enables sender.osPaste and index.mjs exposes triggerOsPaste handler', () => {
  const bridgeConfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../config/bridge.config.json'), 'utf8'));
  assert.equal(bridgeConfig.sender?.osPaste, true, 'bridge.config.json must enable sender.osPaste');

  const indexSrc = fs.readFileSync(path.resolve(__dirname, '../src/index.mjs'), 'utf8');
  assert.ok(indexSrc.includes('triggerOsPaste:'), 'index.mjs must define triggerOsPaste handler');
  assert.ok(indexSrc.includes('triggerOsPasteShortcut('), 'index.mjs triggerOsPaste must call triggerOsPasteShortcut');
});

test('writeClipboardFilePaths and writeClipboardImageFile pass paths via JXA argv and degrade cleanly', async () => {
  // Non-darwin platforms must degrade without invoking execFile
  for (const plat of ['linux', 'win32']) {
    let called = false;
    const execFile = async () => { called = true; return { stdout: 'OK\n' }; };
    assert.equal(await writeClipboardFilePaths(['/tmp/a.png'], { platform: plat, execFile }), false);
    assert.equal(await writeClipboardImageFile('/tmp/a.png', { platform: plat, execFile }), false);
    assert.equal(called, false, `execFile must not be called on ${plat}`);
  }

  // Empty/whitespace inputs must degrade without invoking execFile
  {
    let called = false;
    const execFile = async () => { called = true; return { stdout: 'OK\n' }; };
    assert.equal(await writeClipboardFilePaths([], { platform: 'darwin', execFile }), false);
    assert.equal(await writeClipboardFilePaths(['   ', ''], { platform: 'darwin', execFile }), false);
    assert.equal(await writeClipboardImageFile('   ', { platform: 'darwin', execFile }), false);
    assert.equal(called, false);
  }

  // macOS writeClipboardFilePaths passes paths strictly via argv
  let capturedCmd = '';
  let capturedArgs = [];
  const okFiles = await writeClipboardFilePaths(['/tmp/shot.png', '  /tmp/notes.md  '], {
    platform: 'darwin',
    execFile: async (cmd, args) => {
      capturedCmd = cmd;
      capturedArgs = args;
      return { stdout: 'OK\n' };
    },
  });
  assert.equal(okFiles, true);
  assert.equal(capturedCmd, 'osascript');
  assert.deepEqual(capturedArgs.slice(0, 3), ['-l', 'JavaScript', '-e']);
  assert.ok(capturedArgs[3].includes('fileURLWithPath'));
  assert.ok(capturedArgs[3].includes('writeObjects'));
  assert.ok(capturedArgs[3].includes('pb.clearContents;'), 'JXA must access pb.clearContents as a property');
  assert.ok(!capturedArgs[3].includes('pb.clearContents()'), 'JXA must NOT invoke pb.clearContents()');
  assert.deepEqual(capturedArgs.slice(4), ['/tmp/shot.png', '/tmp/notes.md']);

  assert.equal(
    await writeClipboardFilePaths(['/tmp/a.md'], { platform: 'darwin', execFile: async () => ({ stdout: 'ERR:write_objects_failed\n' }) }),
    false
  );
  assert.equal(
    await writeClipboardFilePaths(['/tmp/a.md'], { platform: 'darwin', execFile: async () => { throw new Error('osascript failed'); } }),
    false
  );

  // macOS writeClipboardImageFile passes path strictly via argv
  capturedCmd = '';
  capturedArgs = [];
  const okImg = await writeClipboardImageFile('/tmp/shot.png', {
    platform: 'darwin',
    execFile: async (cmd, args) => {
      capturedCmd = cmd;
      capturedArgs = args;
      return { stdout: 'OK\n' };
    },
  });
  assert.equal(okImg, true);
  assert.equal(capturedCmd, 'osascript');
  assert.deepEqual(capturedArgs.slice(0, 3), ['-l', 'JavaScript', '-e']);
  assert.ok(capturedArgs[3].includes('NSPasteboardTypePNG'));
  assert.ok(capturedArgs[3].includes('pb.clearContents;'), 'JXA must access pb.clearContents as a property');
  assert.ok(!capturedArgs[3].includes('pb.clearContents()'), 'JXA must NOT invoke pb.clearContents()');
  assert.deepEqual(capturedArgs.slice(4), ['/tmp/shot.png']);

  assert.equal(
    await writeClipboardImageFile('/tmp/shot.png', { platform: 'darwin', execFile: async () => ({ stdout: 'ERR:read_failed\n' }) }),
    false
  );
  assert.equal(
    await writeClipboardImageFile('/tmp/shot.png', { platform: 'darwin', execFile: async () => { throw new Error('osascript failed'); } }),
    false
  );
});

test('hud.html and hud.js expose Partner Skill cold-start controls and pass lifecycle fields safely', () => {
  const html = fs.readFileSync(path.join(HUD_DIR, 'hud.html'), 'utf8');
  const ast = parseHtmlToAst(html);
  const ids = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.attrs && node.attrs.id) ids.add(node.attrs.id);
    if (Array.isArray(node.children)) node.children.forEach(walk);
  };
  walk(ast);

  for (const id of [
    'ag-skill-wrap',
    'ag-skill-pill-group',
    'ag-skill-main-btn',
    'ag-skill-menu-btn',
    'ag-skill-popover',
    'ag-skill-name-input',
    'ag-skill-save-btn',
    'ag-skill-init-btn',
    'ag-skill-act-sync',
    'ag-skill-act-distill',
    'ag-skill-act-handoff',
    'ag-skill-act-rename',
    'ag-skill-act-unbind',
  ]) {
    assert.ok(ids.has(id), `Expected Partner Skill DOM id in hud.html AST: ${id}`);
  }
  assert.equal(ids.has('ag-skill-act-calibrate'), false, 'ag-skill-act-calibrate must be merged into ag-skill-act-sync');
  assert.equal(ids.has('ag-skill-act-reinit'), false, 'ag-skill-act-reinit must be merged into ag-skill-act-sync');

  const js = fs.readFileSync(path.join(HUD_DIR, 'hud.js'), 'utf8');
  const handleSendMatch = js.match(/async function handleSend\(\)\s*\{([\s\S]*?)\n  \}\n\n  async function handleHarvest/);
  assert.ok(handleSendMatch, 'handleSend -> handleHarvest boundary must stay intact');
  const body = handleSendMatch[1];
  assert.ok(body.includes('partnerSkill: draftPartnerSkill'));
  assert.ok(body.includes('usePartnerSkill: draftUsePartnerSkill'));
  assert.ok(body.includes('includeRepoBootstrap: draftIncludeRepoBootstrap'));
  assert.ok(body.includes('includeGitPulse: draftIncludeGitPulse'));
  assert.ok(body.includes('setSkillPopoverOpen(false)'));
  assert.ok(js.includes('state.usePartnerSkill || state.partnerSkillColdStarted'));
  assert.ok(js.includes("rpc('setPartnerSkill'"));
  assert.ok(js.includes("rpc('setColdStartDismissed'"));

  // Verify Golden 4-file pack, consolidated sync branch, no body @mention dedupe trap, and handoff switch
  assert.ok(js.includes("state.workspaceFiles.push('specs/README.md')"), 'attachSkillArchitectureContext must append specs/README.md when hasSpecsReadme is true');
  assert.ok(js.includes("prefillSkillLifecyclePrompt('sync')"), '#ag-skill-act-sync must route to sync mode');

  const initBranch = js.match(/if \(kind === 'init'\) \{([\s\S]*?)\n    \} else if \(kind === 'sync'\)/);
  assert.ok(initBranch, 'init branch missing in prefillSkillLifecyclePrompt');
  assert.ok(initBranch[1].includes('state.usePartnerSkill = false'), 'first-time init must NOT prefix nonexistent @<skillName>');
  assert.equal(initBranch[1].includes('四层目录分层'), false, 'init must not hardcode four-layer topology');
  assert.ok(initBranch[1].includes('120~150'), 'init must guide 120~150 line budget');
  assert.ok(initBranch[1].includes('80 字以内'), 'init must enforce <= 80-char explicit-only description');
  assert.ok(initBranch[1].includes('被动记忆技能，仅限显式点名调用'), 'init must embed passive explicit-only description wording');
  assert.ok(initBranch[1].includes('双屏二阶段协作规约'), 'init must include dual-pane two-phase convention');

  const syncBranch = js.match(/else if \(kind === 'sync'\) \{([\s\S]*?)\n    \} else if \(kind === 'distill'\)/);
  assert.ok(syncBranch, 'sync branch missing in prefillSkillLifecyclePrompt');
  assert.ok(syncBranch[1].includes('state.usePartnerSkill = true'), 'sync must prefix @<skillName>');
  assert.ok(syncBranch[1].includes('从 0 创建') && syncBranch[1].includes('原地覆盖校准'), 'sync must cover both 0-to-1 creation and existing calibration');
  assert.ok(syncBranch[1].includes('80 字以内'), 'sync must enforce <= 80-char explicit-only description');
  assert.ok(syncBranch[1].includes('保留旧版独有实战 Gotchas'), 'sync must preserve existing unique Gotchas');
  assert.ok(syncBranch[1].includes('请勿把提交流水'), 'sync must forbid copying git commit logs into SKILL.md');
  const syncBodyWithoutBacktickMentions = syncBranch[1].replace(/\\`@\$\\{skillName\\}\\`|\\`@\$\{skillName\}\\`/g, '');
  assert.equal(syncBodyWithoutBacktickMentions.includes('@${skillName}'), false, 'sync body must only mention @${skillName} inside backticks so sender still prepends top-level @');

  const distillBranch = js.match(/else if \(kind === 'distill'\) \{([\s\S]*?)\n    \} else if \(kind === 'handoff'\)/);
  assert.ok(distillBranch, 'distill branch missing in prefillSkillLifecyclePrompt');
  assert.ok(distillBranch[1].includes('state.usePartnerSkill = true'), 'distill must prefix @<skillName>');
  assert.ok(distillBranch[1].includes('保持 frontmatter'), 'distill must lock frontmatter description against keyword drift');
  assert.equal(distillBranch[1].includes('- 我在下面补一句：'), false, 'distill must not leave dangling colon line');
  assert.ok(distillBranch[1].includes('\\n`;'), 'distill must end with trailing newline for cursor placement');
  assert.equal(distillBranch[1].includes('@${skillName}'), false, 'distill body must not contain @${skillName}');

  const handoffBranch = js.match(/else if \(kind === 'handoff'\) \{([\s\S]*?)\n    \}\n    setSkillPopoverOpen/);
  assert.ok(handoffBranch, 'handoff branch missing in prefillSkillLifecyclePrompt');
  assert.ok(handoffBranch[1].includes('state.usePartnerSkill = false'), 'handoff must NOT auto-prefix @<skillName> in a long dying session');
  assert.ok(handoffBranch[1].includes('\\`@${skillName}\\`'), 'handoff must keep literal @${skillName} in starter-line clause');

  assert.ok(js.includes("function refIconForPath(relPath)") && js.includes("startsWith('brain://') ? '🧠'"), 'hud.js must visually distinguish brain:// artifact chips');
});

test('triggerOsMoveTo validates coordinates, enforces guards, posts mouse-moved only, and maps accessibility errors', async () => {
  for (const plat of ['linux', 'win32']) {
    let called = false;
    const res = await triggerOsMoveTo({
      x: 500,
      y: 300,
      platform: plat,
      execFile: async () => { called = true; return { stdout: 'OK:Antigravity\n' }; },
    });
    assert.equal(called, false);
    assert.deepEqual(res, {
      ok: false,
      reason: 'unsupported_platform',
      frontmostApp: '',
      needsAccessibilityPermission: false,
    });
  }

  for (const bad of [{ x: NaN, y: 100 }, { x: 100, y: Infinity }]) {
    let called = false;
    const res = await triggerOsMoveTo({
      ...bad,
      platform: 'darwin',
      execFile: async () => { called = true; return { stdout: 'OK:Antigravity\n' }; },
    });
    assert.equal(called, false);
    assert.equal(res.reason, 'invalid_coordinates');
  }

  let capturedArgs = [];
  const okRes = await triggerOsMoveTo({
    x: 612.4,
    y: 444.8,
    allowedApps: ['Antigravity'],
    platform: 'darwin',
    execFile: async (cmd, args) => {
      assert.equal(cmd, 'osascript');
      capturedArgs = args;
      return { stdout: 'OK:Antigravity\n' };
    },
  });
  assert.deepEqual(capturedArgs.slice(0, 3), ['-l', 'JavaScript', '-e']);
  const jxa = capturedArgs[3];
  assert.ok(jxa.includes('kCGEventMouseMoved'));
  assert.ok(!jxa.includes('kCGEventLeftMouseDown'), 'triggerOsMoveTo must NOT post mouse down');
  assert.ok(!jxa.includes('kCGEventLeftMouseUp'), 'triggerOsMoveTo must NOT post mouse up');
  assert.ok(jxa.includes('delay(0.012)') && !jxa.includes('app.delay('), 'JXA must use global delay()');
  assert.deepEqual(capturedArgs.slice(4), ['612', '445', 'Antigravity']);
  assert.deepEqual(okRes, {
    ok: true,
    reason: 'moved',
    frontmostApp: 'Antigravity',
    method: 'os_cgevent_move',
    needsAccessibilityPermission: false,
  });

  assert.equal((await triggerOsMoveTo({ x: 10, y: 10, platform: 'darwin', execFile: async () => ({ stdout: 'NOT_FRONTMOST:Safari\n' }) })).reason, 'not_frontmost');
  assert.equal((await triggerOsMoveTo({ x: 10, y: 10, platform: 'darwin', execFile: async () => ({ stdout: 'OUT_OF_BOUNDS:Antigravity\n' }) })).reason, 'out_of_bounds');
  const denied = await triggerOsMoveTo({ x: 10, y: 10, platform: 'darwin', execFile: async () => ({ stdout: 'ACCESSIBILITY_DENIED\n' }) });
  assert.equal(denied.reason, 'accessibility_denied');
  assert.equal(denied.needsAccessibilityPermission, true);
});

test('triggerOsKeyCode validates keyCode, supports modifiers, enforces frontmost guard, and maps accessibility errors', async () => {
  for (const plat of ['linux', 'win32']) {
    let called = false;
    const res = await triggerOsKeyCode({
      keyCode: 36,
      platform: plat,
      execFile: async () => { called = true; return { stdout: 'OK:Antigravity\n' }; },
    });
    assert.equal(called, false);
    assert.equal(res.reason, 'unsupported_platform');
  }

  for (const badCode of [-1, 128, 999, NaN, 12.5]) {
    let called = false;
    const res = await triggerOsKeyCode({
      keyCode: badCode,
      platform: 'darwin',
      execFile: async () => { called = true; return { stdout: 'OK:Antigravity\n' }; },
    });
    assert.equal(called, false);
    assert.equal(res.reason, 'invalid_key_code');
  }

  // Return (36) without modifiers
  let returnScript = '';
  const returnRes = await triggerOsKeyCode({
    keyCode: 36,
    allowedApps: ['Antigravity'],
    platform: 'darwin',
    execFile: async (cmd, args) => {
      assert.equal(cmd, 'osascript');
      returnScript = args[1];
      assert.deepEqual(args.slice(2), ['Antigravity']);
      return { stdout: 'OK:Antigravity\n' };
    },
  });
  assert.ok(returnScript.includes('key code 36\n'));
  assert.ok(!returnScript.includes('using {'));
  assert.deepEqual(returnRes, {
    ok: true,
    reason: 'key_sent',
    frontmostApp: 'Antigravity',
    method: 'os_key_code',
    keyCode: 36,
    needsAccessibilityPermission: false,
  });

  // Escape (53) + modifier whitelist
  let modScript = '';
  const modRes = await triggerOsKeyCode({
    keyCode: 53,
    modifiers: ['command', 'Shift', 'invalid_mod', 'command'],
    allowedApps: ['Antigravity'],
    platform: 'darwin',
    execFile: async (_cmd, args) => {
      modScript = args[1];
      return { stdout: 'OK:Antigravity\n' };
    },
  });
  assert.equal(modRes.ok, true);
  assert.ok(modScript.includes('key code 53 using {command down, shift down}'));

  assert.equal((await triggerOsKeyCode({ keyCode: 53, platform: 'darwin', execFile: async () => ({ stdout: 'NOT_FRONTMOST:Finder\n' }) })).reason, 'not_frontmost');
  const denied = await triggerOsKeyCode({
    keyCode: 53,
    platform: 'darwin',
    execFile: async () => {
      const err = new Error('osascript (-1719) assistive access');
      err.stderr = err.message;
      throw err;
    },
  });
  assert.equal(denied.reason, 'accessibility_denied');
  assert.equal(denied.needsAccessibilityPermission, true);
});

test('hud.js passes viewportOrigin for harvestLatest and newChat RPCs', () => {
  const js = fs.readFileSync(path.join(HUD_DIR, 'hud.js'), 'utf8');
  assert.match(js, /rpc\('harvestLatest',\s*\{[\s\S]*?viewportOrigin:\s*getViewportOriginSnapshot\(\)/);
  assert.match(js, /rpc\('newChat',\s*\{[\s\S]*?viewportOrigin:\s*getViewportOriginSnapshot\(\)/);
});

test('hud.js defines isGeminiComposerFocused and skips redundant clickPoint when composer is already focused', () => {
  const js = fs.readFileSync(path.join(HUD_DIR, 'hud.js'), 'utf8');
  assert.ok(js.includes('function isGeminiComposerFocused()'), 'hud.js must define isGeminiComposerFocused()');
  const pasteFnMatch = js.match(/async function pasteIntoGeminiComposerViaOs\([\s\S]*?\n  \}/);
  assert.ok(pasteFnMatch, 'pasteIntoGeminiComposerViaOs not found in hud.js');
  const body = pasteFnMatch[0];
  assert.ok(body.includes('const alreadyFocused = isGeminiComposerFocused();'), 'must check composer focus before OS paste');
  assert.ok(body.includes('const usedClickPoint = alreadyFocused ? null : clickPoint;'), 'must omit clickPoint when already focused');
  assert.ok(body.includes('if (alreadyFocused && clickPoint)'), 'must support one-shot clickPoint retry when focused paste fails verification');
});

test('checkAccessibilityPermission and requestAccessibilityPermission handle platform branches and TCC calls', async () => {
  // Non-darwin platforms must not invoke osascript or open
  for (const plat of ['linux', 'win32']) {
    let called = false;
    const execFile = async () => { called = true; return { stdout: 'true\n' }; };
    assert.deepEqual(await checkAccessibilityPermission({ platform: plat, execFile }), { supported: false, trusted: false });
    assert.deepEqual(await requestAccessibilityPermission({ platform: plat, execFile }), { supported: false, trusted: false, openedSettings: false });
    assert.equal(called, false);
  }

  // Darwin trusted=true & trusted=false & error handling
  assert.deepEqual(
    await checkAccessibilityPermission({
      platform: 'darwin',
      execFile: async (cmd, args) => {
        assert.equal(cmd, 'osascript');
        assert.ok(args[3].includes('AXIsProcessTrusted'));
        return { stdout: 'true\n' };
      },
    }),
    { supported: true, trusted: true }
  );
  assert.deepEqual(
    await checkAccessibilityPermission({ platform: 'darwin', execFile: async () => ({ stdout: 'false\n' }) }),
    { supported: true, trusted: false }
  );
  assert.deepEqual(
    await checkAccessibilityPermission({ platform: 'darwin', execFile: async () => { throw new Error('boom'); } }),
    { supported: true, trusted: false }
  );

  // requestAccessibilityPermission calls AXIsProcessTrustedWithOptions(true) and opens System Settings
  const calls = [];
  const reqRes = await requestAccessibilityPermission({
    platform: 'darwin',
    execFile: async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'osascript') {
        assert.ok(args[3].includes('AXIsProcessTrustedWithOptions'));
        assert.ok(args[3].includes('kAXTrustedCheckOptionPrompt'));
        return { stdout: 'false\n' };
      }
      return { stdout: '' };
    },
  });
  assert.deepEqual(reqRes, { supported: true, trusted: false, openedSettings: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].cmd, 'open');
  assert.ok(calls[1].args[0].includes('Privacy_Accessibility'));
});

test('hud.html and hud.js implement four-touchpoint non-dismissible accessibility guard', () => {
  const html = fs.readFileSync(path.join(HUD_DIR, 'hud.html'), 'utf8');
  const js = fs.readFileSync(path.join(HUD_DIR, 'hud.js'), 'utf8');

  // Touchpoint 1: pill-bar badge
  assert.ok(html.includes('id="ag-a11y-pill-badge"'), 'hud.html must include pill-bar accessibility badge');
  assert.ok(html.includes('⚠️ 缺辅助权限'), 'badge must label missing accessibility permission');

  // Touchpoint 2: non-dismissible drawer banner + degraded button label
  assert.ok(html.includes('id="ag-a11y-banner"'), 'hud.html must include drawer accessibility banner');
  assert.ok(html.includes('id="ag-a11y-auth-btn"'), 'banner must include one-click authorize button');
  assert.ok(html.includes('id="ag-a11y-recheck-btn"'), 'banner must include recheck button');
  const bannerBlock = html.match(/<div class="ag-a11y-banner"[\s\S]*?<\/div>\s*\n\s*<!-- 第 2 层/);
  assert.ok(bannerBlock, 'banner block missing');
  assert.equal(/close|dismiss|忽略|不再提示/i.test(bannerBlock[0]), false, 'banner must NOT offer dismiss/ignore button');
  assert.ok(js.includes("'⚠️ 兼容填入'"), 'hud.js must switch send label to degraded warning when untrusted');

  // Touchpoint 3: 7s warning toast on degraded fills
  assert.ok(js.includes('DEGRADED_A11Y_TOAST') && js.includes('7000'), 'hud.js must show 7000ms warning toast on degraded fill');
  assert.ok(js.includes("degradedReason === 'accessibility_untrusted'"), 'hud.js must check accessibility_untrusted degradation');

  // Touchpoint 4: subpill attribution & auth button
  assert.ok(html.includes('id="ag-subpill-auth"'), 'hud.html must include subpill quick authorize button');
  assert.ok(js.includes('疑似缺辅助权限触发风控'), 'hud.js subpill must attribute warning/recovery to missing accessibility');

  // Auto-recheck on visibilitychange & focus
  assert.ok(js.includes('forceRefreshAccessibility: true'), 'hud.js must force-refresh accessibility on recheck/focus');
  assert.ok(js.includes("window.addEventListener('focus'"), 'hud.js must recheck accessibility on window focus');
  assert.ok(js.includes('handleRequestAccessibility'), 'hud.js must define handleRequestAccessibility');
});

test('hud.js preserves popover scroll position on checkbox toggle and allows text-free context-only send', () => {
  const js = fs.readFileSync(path.join(HUD_DIR, 'hud.js'), 'utf8');
  assert.ok(js.includes('function preserveScrollTops(elements, fn)'), 'hud.js must define preserveScrollTops');
  assert.ok(js.includes('toggleRefAttachment(item, { skipWsRefRebuild: true })'), 'checkbox inside wsRefList must skip rebuilding wsRefList');
  assert.ok(js.includes('if (!options || !options.skipWsRefRebuild)'), 'syncRefAttachmentViews must honor skipWsRefRebuild');
  assert.ok(js.includes('preserveScrollTops([wsRefList, workspacePopover]'), 'renderWsRefSection must preserve scrollTop');
  assert.ok(js.includes('preserveScrollTops([wsFileList, workspacePopover]'), 'renderWorkspaceCandidates must preserve scrollTop');
  assert.ok(js.includes('preserveScrollTops([tpList]'), 'renderTurnPicker must preserve scrollTop');

  const sendMatch = js.match(/async function handleSend\(\) \{([\s\S]*?)async function handleHarvest\(\)/);
  assert.ok(sendMatch, 'handleSend block missing');
  assert.ok(sendMatch[1].includes('const hasContext = Boolean('), 'handleSend must check hasContext');
  assert.ok(sendMatch[1].includes('!hasRefFiles && !hasContext'), 'handleSend must allow text-free log-only sends');
});
