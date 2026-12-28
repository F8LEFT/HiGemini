import fs from 'node:fs';
import path from 'node:path';
import {
  extractChatIdFromUrl,
  getGlobalBridgePaths,
  getGlobalSessionBinding,
  getSessionBinding,
  incrementGlobalSessionSendCount,
  incrementSessionSendCount,
  resolveEffectivePartnerSkill,
  setGlobalSessionBinding,
  setSessionBinding,
  writeSendDebugSnapshot,
  writeSendNetworkSnapshot,
} from './session-store.mjs';
import { formatTurnsForPrompt, readRecentTurns, resolveSessionBrainRoot, validateWorkspaceFileSandbox } from './transcript-parser.mjs';
import { createRepoBootstrapFile, createWorkspaceBundleFile } from './workspace-bundler.mjs';
import { sanitizeContextForWeb, stripZeroWidthChars } from './context-sanitizer.mjs';
import { loadWorkspaceSddManifest, normalizePartnerSkillName } from './sdd-manifest-schema.mjs';
import { triggerOsClickAt, triggerOsKeyCode, triggerOsMoveTo, triggerOsPasteShortcut, writeClipboardFilePaths, writeClipboardImageFile, writeClipboardText } from './clipboard-helper.mjs';

export function extractGeminiChatId(url) {
  return extractChatIdFromUrl(url);
}

/**
 * Decides whether sanitized recent development notes should be uploaded as a `.md`
 * attachment instead of being inlined into the main chat prompt.
 * When `threshold === 0`, any non-empty context (`turnCount > 0`) is always offloaded
 * as long as an attachment slot is available.
 */
export function shouldOffloadContextAsFile({
  transcriptLength = 0,
  turnCount = 0,
  threshold = 0,
  alreadyUsingFileChannel = false,
  hasSlot = true,
} = {}) {
  return Boolean(
    transcriptLength > 0
    && turnCount > 0
    && Number.isFinite(threshold)
    && threshold >= 0
    && (threshold === 0 || transcriptLength > threshold || alreadyUsingFileChannel)
    && hasSlot
  );
}

/**
 * Writes sanitized recent development notes to a temporary Markdown attachment
 * under `~/.gemini/hi-gemini/tmp/recent-dev-notes-<ts>.md` so long context stays
 * out of the main chat input box and keeps workspaces completely clean.
 */
export function createContextNotesFile(workspaceRoot, { content = '', turnCount = 0, now = Date.now() } = {}) {
  const clean = sanitizeContextForWeb(String(content || ''), { workspaceRoot });
  if (!clean) return null;
  const { tmpDir } = getGlobalBridgePaths();
  fs.mkdirSync(tmpDir, { recursive: true });
  const filename = `recent-dev-notes-${now}.md`;
  const filePath = path.join(tmpDir, filename);
  const heading = turnCount > 0 ? `# 近期开发背景记录（共 ${turnCount} 条）` : '# 近期开发背景记录';
  const body = `${heading}\n\n${clean}\n`;
  fs.writeFileSync(filePath, body, 'utf8');
  return {
    filePath,
    filename,
    size: Buffer.byteLength(body, 'utf8'),
    turnCount,
  };
}

function resolveIntentModeMeta(promptsConfig, intentModeId) {
  const modes = promptsConfig?.intentModes || [];
  return modes.find((m) => m.id === intentModeId) || null;
}

function resolveIntentModeLabel(promptsConfig, intentModeId) {
  const found = resolveIntentModeMeta(promptsConfig, intentModeId);
  return found ? found.shortLabel || found.label : intentModeId || '一般规划';
}

/**
 * Determines whether the prompt should append a preset directive suffix and whether
 * it represents a mid-session preset switch instead of a first turn or same-preset follow-up.
 */
export function resolveDirectiveMode(binding, intentModeId = 'none') {
  const raw = String(intentModeId || 'none').trim() || 'none';
  const currentPreset = raw.toLowerCase() === 'none' ? 'none' : raw;
  const lastSentPreset = typeof binding?.lastSentPreset === 'string' && binding.lastSentPreset.trim()
    ? binding.lastSentPreset.trim()
    : null;
  if (currentPreset === 'none') {
    return {
      shouldIncludeDirective: false,
      isPresetSwitch: false,
      lastSentPreset,
      currentPreset: 'none',
    };
  }
  if (!lastSentPreset || lastSentPreset === 'none') {
    return {
      shouldIncludeDirective: true,
      isPresetSwitch: false,
      lastSentPreset,
      currentPreset,
    };
  }
  if (lastSentPreset !== currentPreset) {
    return {
      shouldIncludeDirective: true,
      isPresetSwitch: true,
      lastSentPreset,
      currentPreset,
    };
  }
  return {
    shouldIncludeDirective: false,
    isPresetSwitch: false,
    lastSentPreset,
    currentPreset,
  };
}

/**
 * Builds gentle, first-person SDD manifest guidance clauses (Canvas prototype specs
 * and layer-ordered checklist hints) to weave naturally into the prompt suffix.
 */
export function buildManifestGuidanceSuffix({ intentModeId = 'none', geminiTool = '', manifest = null } = {}) {
  if (!manifest || typeof manifest !== 'object') return '';
  if (!intentModeId || String(intentModeId).trim().toLowerCase() === 'none') return '';
  const clauses = [];

  if (
    geminiTool === 'canvas'
    && (intentModeId === 'planning' || intentModeId === 'ui_review')
    && manifest.uiPrototype?.enabled === true
  ) {
    const ui = manifest.uiPrototype;
    const viewports = Array.isArray(ui.viewports) && ui.viewports.length > 0 ? ui.viewports.join(' / ') : '';
    const states = Array.isArray(ui.requiredStates) && ui.requiredStates.length > 0 ? ui.requiredStates.join('、') : '';
    const tokens = typeof ui.designTokensSummary === 'string' ? ui.designTokensSummary.trim() : '';
    const anti = Array.isArray(ui.antiPatterns) && ui.antiPatterns.length > 0 ? ui.antiPatterns.join('、') : '';
    const details = [];
    if (viewports) details.push(`覆盖 ${viewports} 视口`);
    if (states) details.push(`涵盖 ${states} 状态`);
    if (tokens) details.push(`视觉上参考「${tokens}」`);
    if (anti) details.push(`并避开 ${anti}`);
    clauses.push(
      `如果用 Canvas 构建可交互原型，希望能做成零后端依赖的单页预览（顶部带轻量方案/状态切换栏）${details.length > 0 ? `，${details.join('，')}` : ''}。`
    );
  }

  if (
    (intentModeId === 'planning' || intentModeId === 'architecture')
    && Array.isArray(manifest.executionWorkflow?.layerOrder)
    && manifest.executionWorkflow.layerOrder.length > 0
  ) {
    const order = manifest.executionWorkflow.layerOrder.join(' → ');
    clauses.push(`请严格聚焦本次问题实际涉及的模块，未触及的其他层级直接跳过，切勿为了完整性强行扩展上下游；仅当改动确实跨多个模块且需要输出【开发落地清单】时，再对实际触及的模块子集按本项目 ${order} 的依赖顺序排列。`);
  }

  return clauses.join('');
}

function escapePartnerSkillRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Prepends `@<partnerSkill>` to a prompt unless the exact standalone mention
 * already appears in the prompt body.
 */
export function prependPartnerSkillMention(promptText, partnerSkill) {
  const body = String(promptText || '');
  const skill = normalizePartnerSkillName(partnerSkill);
  if (!skill) return body;
  const escaped = escapePartnerSkillRegex(skill);
  const standaloneRe = new RegExp(
    `(^|[\\s([{"'（【「『,，;；:：])@${escaped}(?=$|[\\s)\\]}"'）】」』,，.。;；:：!?！？])`
  );
  if (standaloneRe.test(body)) {
    return body;
  }
  return body.trim().length > 0 ? `@${skill}\n\n${body}` : `@${skill}`;
}

/**
 * Renders either firstTurnTemplate or followUpTemplate from prompts.json.
 */
export function buildPrompt(promptsConfig, options = {}) {
  const {
    intentModeId = 'none',
    userInput = '',
    transcriptSummary = '',
    turnCount = 0,
    isFollowUp = false,
    isPresetSwitch = false,
    hasImageAttachments = false,
    includeDirective,
    geminiTool = '',
    manifest = null,
    contextAttachedFilename = '',
    partnerSkill = null,
    usePartnerSkill = false,
  } = options;

  const isFreeMode = !intentModeId || String(intentModeId).trim().toLowerCase() === 'none';
  const shouldIncludeDirective = isFreeMode
    ? false
    : (includeDirective !== undefined
        ? Boolean(includeDirective)
        : (!isFollowUp || Boolean(isPresetSwitch)));

  const template = shouldIncludeDirective
    ? promptsConfig.firstTurnTemplate
    : (promptsConfig.followUpTemplate || promptsConfig.firstTurnTemplate);

  const hasInlineContext = Boolean(
    !contextAttachedFilename
    && transcriptSummary
    && transcriptSummary.trim().length > 0
    && turnCount > 0
  );
  const modeMeta = resolveIntentModeMeta(promptsConfig, intentModeId);
  const modeLabel = modeMeta ? (modeMeta.shortLabel || modeMeta.label) : (intentModeId || '一般规划');
  let modeDirective = modeMeta && typeof modeMeta.modeDirective === 'string' ? modeMeta.modeDirective : '';
  if (intentModeId === 'ui_review' && hasImageAttachments && modeDirective) {
    modeDirective = modeDirective.replace('结合当前界面', '结合所附截图');
  }
  if (isPresetSwitch && modeDirective) {
    if (modeDirective.startsWith('这次想')) {
      modeDirective = `接下来想切到${modeLabel}视角，${modeDirective.slice('这次想'.length)}`;
    } else if (modeDirective.startsWith('这次遇到个')) {
      modeDirective = `接下来想切到${modeLabel}视角，遇到个${modeDirective.slice('这次遇到个'.length)}`;
    } else {
      modeDirective = `接下来想切到${modeLabel}视角：${modeDirective}`;
    }
  }
  const manifestGuidance = buildManifestGuidanceSuffix({ intentModeId, geminiTool, manifest });
  if (shouldIncludeDirective && manifestGuidance) {
    modeDirective = modeDirective ? `${modeDirective}${manifestGuidance}` : manifestGuidance;
  }
  const cleanUserInput = stripZeroWidthChars(String(userInput || '')).trim();
  const contextRefNote = `（我把近期 ${turnCount || '几'} 条相关的开发背景记录整理在了附件 \`${contextAttachedFilename}\` 里，供你参考。）`;
  const userSection = contextAttachedFilename
    ? (cleanUserInput
        ? `${cleanUserInput}\n\n${contextRefNote}`
        : (isFreeMode ? '' : contextRefNote))
    : cleanUserInput;

  let rendered = String(template || '');
  rendered = rendered.replace(
    /\{\{#IF_HAS_CONTEXT\}\}([\s\S]*?)\{\{\/IF_HAS_CONTEXT\}\}/g,
    (_, inner) => (hasInlineContext ? inner : '')
  );
  rendered = rendered
    .replace(/\{\{INTENT_MODE\}\}/g, modeLabel)
    .replace(/\{\{MODE_DIRECTIVE\}\}/g, modeDirective)
    .replace(/\{\{TURN_COUNT\}\}/g, String(turnCount))
    .replace(/\{\{RECENT_TRANSCRIPT_SUMMARY\}\}/g, transcriptSummary.trim())
    .replace(/\{\{USER_INPUT\}\}/g, userSection);

  // On same-preset follow-ups, still append gentle Canvas prototype specs if user explicitly toggled Canvas on.
  if (
    !isFreeMode
    && !shouldIncludeDirective
    && geminiTool === 'canvas'
    && (intentModeId === 'planning' || intentModeId === 'ui_review')
    && manifest?.uiPrototype?.enabled === true
  ) {
    const canvasOnly = buildManifestGuidanceSuffix({
      intentModeId: 'ui_review',
      geminiTool: 'canvas',
      manifest,
    });
    if (canvasOnly) {
      rendered = `${rendered}\n\n（补充说明：${canvasOnly}）`;
    }
  }

  const normalized = rendered.replace(/\n{3,}/g, '\n\n').trim();
  if (usePartnerSkill && partnerSkill) {
    return prependPartnerSkillMention(normalized, partnerSkill);
  }
  return normalized;
}

/**
 * Finds the first visible element matching any selector in the fallback array.
 */
export async function findFirstVisibleLocator(page, selectors = [], timeoutMs = 8000) {
  const list = Array.isArray(selectors) ? selectors : [selectors];
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    for (const sel of list) {
      if (!sel) continue;
      try {
        const loc = page.locator(sel).first();
        const count = await loc.count();
        if (count > 0 && (await loc.isVisible().catch(() => false))) {
          return { locator: loc, selector: sel };
        }
      } catch {
        // ignore invalid/transient selector errors
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

const KEY_NAME_TO_MAC_KEYCODE = {
  Enter: 36,
  Escape: 53,
};

/**
 * Resolves a locator's Quartz screen coordinates using the calibrated HUD viewportOrigin.
 * Rejects tiny or off-screen rects and optionally scrolls into view first.
 */
export async function resolveLocatorScreenPoint(locator, viewportOrigin, options = {}) {
  if (
    !viewportOrigin
    || !Number.isFinite(Number(viewportOrigin.x))
    || !Number.isFinite(Number(viewportOrigin.y))
    || !locator
    || typeof locator.evaluate !== 'function'
  ) {
    return null;
  }

  const anchor = options?.anchor === 'composer' ? 'composer' : 'center';
  const scrollIntoViewIfNeeded = Boolean(options?.scrollIntoViewIfNeeded);

  const rect = await locator.evaluate((el, shouldScroll) => {
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    const readMetrics = () => {
      const r = el.getBoundingClientRect();
      const vw = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 0;
      const vh = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 0;
      return {
        left: r.left,
        top: r.top,
        right: Number.isFinite(r.right) ? r.right : r.left + r.width,
        bottom: Number.isFinite(r.bottom) ? r.bottom : r.top + r.height,
        width: r.width,
        height: r.height,
        innerWidth: vw,
        innerHeight: vh,
      };
    };
    let m = readMetrics();
    const outOfView = m.innerWidth > 0 && m.innerHeight > 0 && (
      m.right <= 0 || m.left >= m.innerWidth || m.bottom <= 0 || m.top >= m.innerHeight
    );
    if (shouldScroll && outOfView && typeof el.scrollIntoView === 'function') {
      try {
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        m = readMetrics();
      } catch {
        // ignore scroll errors
      }
    }
    return m;
  }, scrollIntoViewIfNeeded).catch(() => null);

  if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 4 || rect.height <= 4) {
    return null;
  }

  const innerW = Number(rect.innerWidth || 0);
  const innerH = Number(rect.innerHeight || 0);
  if (innerW > 0 && innerH > 0) {
    const right = Number.isFinite(rect.right) ? rect.right : rect.left + rect.width;
    const bottom = Number.isFinite(rect.bottom) ? rect.bottom : rect.top + rect.height;
    if (right <= 0 || rect.left >= innerW || bottom <= 0 || rect.top >= innerH) {
      return null;
    }
  }

  const localX = anchor === 'composer'
    ? rect.left + Math.min(Math.max(24, rect.width * 0.35), Math.max(24, rect.width - 24))
    : rect.left + rect.width * 0.5;
  const localY = anchor === 'composer'
    ? rect.top + Math.min(Math.max(10, rect.height * 0.5), Math.max(10, rect.height - 8))
    : rect.top + rect.height * 0.5;

  return {
    x: Math.round(Number(viewportOrigin.x) + localX),
    y: Math.round(Number(viewportOrigin.y) + localY),
  };
}

/**
 * Clicks a locator via guarded macOS CGEvent click when osContext allows,
 * falling back to Playwright CDP click (and optionally DOM el.click()).
 */
export async function clickLocatorOsFirst(locator, osContext = null, fallbackOptions = {}) {
  const anchor = fallbackOptions?.anchor || 'center';
  const scrollIntoViewIfNeeded = Boolean(fallbackOptions?.scrollIntoViewIfNeeded);
  const cdpTimeoutMs = Number.isFinite(fallbackOptions?.cdpTimeoutMs) ? fallbackOptions.cdpTimeoutMs : 2500;
  const allowCdpFallback = fallbackOptions?.allowCdpFallback !== false;
  const allowDomClickFallback = fallbackOptions?.allowDomClickFallback !== false;

  const platform = osContext?.platform || process.platform;
  if (osContext?.osInteractionEnabled && platform === 'darwin' && osContext?.viewportOrigin) {
    const pt = await resolveLocatorScreenPoint(locator, osContext.viewportOrigin, {
      anchor,
      scrollIntoViewIfNeeded,
    });
    if (pt) {
      const clickFn = typeof osContext.triggerOsClickAtFn === 'function'
        ? osContext.triggerOsClickAtFn
        : triggerOsClickAt;
      const res = await Promise.resolve(clickFn({
        x: pt.x,
        y: pt.y,
        allowedApps: osContext.allowedApps || ['Antigravity'],
        platform,
      })).catch(() => ({ ok: false }));
      if (res?.ok) {
        return { ok: true, method: 'os_cgevent_click', point: pt };
      }
    }
  }

  if (allowCdpFallback) {
    try {
      await locator.click({ timeout: cdpTimeoutMs });
      return { ok: true, method: 'cdp_click' };
    } catch {
      if (allowDomClickFallback && typeof locator?.evaluate === 'function') {
        try {
          await locator.evaluate((el) => el.click());
          return { ok: true, method: 'dom_click' };
        } catch {
          return { ok: false, method: 'failed' };
        }
      }
    }
  }

  return { ok: false, method: 'failed' };
}

/**
 * Hovers a locator via guarded macOS CGEvent mouse-move when osContext allows,
 * falling back to Playwright CDP hover.
 */
export async function hoverLocatorOsFirst(locator, osContext = null, fallbackOptions = {}) {
  const anchor = fallbackOptions?.anchor || 'center';
  const scrollIntoViewIfNeeded = Boolean(fallbackOptions?.scrollIntoViewIfNeeded);
  const cdpTimeoutMs = Number.isFinite(fallbackOptions?.cdpTimeoutMs) ? fallbackOptions.cdpTimeoutMs : 2000;

  const platform = osContext?.platform || process.platform;
  if (osContext?.osInteractionEnabled && platform === 'darwin' && osContext?.viewportOrigin) {
    const pt = await resolveLocatorScreenPoint(locator, osContext.viewportOrigin, {
      anchor,
      scrollIntoViewIfNeeded,
    });
    if (pt) {
      const moveFn = typeof osContext.triggerOsMoveToFn === 'function'
        ? osContext.triggerOsMoveToFn
        : triggerOsMoveTo;
      const res = await Promise.resolve(moveFn({
        x: pt.x,
        y: pt.y,
        allowedApps: osContext.allowedApps || ['Antigravity'],
        platform,
      })).catch(() => ({ ok: false }));
      if (res?.ok) {
        return { ok: true, method: 'os_cgevent_move', point: pt };
      }
    }
  }

  try {
    await locator.hover({ timeout: cdpTimeoutMs });
    return { ok: true, method: 'cdp_hover' };
  } catch {
    return { ok: false, method: 'failed' };
  }
}

/**
 * Sends a single key press via guarded macOS System Events key code when osContext allows,
 * falling back to Playwright page.keyboard.press().
 */
export async function pressKeyOsFirst(page, keyName, osContext = null) {
  const platform = osContext?.platform || process.platform;
  const keyCode = KEY_NAME_TO_MAC_KEYCODE[String(keyName || '')];
  if (osContext?.osInteractionEnabled && platform === 'darwin' && keyCode !== undefined) {
    const keyFn = typeof osContext.triggerOsKeyCodeFn === 'function'
      ? osContext.triggerOsKeyCodeFn
      : triggerOsKeyCode;
    const res = await Promise.resolve(keyFn({
      keyCode,
      allowedApps: osContext.allowedApps || ['Antigravity'],
      platform,
    })).catch(() => ({ ok: false }));
    if (res?.ok) {
      return { ok: true, method: 'os_key_code', keyCode };
    }
  }

  try {
    await page?.keyboard?.press?.(keyName);
    return { ok: true, method: 'cdp_key' };
  } catch {
    return { ok: false, method: 'failed' };
  }
}

/**
 * Finds the first matching element that is both visible and inside the current viewport.
 * Skips collapsed/off-screen elements (e.g. sidebar New Chat buttons pushed left of viewport).
 */
export async function findFirstVisibleInViewportLocator(page, selectors = [], timeoutMs = 2000) {
  const list = Array.isArray(selectors) ? selectors : [selectors];
  const deadline = Date.now() + Math.max(0, timeoutMs);

  while (Date.now() <= deadline) {
    for (const sel of list) {
      if (!sel) continue;
      try {
        const baseLoc = page.locator(sel);
        const count = await baseLoc.count();
        const hasNth = typeof baseLoc.nth === 'function';
        for (let i = 0; i < count; i += 1) {
          const item = hasNth ? baseLoc.nth(i) : baseLoc.first();
          const visible = await item.isVisible().catch(() => false);
          if (visible) {
            let inViewport = true;
            if (typeof item.evaluate === 'function') {
              inViewport = await item.evaluate((el) => {
                if (!el || typeof el.getBoundingClientRect !== 'function') return true;
                const r = el.getBoundingClientRect();
                if (r.width <= 4 || r.height <= 4) return false;
                if (typeof window === 'undefined' || !Number.isFinite(window.innerWidth) || !Number.isFinite(window.innerHeight)) {
                  return true;
                }
                if (window.innerWidth <= 0 || window.innerHeight <= 0) return true;
                const right = Number.isFinite(r.right) ? r.right : r.left + r.width;
                const bottom = Number.isFinite(r.bottom) ? r.bottom : r.top + r.height;
                return right > 0 && r.left < window.innerWidth && bottom > 0 && r.top < window.innerHeight;
              }).catch(() => true);
            }
            if (inViewport) {
              return { locator: item, selector: sel };
            }
          }
          if (!hasNth) break;
        }
      } catch {
        // ignore invalid/transient selector errors
      }
    }
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 120));
  }
  return null;
}

/**
 * Navigates to a blank Gemini chat by clicking the visible in-viewport New Chat button
 * OS-first, falling back to page.goto(appUrl) if missing or URL does not clear chatId.
 */
export async function navigateToNewGeminiChat(page, selectors, options = {}) {
  const {
    appUrl = 'https://gemini.google.com/app',
    navTimeoutMs = 20000,
    buttonTimeoutMs = 2000,
    settleTimeoutMs = 2000,
    postClickSettleMs = 250,
    pollIntervalMs = 80,
    osContext = null,
  } = options;

  const newChat = await findFirstVisibleInViewportLocator(
    page,
    selectors?.gemini?.newChatButton || [],
    buttonTimeoutMs
  );
  if (newChat) {
    const clickRes = await clickLocatorOsFirst(newChat.locator, osContext, {
      cdpTimeoutMs: 2500,
      allowDomClickFallback: false,
    });
    if (clickRes.ok) {
      const deadline = Date.now() + Math.max(0, settleTimeoutMs);
      while (Date.now() < deadline && extractGeminiChatId(page.url())) {
        await new Promise((r) => setTimeout(r, Math.max(10, pollIntervalMs)));
      }
      if (!extractGeminiChatId(page.url())) {
        if (postClickSettleMs > 0) {
          await new Promise((r) => setTimeout(r, postClickSettleMs));
        }
        return { ok: true, method: clickRes.method, selector: newChat.selector };
      }
    }
  }

  await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: navTimeoutMs });
  return { ok: true, method: 'page_goto' };
}

