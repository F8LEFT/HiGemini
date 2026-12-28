import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { computeSplitRects, getScreenWorkArea, tileWindows } from './window-tiler.mjs';
import { getGlobalBridgePaths } from './session-store.mjs';

export const CDP_CONNECT_OPTIONS = Object.freeze({ noDefaults: true });

/**
 * Probes a local CDP endpoint (/json/version) with a strict timeout.
 */
export function probeCdp(host = '127.0.0.1', port = 19222, timeoutMs = 800) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = http.get(
      { host, port, path: '/json/version', timeout: timeoutMs },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            finish({ ok: false, statusCode: res.statusCode });
            return;
          }
          try {
            const info = JSON.parse(body);
            finish({
              ok: true,
              endpoint: `http://${host}:${port}`,
              wsUrl: info.webSocketDebuggerUrl || '',
              browser: info.Browser || '',
            });
          } catch {
            finish({ ok: false, error: 'Invalid JSON from /json/version' });
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      finish({ ok: false, error: 'Timeout' });
    });
    req.on('error', (err) => {
      finish({ ok: false, error: err.message });
    });
  });
}

function commandExists(cmd) {
  try {
    const checker = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(checker, [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out.split(/\r?\n/)[0] || '';
  } catch {
    return '';
  }
}

/**
 * Finds an installed Google Chrome or Microsoft Edge binary on the host machine.
 * Zero browser binary download required.
 */
export function findChromiumBinary(platform = process.platform) {
  if (process.env.GEMINI_BRIDGE_CHROME_PATH && fs.existsSync(process.env.GEMINI_BRIDGE_CHROME_PATH)) {
    return process.env.GEMINI_BRIDGE_CHROME_PATH;
  }

  if (platform === 'darwin') {
    const candidates = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      `${process.env.HOME || ''}/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`,
      `${process.env.HOME || ''}/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`,
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
    return candidates.find((p) => p && fs.existsSync(p)) || '';
  }

  if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const candidates = [
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
    return candidates.find((p) => p && fs.existsSync(p)) || '';
  }

  // Linux
  for (const bin of ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'chromium', 'chromium-browser']) {
    const resolved = commandExists(bin);
    if (resolved) return resolved;
  }
  return '';
}

/**
 * Resolves the Mode B Chrome App userDataDir.
 * Always unifies default/legacy workspace-local paths onto the global singleton profile
 * directory (`~/.gemini/hi-gemini/chrome-profile`) so users never re-login across repos.
 */
export function resolveModeBProfileDir(config, workspaceRoot = '') {
  const raw = String(config?.modeB?.profileDir || '').trim().replace(/\\/g, '/');
  const globalProfile = getGlobalBridgePaths().chromeProfileDir;
  if (
    !raw
    || raw === '.antigravity/bridge/chrome-profile'
    || raw === '~/.gemini/hi-gemini/chrome-profile'
  ) {
    return globalProfile;
  }
  if (raw.startsWith('~/')) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return path.isAbsolute(raw) ? raw : path.resolve(workspaceRoot || process.cwd(), raw);
}

/**
 * Builds native process launch args for Mode B (--app standalone window).
 * Intentionally avoids `--enable-automation` to prevent Google login blocks.
 */
export function buildModeBSpawnArgs(config, workspaceRoot, workArea = null) {
  const modeB = config.modeB;
  const profileDir = resolveModeBProfileDir(config, workspaceRoot);

  const args = [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${modeB.port}`,
    '--remote-debugging-address=127.0.0.1',
    `--app=${modeB.appUrl}`,
    '--no-first-run',
    '--no-default-browser-check',
  ];

  if (workArea) {
    const { right } = computeSplitRects(
      workArea,
      config.tiling?.leftRatio ?? 0.55,
      config.tiling?.rightRatio ?? 0.45
    );
    args.push(`--window-position=${right.x},${right.y}`);
    args.push(`--window-size=${right.w},${right.h}`);
  }

  return args;
}

export function isGeminiUrl(url) {
  return typeof url === 'string' && /^https?:\/\/gemini\.google\.com(\/|$)/i.test(url);
}

/**
 * Extracts the active conversationId from a local Antigravity workbench URL
 * (e.g. `http://127.0.0.1:55515/c/<uuid>?project=...`). Rejects external domains.
 */
export function extractConversationIdFromAntigravityUrl(url) {
  if (typeof url !== 'string') return '';
  const match = url.match(/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/c\/([a-zA-Z0-9_-]{8,64})(?:[/?#]|$)/i);
  return match ? match[1] : '';
}

/**
 * Extracts the workspace folder name from an Antigravity workbench page title
 * (e.g. `"Antigravity Gemini Bridge Spec - HiGemini - Antigravity"` -> `"HiGemini"`).
 */
export function extractWorkspaceNameFromAntigravityTitle(title) {
  if (typeof title !== 'string') return '';
  const parts = title.split(' - ').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 3 && /^antigravity$/i.test(parts[parts.length - 1])) {
    return parts[parts.length - 2];
  }
  return '';
}

/**
 * Queries Mode A CDP `/json/list` to detect the currently visible Antigravity conversation
 * in real time, even before any user prompt/hook fires in that conversation.
 */
export function detectLiveAntigravityConversation(host = '127.0.0.1', port = 19222, timeoutMs = 500) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = http.get(
      { host, port, path: '/json/list', timeout: timeoutMs },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            finish(null);
            return;
          }
          try {
            const list = JSON.parse(body);
            if (!Array.isArray(list)) {
              finish(null);
              return;
            }
            for (const target of list) {
              if (!target || target.type !== 'page') continue;
              const conversationId = extractConversationIdFromAntigravityUrl(target.url || '');
              if (conversationId) {
                finish({
                  conversationId,
                  title: String(target.title || ''),
                  workspaceName: extractWorkspaceNameFromAntigravityTitle(target.title || ''),
                  url: String(target.url || ''),
                });
                return;
              }
            }
            finish(null);
          } catch {
            finish(null);
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      finish(null);
    });
    req.on('error', () => finish(null));
  });
}

function isGoogleLoginUrl(url) {
  return typeof url === 'string' && /^https?:\/\/accounts\.google\.com(\/|$)/i.test(url);
}

/**
 * Returns true only for local Antigravity workbench pages (excluding Gemini tabs,
 * Google login, Electron splash/backdrop data URLs, about:blank, and external web tabs).
 */
export function isAntigravityWorkbenchUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  if (isGeminiUrl(url) || isGoogleLoginUrl(url)) return false;
  if (/^(?:about|data|blob|devtools|chrome|chrome-extension|edge):/i.test(url)) return false;
  if (extractConversationIdFromAntigravityUrl(url)) return true;
  if (/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(url)) return true;
  if (/^(?:vscode-file|file):\/\//i.test(url)) return true;
  return false;
}

/**
 * Filters and ranks open CDP pages to find the Antigravity workbench page(s).
 * Prioritizes exact conversationId match > any /c/<id> workbench > vscode-file/file > localhost.
 */
export function rankAntigravityPages(pages = [], options = {}) {
  const targetConvId = typeof options?.conversationId === 'string' ? options.conversationId.trim() : '';
  const preferredPage = options?.preferredPage || null;
  const seen = new Set();
  const scored = [];

  const list = Array.isArray(pages) ? pages : [];
  for (let idx = 0; idx < list.length; idx += 1) {
    const p = list[idx];
    if (!p || seen.has(p)) continue;
    if (typeof p.isClosed === 'function' && p.isClosed()) continue;
    seen.add(p);

    if (typeof p.url === 'function') {
      const url = p.url() || '';
      if (!isAntigravityWorkbenchUrl(url)) continue;
      const pageConvId = extractConversationIdFromAntigravityUrl(url);
      let score = 100;
      if (targetConvId && pageConvId === targetConvId) {
        score = 400;
      } else if (pageConvId) {
        score = 300;
      } else if (/^(?:vscode-file|file):\/\//i.test(url)) {
        score = 200;
      }
      if (p === preferredPage) score += 10;
      scored.push({ page: p, score, idx });
    } else if (p === preferredPage) {
      scored.push({ page: p, score: 50, idx });
    }
  }

  scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
  return scored.map((entry) => entry.page);
}

/**
 * Picks the highest-ranked open Antigravity workbench page, or null if none exist yet.
 */
export function pickAntigravityPage(pages = [], options = {}) {
  return rankAntigravityPages(pages, options)[0] || null;
}

async function waitForCdpReady(host, port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const probe = await probeCdp(host, port, 800);
    if (probe.ok) return probe;
    await new Promise((r) => setTimeout(r, 250));
  }
  return { ok: false, error: `Timed out waiting for CDP on ${host}:${port}` };
}

