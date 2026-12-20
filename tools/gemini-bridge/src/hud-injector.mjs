import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const HUD_DIR = path.resolve(__dirname, '../hud');

const boundPages = new WeakSet();
const injectedPages = new WeakSet();

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

function decodeEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parseAttributes(attrStr) {
  const attrs = {};
  const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(attrStr)) !== null) {
    const key = match[1];
    const val = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[key] = decodeEntities(val);
  }
  return attrs;
}

/**
 * Lightweight Node-side HTML -> JSON DOM AST parser.
 * Allows hud.js to build the entire Shadow DOM using createElement/createTextNode,
 * completely bypassing Trusted Types restrictions on gemini.google.com.
 */
export function parseHtmlToAst(html) {
  const cleaned = String(html || '').replace(/<!--[\s\S]*?-->/g, '');
  const root = { type: 'element', tag: 'div', attrs: {}, children: [] };
  const stack = [root];
  const tokenRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>|([^<]+)/g;

  let match;
  while ((match = tokenRe.exec(cleaned)) !== null) {
    if (match[4] !== undefined) {
      const text = decodeEntities(match[4]);
      if (text.trim().length > 0) {
        stack[stack.length - 1].children.push({ type: 'text', text: text.replace(/\s+/g, ' ') });
      }
      continue;
    }

    const full = match[0];
    const tag = match[1].toLowerCase();
    const attrStr = match[2] || '';
    const selfClosing = match[3] === '/' || VOID_TAGS.has(tag);

    if (full.startsWith('</')) {
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    // Disallow script tags in AST for safety
    if (tag === 'script') continue;

    const node = {
      type: 'element',
      tag,
      attrs: parseAttributes(attrStr),
      children: [],
    };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root.children.length === 1 ? root.children[0] : root;
}

export function loadHudBundle(options = {}) {
  const html = fs.readFileSync(path.join(HUD_DIR, 'hud.html'), 'utf8');
  const css = fs.readFileSync(path.join(HUD_DIR, 'hud.css'), 'utf8');
  const js = fs.readFileSync(path.join(HUD_DIR, 'hud.js'), 'utf8').trim();
  const ast = parseHtmlToAst(html);
  return {
    ast,
    css,
    js,
    intentModes: options.intentModes || [],
    topOffsetTargets: options.topOffsetTargets || [],
    offsetSelectors: options.offsetSelectors || null,
  };
}

function buildInitSource(bundle, initialState) {
  const payload = JSON.stringify({
    ast: bundle.ast,
    css: bundle.css,
    intentModes: bundle.intentModes,
    topOffsetTargets: bundle.topOffsetTargets,
    offsetSelectors: bundle.offsetSelectors,
    initialState,
  });
  return `(() => {
    const run = () => {
      if (!/^https:\\/\\/gemini\\.google\\.com(\\/|$)/i.test(location.href)) return;
      if (document.documentElement) {
        (${bundle.js})(${payload});
      }
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', run, { once: true });
    } else {
      run();
    }
  })();`;
}

/**
 * Exposes the per-page RPC binding strictly on verified Gemini pages only.
 * Never touches BrowserContext or host Antigravity workbench pages.
 */
export async function ensureHudBindingOnPage(page, handlers) {
  if (!page || page.isClosed()) return false;
  if (!/^https:\/\/gemini\.google\.com(\/|$)/i.test(page.url())) return false;
  if (boundPages.has(page)) return true;
  if (!handlers || typeof handlers !== 'object') return false;
  try {
    await page.exposeBinding('__agBridgeCall', async ({ page: boundPage }, action, data) => {
      const fn = handlers[action];
      if (typeof fn !== 'function') {
        throw new Error(`Unknown bridge action: ${action}`);
      }
      return await fn({ page: boundPage || page, data: data || {} });
    });
    boundPages.add(page);
    return true;
  } catch (err) {
    if (/already registered/i.test(err?.message || '')) {
      boundPages.add(page);
      return true;
    }
    return false;
  }
}

/**
 * Returns true if the Shadow DOM HUD root is already mounted on the given Gemini page.
 */
export async function isHudMounted(page) {
  if (!page || page.isClosed()) return false;
  if (!/^https:\/\/gemini\.google\.com(\/|$)/i.test(page.url())) return false;
  try {
    return Boolean(await page.evaluate(() => Boolean(document.getElementById('ag-gemini-bridge-root'))));
  } catch {
    return false;
  }
}

/**
 * Injects the HUD immediately into an already-loaded Gemini page (safe to call repeatedly).
 */
export async function ensureHudOnPage(page, { bundle, initialState, handlers } = {}) {
  if (!page || page.isClosed()) return false;
  if (!/^https:\/\/gemini\.google\.com(\/|$)/i.test(page.url())) return false;
  try {
    if (handlers) {
      await ensureHudBindingOnPage(page, handlers);
    }
    const initSource = buildInitSource(bundle, initialState);
    await page.evaluate(initSource);
    injectedPages.add(page);
    return true;
  } catch {
    return false;
  }
}

/**
 * Pushes updated bridge state into the mounted HUD on a page without re-rendering DOM.
 */
export async function pushStateUpdate(page, nextState) {
  if (!page || page.isClosed()) return false;
  if (!/^https:\/\/gemini\.google\.com(\/|$)/i.test(page.url())) return false;
  try {
    await page.evaluate((s) => {
      if (typeof window.__agHudUpdateState === 'function') {
        window.__agHudUpdateState(s);
      }
    }, nextState);
    return true;
  } catch {
    return false;
  }
}

/**
 * Pushes a live stage progress update into the mounted HUD (button label + floating toast).
 */
export async function pushProgress(page, text, kind = 'info') {
  if (!page || page.isClosed()) return false;
  if (!/^https:\/\/gemini\.google\.com(\/|$)/i.test(page.url())) return false;
  try {
    await page.evaluate(({ message, k }) => {
      if (typeof window.__agHudShowProgress === 'function') {
        window.__agHudShowProgress(message, k);
      }
    }, { message: text, k: kind });
    return true;
  } catch {
    return false;
  }
}