const activePageMonitors = new WeakMap();

export function classifyGeminiNetworkUrl(url, method = 'GET') {
  const rawUrl = String(url || '');
  if (!rawUrl) return null;
  const upperMethod = String(method || 'GET').toUpperCase();
  if (/StreamGenerate/i.test(rawUrl)) {
    return 'stream_generate';
  }
  if (/^https:\/\/geminiweb-pa\.clients6\.google\.com\/v\d+\/processSession(?:\b|\?|$)/i.test(rawUrl)) {
    // Only track POST (actual turn submission); ignore GET 60s background keepalive heartbeats
    return upperMethod === 'POST' ? 'stream_generate' : null;
  }
  if (upperMethod === 'POST' || upperMethod === 'PUT') {
    if (
      /^https:\/\/(?:push\.clients6\.google\.com|content-push\.googleapis\.com)\//i.test(rawUrl)
      || /^https:\/\/[^/]*google(?:apis)?\.com\/.*(?:\/_\/upload\b|\/upload(?:\/|\?|$)|\/ProcessFile(?:\b|\?|$))/i.test(rawUrl)
    ) {
      return 'upload';
    }
  }
  return null;
}

const REFUSAL_FALLBACK_RE = /我只是一个(?:语言模型|文本\s*AI)|超出了我的程序逻辑范畴|你已停止(?:生成|此回复|回答)|已停止(?:生成|回答)|You stopped this response|I(?:'m| am) (?:just )?a (?:language model|text-based AI)/i;

/**
 * Captures a lightweight read-only snapshot of Gemini's latest model-response DOM
 * to distinguish real TTFT/completion from empty blue dots or refusal fallbacks.
 */
export async function captureResponseProgressSnapshot(page, selectors = null) {
  if (typeof page?.evaluate !== 'function') return null;
  const responseSelectors = Array.isArray(selectors?.gemini?.modelResponse) && selectors.gemini.modelResponse.length > 0
    ? selectors.gemini.modelResponse
    : ['model-response'];
  const stopSelectors = Array.isArray(selectors?.gemini?.stopButton) && selectors.gemini.stopButton.length > 0
    ? selectors.gemini.stopButton
    : ["button[aria-label*='Stop']", "button[aria-label*='停止']"];
  try {
    const snap = await page.evaluate(
      ({ resSels, stSels }) => {
        if (typeof document === 'undefined') return null;
        let nodes = [];
        for (const sel of resSels) {
          try {
            const list = document.querySelectorAll(sel);
            if (list && list.length > 0) {
              nodes = Array.from(list);
              break;
            }
          } catch {}
        }
        const last = nodes.length > 0 ? nodes[nodes.length - 1] : null;
        const rawText = last ? String(last.innerText || '').trim() : '';
        const stripped = rawText.replace(/^Gemini\s+said\s*/i, '').trim();
        let stopBtnVisible = false;
        for (const sel of stSels) {
          try {
            const btn = document.querySelector(sel);
            if (!btn) continue;
            const style = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
              ? window.getComputedStyle(btn)
              : null;
            if (!style || (style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0')) {
              const rect = typeof btn.getBoundingClientRect === 'function' ? btn.getBoundingClientRect() : { width: 1, height: 1 };
              if (rect.width > 0 && rect.height > 0) {
                stopBtnVisible = true;
                break;
              }
            }
          } catch {}
        }
        return {
          supported: true,
          responseCount: nodes.length,
          textLength: stripped.length,
          snippet: stripped.slice(0, 100),
          stopBtnVisible,
        };
      },
      { resSels: responseSelectors, stSels: stopSelectors }
    );
    if (!snap || snap.supported !== true) return null;
    return {
      ...snap,
      isRefusalFallback: Boolean(
        snap.textLength > 0
        && snap.textLength <= 120
        && snap.snippet
        && REFUSAL_FALLBACK_RE.test(snap.snippet)
      ),
    };
  } catch {
    return null;
  }
}

function sanitizeDiagnosticUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return String(rawUrl || '').split('?')[0];
  }
}

function isFailedNetworkEntry(entry) {
  return Boolean(entry && (entry.state === 'failed' || (entry.status !== null && entry.status >= 400)));
}

function isFinalizedUploadEntry(entry) {
  return Boolean(
    entry
    && entry.state === 'finished'
    && (entry.status === null || (entry.status >= 200 && entry.status < 300))
  );
}

function isIntermediateResumeEntry(entry) {
  return Boolean(entry && entry.state === 'finished' && entry.status === 308);
}

function disposeActivePageMonitor(page) {
  if (!page || typeof page !== 'object') return false;
  const existing = activePageMonitors.get(page);
  if (existing && typeof existing.dispose === 'function') {
    existing.dispose();
    return true;
  }
  return false;
}

/**
 * Classifies Gemini post-stop `batchexecute` RPCs used to synchronize conversation state
 * after clicking the native Stop button (`NkpXw` stop -> `hNvQHb` cursor/state reload).
 */
export function classifyPostStopRpcUrl(url) {
  const rawUrl = String(url || '');
  if (!rawUrl || !/batchexecute/i.test(rawUrl)) return null;
  if (/[?&]rpcids=[^&]*\bNkpXw\b/.test(rawUrl)) return 'stop';
  if (/[?&]rpcids=[^&]*\bhNvQHb\b/.test(rawUrl)) return 'sync';
  if (/[?&]rpcids=[^&]*\b(?:VxUbXb|aPya6c)\b/.test(rawUrl)) return 'aux';
  return null;
}

/**
 * Interrupts any in-flight Gemini generation using a native trusted click on the stop button,
 * then waits for the 4-condition stability gate:
 *  1. Stop button gone/invisible
 *  2. Input box visible & editable
 *  3. Post-stop `batchexecute` RPCs settled (`NkpXw` stop -> `hNvQHb` cursor/state reload)
 *  4. Settle buffer elapsed with no re-appeared stop button or new in-flight post-stop RPC
 */
export async function interruptActiveGenerationIfNeeded(page, selectors = {}, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(200, options.timeoutMs) : 8000;
  const settleBufferMs = Number.isFinite(options.settleBufferMs) ? Math.max(0, options.settleBufferMs) : 350;
  const postStopSyncGraceMs = Number.isFinite(options.postStopSyncGraceMs) ? Math.max(0, options.postStopSyncGraceMs) : 900;
  const pollIntervalMs = Number.isFinite(options.pollIntervalMs) ? Math.max(20, options.pollIntervalMs) : 120;
  const osContext = options.osContext || null;
  const stopSelectors = Array.isArray(selectors?.gemini?.stopButton) && selectors.gemini.stopButton.length > 0
    ? selectors.gemini.stopButton
    : ["button[aria-label*='Stop' i]", "button[aria-label*='停止']", 'button.stop-button', "button[data-test-id='stop-button']"];
  const inputSelectors = Array.isArray(selectors?.gemini?.input) && selectors.gemini.input.length > 0
    ? selectors.gemini.input
    : ["rich-textarea div[contenteditable='true']", "div[contenteditable='true'][role='textbox']"];

  disposeActivePageMonitor(page);

  const stopFound = await findFirstVisibleLocator(page, stopSelectors, 400);
  if (!stopFound) {
    return { interrupted: false, alreadyIdle: true, settled: true, sawStopRpc: false, syncRpcFinished: false };
  }

  const canObserve = Boolean(typeof page?.on === 'function' && typeof page?.off === 'function');
  const inFlight = new Set();
  const kindByRequest = new WeakMap();
  let sawStopRpc = false;
  let stopRpcFinishedAt = 0;
  let syncRpcFinished = false;

  const onRequest = (req) => {
    if (!req) return;
    const url = typeof req.url === 'function' ? req.url() : '';
    const kind = classifyPostStopRpcUrl(url);
    if (!kind) return;
    inFlight.add(req);
    kindByRequest.set(req, kind);
    if (kind === 'stop') sawStopRpc = true;
  };
  const onDone = (req) => {
    if (!req || !inFlight.has(req)) return;
    inFlight.delete(req);
    const kind = kindByRequest.get(req);
    if (kind === 'stop') stopRpcFinishedAt = Date.now();
    if (kind === 'sync') syncRpcFinished = true;
  };

  if (canObserve) {
    page.on('request', onRequest);
    page.on('requestfinished', onDone);
    page.on('requestfailed', onDone);
  }

  try {
    const clickRes = await clickLocatorOsFirst(stopFound.locator, osContext, {
      cdpTimeoutMs: 3000,
      allowDomClickFallback: false,
    });
    if (!clickRes.ok) {
      return { interrupted: false, alreadyIdle: false, settled: false, sawStopRpc, syncRpcFinished };
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const stillStopping = await findFirstVisibleLocator(page, stopSelectors, 80);
      const inputReady = stillStopping ? null : await findFirstVisibleLocator(page, inputSelectors, 80);
      const waitingForSync = sawStopRpc && !syncRpcFinished && (stopRpcFinishedAt === 0 || Date.now() - stopRpcFinishedAt < postStopSyncGraceMs);
      if (!stillStopping && inputReady && inFlight.size === 0 && !waitingForSync) {
        if (settleBufferMs > 0) {
          await new Promise((r) => setTimeout(r, settleBufferMs));
        }
        const stopReappeared = await findFirstVisibleLocator(page, stopSelectors, 80);
        const reWaitingForSync = sawStopRpc && !syncRpcFinished && (stopRpcFinishedAt === 0 || Date.now() - stopRpcFinishedAt < postStopSyncGraceMs);
        if (!stopReappeared && inFlight.size === 0 && !reWaitingForSync) {
          return { interrupted: true, alreadyIdle: false, settled: true, sawStopRpc, syncRpcFinished };
        }
      }
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }

    return { interrupted: true, alreadyIdle: false, settled: false, sawStopRpc, syncRpcFinished };
  } finally {
    if (canObserve) {
      page.off('request', onRequest);
      page.off('requestfinished', onDone);
      page.off('requestfailed', onDone);
    }
  }
}