export function collectBrowserPages(browser) {
  const pages = [];
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      if (!page.isClosed()) pages.push(page);
    }
  }
  return pages;
}

/**
 * Resolves Mode A (built-in Antigravity CDP 19222).
 * When Mode A is unreachable and `allowAutoFallbackModeB` is false (default),
 * returns a clean `waiting_mode_a` standby state instead of silently spawning Chrome.
 */
export async function resolveModeAndConnect(config, workspaceRoot, options = {}) {
  const forcedMode = options.mode || null;
  const noTile = Boolean(options.noTile);
  const allowAutoFallback = options.allowAutoFallbackModeB ?? Boolean(config?.allowAutoFallbackModeB ?? false);

  // --- Attempt Mode A first ---
  if (forcedMode !== 'B') {
    const probeA = await probeCdp(
      config.modeA.host,
      config.modeA.port,
      config.modeA.probeTimeoutMs
    );
    if (probeA.ok) {
      const browser = await chromium.connectOverCDP(probeA.endpoint, CDP_CONNECT_OPTIONS);
      const contexts = browser.contexts();
      const defaultContext = contexts[0];
      if (!defaultContext) {
        throw new Error('Mode A connected to CDP, but no browser context was found.');
      }

      const pages = collectBrowserPages(browser);
      // In Electron (Antigravity 2.0), Target.createTarget (context.newPage()) is NOT supported.
      // Attach in standby mode when no Gemini tab is open yet; tabs opened natively will be picked up dynamically.
      const geminiPage = pages.find((p) => isGeminiUrl(p.url())) || null;
      const antigravityPage = pickAntigravityPage(pages);

      return {
        mode: 'A',
        modeLabel: 'Mode A (内置)',
        endpoint: probeA.endpoint,
        browser,
        context: geminiPage ? geminiPage.context() : defaultContext,
        geminiPage,
        antigravityPage,
        childProcess: null,
        tileResult: null,
      };
    }

    if (forcedMode === 'A') {
      throw new Error(
        `Mode A forced, but CDP port ${config.modeA.port} is not reachable. Start Antigravity with scripts/launch-antigravity-cdp.sh first.`
      );
    }

    if (!allowAutoFallback) {
      // If a Mode B window is already open, attach to it; otherwise stay in waiting_mode_a without spawning Chrome.
      const existingB = await probeCdp(config.modeB.host, config.modeB.port, 400);
      if (!existingB.ok) {
        return {
          mode: 'waiting_mode_a',
          modeLabel: `待开启 Mode A (${config.modeA.port})`,
          endpoint: '',
          browser: null,
          context: null,
          geminiPage: null,
          antigravityPage: null,
          childProcess: null,
          tileResult: null,
        };
      }
    }
  }

  // --- Fallback to Mode B (native Chrome/Edge --app window) ---
  let probeB = await probeCdp(config.modeB.host, config.modeB.port, 800);
  let childProcess = null;

  if (!probeB.ok) {
    const binary = findChromiumBinary();
    if (!binary) {
      throw new Error(
        'Mode B fallback failed: could not find Google Chrome or Microsoft Edge. Set GEMINI_BRIDGE_CHROME_PATH to your browser executable.'
      );
    }

    const profileDir = resolveModeBProfileDir(config, workspaceRoot);
    fs.mkdirSync(profileDir, { recursive: true });

    const workArea = await getScreenWorkArea();
    const args = buildModeBSpawnArgs(config, workspaceRoot, workArea);

    childProcess = spawn(binary, args, {
      detached: true,
      stdio: 'ignore',
    });
    childProcess.unref();

    probeB = await waitForCdpReady(
      config.modeB.host,
      config.modeB.port,
      config.modeB.startupTimeoutMs ?? 15000
    );
    if (!probeB.ok) {
      throw new Error(
        `Mode B Chrome App launched, but CDP port ${config.modeB.port} did not open in time: ${probeB.error}`
      );
    }
  }

  const browser = await chromium.connectOverCDP(probeB.endpoint, CDP_CONNECT_OPTIONS);
  const contexts = browser.contexts();
  const context = contexts[0];
  if (!context) {
    throw new Error('Mode B connected to CDP, but no browser context was found.');
  }

  let pages = collectBrowserPages(browser);
  let geminiPage =
    pages.find((p) => isGeminiUrl(p.url()) || isGoogleLoginUrl(p.url())) ||
    pages[0] ||
    null;

  if (!geminiPage) {
    geminiPage = await context.newPage();
    await geminiPage.goto(config.modeB.appUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
  }

  // Only auto-tile windows if explicitly opted in (prevents surprise macOS Accessibility permission prompts)
  let tileResult = null;
  if (!noTile && config.tiling?.enabled !== false && config.tiling?.autoOnLaunch === true) {
    await new Promise((r) => setTimeout(r, 800));
    tileResult = await tileWindows(config.tiling);
  }

  return {
    mode: 'B',
    modeLabel: 'Mode B (并排)',
    endpoint: probeB.endpoint,
    browser,
    context,
    geminiPage,
    antigravityPage: null,
    childProcess,
    tileResult,
  };
}