const PROCESS_SESSION_URL_RE = /^https:\/\/geminiweb-pa\.clients6\.google\.com\/v\d+\/processSession(?:\b|\?|$)/i;

/**
 * Classifies Gemini Web's WebChannel `processSession` pre-warm requests triggered
 * when text is first inserted into the composer:
 * - POST without SID -> `'init'` (`count=0`, obtains SID & gsessionid)
 * - POST with SID -> `'setup'` (`ofs=0`, uploads initial session context)
 * - GET with SID -> `'channel'` (`RID=rpc`, server push stream advancing AID 0 -> 2)
 * - `TYPE=terminate` teardown or unrelated URLs -> `null`
 */
export function classifyProcessSessionPreWarmRequest(url, method = 'GET') {
  const rawUrl = String(url || '');
  if (!rawUrl || !PROCESS_SESSION_URL_RE.test(rawUrl)) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  const typeParam = (parsed.searchParams.get('TYPE') || '').toLowerCase();
  if (typeParam === 'terminate') return null;

  const upperMethod = String(method || 'GET').toUpperCase();
  const hasSid = Boolean(parsed.searchParams.get('SID'));
  if (upperMethod === 'POST') {
    return hasSid ? 'setup' : 'init';
  }
  if (upperMethod === 'GET') {
    return hasSid ? 'channel' : null;
  }
  return null;
}

/**
 * Ephemeral, in-memory, per-page gate that observes Gemini Web's 2-RTT
 * `processSession` pre-warm after `Input.insertText` so the send click does not
 * race ahead with `AID=0`. Performs zero disk logging and holds zero global state.
 */
export function createProcessSessionPreWarmGate(page) {
  const canObserve = Boolean(typeof page?.on === 'function' && typeof page?.off === 'function');
  let disposed = false;
  let seenInit = false;
  let initDone = false;
  let initFinishedAt = 0;
  let seenSetup = false;
  let setupDone = false;
  let seenChannel = false;
  let channelResponded = false;
  let channelFailed = false;
  const activeInFlight = new Set();
  const reqKinds = new WeakMap();

  const onRequest = (req) => {
    if (disposed || !req) return;
    const url = typeof req.url === 'function' ? req.url() : '';
    const method = typeof req.method === 'function' ? req.method() : 'GET';
    const kind = classifyProcessSessionPreWarmRequest(url, method);
    if (!kind) return;
    reqKinds.set(req, kind);
    if (kind === 'init') {
      seenInit = true;
      initDone = false;
      activeInFlight.add(req);
    } else if (kind === 'setup') {
      seenSetup = true;
      setupDone = false;
      activeInFlight.add(req);
    } else if (kind === 'channel') {
      seenChannel = true;
    }
  };

  const onResponse = (res) => {
    if (disposed || !res) return;
    const req = typeof res.request === 'function' ? res.request() : null;
    if (!req) return;
    const kind = reqKinds.get(req);
    if (kind === 'channel') {
      channelResponded = true;
    }
  };

  const onRequestFinished = (req) => {
    if (disposed || !req) return;
    const kind = reqKinds.get(req);
    if (!kind) return;
    activeInFlight.delete(req);
    if (kind === 'init') {
      initDone = true;
      initFinishedAt = Date.now();
    } else if (kind === 'setup') {
      setupDone = true;
    } else if (kind === 'channel') {
      channelResponded = true;
    }
  };

  const onRequestFailed = (req) => {
    if (disposed || !req) return;
    const kind = reqKinds.get(req);
    if (!kind) return;
    activeInFlight.delete(req);
    if (kind === 'init') {
      initDone = true;
      initFinishedAt = Date.now();
    } else if (kind === 'setup') {
      setupDone = true;
    } else if (kind === 'channel') {
      channelFailed = true;
    }
  };

  if (canObserve) {
    page.on('request', onRequest);
    page.on('response', onResponse);
    page.on('requestfinished', onRequestFinished);
    page.on('requestfailed', onRequestFailed);
  }

  function isReady(setupFollowupWindowMs) {
    if (activeInFlight.size > 0) return false;
    if (seenInit) {
      if (!initDone) return false;
      if (seenSetup && setupDone && (!seenChannel || channelResponded || channelFailed)) {
        return true;
      }
      return initFinishedAt > 0 && Date.now() - initFinishedAt >= setupFollowupWindowMs;
    }
    return (!seenSetup || setupDone) && (!seenChannel || channelResponded || channelFailed);
  }

  async function waitUntilReady(options = {}) {
    const detectWindowMs = Number.isFinite(options.detectWindowMs) ? Math.max(0, options.detectWindowMs) : 450;
    const setupFollowupWindowMs = Number.isFinite(options.setupFollowupWindowMs) ? Math.max(0, options.setupFollowupWindowMs) : 600;
    const settleBufferMs = Number.isFinite(options.settleBufferMs) ? Math.max(0, options.settleBufferMs) : 500;
    const timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(0, options.timeoutMs) : 4000;
    const minFallbackPauseMs = Number.isFinite(options.minFallbackPauseMs) ? Math.max(0, options.minFallbackPauseMs) : 240;
    const pollIntervalMs = Number.isFinite(options.pollIntervalMs) ? Math.max(5, options.pollIntervalMs) : 25;

    if (!canObserve) {
      if (minFallbackPauseMs > 0) {
        await new Promise((r) => setTimeout(r, minFallbackPauseMs));
      }
      return {
        observedPreWarm: false,
        settled: true,
        timedOut: false,
        canObserve: false,
      };
    }

    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const noActivityWaitMs = Math.max(detectWindowMs, minFallbackPauseMs);

    while (Date.now() < deadline) {
      const hasPreWarmActivity = seenInit || seenSetup || seenChannel;
      if (hasPreWarmActivity) {
        if (isReady(setupFollowupWindowMs)) {
          const waitMs = Math.min(settleBufferMs, Math.max(0, deadline - Date.now()));
          if (waitMs > 0) {
            await new Promise((r) => setTimeout(r, waitMs));
          }
          if (isReady(setupFollowupWindowMs)) {
            return {
              observedPreWarm: true,
              settled: true,
              timedOut: false,
              canObserve: true,
              seenInit,
              seenSetup,
              seenChannel,
              channelResponded,
            };
          }
          continue;
        }
      } else if (Date.now() - startedAt >= noActivityWaitMs) {
        return {
          observedPreWarm: false,
          settled: true,
          timedOut: false,
          canObserve: true,
          seenInit: false,
          seenSetup: false,
          seenChannel: false,
          channelResponded: false,
        };
      }
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }

    const hasPreWarmActivity = seenInit || seenSetup || seenChannel;
    return {
      observedPreWarm: hasPreWarmActivity,
      settled: false,
      timedOut: true,
      canObserve: true,
      seenInit,
      seenSetup,
      seenChannel,
      channelResponded,
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    activeInFlight.clear();
    if (canObserve) {
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfinished', onRequestFinished);
      page.off('requestfailed', onRequestFailed);
    }
  }

  return { waitUntilReady, dispose };
}

/**
 * Observes Gemini upload and StreamGenerate requests for a single send attempt.
 * Disk persistence to `~/.gemini/hi-gemini/last_send_network.json` is gated by `persistToDisk`.
 */
export function createSendNetworkMonitor(page, meta = {}) {
  disposeActivePageMonitor(page);

  const persistToDisk = meta.persistToDisk !== false;
  const canObserve = Boolean(typeof page?.on === 'function' && typeof page?.off === 'function');
  const startTimeMs = Date.now();
  const entries = [];
  const entryByRequest = new WeakMap();
  const milestones = {};
  let nextId = 1;
  let disposed = false;
  let watchTimer = null;
  let domPollTimer = null;
  let domTtftActive = false;
  let postSendWatching = false;
  let currentStatus = 'preparing';

  const findOrIgnore = (req) => {
    if (!req || typeof req !== 'object') return null;
    return entryByRequest.get(req) || null;
  };

  const onRequest = (req) => {
    if (disposed || !req) return;
    const url = typeof req.url === 'function' ? req.url() : '';
    const method = typeof req.method === 'function' ? req.method() : 'GET';
    const kind = classifyGeminiNetworkUrl(url, method);
    if (!kind) return;
    const now = Date.now();
    const record = {
      id: nextId++,
      kind,
      method: String(method || 'GET').toUpperCase(),
      url: sanitizeDiagnosticUrl(url),
      startedAt: new Date(now).toISOString(),
      startedOffsetMs: now - startTimeMs,
      responseAt: null,
      status: null,
      finishedAt: null,
      durationMs: null,
      state: 'pending',
      failureText: '',
    };
    entries.push(record);
    entryByRequest.set(req, record);
    if (postSendWatching && kind === 'stream_generate') {
      persist('sent_watching_stream');
    }
  };

  const onResponse = (res) => {
    if (disposed || !res) return;
    const req = typeof res.request === 'function' ? res.request() : null;
    const record = findOrIgnore(req);
    if (!record) return;
    const now = Date.now();
    record.responseAt = new Date(now).toISOString();
    record.status = typeof res.status === 'function' ? res.status() : null;
    if (record.state === 'pending') record.state = 'responded';
    if (postSendWatching && record.kind === 'stream_generate') {
      persist('sent_watching_stream');
    }
  };

  const finishStreamWatchIfDone = () => {
    if (!postSendWatching || disposed) return;
    const streams = entries.filter((e) => e.kind === 'stream_generate');
    if (streams.length === 0) return;
    const hasActiveStream = streams.some((e) => e.state === 'pending' || e.state === 'responded');
    const hasFailedStream = streams.some(isFailedNetworkEntry);
    if (hasActiveStream) {
      persist('sent_watching_stream');
      return;
    }
    if (domTtftActive && !hasFailedStream) {
      persist(currentStatus === 'first_token_observed' ? 'first_token_observed' : 'sent_watching_stream');
      return;
    }
    persist(hasFailedStream ? 'stream_failed' : 'stream_finished');
    dispose();
  };

  const onRequestFinished = (req) => {
    if (disposed || !req) return;
    const record = findOrIgnore(req);
    if (!record) return;
    const now = Date.now();
    record.finishedAt = new Date(now).toISOString();
    record.durationMs = Math.max(0, now - (startTimeMs + record.startedOffsetMs));
    record.state = record.status !== null && record.status >= 400 ? 'failed' : 'finished';
    if (record.kind === 'stream_generate') finishStreamWatchIfDone();
  };

  const onRequestFailed = (req) => {
    if (disposed || !req) return;
    const record = findOrIgnore(req);
    if (!record) return;
    const now = Date.now();
    record.finishedAt = new Date(now).toISOString();
    record.durationMs = Math.max(0, now - (startTimeMs + record.startedOffsetMs));
    record.state = 'failed';
    try {
      const failure = typeof req.failure === 'function' ? req.failure() : null;
      record.failureText = failure?.errorText || '';
    } catch {
      record.failureText = '';
    }
    if (record.kind === 'stream_generate') finishStreamWatchIfDone();
  };

  if (canObserve) {
    page.on('request', onRequest);
    page.on('response', onResponse);
    page.on('requestfinished', onRequestFinished);
    page.on('requestfailed', onRequestFailed);
  }

  function getUploadState() {
    const uploads = entries.filter((e) => e.kind === 'upload');
    const failedEntries = uploads.filter(isFailedNetworkEntry);
    let finishedCount = 0;
    let intermediateCount = 0;
    let activeCount = 0;
    let lastFinalizedIdx = -1;
    let lastIntermediateIdx = -1;

    uploads.forEach((entry, idx) => {
      if (isFinalizedUploadEntry(entry)) {
        finishedCount += 1;
        lastFinalizedIdx = idx;
      } else if (isIntermediateResumeEntry(entry)) {
        intermediateCount += 1;
        lastIntermediateIdx = idx;
      } else if (entry.state === 'pending' || entry.state === 'responded') {
        activeCount += 1;
      }
    });

    const hasUnfinalizedResume = lastIntermediateIdx > lastFinalizedIdx;
    return {
      canObserve,
      totalCount: uploads.length,
      activeCount,
      finishedCount,
      intermediateCount,
      hasUnfinalizedResume,
      failedCount: failedEntries.length,
      failedEntries,
    };
  }

  function markPhase(name, extra = {}) {
    if (!name) return;
    const now = Date.now();
    milestones[name] = new Date(now).toISOString();
    milestones[`${name}OffsetMs`] = now - startTimeMs;
    if (extra && typeof extra === 'object') {
      Object.assign(milestones, extra);
    }
  }

  function computeDiagnosis(status, uploads, streamGenerates) {
    if (typeof milestones.pendingUploadsAtSendClick === 'number' && milestones.pendingUploadsAtSendClick > 0) {
      return 'upload_pending_at_send';
    }
    if (uploads.some(isFailedNetworkEntry)) {
      return 'upload_failed';
    }
    if (streamGenerates.some(isFailedNetworkEntry)) {
      return 'stream_failed';
    }
    if (status === 'refusal_fallback_observed') {
      return 'server_refusal_fallback';
    }
    if (status === 'timeout' && domTtftActive && !milestones.firstTokenAt) {
      return 'empty_blue_dots_timeout';
    }
    if (
      status === 'stream_finished'
      && streamGenerates.length > 0
      && streamGenerates.every((e) => e.state === 'finished' && e.status === 200)
      && Math.max(...streamGenerates.map((e) => e.durationMs ?? 0)) < 3500
    ) {
      return 'fast_response_possible_gate';
    }
    if (status === 'timeout' && streamGenerates.some((e) => e.state === 'pending' || e.state === 'responded')) {
      return 'stream_timeout_pending';
    }
    if (status === 'sent_watching_stream') {
      return 'watching_stream';
    }
    return 'ok';
  }

  function buildSnapshot(status = 'preparing', extra = {}) {
    const uploads = entries.filter((e) => e.kind === 'upload').map((e) => ({ ...e }));
    const streamGenerates = entries.filter((e) => e.kind === 'stream_generate').map((e) => ({ ...e }));
    const diagnosis = computeDiagnosis(status, uploads, streamGenerates);
    return {
      timestamp: new Date(startTimeMs).toISOString(),
      updatedAt: new Date().toISOString(),
      status,
      diagnosis,
      canObserve,
      conversationId: meta.conversationId || '',
      attachmentCount: Number.isFinite(meta.attachmentCount) ? meta.attachmentCount : 0,
      milestones: { ...milestones },
      uploads,
      streamGenerates,
      ...(extra && typeof extra === 'object' ? extra : {}),
    };
  }

  function persist(status, extra = {}) {
    currentStatus = status;
    const snapshot = buildSnapshot(status, extra);
    if (persistToDisk) {
      writeSendNetworkSnapshot(meta.workspaceRoot, snapshot);
    }
    return snapshot;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    postSendWatching = false;
    domTtftActive = false;
    if (watchTimer) {
      clearTimeout(watchTimer);
      watchTimer = null;
    }
    if (domPollTimer) {
      clearInterval(domPollTimer);
      domPollTimer = null;
    }
    if (canObserve) {
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfinished', onRequestFinished);
      page.off('requestfailed', onRequestFailed);
    }
    if (page && typeof page === 'object' && activePageMonitors.get(page) === monitor) {
      activePageMonitors.delete(page);
    }
  }

  function watchPostSendStream(maxWatchMs = 90000, options = {}) {
    const baselineResponseCount = Number.isInteger(options?.baselineResponseCount)
      ? options.baselineResponseCount
      : null;
    const selectors = options?.selectors || null;
    const domPollIntervalMs = Number.isFinite(options?.domPollIntervalMs) && options.domPollIntervalMs > 0
      ? options.domPollIntervalMs
      : 1000;

    if ((!canObserve && baselineResponseCount === null) || !Number.isFinite(maxWatchMs) || maxWatchMs <= 0) {
      persist('sent');
      dispose();
      return;
    }
    const existingStream = entries.filter((e) => e.kind === 'stream_generate').pop();
    if (baselineResponseCount === null && existingStream && (existingStream.state === 'finished' || existingStream.state === 'failed')) {
      persist(isFailedNetworkEntry(existingStream) ? 'stream_failed' : 'stream_finished');
      dispose();
      return;
    }
    postSendWatching = true;
    persist('sent_watching_stream');

    if (baselineResponseCount !== null) {
      domTtftActive = true;
      const sendRefMs = milestones.sendClickedAt ? Date.parse(milestones.sendClickedAt) || startTimeMs : startTimeMs;
      let polling = false;
      const pollDom = async () => {
        if (disposed || polling) return;
        polling = true;
        try {
          if (typeof page?.isClosed === 'function' && page.isClosed()) {
            persist('page_closed');
            dispose();
            return;
          }
          const snap = await captureResponseProgressSnapshot(page, selectors);
          if (!snap || disposed) return;
          if (snap.responseCount > baselineResponseCount && snap.textLength > 0) {
            if (!milestones.firstTokenAt) {
              const now = Date.now();
              markPhase('firstTokenAt', {
                ttftMs: Math.max(0, now - sendRefMs),
                firstResponseSnippet: snap.snippet,
              });
            }
            if (snap.isRefusalFallback) {
              persist('refusal_fallback_observed');
              dispose();
              return;
            }
            if (!snap.stopBtnVisible) {
              persist('stream_finished');
              dispose();
              return;
            }
            persist('first_token_observed');
          }
        } finally {
          polling = false;
        }
      };
      domPollTimer = setInterval(pollDom, domPollIntervalMs);
      if (typeof domPollTimer.unref === 'function') domPollTimer.unref();
    }

    watchTimer = setTimeout(() => {
      if (disposed) return;
      const closed = typeof page?.isClosed === 'function' ? page.isClosed() : false;
      persist(closed ? 'page_closed' : 'timeout');
      dispose();
    }, maxWatchMs);
    if (typeof watchTimer.unref === 'function') watchTimer.unref();
  }

  const monitor = {
    canObserve,
    getUploadState,
    markPhase,
    buildSnapshot,
    persist,
    watchPostSendStream,
    dispose,
  };

  if (page && typeof page === 'object') {
    activePageMonitors.set(page, monitor);
  }
  return monitor;
}

async function countAttachments(page, selectors) {
  const containerSelectors = selectors.gemini?.inputAreaContainer || [
    'input-area-v2',
    'fieldset.input-area-fieldset',
    '.input-area',
  ];
  const previewSelectors = selectors.gemini?.attachmentPreview || [];
  const loadingSelectors = selectors.gemini?.attachmentLoading || [];
  const errorSelectors = selectors.gemini?.attachmentError || [];
  return page.evaluate(
    ({ containers, previews, loadings, errors }) => {
      const isVisible = (el) => {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };

      let scope = null;
      for (const sel of containers) {
        try {
          const found = document.querySelector(sel);
          if (found) {
            scope = found;
            break;
          }
        } catch {}
      }
      const root = scope || document;

      const seenPreviews = new Set();
      for (const sel of previews) {
        try {
          root.querySelectorAll(sel).forEach((el) => {
            if (isVisible(el)) seenPreviews.add(el);
          });
        } catch {}
      }

      // Deduplicate nested matches so parent+child preview nodes count as one attachment chip
      const topLevelPreviews = [];
      for (const el of seenPreviews) {
        let hasMatchedAncestor = false;
        let parent = el.parentElement;
        while (parent && parent !== root) {
          if (seenPreviews.has(parent)) {
            hasMatchedAncestor = true;
            break;
          }
          parent = parent.parentElement;
        }
        if (!hasMatchedAncestor) topLevelPreviews.push(el);
      }

      const seenLoadings = new Set();
      for (const sel of loadings) {
        try {
          root.querySelectorAll(sel).forEach((el) => {
            if (isVisible(el)) seenLoadings.add(el);
          });
        } catch {}
      }

      const seenErrors = new Set();
      for (const sel of errors) {
        try {
          root.querySelectorAll(sel).forEach((el) => {
            if (isVisible(el)) seenErrors.add(el);
          });
        } catch {}
      }

      return {
        previewCount: topLevelPreviews.length,
        loadingCount: seenLoadings.size,
        errorCount: seenErrors.size,
        scoped: Boolean(scope),
      };
    },
    { containers: containerSelectors, previews: previewSelectors, loadings: loadingSelectors, errors: errorSelectors }
  );
}

async function waitForAttachmentsSettled(page, before, expectedIncrease, selectors, timeoutMsOrOptions = 30000) {
  const opts = typeof timeoutMsOrOptions === 'number'
    ? { timeoutMs: timeoutMsOrOptions }
    : (timeoutMsOrOptions || {});
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 30000;
  const networkMonitor = opts.networkMonitor || null;
  const settleBufferMs = Number.isFinite(opts.settleBufferMs) ? Math.max(0, opts.settleBufferMs) : 300;
  const minNetworkObserveMs = Number.isFinite(opts.minNetworkObserveMs) ? Math.max(0, opts.minNetworkObserveMs) : 400;
  const partialGraceMs = Number.isFinite(opts.partialGraceMs) ? Math.max(0, opts.partialGraceMs) : 3000;
  const pollIntervalMs = Number.isFinite(opts.pollIntervalMs) ? Math.max(20, opts.pollIntervalMs) : 150;

  const start = Date.now();
  const deadline = start + timeoutMs;
  let partialReadySince = 0;

  while (Date.now() < deadline) {
    const net = networkMonitor?.getUploadState?.() || {
      canObserve: false,
      totalCount: 0,
      activeCount: 0,
      finishedCount: 0,
      intermediateCount: 0,
      hasUnfinalizedResume: false,
      failedCount: 0,
    };
    const status = await countAttachments(page, selectors);
    const errorCount = Number(status?.errorCount || 0);
    const delta = Number(status?.previewCount || 0) - Number(before?.previewCount || 0);
    const elapsed = Date.now() - start;

    if (errorCount > 0) {
      throw new Error('附件上传出现错误提示，已中止发送，请检查 Gemini 附件状态后重试');
    }
    if (net.failedCount > 0 && net.activeCount === 0 && net.finishedCount === 0 && !net.hasUnfinalizedResume) {
      throw new Error('附件上传网络请求失败，已中止发送，请重试');
    }

    // Gate 1: Network settled (HTTP 308 Resume Incomplete keeps gate closed until finalizing 200/201 + ProcessFile complete)
    const networkReady = !net.canObserve || (
      net.activeCount === 0
      && !net.hasUnfinalizedResume
      && (net.finishedCount > 0 || elapsed >= minNetworkObserveMs)
    );
    // Gate 2: DOM chips ready and no spinners/errors
    const domFullReady = delta >= expectedIncrease && status.loadingCount === 0 && errorCount === 0;
    let partialReady = false;
    if (networkReady && delta > 0 && status.loadingCount === 0 && errorCount === 0) {
      if (!partialReadySince) partialReadySince = Date.now();
      if (Date.now() - partialReadySince >= partialGraceMs) {
        partialReady = true;
      }
    } else {
      partialReadySince = 0;
    }

    // Gate 3: Angular token-binding settle buffer + re-verification
    if (networkReady && (domFullReady || partialReady)) {
      if (settleBufferMs > 0) {
        await new Promise((r) => setTimeout(r, settleBufferMs));
      }
      const afterNet = networkMonitor?.getUploadState?.() || {
        canObserve: false,
        activeCount: 0,
        finishedCount: 0,
        intermediateCount: 0,
        hasUnfinalizedResume: false,
        failedCount: 0,
      };
      const after = await countAttachments(page, selectors);
      if (Number(after?.errorCount || 0) > 0) {
        throw new Error('附件上传出现错误提示，已中止发送，请检查 Gemini 附件状态后重试');
      }
      if (afterNet.failedCount > 0 && afterNet.activeCount === 0 && afterNet.finishedCount === 0 && !afterNet.hasUnfinalizedResume) {
        throw new Error('附件上传网络请求失败，已中止发送，请重试');
      }
      if (afterNet.activeCount === 0 && !afterNet.hasUnfinalizedResume && after.loadingCount === 0) {
        return {
          settled: true,
          finalPreviewCount: after.previewCount,
          networkUploads: afterNet.finishedCount,
        };
      }
      partialReadySince = 0;
      continue;
    }

    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }
  return { settled: false };
}

function sanitizeFilename(name, fallback = 'file') {
  const cleaned = String(name || fallback).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_');
  return cleaned || fallback;
}

async function uploadViaNativeFileChooser(page, filePaths, selectors) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) return { ok: false, reason: 'empty' };
  if (typeof page?.waitForEvent !== 'function') return { ok: false, reason: 'no_wait_for_event' };

  const toolsBtn = await findFirstVisibleLocator(page, selectors.gemini?.uploadToolsButton || [], 3000);
  if (!toolsBtn) return { ok: false, reason: 'tools_button_not_found' };

  try {
    await toolsBtn.locator.click({ timeout: 3000 });
  } catch {
    return { ok: false, reason: 'tools_button_click_failed' };
  }

  const menuItem = await findFirstVisibleLocator(page, selectors.gemini?.uploadFilesMenuItem || [], 3000);
  if (!menuItem) {
    await dismissOpenMenus(page, 2);
    return { ok: false, reason: 'menu_item_not_found' };
  }

  const chooserPromise = page.waitForEvent('filechooser', { timeout: 5000 })
    .then((fileChooser) => ({ ok: true, fileChooser }))
    .catch((err) => ({ ok: false, error: err }));

  try {
    await menuItem.locator.click({ timeout: 3000 });
  } catch {
    await dismissOpenMenus(page, 2);
    await chooserPromise;
    return { ok: false, reason: 'menu_item_click_failed' };
  }

  const chooserRes = await chooserPromise;
  if (!chooserRes.ok || !chooserRes.fileChooser) {
    await dismissOpenMenus(page, 2);
    return { ok: false, reason: 'filechooser_timeout' };
  }

  await chooserRes.fileChooser.setFiles(filePaths);
  return { ok: true };
}

async function setFilesViaHiddenInput(page, filePaths, inputSelectors) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) return false;
  for (const sel of inputSelectors || []) {
    try {
      const loc = page.locator(sel).first();
      if ((await loc.count()) > 0) {
        await loc.setInputFiles(filePaths);
        return true;
      }
    } catch {
      // try next fallback selector
    }
  }
  return false;
}

async function focusInputViaPureDom(inputLocator) {
  if (!inputLocator || typeof inputLocator.evaluate !== 'function') return false;
  return inputLocator.evaluate((el) => {
    if (el && typeof el.focus === 'function') {
      el.focus();
      return true;
    }
    return false;
  }).catch(() => false);
}

async function resolveComposerClickPoint(inputLocator, viewportOrigin) {
  return resolveLocatorScreenPoint(inputLocator, viewportOrigin, { anchor: 'composer' });
}

async function isInputFocusedViaDom(inputLocator) {
  if (!inputLocator || typeof inputLocator.evaluate !== 'function') return false;
  return inputLocator.evaluate((el) => (
    typeof document !== 'undefined'
    && Boolean(el)
    && (document.activeElement === el || (typeof el.contains === 'function' && el.contains(document.activeElement)))
  )).catch(() => false);
}

async function waitForUploadActivityStart(page, selectors, networkMonitor, baseline, timeoutMs = 1500, pollMs = 80) {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  const interval = Math.max(10, pollMs);
  while (Date.now() < deadline) {
    const status = await countAttachments(page, selectors).catch(() => null);
    const netTotal = Number(networkMonitor?.getUploadState?.()?.totalCount || 0);
    if (
      (status && Number(status.previewCount || 0) > baseline.previewCount)
      || (status && Number(status.loadingCount || 0) > baseline.loadingCount)
      || netTotal > baseline.netTotal
    ) {
      return true;
    }
    await new Promise((r) => setTimeout(r, interval));
  }
  return false;
}

async function uploadViaOsClipboardPaste(page, inputLocator, params = {}) {
  const {
    fileEntries = [],
    selectors,
    networkMonitor = null,
    allowedApps = ['Antigravity'],
    viewportOrigin = null,
    writeClipboardFilePathsFn = writeClipboardFilePaths,
    writeClipboardImageFileFn = writeClipboardImageFile,
    triggerOsClickAtFn = triggerOsClickAt,
    triggerOsPasteShortcutFn = triggerOsPasteShortcut,
    focusSettleMs = 80,
    fileDetectTimeoutMs = 1500,
    imageDetectTimeoutMs = 2000,
    pollMs = 80,
    alreadyFocusedViaOs = false,
    initialClickDiagnostics = null,
  } = params;

  const hasViewportOrigin = Boolean(
    viewportOrigin && Number.isFinite(Number(viewportOrigin.x)) && Number.isFinite(Number(viewportOrigin.y))
  );
  const diagnostics = {
    hasViewportOrigin,
    totalFiles: fileEntries.length,
    pastedViaFileUrl: 0,
    pastedViaImagePng: 0,
    fallbackCount: 0,
    firstClick: initialClickDiagnostics
      ? {
          ok: Boolean(initialClickDiagnostics.ok),
          reason: initialClickDiagnostics.reason || '',
        }
      : null,
    perFile: [],
  };

  let accessibilityDenied = Boolean(
    initialClickDiagnostics
    && !initialClickDiagnostics.ok
    && initialClickDiagnostics.reason === 'accessibility_denied'
  );

  if (
    initialClickDiagnostics
    && !initialClickDiagnostics.ok
    && (initialClickDiagnostics.reason === 'accessibility_denied' || initialClickDiagnostics.reason === 'not_frontmost')
  ) {
    diagnostics.fallbackCount = fileEntries.length;
    return {
      channel: '',
      pastedCount: 0,
      remainingEntries: [...fileEntries],
      blocked: true,
      accessibilityDenied,
      diagnostics,
    };
  }

  const snapshotBaseline = async () => {
    const dom = await countAttachments(page, selectors).catch(() => ({ previewCount: 0, loadingCount: 0 }));
    const netTotal = Number(networkMonitor?.getUploadState?.()?.totalCount || 0);
    return {
      previewCount: Number(dom?.previewCount || 0),
      loadingCount: Number(dom?.loadingCount || 0),
      netTotal,
    };
  };

  const focusForOsPaste = async () => {
    const clickPoint = await resolveComposerClickPoint(inputLocator, viewportOrigin);
    if (clickPoint) {
      const clickRes = await Promise.resolve(
        triggerOsClickAtFn({ x: clickPoint.x, y: clickPoint.y, allowedApps })
      ).catch((err) => ({ ok: false, reason: 'click_error', error: err?.message || String(err) }));
      return { usedOsClick: true, clickRes };
    }
    await focusInputViaPureDom(inputLocator);
    return { usedOsClick: false, clickRes: null };
  };

  let focusedOnce = Boolean(alreadyFocusedViaOs);
  let blocked = false;
  const remainingEntries = [];

  for (let i = 0; i < fileEntries.length; i += 1) {
    const entry = fileEntries[i];
    const kind = entry.isImage ? 'image' : (entry.isMedia ? 'video' : 'doc');
    const needFocus = !focusedOnce || !(await isInputFocusedViaDom(inputLocator));
    if (needFocus) {
      const focusState = await focusForOsPaste();
      if (focusState.usedOsClick) {
        if (!diagnostics.firstClick) {
          diagnostics.firstClick = {
            ok: Boolean(focusState.clickRes?.ok),
            reason: focusState.clickRes?.reason || '',
          };
        }
        if (
          !focusState.clickRes?.ok
          && (focusState.clickRes?.reason === 'accessibility_denied' || focusState.clickRes?.reason === 'not_frontmost')
        ) {
          if (focusState.clickRes?.reason === 'accessibility_denied') accessibilityDenied = true;
          remainingEntries.push(...fileEntries.slice(i));
          blocked = true;
          break;
        }
        if (!focusState.clickRes?.ok) {
          await focusInputViaPureDom(inputLocator);
        }
      }
      focusedOnce = true;
      if (focusSettleMs > 0) await new Promise((r) => setTimeout(r, focusSettleMs));
    }

    // Attempt A: Per-file Finder NSURL object + OS Cmd+V (Gemini drops 2nd file in multi-file paste)
    let uploaded = false;
    const fileBaseline = await snapshotBaseline();
    const copiedFile = await Promise.resolve(writeClipboardFilePathsFn([entry.filePath])).catch(() => false);
    if (copiedFile) {
      const pasteRes = await Promise.resolve(triggerOsPasteShortcutFn({ allowedApps })).catch(() => ({ ok: false }));
      if (!pasteRes?.ok) {
        if (pasteRes?.reason === 'accessibility_denied' || pasteRes?.needsAccessibilityPermission === true) {
          accessibilityDenied = true;
        }
        remainingEntries.push(...fileEntries.slice(i));
        blocked = true;
        break;
      }
      const started = await waitForUploadActivityStart(page, selectors, networkMonitor, fileBaseline, fileDetectTimeoutMs, pollMs);
      if (started) {
        diagnostics.pastedViaFileUrl += 1;
        diagnostics.perFile.push({ kind, ok: true, method: 'file_url' });
        uploaded = true;
      }
    }

    if (uploaded) continue;

    // Attempt B: Image-only NSPasteboardTypePNG fallback if file-URL paste didn't start upload
    if (entry.isImage) {
      const imgBaseline = await snapshotBaseline();
      const copiedImg = await Promise.resolve(writeClipboardImageFileFn(entry.filePath)).catch(() => false);
      if (copiedImg) {
        if (!(await isInputFocusedViaDom(inputLocator))) {
          const refocusState = await focusForOsPaste();
          if (refocusState.usedOsClick && !refocusState.clickRes?.ok) {
            if (refocusState.clickRes?.reason === 'accessibility_denied' || refocusState.clickRes?.reason === 'not_frontmost') {
              if (refocusState.clickRes?.reason === 'accessibility_denied') accessibilityDenied = true;
              remainingEntries.push(...fileEntries.slice(i));
              blocked = true;
              break;
            }
            await focusInputViaPureDom(inputLocator);
          }
          if (focusSettleMs > 0) await new Promise((r) => setTimeout(r, focusSettleMs));
        }
        const pasteRes = await Promise.resolve(triggerOsPasteShortcutFn({ allowedApps })).catch(() => ({ ok: false }));
        if (!pasteRes?.ok) {
          if (pasteRes?.reason === 'accessibility_denied' || pasteRes?.needsAccessibilityPermission === true) {
            accessibilityDenied = true;
          }
          remainingEntries.push(...fileEntries.slice(i));
          blocked = true;
          break;
        }
        const started = await waitForUploadActivityStart(page, selectors, networkMonitor, imgBaseline, imageDetectTimeoutMs, pollMs);
        if (started) {
          diagnostics.pastedViaImagePng += 1;
          diagnostics.perFile.push({ kind: 'image', ok: true, method: 'image_png' });
          uploaded = true;
        }
      }
    }

    if (!uploaded) {
      remainingEntries.push(entry);
      diagnostics.perFile.push({ kind, ok: false, method: 'fallback' });
    }
  }

  diagnostics.fallbackCount = remainingEntries.length;
  const channel = diagnostics.pastedViaFileUrl > 0 && diagnostics.pastedViaImagePng > 0
    ? 'os_paste_mixed'
    : diagnostics.pastedViaFileUrl > 0
      ? 'os_paste_files'
      : diagnostics.pastedViaImagePng > 0
        ? 'os_paste_image'
        : '';

  return {
    channel,
    pastedCount: diagnostics.pastedViaFileUrl + diagnostics.pastedViaImagePng,
    remainingEntries,
    blocked,
    accessibilityDenied,
    diagnostics,
  };
}

const DEFAULT_WORKSPACE_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
const MEDIA_UPLOAD_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp',
  '.mp4', '.mov', '.webm', '.avi', '.mkv',
]);
const IMAGE_UPLOAD_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

/**
 * Re-validates HUD-supplied workspace relative paths against the Fail-Closed sandbox
 * before uploading them directly via CDP `setInputFiles`.
 */
export function resolveSafeWorkspaceAttachments(
  workspaceRoot,
  relPaths = [],
  { maxBytes = DEFAULT_WORKSPACE_ATTACHMENT_MAX_BYTES, brainRoot = '' } = {}
) {
  if (!Array.isArray(relPaths) || relPaths.length === 0) return [];

  const uniqueInputs = Array.from(
    new Set(
      relPaths
        .map((p) => String(p || '').trim())
        .filter(Boolean)
    )
  );
  if (uniqueInputs.length === 0) return [];

  const seenRealPaths = new Set();
  const resolved = [];

  for (const rel of uniqueInputs) {
    const check = validateWorkspaceFileSandbox(workspaceRoot, rel, { maxBytes, brainRoot });
    if (!check.ok) {
      if (
        check.reason === 'outside_workspace'
        || check.reason === 'sensitive_file'
        || check.reason === 'ignored_path'
        || check.reason === 'brain_sidecar'
        || check.reason === 'disallowed_brain_ext'
      ) {
        throw new Error(`不允许附带工作区外或受限文件: ${rel}`);
      }
      if (check.reason === 'too_large') {
        throw new Error(`关联文件超过 20MB 上限: ${rel}`);
      }
      throw new Error(`关联文件不存在或不可读取: ${rel}`);
    }
    if (seenRealPaths.has(check.realPath)) continue;
    seenRealPaths.add(check.realPath);
    resolved.push({
      filePath: check.realPath,
      relPath: check.relPath,
      filename: path.basename(check.realPath),
      size: check.sizeBytes,
      ext: check.ext,
      category: check.category,
      isMedia: MEDIA_UPLOAD_EXTS.has(check.ext),
      isImage: IMAGE_UPLOAD_EXTS.has(check.ext),
    });
  }

  return resolved;
}

async function uploadFilesUnified(page, inputLocator, workspaceRoot, attachments, extraDocFiles, selectors, options = {}) {
  const {
    timeoutMs = 30000,
    networkMonitor = null,
    settleBufferMs = 300,
    minNetworkObserveMs = 400,
    partialGraceMs = 3000,
    pollIntervalMs = 150,
    fallbackInterChannelDelayMs = 200,
    preferZeroClickUpload = false,
    osPasteEnabled = false,
    platform = process.platform,
    allowedOsPasteApps = ['Antigravity'],
    viewportOrigin = null,
    writeClipboardFilePathsFn = writeClipboardFilePaths,
    writeClipboardImageFileFn = writeClipboardImageFile,
    triggerOsClickAtFn = triggerOsClickAt,
    triggerOsPasteShortcutFn = triggerOsPasteShortcut,
    osPasteFocusSettleMs = 80,
    osPasteFileDetectMs = 1500,
    osPasteImageDetectMs = 2000,
    osPastePollMs = 80,
    alreadyFocusedViaOs = false,
    initialClickDiagnostics = null,
  } = options;

  const extraFileObjects = Array.isArray(extraDocFiles)
    ? extraDocFiles.filter((f) => f && f.filePath)
    : (extraDocFiles && extraDocFiles.filePath ? [extraDocFiles] : []);
  const hasExtraFiles = extraFileObjects.length > 0;
  const allArePureImages = !hasExtraFiles && attachments.length > 0 && attachments.every((a) => {
    return a.isImage !== undefined
      ? Boolean(a.isImage)
      : String(a.mimeType || '').startsWith('image/');
  });

  if (attachments.length === 0 && !hasExtraFiles) {
    return { count: 0, settled: true, channel: 'none' };
  }

  // Materialize all attachments into a single unified list (plus doc/media subsets for fallback)
  const { tmpDir } = getGlobalBridgePaths();
  fs.mkdirSync(tmpDir, { recursive: true });
  const now = Date.now();
  const docPaths = [];
  const mediaPaths = [];
  const allFilePaths = [];
  const fileEntries = [];

  for (const f of extraFileObjects) {
    allFilePaths.push(f.filePath);
    if (f.isMedia) mediaPaths.push(f.filePath);
    else docPaths.push(f.filePath);
    fileEntries.push({
      filePath: f.filePath,
      isImage: Boolean(f.isImage),
      isMedia: Boolean(f.isMedia),
    });
  }

  attachments.forEach((item, idx) => {
    if (!item?.base64) return;
    const tmpPath = path.join(tmpDir, `upload-${now}-${idx}-${sanitizeFilename(item.name, `file-${idx}`)}`);
    fs.writeFileSync(tmpPath, Buffer.from(item.base64, 'base64'));
    const mime = String(item.mimeType || '');
    const isImage = item.isImage !== undefined ? Boolean(item.isImage) : mime.startsWith('image/');
    const isMedia = Boolean(isImage || item.isVideo || mime.startsWith('video/'));
    allFilePaths.push(tmpPath);
    if (isMedia) mediaPaths.push(tmpPath);
    else docPaths.push(tmpPath);
    fileEntries.push({
      filePath: tmpPath,
      isImage,
      isMedia,
    });
  });

  if (allFilePaths.length === 0) {
    return { count: 0, settled: true, channel: 'none' };
  }

  const before = await countAttachments(page, selectors);
  networkMonitor?.markPhase('uploadTriggeredAt');

  let channel = '';
  let osPasteDiagnostics = null;
  let accessibilityDenied = false;
  if (preferZeroClickUpload) {
    // Fill-only mode: eliminate synthetic Playwright CDP mouse clicks to avoid tripping BotGuard
    let usedOsChannel = '';
    let usedInputFiles = false;
    let usedFileChooser = false;
    let remainingEntries = [...fileEntries];

    if (osPasteEnabled && platform === 'darwin') {
      const osRes = await uploadViaOsClipboardPaste(page, inputLocator, {
        fileEntries,
        selectors,
        networkMonitor,
        allowedApps: allowedOsPasteApps,
        viewportOrigin,
        writeClipboardFilePathsFn,
        writeClipboardImageFileFn,
        triggerOsClickAtFn,
        triggerOsPasteShortcutFn,
        focusSettleMs: osPasteFocusSettleMs,
        fileDetectTimeoutMs: osPasteFileDetectMs,
        imageDetectTimeoutMs: osPasteImageDetectMs,
        pollMs: osPastePollMs,
        alreadyFocusedViaOs,
        initialClickDiagnostics,
      });
      usedOsChannel = osRes.channel || '';
      osPasteDiagnostics = osRes.diagnostics || null;
      accessibilityDenied = Boolean(osRes.accessibilityDenied);
      remainingEntries = osRes.remainingEntries;
    }

    let remDocs = remainingEntries.filter((e) => !e.isMedia).map((e) => e.filePath);
    let remMedia = remainingEntries.filter((e) => e.isMedia).map((e) => e.filePath);

    if (remDocs.length > 0) {
      const okDocs = await setFilesViaHiddenInput(page, remDocs, selectors.gemini?.fileInputDocs || []);
      if (okDocs) {
        remDocs = [];
        usedInputFiles = true;
      }
    }
    if (usedInputFiles && remMedia.length > 0 && fallbackInterChannelDelayMs > 0) {
      await new Promise((r) => setTimeout(r, fallbackInterChannelDelayMs));
    }
    if (remMedia.length > 0) {
      const okMedia = await setFilesViaHiddenInput(page, remMedia, selectors.gemini?.fileInputMedia || []);
      if (okMedia) {
        remMedia = [];
        usedInputFiles = true;
      }
    }

    const leftover = [...remDocs, ...remMedia];
    if (leftover.length > 0) {
      const chooserRes = await uploadViaNativeFileChooser(page, leftover, selectors);
      if (chooserRes.ok) {
        usedFileChooser = true;
      } else if (allArePureImages && leftover.length === allFilePaths.length) {
        const res = await pasteImagesIntoInput(page, inputLocator, attachments, selectors, timeoutMs);
        networkMonitor?.markPhase('uploadSettledAt', { uploadChannel: 'paste' });
        return { count: attachments.length, settled: res.settled, channel: 'paste' };
      } else if (remDocs.length > 0) {
        throw new Error('未能定位 Gemini 文档上传通道（请核对 config/selectors.json 中的 fileInputDocs）');
      } else {
        throw new Error('未能定位 Gemini 图片/视频上传通道（请核对 config/selectors.json 中的 fileInputMedia）');
      }
    }

    if (usedOsChannel && usedInputFiles) {
      channel = 'os_paste_and_input_files';
    } else if (usedOsChannel && usedFileChooser) {
      channel = 'os_paste_and_filechooser';
    } else if (usedOsChannel) {
      channel = usedOsChannel;
    } else if (usedInputFiles) {
      channel = 'input_files';
    } else {
      channel = 'filechooser';
    }
  } else {
    // Primary: native trusted click "+" -> Upload files / Files + single-batch filechooser.setFiles
    const chooserRes = await uploadViaNativeFileChooser(page, allFilePaths, selectors);
    if (chooserRes.ok) {
      channel = 'filechooser';
    } else {
      // Fallback 1: hidden <input type="file"> (with inter-channel pause when both docs and media exist)
      let fallbackOk = true;
      if (docPaths.length > 0) {
        const okDocs = await setFilesViaHiddenInput(page, docPaths, selectors.gemini?.fileInputDocs || []);
        if (!okDocs) {
          throw new Error('未能定位 Gemini 文档上传通道（请核对 config/selectors.json 中的 fileInputDocs）');
        }
      }
      if (docPaths.length > 0 && mediaPaths.length > 0 && fallbackInterChannelDelayMs > 0) {
        await new Promise((r) => setTimeout(r, fallbackInterChannelDelayMs));
      }
      if (mediaPaths.length > 0) {
        const okMedia = await setFilesViaHiddenInput(page, mediaPaths, selectors.gemini?.fileInputMedia || []);
        if (!okMedia) {
          if (allArePureImages) {
            fallbackOk = false;
          } else {
            throw new Error('未能定位 Gemini 图片/视频上传通道（请核对 config/selectors.json 中的 fileInputMedia）');
          }
        }
      }

      if (fallbackOk) {
        channel = 'input_files';
      } else {
        // Fallback 2: synthetic paste strictly for pure images when neither filechooser nor file input worked
        const res = await pasteImagesIntoInput(page, inputLocator, attachments, selectors, timeoutMs);
        networkMonitor?.markPhase('uploadSettledAt', { uploadChannel: 'paste' });
        return { count: attachments.length, settled: res.settled, channel: 'paste' };
      }
    }
  }

  const settleRes = await waitForAttachmentsSettled(page, before, allFilePaths.length, selectors, {
    timeoutMs: Math.max(timeoutMs, 30000),
    networkMonitor,
    settleBufferMs,
    minNetworkObserveMs,
    partialGraceMs,
    pollIntervalMs,
  });
  networkMonitor?.markPhase('uploadSettledAt', { uploadChannel: channel });
  return { count: allFilePaths.length, settled: settleRes.settled, channel, accessibilityDenied, osPasteDiagnostics };
}

async function isToolControlActive(locator) {
  return locator.evaluate((el) => (
    el.getAttribute('aria-checked') === 'true'
    || el.getAttribute('aria-pressed') === 'true'
  )).catch(() => false);
}

async function dismissOpenMenus(page, times = 2, osContext = null) {
  for (let i = 0; i < times; i += 1) {
    await pressKeyOsFirst(page, 'Escape', osContext).catch(() => {});
    if (i + 1 < times) await new Promise((r) => setTimeout(r, 80));
  }
}

function getToolMatchPattern(toolName) {
  const normalized = String(toolName || '').trim().toLowerCase();
  if (normalized === 'canvas') return /canvas|画布/i;
  if (normalized === 'deep_research') return /deep\s*research|深度研究/i;
  return null;
}

async function hasActiveToolChip(page, toolName, selectors) {
  const pattern = getToolMatchPattern(toolName);
  const closeSelectors = selectors.gemini?.activeToolCloseButton || [];
  if (!pattern || closeSelectors.length === 0) return false;

  for (const sel of closeSelectors) {
    let locList;
    let count = 0;
    try {
      locList = page.locator(sel);
      count = await locList.count();
    } catch {
      continue;
    }
    if (count <= 0) continue;

    for (let i = 0; i < count; i += 1) {
      const item = locList.nth(i);
      const visible = await item.isVisible().catch(() => false);
      if (!visible) continue;
      const label = await item.evaluate((el) => {
        const aria = el.getAttribute('aria-label') || '';
        const chip = el.closest?.('gem-attachment, mat-basic-chip, toolbox-drawer');
        const chipText = chip?.textContent || '';
        return `${aria} ${chipText}`.trim();
      }).catch(() => '');
      if (pattern.test(label)) return true;
    }
  }
  return false;
}

export async function reconcileGeminiToolState(page, inputLocator, geminiTool, selectors, options = {}) {
  const focusSettleMs = Number.isFinite(options.focusSettleMs) ? Math.max(0, options.focusSettleMs) : 120;
  const osContext = options.osContext || null;
  const skipInitialFocus = Boolean(options.skipInitialFocus);
  if (inputLocator && !skipInitialFocus) {
    const focusRes = await clickLocatorOsFirst(inputLocator, osContext, {
      anchor: 'composer',
      cdpTimeoutMs: 3000,
      allowDomClickFallback: false,
    });
    if (!focusRes.ok) {
      await focusInputSafely(inputLocator);
    }
    if (focusSettleMs > 0) {
      await new Promise((r) => setTimeout(r, focusSettleMs));
    }
  }

  if (!geminiTool) {
    const cleared = await deactivateActiveGeminiTools(page, selectors, { osContext }).catch(() => 0);
    return { toolActivated: false, reused: false, cleared };
  }

  const cleared = await deactivateActiveGeminiTools(page, selectors, { keepTool: geminiTool, osContext }).catch(() => 0);
  if (await hasActiveToolChip(page, geminiTool, selectors).catch(() => false)) {
    return { toolActivated: true, reused: true, cleared };
  }
  const toolActivated = await activateGeminiTool(page, geminiTool, selectors, {
    osContext,
    menuOpenSettleMs: options.menuOpenSettleMs,
  });
  return { toolActivated, reused: false, cleared };
}

export async function deactivateActiveGeminiTools(page, selectors, options = {}) {
  const closeSelectors = selectors.gemini?.activeToolCloseButton || [];
  if (closeSelectors.length === 0) return 0;

  const keepPattern = getToolMatchPattern(options?.keepTool);
  const osContext = options?.osContext || null;

  let cleared = 0;
  for (let pass = 0; pass < 3; pass += 1) {
    let clickedInPass = false;
    for (const sel of closeSelectors) {
      let locList;
      let count = 0;
      try {
        locList = page.locator(sel);
        count = await locList.count();
      } catch {
        continue;
      }
      if (count <= 0) continue;

      for (let i = 0; i < count; i += 1) {
        const item = locList.nth(i);
        const visible = await item.isVisible().catch(() => false);
        if (!visible) continue;

        const isDisabled = await item.evaluate((el) => (
          Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true')
        )).catch(() => false);
        if (isDisabled) continue;

        if (keepPattern) {
          const label = await item.evaluate((el) => {
            const aria = el.getAttribute('aria-label') || '';
            const chip = el.closest?.('gem-attachment, mat-basic-chip, toolbox-drawer');
            const chipText = chip?.textContent || '';
            return `${aria} ${chipText}`.trim();
          }).catch(() => '');
          if (keepPattern.test(label)) continue;
        }

        await clickLocatorOsFirst(item, osContext, { cdpTimeoutMs: 2000, allowDomClickFallback: true });
        cleared += 1;
        clickedInPass = true;
        await new Promise((r) => setTimeout(r, 150));
        break;
      }
      if (clickedInPass) break;
    }
    if (!clickedInPass) break;
  }
  return cleared;
}

export async function activateGeminiTool(page, toolName, selectors, options = {}) {
  const osContext = options?.osContext || null;
  const menuOpenSettleMs = Number.isFinite(options?.menuOpenSettleMs) ? Math.max(0, options.menuOpenSettleMs) : 120;
  const toolSelectors = toolName === 'canvas'
    ? (selectors.gemini?.canvasToolButton || [])
    : toolName === 'deep_research'
      ? (selectors.gemini?.deepResearchToolButton || [])
      : [];
  if (toolSelectors.length === 0) return false;

  // 1. Direct visible button
  const direct = await findFirstVisibleLocator(page, toolSelectors, 600);
  if (direct) {
    if (await isToolControlActive(direct.locator)) return true;
    await clickLocatorOsFirst(direct.locator, osContext, { cdpTimeoutMs: 2500, allowDomClickFallback: true });
    await new Promise((r) => setTimeout(r, 250));
    return true;
  }

  // 2. Open "Upload & tools" menu and locate matching tool item (supporting nested "More tools" submenu)
  const toolsBtn = await findFirstVisibleLocator(page, selectors.gemini?.uploadToolsButton || [], 1800);
  if (!toolsBtn) return false;

  await clickLocatorOsFirst(toolsBtn.locator, osContext, { cdpTimeoutMs: 2500, allowDomClickFallback: true });
  if (osContext?.osInteractionEnabled && menuOpenSettleMs > 0) {
    await new Promise((r) => setTimeout(r, menuOpenSettleMs));
  }
  let menuItem = await findFirstVisibleLocator(page, toolSelectors, 500);

  if (!menuItem) {
    const moreItem = await findFirstVisibleLocator(page, selectors.gemini?.moreToolsMenuItem || [], 1500);
    if (moreItem) {
      await hoverLocatorOsFirst(moreItem.locator, osContext, { cdpTimeoutMs: 2000 });
      await new Promise((r) => setTimeout(r, 300));
      menuItem = await findFirstVisibleLocator(page, toolSelectors, 1000);
      if (!menuItem) {
        await clickLocatorOsFirst(moreItem.locator, osContext, { cdpTimeoutMs: 2000, allowDomClickFallback: true });
        menuItem = await findFirstVisibleLocator(page, toolSelectors, 1500);
      }
    }
  }

  if (menuItem) {
    if (await isToolControlActive(menuItem.locator)) {
      await dismissOpenMenus(page, 2, osContext);
      return true;
    }
    await clickLocatorOsFirst(menuItem.locator, osContext, { cdpTimeoutMs: 2500, allowDomClickFallback: true });
    await new Promise((r) => setTimeout(r, 250));
    return true;
  }

  await dismissOpenMenus(page, 2, osContext);
  return false;
}

async function focusInputSafely(inputLocator) {
  try {
    await inputLocator.click({ timeout: 3000 });
  } catch {
    await inputLocator.click({ force: true, timeout: 3000 }).catch(() => {});
    await inputLocator.evaluate((el) => {
      if (typeof el.focus === 'function') el.focus();
    }).catch(() => {});
  }
}

async function pasteImagesIntoInput(page, inputLocator, images, selectors, timeoutMs = 15000) {
  if (!Array.isArray(images) || images.length === 0) return { pasted: 0 };

  const before = await countAttachments(page, selectors);
  await focusInputSafely(inputLocator);

  await inputLocator.evaluate(async (el, imgs) => {
    const dt = new DataTransfer();
    for (let i = 0; i < imgs.length; i += 1) {
      const img = imgs[i];
      const binary = atob(img.base64);
      const bytes = new Uint8Array(binary.length);
      for (let j = 0; j < binary.length; j += 1) {
        bytes[j] = binary.charCodeAt(j);
      }
      const mime = img.mimeType || 'image/png';
      const ext = mime.split('/')[1] || 'png';
      const file = new File([bytes], img.name || `bridge-image-${i + 1}.${ext}`, { type: mime });
      dt.items.add(file);
    }
    el.focus();
    const pasteEvent = new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(pasteEvent);
  }, images);

  // Poll until thumbnails appear inside the input area and visible loading indicators finish
  const deadline = Date.now() + timeoutMs;
  let partialReadySince = 0;
  while (Date.now() < deadline) {
    const status = await countAttachments(page, selectors);
    const delta = status.previewCount - before.previewCount;
    if (delta >= images.length && status.loadingCount === 0) {
      await new Promise((r) => setTimeout(r, 250));
      return { pasted: images.length, settled: true };
    }
    if (delta > 0 && status.loadingCount === 0) {
      if (!partialReadySince) partialReadySince = Date.now();
      if (Date.now() - partialReadySince >= 750) {
        return { pasted: images.length, settled: true };
      }
    } else {
      partialReadySince = 0;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return { pasted: images.length, settled: false };
}

async function insertTextIntoInput(page, inputLocator, text, options = {}) {
  const preSendPauseMs = Number.isFinite(options.preSendPauseMs) ? Math.max(0, options.preSendPauseMs) : 240;
  const pasteVerifyDelayMs = Number.isFinite(options.pasteVerifyDelayMs) ? Math.max(0, options.pasteVerifyDelayMs) : 80;
  const focusAfterClickMs = Number.isFinite(options.focusAfterClickMs) ? Math.max(0, options.focusAfterClickMs) : 80;
  const osContext = options.osContext || null;
  const clipboardWriter = typeof options.writeClipboardText === 'function'
    ? options.writeClipboardText
    : writeClipboardText;

  let method = '';
  const platform = osContext?.platform || process.platform;
  const canTryOsPaste = Boolean(
    osContext?.osInteractionEnabled
    && platform === 'darwin'
    && osContext?.viewportOrigin
  );
  let clipboardCopied = null;

  if (canTryOsPaste) {
    clipboardCopied = await Promise.resolve(clipboardWriter(text)).catch(() => false);
    if (clipboardCopied) {
      const alreadyFocused = Boolean(options.composerAlreadyFocused) && (await isInputFocusedViaDom(inputLocator));
      const clickPoint = alreadyFocused
        ? null
        : await resolveLocatorScreenPoint(inputLocator, osContext.viewportOrigin, {
            anchor: 'composer',
          });
      if (alreadyFocused || clickPoint) {
        const existingLen = await inputLocator.evaluate((el) => (
          String(el.innerText || el.textContent || el.value || '').trim().length
        )).catch(() => 0);
        const pasteFn = typeof osContext.triggerOsPasteShortcutFn === 'function'
          ? osContext.triggerOsPasteShortcutFn
          : triggerOsPasteShortcut;
        const verifyPaste = async () => {
          const verifyDeadline = Date.now() + Math.max(pasteVerifyDelayMs, 250);
          let pastedLen = null;
          while (true) {
            pastedLen = await inputLocator.evaluate((el) => (
              String(el.innerText || el.textContent || el.value || '').trim().length
            )).catch(() => null);
            if (typeof pastedLen !== 'number' || pastedLen > 0 || Date.now() >= verifyDeadline) {
              break;
            }
            await new Promise((r) => setTimeout(r, 50));
          }
          return typeof pastedLen !== 'number' || pastedLen > 0;
        };

        let pasteRes = await Promise.resolve(pasteFn({
          allowedApps: osContext.allowedApps || ['Antigravity'],
          platform,
          clickPoint,
          selectAllBeforePaste: existingLen > 0,
          focusAfterClickMs,
          triggerOsClickAtFn: osContext.triggerOsClickAtFn,
        })).catch(() => ({ ok: false }));
        let verified = pasteRes?.ok ? await verifyPaste() : false;

        if (!verified && alreadyFocused) {
          const retryPoint = await resolveLocatorScreenPoint(inputLocator, osContext.viewportOrigin, {
            anchor: 'composer',
          });
          if (retryPoint) {
            pasteRes = await Promise.resolve(pasteFn({
              allowedApps: osContext.allowedApps || ['Antigravity'],
              platform,
              clickPoint: retryPoint,
              selectAllBeforePaste: existingLen > 0,
              focusAfterClickMs,
              triggerOsClickAtFn: osContext.triggerOsClickAtFn,
            })).catch(() => ({ ok: false }));
            verified = pasteRes?.ok ? await verifyPaste() : false;
          }
        }

        if (verified) {
          method = 'os_clipboard_paste';
        }
      }
    }
  }

  if (!method) {
    await focusInputSafely(inputLocator);

    // Clear residual ghost/placeholder text using native lowercase keyboard shortcuts
    const selectAllKey = process.platform === 'darwin' ? 'Meta+a' : 'Control+a';
    const pasteKey = process.platform === 'darwin' ? 'Meta+v' : 'Control+v';
    await page.keyboard?.press?.(selectAllKey)?.catch?.(() => {});
    await page.keyboard?.press?.('Backspace')?.catch?.(() => {});

    const copied = clipboardCopied !== null
      ? clipboardCopied
      : await Promise.resolve(clipboardWriter(text)).catch(() => false);
    if (copied && typeof page.keyboard?.press === 'function') {
      let pasted = false;
      try {
        await page.keyboard.press(pasteKey);
        pasted = true;
      } catch {
        pasted = false;
      }
      if (pasted) {
        if (pasteVerifyDelayMs > 0) {
          await new Promise((r) => setTimeout(r, pasteVerifyDelayMs));
        }
        const pastedLen = await inputLocator.evaluate((el) => (
          String(el.innerText || el.textContent || el.value || '').trim().length
        )).catch(() => null);
        if (typeof pastedLen !== 'number' || pastedLen > 0) {
          method = 'clipboard_paste';
        }
      }
    }
  }

  // Fallback only if clipboard write/paste failed or left the input box empty
  if (!method) {
    try {
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send('Input.insertText', { text });
        method = 'cdp_insert_text';
      } finally {
        await cdp.detach().catch(() => {});
      }
    } catch {
      await page.keyboard.insertText(text);
      method = 'keyboard_insert_text';
    }
  }

  if (preSendPauseMs > 0) {
    await new Promise((r) => setTimeout(r, preSendPauseMs));
  }
  return { method };
}

async function clickSendOrEnter(page, selectors, timeoutMs = 5000, options = {}) {
  const sendSelectors = selectors.gemini?.sendButton || [];
  const networkMonitor = options.networkMonitor || null;
  const postEnabledSettleMs = Number.isFinite(options.postEnabledSettleMs)
    ? Math.max(0, options.postEnabledSettleMs)
    : 0;
  const inputLocator = options.inputLocator || null;
  const osContext = options.osContext || null;
  const deadline = Date.now() + timeoutMs;
  let sawDisabled = false;

  while (Date.now() < deadline) {
    const uploadState = networkMonitor?.getUploadState?.();
    if (uploadState && (uploadState.activeCount > 0 || uploadState.hasUnfinalizedResume)) {
      await new Promise((r) => setTimeout(r, 150));
      continue;
    }

    for (const sel of sendSelectors) {
      try {
        const loc = page.locator(sel).first();
        if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) {
          const disabled = await loc.evaluate((el) => {
            return Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true');
          }).catch(() => true);
          if (disabled) {
            sawDisabled = true;
            continue;
          }
          if (sawDisabled && postEnabledSettleMs > 0) {
            await new Promise((r) => setTimeout(r, postEnabledSettleMs));
            sawDisabled = false;
            const stillActive = networkMonitor?.getUploadState?.().activeCount || 0;
            const stillDisabled = await loc.evaluate((el) => (
              Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true')
            )).catch(() => true);
            if (stillActive > 0 || stillDisabled) continue;
          }
          const clickRes = await clickLocatorOsFirst(loc, osContext, {
            cdpTimeoutMs: 3000,
            allowDomClickFallback: false,
          });
          if (clickRes.ok) {
            return { sentVia: clickRes.method === 'os_cgevent_click' ? `os_click:${sel}` : sel };
          }
        }
      } catch {
        // Retry via OS/native click rather than falling back to untrusted el.click()
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  if (inputLocator) {
    const focusRes = await clickLocatorOsFirst(inputLocator, osContext, {
      anchor: 'composer',
      cdpTimeoutMs: 3000,
      allowDomClickFallback: false,
    });
    if (!focusRes.ok && !(osContext?.osInteractionEnabled && (osContext?.platform || process.platform) === 'darwin' && osContext?.viewportOrigin)) {
      await focusInputSafely(inputLocator);
    }
  }
  const keyRes = await pressKeyOsFirst(page, 'Enter', osContext);
  return { sentVia: keyRes.method === 'os_key_code' ? 'os_enter' : 'Enter' };
}

function watchAndBindNewChatUrl(page, workspaceRoot, conversationId, transcriptPath, timeoutMs, onBound, syncGlobal = false, lastSentPreset = null, sentBundleKeys = [], coldStartDismissed = undefined) {
  if (!conversationId) return;
  const start = Date.now();
  const timer = setInterval(() => {
    if (page.isClosed() || Date.now() - start > timeoutMs) {
      clearInterval(timer);
      return;
    }
    const url = page.url();
    const chatId = extractGeminiChatId(url);
    if (chatId) {
      clearInterval(timer);
      const extra = {
        chatId,
        transcriptPath: transcriptPath || '',
        workspaceRoot,
        sendCount: 1,
        ...(typeof lastSentPreset === 'string' && lastSentPreset.trim() ? { lastSentPreset: lastSentPreset.trim() } : {}),
        ...(Array.isArray(sentBundleKeys) && sentBundleKeys.length > 0 ? { sentBundleKeys } : {}),
        ...(coldStartDismissed !== undefined ? { coldStartDismissed: Boolean(coldStartDismissed) } : {}),
      };
      const binding = syncGlobal
        ? setGlobalSessionBinding(conversationId, url, extra)
        : setSessionBinding(workspaceRoot, conversationId, url, extra);
      if (typeof onBound === 'function') onBound(binding);
    }
  }, 500);
  if (typeof timer.unref === 'function') timer.unref();
}

/**
 * Full left -> right flow: route to bound/new Gemini URL, paste images, insert prompt, send, bind new URL.
 */
export async function sendToGemini(page, payload, deps) {
  const {
    workspaceRoot,
    config,
    selectors,
    promptsConfig,
    activeSession,
    onStateChanged,
    rawTextOverride = null,
    skipSessionRouting = false,
    syncGlobal = false,
  } = deps;

  const conversationId = activeSession?.conversationId || '';
  const binding = conversationId
    ? ((syncGlobal ? getGlobalSessionBinding(conversationId) : null) || getSessionBinding(workspaceRoot, conversationId))
    : null;
  const navTimeout = config.sender?.navigationTimeoutMs ?? 20000;
  const uploadTimeout = config.sender?.imageUploadTimeoutMs ?? 15000;
  const newUrlTimeout = config.sender?.newUrlCaptureTimeoutMs ?? 20000;
  const uploadSettleBufferMs = Number.isFinite(config.sender?.uploadSettleBufferMs)
    ? config.sender.uploadSettleBufferMs
    : 300;
  const minNetworkObserveMs = Number.isFinite(config.sender?.minNetworkObserveMs)
    ? config.sender.minNetworkObserveMs
    : 400;
  const preSendPauseMs = Number.isFinite(config.sender?.preSendPauseMs)
    ? config.sender.preSendPauseMs
    : 240;
  const preWarmDetectWindowMs = Number.isFinite(config.sender?.preWarmDetectWindowMs)
    ? Math.max(0, config.sender.preWarmDetectWindowMs)
    : 450;
  const preWarmSettleBufferMs = Number.isFinite(config.sender?.preWarmSettleBufferMs)
    ? Math.max(0, config.sender.preWarmSettleBufferMs)
    : 500;
  const preWarmTimeoutMs = Number.isFinite(config.sender?.preWarmTimeoutMs)
    ? Math.max(200, config.sender.preWarmTimeoutMs)
    : 4000;
  const networkPostSendWatchMs = Number.isFinite(config.sender?.networkPostSendWatchMs)
    ? config.sender.networkPostSendWatchMs
    : 90000;
  const fallbackInterChannelDelayMs = Number.isFinite(config.sender?.fallbackInterChannelDelayMs)
    ? config.sender.fallbackInterChannelDelayMs
    : 200;
  const enableNetworkDebugLog = Boolean(
    config.sender?.enableNetworkDebugLog || process.env.HI_GEMINI_NETWORK_DEBUG === '1'
  );
  const interruptSettleBufferMs = Number.isFinite(config.sender?.interruptSettleBufferMs)
    ? config.sender.interruptSettleBufferMs
    : 350;
  const postStopSyncGraceMs = Number.isFinite(config.sender?.postStopSyncGraceMs)
    ? config.sender.postStopSyncGraceMs
    : 900;
  const autoSubmit = typeof deps.autoSubmit === 'boolean'
    ? deps.autoSubmit
    : (typeof payload?.autoSubmit === 'boolean'
        ? payload.autoSubmit
        : (typeof config.sender?.autoSubmit === 'boolean' ? config.sender.autoSubmit : false));
  const clipboardWriter = typeof deps.writeClipboardText === 'function'
    ? deps.writeClipboardText
    : writeClipboardText;
  const clipboardFilePathsWriter = typeof deps.writeClipboardFilePaths === 'function'
    ? deps.writeClipboardFilePaths
    : writeClipboardFilePaths;
  const clipboardImageFileWriter = typeof deps.writeClipboardImageFile === 'function'
    ? deps.writeClipboardImageFile
    : writeClipboardImageFile;
  const osPasteShortcutRunner = typeof deps.triggerOsPasteShortcut === 'function'
    ? deps.triggerOsPasteShortcut
    : triggerOsPasteShortcut;
  const osClickRunner = typeof deps.triggerOsClickAt === 'function'
    ? deps.triggerOsClickAt
    : triggerOsClickAt;
  const osMoveRunner = typeof deps.triggerOsMoveTo === 'function'
    ? deps.triggerOsMoveTo
    : triggerOsMoveTo;
  const osKeyCodeRunner = typeof deps.triggerOsKeyCode === 'function'
    ? deps.triggerOsKeyCode
    : triggerOsKeyCode;
  const viewportOrigin = payload?.viewportOrigin && Number.isFinite(Number(payload.viewportOrigin.x)) && Number.isFinite(Number(payload.viewportOrigin.y))
    ? { x: Number(payload.viewportOrigin.x), y: Number(payload.viewportOrigin.y) }
    : null;
  const osInteractionEnabled = Boolean(config.sender?.osPaste === true);
  const osPasteEnabled = Boolean(osInteractionEnabled && (!autoSubmit || viewportOrigin));
  const platform = deps.platform || process.platform;
  const allowedOsPasteApps = Array.isArray(deps.allowedOsPasteApps) && deps.allowedOsPasteApps.length > 0
    ? deps.allowedOsPasteApps
    : (Array.isArray(config.tiling?.antigravityProcessNames) && config.tiling.antigravityProcessNames.length > 0
        ? config.tiling.antigravityProcessNames
        : ['Antigravity']);
  const osContext = {
    osInteractionEnabled,
    platform,
    allowedApps: allowedOsPasteApps,
    viewportOrigin,
    triggerOsClickAtFn: osClickRunner,
    triggerOsMoveToFn: osMoveRunner,
    triggerOsKeyCodeFn: osKeyCodeRunner,
    triggerOsPasteShortcutFn: osPasteShortcutRunner,
  };
  const osPasteFocusSettleMs = Number.isFinite(config.sender?.osPasteFocusSettleMs)
    ? Math.max(0, config.sender.osPasteFocusSettleMs)
    : 80;
  const osPasteFileDetectMs = Number.isFinite(config.sender?.osPasteFileDetectMs)
    ? Math.max(0, config.sender.osPasteFileDetectMs)
    : 1500;
  const osPasteImageDetectMs = Number.isFinite(config.sender?.osPasteImageDetectMs)
    ? Math.max(0, config.sender.osPasteImageDetectMs)
    : 2000;
  const osPastePollMs = Number.isFinite(config.sender?.osPastePollMs)
    ? Math.max(10, config.sender.osPastePollMs)
    : 80;
  const shouldInterruptActiveGeneration = Boolean(payload?.interruptActiveGeneration);

  const attachments = Array.isArray(payload?.attachments) && payload.attachments.length > 0
    ? payload.attachments
    : (Array.isArray(payload?.images) ? payload.images : []);
  const workspaceFiles = Array.isArray(payload?.workspaceFiles) ? payload.workspaceFiles : [];
  const workspaceAttachmentPaths = Array.isArray(payload?.workspaceAttachmentPaths)
    ? payload.workspaceAttachmentPaths
    : [];
  const includeGitDiff = Boolean(payload?.includeGitDiff);
  const geminiTool = payload?.geminiTool || '';

  const sessionBrainRoot = deps.brainRoot !== undefined
    ? deps.brainRoot
    : resolveSessionBrainRoot({
        transcriptPath: activeSession?.transcriptPath || '',
        conversationId,
      });
  const resolvedWorkspaceAttachments = resolveSafeWorkspaceAttachments(
    workspaceRoot,
    workspaceAttachmentPaths,
    { brainRoot: sessionBrainRoot }
  );

  const includeGitPulse = rawTextOverride === null && Boolean(payload?.includeGitPulse);
  let bundleFile = null;
  if (workspaceFiles.length > 0 || includeGitDiff) {
    bundleFile = await createWorkspaceBundleFile(workspaceRoot, {
      filePaths: workspaceFiles,
      includeGitDiff,
      includeGitPulse,
    });
  }

  const includeRepoBootstrap = rawTextOverride === null && Boolean(payload?.includeRepoBootstrap);
  let repoBootstrapFile = null;
  if (includeRepoBootstrap) {
    repoBootstrapFile = createRepoBootstrapFile(workspaceRoot);
  }

  const preContextSlots = attachments.length
    + resolvedWorkspaceAttachments.length
    + (bundleFile ? 1 : 0)
    + (repoBootstrapFile ? 1 : 0);
  if (preContextSlots > 10) {
    throw new Error('单次最多附带 10 个附件，请移除部分附件后再发送');
  }

  const requestedTurns = rawTextOverride === null
    ? Math.max(
        config.transcript?.minTurns ?? 0,
        Math.min(config.transcript?.maxTurns ?? 10, Number(payload?.turns ?? 0))
      )
    : 0;
  const selectedTurnIds = rawTextOverride === null && Array.isArray(payload?.selectedTurnIds)
    ? payload.selectedTurnIds
    : null;
  const currentPreset = String(payload?.intentModeId || 'none').trim() || 'none';
  const presetToPersist = rawTextOverride === null ? currentPreset : null;
  const activeSddManifest = deps.sddManifest !== undefined
    ? deps.sddManifest
    : (loadWorkspaceSddManifest(workspaceRoot, { checkExistence: false }).manifest || null);
  const requestedUsePartnerSkill = rawTextOverride === null && Boolean(payload?.usePartnerSkill);
  const effectivePartnerSkill = requestedUsePartnerSkill
    ? (normalizePartnerSkillName(payload?.partnerSkill) || resolveEffectivePartnerSkill(workspaceRoot, activeSddManifest).partnerSkill)
    : null;
  const usePartnerSkill = Boolean(requestedUsePartnerSkill && effectivePartnerSkill);
  const coldStartDismissedToPersist = usePartnerSkill
    ? false
    : (payload?.coldStartDismissed === true ? true : undefined);
  const sentBundleKeysRaw = rawTextOverride === null && Array.isArray(payload?.sentBundleKeys)
    ? payload.sentBundleKeys.filter((k) => typeof k === 'string' && k.trim())
    : [];
  const sentBundleKeysToPersist = Array.from(new Set([
    ...sentBundleKeysRaw,
    ...(usePartnerSkill ? [`partnerSkill:${effectivePartnerSkill}`] : []),
  ]));
  const hasImageAttachments = attachments.some((a) => {
    return a.isImage !== undefined ? Boolean(a.isImage) : String(a.mimeType || '').startsWith('image/');
  }) || resolvedWorkspaceAttachments.some((f) => f.isImage);
  const directiveState = resolveDirectiveMode(binding, currentPreset);
  let promptText = '';
  let turnCount = 0;
  let contextNotesFile = null;

  // Build prompt eagerly so diagnostics always capture the exact prepared payload
  if (typeof rawTextOverride === 'string') {
    promptText = rawTextOverride;
  } else {
    let transcriptSummary = '';
    if (selectedTurnIds !== null) {
      if (selectedTurnIds.length > 0 && activeSession?.transcriptPath) {
        const turns = readRecentTurns(activeSession.transcriptPath, selectedTurnIds.length, {
          selectedTurnIds,
          transcriptConfig: config.transcript,
          intentModeId: payload?.intentModeId || 'planning',
          density: payload?.contextDensity || 'auto',
        });
        turnCount = turns.length;
        transcriptSummary = formatTurnsForPrompt(turns, { workspaceRoot });
      }
    } else if (requestedTurns > 0 && activeSession?.transcriptPath) {
      const turns = readRecentTurns(activeSession.transcriptPath, requestedTurns, {
        transcriptConfig: config.transcript,
        intentModeId: payload?.intentModeId || 'planning',
        density: payload?.contextDensity || 'auto',
      });
      turnCount = turns.length;
      transcriptSummary = formatTurnsForPrompt(turns, { workspaceRoot });
    }

    const rawThreshold = config.sender?.contextAsFileThreshold;
    const threshold = rawThreshold === undefined || rawThreshold === null ? 0 : Number(rawThreshold);
    const alreadyUsingFileChannel = Boolean(bundleFile)
      || Boolean(repoBootstrapFile)
      || resolvedWorkspaceAttachments.length > 0
      || attachments.some((a) => {
        return !(a.isImage !== undefined ? Boolean(a.isImage) : String(a.mimeType || '').startsWith('image/'));
      });
    const hasSlot = preContextSlots < 10;

    let inlineSummary = transcriptSummary;
    let attachedName = '';
    if (shouldOffloadContextAsFile({
      transcriptLength: transcriptSummary.length,
      turnCount,
      threshold,
      alreadyUsingFileChannel,
      hasSlot,
    })) {
      contextNotesFile = createContextNotesFile(workspaceRoot, {
        content: transcriptSummary,
        turnCount,
      });
      if (contextNotesFile) {
        inlineSummary = '';
        attachedName = contextNotesFile.filename;
      }
    }

    const isFollowUp = !directiveState.shouldIncludeDirective;
    promptText = buildPrompt(promptsConfig, {
      intentModeId: currentPreset,
      userInput: payload?.userInput || '',
      transcriptSummary: inlineSummary,
      turnCount,
      isFollowUp,
      isPresetSwitch: directiveState.isPresetSwitch,
      includeDirective: directiveState.shouldIncludeDirective,
      hasImageAttachments,
      geminiTool,
      manifest: activeSddManifest,
      contextAttachedFilename: attachedName,
      partnerSkill: effectivePartnerSkill,
      usePartnerSkill,
    });
  }

  const extraDocFiles = [bundleFile, repoBootstrapFile, contextNotesFile, ...resolvedWorkspaceAttachments].filter(Boolean);

  if (attachments.length === 0 && extraDocFiles.length === 0 && promptText.trim().length === 0) {
    throw new Error('当前对话暂无可附带的近期日志，请输入内容或挂载附件');
  }

  const debugSnapshot = {
    timestamp: new Date().toISOString(),
    status: 'preparing',
    conversationId,
    pageUrl: page.url(),
    intentModeId: currentPreset,
    lastSentPreset: directiveState.lastSentPreset,
    isPresetSwitch: directiveState.isPresetSwitch,
    partnerSkill: effectivePartnerSkill || null,
    usePartnerSkill,
    repoBootstrapFile: repoBootstrapFile ? { filename: repoBootstrapFile.filename, size: repoBootstrapFile.size } : null,
    geminiTool,
    requestedTurns,
    selectedTurnIds,
    turnCount,
    contextAsFile: Boolean(contextNotesFile),
    contextNotesFile: contextNotesFile ? { filename: contextNotesFile.filename, size: contextNotesFile.size } : null,
    userInput: typeof rawTextOverride === 'string' ? '[rawTextOverride]' : (payload?.userInput || ''),
    promptText,
    attachmentCount: attachments.length + extraDocFiles.length,
    workspaceAttachmentPaths: resolvedWorkspaceAttachments.map((f) => f.relPath),
    bundleFile: bundleFile ? { filename: bundleFile.filename, fileCount: bundleFile.fileCount, includedDiff: bundleFile.includedDiff, size: bundleFile.size } : null,
    attachments: attachments.map((img, i) => ({
      name: img?.name || `file-${i + 1}`,
      mimeType: img?.mimeType || 'application/octet-stream',
      base64Length: typeof img?.base64 === 'string' ? img.base64.length : 0,
    })),
  };
  writeSendDebugSnapshot(workspaceRoot, debugSnapshot);

  let networkMonitor = null;
  let interruptResult = null;
  try {
    // 1. Session URL routing
    if (!skipSessionRouting) {
      const currentUrl = page.url();
      const currentChatId = extractGeminiChatId(currentUrl);
      if (binding?.url) {
        const boundChatId = binding.chatId || extractGeminiChatId(binding.url);
        if (!currentChatId || (boundChatId && currentChatId !== boundChatId)) {
          await page.goto(binding.url, { waitUntil: 'domcontentloaded', timeout: navTimeout });
        }
      } else if (currentChatId) {
        await navigateToNewGeminiChat(page, selectors, {
          appUrl: config.modeB.appUrl,
          navTimeoutMs: navTimeout,
          osContext,
        });
      }
    }

    // 1.5 Optional native interrupt & 4-condition post-stop sync settle before interacting with input
    if (shouldInterruptActiveGeneration) {
      interruptResult = await interruptActiveGenerationIfNeeded(page, selectors, {
        timeoutMs: 8000,
        settleBufferMs: interruptSettleBufferMs,
        postStopSyncGraceMs,
        osContext,
      });
    }

    // 2. Locate Gemini input box
    const inputFound = await findFirstVisibleLocator(page, selectors.gemini?.input || [], 12000);
    if (!inputFound) {
      throw new Error('未在 Gemini 页面找到输入框（请确认已登录并核对 config/selectors.json）');
    }

    // 2.5 Focus composer once via guarded OS click so collapsed sticky tool chips (e.g. Deep Research) expand
    let initialComposerClick = null;
    let composerFocusedViaOs = false;
    const initialFocusSettleMs = osPasteFocusSettleMs > 0 ? Math.max(120, osPasteFocusSettleMs) : 0;
    if (osInteractionEnabled && platform === 'darwin' && viewportOrigin) {
      const composerPoint = await resolveComposerClickPoint(inputFound.locator, viewportOrigin);
      if (composerPoint) {
        const clickRes = await Promise.resolve(osClickRunner({
          x: composerPoint.x,
          y: composerPoint.y,
          allowedApps: allowedOsPasteApps,
          platform,
        })).catch((err) => ({ ok: false, reason: 'click_error', error: err?.message || String(err) }));
        initialComposerClick = {
          ok: Boolean(clickRes?.ok),
          reason: clickRes?.reason || '',
        };
        composerFocusedViaOs = Boolean(clickRes?.ok);
        if (composerFocusedViaOs && initialFocusSettleMs > 0) {
          await new Promise((r) => setTimeout(r, initialFocusSettleMs));
        }
      }
    }

    // 3. Reconcile sticky Gemini tool chips (now visible even for plain sends after Step 2.5 OS focus)
    const skipToolInitialFocus = composerFocusedViaOs || (!autoSubmit && !geminiTool);
    const toolState = await reconcileGeminiToolState(page, inputFound.locator, geminiTool, selectors, {
      osContext,
      skipInitialFocus: skipToolInitialFocus,
      focusSettleMs: initialFocusSettleMs,
    });
    const toolActivated = Boolean(toolState.toolActivated);
    const toolMutated = Boolean(toolState.cleared > 0 || (toolState.toolActivated && !toolState.reused));

    // 4. Unified attachment upload (ephemeral upload listener when attachments exist; disk logging only when debug flag enabled)
    const totalAttachments = attachments.length + extraDocFiles.length;
    if (enableNetworkDebugLog || totalAttachments > 0) {
      networkMonitor = createSendNetworkMonitor(page, {
        workspaceRoot,
        conversationId,
        attachmentCount: totalAttachments,
        persistToDisk: enableNetworkDebugLog,
      });
    }
    const uploadResult = await uploadFilesUnified(
      page,
      inputFound.locator,
      workspaceRoot,
      attachments,
      extraDocFiles,
      selectors,
      {
        timeoutMs: uploadTimeout,
        networkMonitor,
        settleBufferMs: uploadSettleBufferMs,
        minNetworkObserveMs,
        fallbackInterChannelDelayMs,
        preferZeroClickUpload: !autoSubmit || (osInteractionEnabled && platform === 'darwin' && Boolean(viewportOrigin)),
        osPasteEnabled,
        platform,
        allowedOsPasteApps,
        viewportOrigin,
        writeClipboardFilePathsFn: clipboardFilePathsWriter,
        writeClipboardImageFileFn: clipboardImageFileWriter,
        triggerOsClickAtFn: osClickRunner,
        triggerOsPasteShortcutFn: osPasteShortcutRunner,
        osPasteFocusSettleMs,
        osPasteFileDetectMs,
        osPasteImageDetectMs,
        osPastePollMs,
        alreadyFocusedViaOs: composerFocusedViaOs && !toolMutated,
        initialClickDiagnostics: initialComposerClick,
      }
    );

    // 5. Insert text via OS clipboard + native paste (Cmd+V / Ctrl+V); only auto-submit when explicitly enabled
    let sendInfo = { sentVia: 'manual_enter' };
    let textInsertMethod = '';
    let pendingUploadsAtSendClick = 0;
    let responseBaseline = null;

    if (autoSubmit) {
      if (promptText.trim().length > 0) {
        const preWarmGate = createProcessSessionPreWarmGate(page);
        try {
          const insertRes = await insertTextIntoInput(page, inputFound.locator, promptText, {
            preSendPauseMs: 0,
            writeClipboardText: clipboardWriter,
            osContext,
            focusAfterClickMs: osPasteFocusSettleMs,
            composerAlreadyFocused: (composerFocusedViaOs && !toolMutated) || String(uploadResult.channel || '').startsWith('os_paste'),
          });
          textInsertMethod = insertRes?.method || '';
          if (networkMonitor) networkMonitor.markPhase('textInsertedAt', { textInsertMethod });
          const preWarmResult = await preWarmGate.waitUntilReady({
            detectWindowMs: preWarmDetectWindowMs,
            settleBufferMs: preWarmSettleBufferMs,
            timeoutMs: preWarmTimeoutMs,
            minFallbackPauseMs: preSendPauseMs,
          });
          if (networkMonitor) {
            networkMonitor.markPhase('preWarmSettledAt', {
              preWarmObserved: preWarmResult.observedPreWarm,
              preWarmSettled: preWarmResult.settled,
              preWarmTimedOut: preWarmResult.timedOut,
            });
          }
        } finally {
          preWarmGate.dispose();
        }
      }
      pendingUploadsAtSendClick = networkMonitor ? networkMonitor.getUploadState().activeCount : 0;
      responseBaseline = await captureResponseProgressSnapshot(page, selectors);
      if (networkMonitor) {
        networkMonitor.markPhase('sendClickedAt', {
          pendingUploadsAtSendClick,
          uploadChannel: uploadResult.channel,
        });
      }
      sendInfo = await clickSendOrEnter(page, selectors, 6000, {
        networkMonitor,
        postEnabledSettleMs: uploadResult.count > 0 ? Math.min(250, uploadSettleBufferMs) : 0,
        inputLocator: inputFound.locator,
        osContext,
      });
      if (networkMonitor) networkMonitor.markPhase('sendCompletedAt', { sentVia: sendInfo.sentVia });
    } else if (promptText.trim().length > 0) {
      // Mode A pure clipboard copy: avoid any CDP mouse click or keyboard event on .ql-editor
      const copied = await Promise.resolve(clipboardWriter(promptText)).catch(() => false);
      if (copied) {
        textInsertMethod = 'clipboard_only';
        sendInfo = { sentVia: 'manual_paste_enter' };
        if (networkMonitor) networkMonitor.markPhase('textCopiedToClipboardAt', { textInsertMethod });
      } else {
        const insertRes = await insertTextIntoInput(page, inputFound.locator, promptText, {
          preSendPauseMs: 0,
          writeClipboardText: async () => false,
        });
        textInsertMethod = insertRes?.method || '';
        sendInfo = { sentVia: 'manual_enter' };
        if (networkMonitor) networkMonitor.markPhase('textInsertedAt', { textInsertMethod });
      }
    } else {
      sendInfo = { sentVia: 'manual_enter' };
    }

    // 6. Session binding & counter update
    if (conversationId) {
      if (binding) {
        if (syncGlobal) {
          incrementGlobalSessionSendCount(conversationId, workspaceRoot, presetToPersist, sentBundleKeysToPersist);
        } else {
          incrementSessionSendCount(workspaceRoot, conversationId, presetToPersist, sentBundleKeysToPersist);
        }
        if (typeof onStateChanged === 'function') onStateChanged();
      } else {
        const nowChatId = extractGeminiChatId(page.url());
        if (nowChatId) {
          const extra = {
            chatId: nowChatId,
            transcriptPath: activeSession?.transcriptPath || '',
            workspaceRoot,
            sendCount: 1,
            ...(presetToPersist ? { lastSentPreset: presetToPersist } : {}),
            ...(sentBundleKeysToPersist.length > 0 ? { sentBundleKeys: sentBundleKeysToPersist } : {}),
            ...(coldStartDismissedToPersist !== undefined ? { coldStartDismissed: coldStartDismissedToPersist } : {}),
          };
          if (syncGlobal) {
            setGlobalSessionBinding(conversationId, page.url(), extra);
          } else {
            setSessionBinding(workspaceRoot, conversationId, page.url(), extra);
          }
          if (typeof onStateChanged === 'function') onStateChanged();
        } else {
          watchAndBindNewChatUrl(
            page,
            workspaceRoot,
            conversationId,
            activeSession?.transcriptPath || '',
            autoSubmit ? newUrlTimeout : Math.max(newUrlTimeout, 180000),
            () => {
              if (typeof onStateChanged === 'function') onStateChanged();
            },
            syncGlobal,
            presetToPersist,
            sentBundleKeysToPersist,
            coldStartDismissedToPersist
          );
        }
      }
    }

    const accessibilityUntrusted = Boolean(
      initialComposerClick?.reason === 'accessibility_denied'
      || uploadResult.accessibilityDenied
      || (osInteractionEnabled && platform === 'darwin' && deps.accessibilityTrusted === false)
    );
    const degradedReason = accessibilityUntrusted ? 'accessibility_untrusted' : '';

    const { lastSendNetworkPath } = getGlobalBridgePaths();
    writeSendDebugSnapshot(workspaceRoot, {
      ...debugSnapshot,
      status: autoSubmit ? 'sent' : 'filled',
      autoSubmit,
      sentVia: sendInfo.sentVia,
      textInsertMethod,
      uploadChannel: uploadResult.channel,
      uploadSettled: uploadResult.settled,
      ...(accessibilityUntrusted ? { accessibilityTrusted: false, degradedReason } : {}),
      ...(uploadResult.osPasteDiagnostics ? { osPasteDiagnostics: uploadResult.osPasteDiagnostics } : {}),
      pendingUploadsAtSendClick,
      networkDebugEnabled: enableNetworkDebugLog,
      ...(enableNetworkDebugLog ? { networkDiagPath: lastSendNetworkPath } : {}),
      toolActivated,
      interruptedActiveGeneration: Boolean(interruptResult?.interrupted),
      finishedAt: new Date().toISOString(),
    });
    if (autoSubmit && enableNetworkDebugLog && networkMonitor) {
      networkMonitor.watchPostSendStream(networkPostSendWatchMs, {
        baselineResponseCount: responseBaseline?.supported ? responseBaseline.responseCount : null,
        selectors,
      });
    } else if (networkMonitor) {
      networkMonitor.dispose();
    }

    const parts = [];
    if (usePartnerSkill) parts.push(`已唤醒 @${effectivePartnerSkill}`);
    if (uploadResult.count > 0) parts.push(`含 ${uploadResult.count} 个附件`);
    if (repoBootstrapFile) parts.push('含仓库概览');
    if (contextNotesFile) parts.push('含背景文档');
    if (geminiTool) parts.push(toolActivated ? `已开启 ${geminiTool}` : `未自动匹配 ${geminiTool} 按钮`);
    const warnSuffix = uploadResult.settled === false ? '（部分附件仍在上传，请留意 Gemini 状态）' : '';
    const pasteShortcut = process.platform === 'darwin' ? '⌘V' : 'Ctrl+V';
    const filledSummary = parts.length > 0 ? parts.join('，') : '';
    const message = autoSubmit
      ? `✅ 已发送至 Gemini${filledSummary ? `（${filledSummary}）` : ''}${warnSuffix}`
      : (textInsertMethod === 'clipboard_only'
          ? `✅ 提示词已复制到剪贴板${filledSummary ? `（${filledSummary}）` : ''}${warnSuffix}，请在输入框按 ${pasteShortcut} + Enter 发送`
          : `✅ 已填充至 Gemini 输入框${filledSummary ? `（${filledSummary}）` : ''}${warnSuffix}，请按 Enter 发送`);
    return {
      ok: true,
      filledOnly: !autoSubmit,
      sentVia: sendInfo.sentVia,
      textInsertMethod,
      promptText: !autoSubmit && promptText.trim().length > 0 ? promptText : '',
      filledSummary,
      warnSuffix,
      uploadChannel: uploadResult.channel,
      attachmentCount: uploadResult.count,
      responseBaselineCount: responseBaseline?.supported ? responseBaseline.responseCount : null,
      interruptedActiveGeneration: Boolean(interruptResult?.interrupted),
      ...(accessibilityUntrusted ? { accessibilityTrusted: false, degradedReason } : {}),
      message,
    };
  } catch (err) {
    if (networkMonitor) {
      if (enableNetworkDebugLog) {
        networkMonitor.persist('failed', { error: err?.message || String(err) });
      }
      networkMonitor.dispose();
    }
    writeSendDebugSnapshot(workspaceRoot, {
      ...debugSnapshot,
      status: 'failed',
      error: err?.message || String(err),
      stack: err?.stack || '',
      failedAt: new Date().toISOString(),
    });
    throw err;
  }
}
