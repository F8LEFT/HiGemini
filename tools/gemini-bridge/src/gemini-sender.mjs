import fs from 'node:fs';
import path from 'node:path';
import {
  extractChatIdFromUrl,
  getGlobalBridgePaths,
  getGlobalSessionBinding,
  getSessionBinding,
  incrementGlobalSessionSendCount,
  incrementSessionSendCount,
  setGlobalSessionBinding,
  setSessionBinding,
  writeSendDebugSnapshot,
} from './session-store.mjs';
import { formatTurnsForPrompt, readRecentTurns, validateWorkspaceFileSandbox } from './transcript-parser.mjs';
import { createWorkspaceBundleFile } from './workspace-bundler.mjs';
import { sanitizeContextForWeb, stripZeroWidthChars } from './context-sanitizer.mjs';
import { loadWorkspaceSddManifest } from './sdd-manifest-schema.mjs';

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
  const userSection = contextAttachedFilename
    ? `${cleanUserInput}\n\n（我把近期 ${turnCount || '几'} 条相关的开发背景记录整理在了附件 \`${contextAttachedFilename}\` 里，供你参考。）`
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

  return rendered.replace(/\n{3,}/g, '\n\n').trim();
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

async function countAttachments(page, selectors) {
  const containerSelectors = selectors.gemini?.inputAreaContainer || [
    'input-area-v2',
    'fieldset.input-area-fieldset',
    '.input-area',
  ];
  const previewSelectors = selectors.gemini?.attachmentPreview || [];
  const loadingSelectors = selectors.gemini?.attachmentLoading || [];
  return page.evaluate(
    ({ containers, previews, loadings }) => {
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

      const seenLoadings = new Set();
      for (const sel of loadings) {
        try {
          root.querySelectorAll(sel).forEach((el) => {
            if (isVisible(el)) seenLoadings.add(el);
          });
        } catch {}
      }

      return { previewCount: seenPreviews.size, loadingCount: seenLoadings.size, scoped: Boolean(scope) };
    },
    { containers: containerSelectors, previews: previewSelectors, loadings: loadingSelectors }
  );
}

async function waitForAttachmentsSettled(page, before, expectedIncrease, selectors, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let partialReadySince = 0;
  while (Date.now() < deadline) {
    const status = await countAttachments(page, selectors);
    const delta = status.previewCount - before.previewCount;
    if (delta >= expectedIncrease && status.loadingCount === 0) {
      await new Promise((r) => setTimeout(r, 250));
      return true;
    }
    if (delta > 0 && status.loadingCount === 0) {
      if (!partialReadySince) partialReadySince = Date.now();
      if (Date.now() - partialReadySince >= 750) {
        return true;
      }
    } else {
      partialReadySince = 0;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

function sanitizeFilename(name, fallback = 'file') {
  const cleaned = String(name || fallback).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_');
  return cleaned || fallback;
}

async function setFilesViaInputOrChooser(page, filePaths, inputSelectors, selectors) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) return false;

  // 1. Prefer direct hidden <input type="file"> (fast, zero OS dialog)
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

  // 2. Fallback: click "+" Upload & tools -> Upload files with filechooser listener
  const toolsBtn = await findFirstVisibleLocator(page, selectors.gemini?.uploadToolsButton || [], 3000);
  if (toolsBtn) {
    await toolsBtn.locator.click({ timeout: 3000 }).catch(() => toolsBtn.locator.evaluate((el) => el.click()));
    const menuItem = await findFirstVisibleLocator(page, selectors.gemini?.uploadFilesMenuItem || [], 3000);
    if (menuItem) {
      const [fileChooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 5000 }),
        menuItem.locator.click({ timeout: 3000 }).catch(() => menuItem.locator.evaluate((el) => el.click())),
      ]);
      await fileChooser.setFiles(filePaths);
      return true;
    }
  }
  return false;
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
  { maxBytes = DEFAULT_WORKSPACE_ATTACHMENT_MAX_BYTES } = {}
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
    const check = validateWorkspaceFileSandbox(workspaceRoot, rel, { maxBytes });
    if (!check.ok) {
      if (check.reason === 'outside_workspace' || check.reason === 'sensitive_file' || check.reason === 'ignored_path') {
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

async function uploadFilesDualChannel(page, inputLocator, workspaceRoot, attachments, extraDocFiles, selectors, timeoutMs = 30000) {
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

  // Fast path: pure images use synthetic ClipboardEvent paste
  if (allArePureImages) {
    const res = await pasteImagesIntoInput(page, inputLocator, attachments, selectors, timeoutMs);
    return { count: attachments.length, settled: res.settled, channel: 'paste' };
  }

  // Mixed / document / code / video / bundle / context-notes path: native <input type="file"> / filechooser
  const { tmpDir } = getGlobalBridgePaths();
  fs.mkdirSync(tmpDir, { recursive: true });
  const now = Date.now();
  const docPaths = [];
  const mediaPaths = [];

  for (const f of extraFileObjects) {
    if (f.isMedia) mediaPaths.push(f.filePath);
    else docPaths.push(f.filePath);
  }

  attachments.forEach((item, idx) => {
    if (!item?.base64) return;
    const tmpPath = path.join(tmpDir, `upload-${now}-${idx}-${sanitizeFilename(item.name, `file-${idx}`)}`);
    fs.writeFileSync(tmpPath, Buffer.from(item.base64, 'base64'));
    const mime = String(item.mimeType || '');
    const isMedia = Boolean(item.isImage || item.isVideo || mime.startsWith('image/') || mime.startsWith('video/'));
    if (isMedia) mediaPaths.push(tmpPath);
    else docPaths.push(tmpPath);
  });

  const before = await countAttachments(page, selectors);
  const expectedTotal = docPaths.length + mediaPaths.length;

  if (docPaths.length > 0) {
    const ok = await setFilesViaInputOrChooser(page, docPaths, selectors.gemini?.fileInputDocs || [], selectors);
    if (!ok) {
      throw new Error('未能定位 Gemini 文档上传通道（请核对 config/selectors.json 中的 fileInputDocs）');
    }
  }
  if (mediaPaths.length > 0) {
    const ok = await setFilesViaInputOrChooser(page, mediaPaths, selectors.gemini?.fileInputMedia || [], selectors);
    if (!ok) {
      throw new Error('未能定位 Gemini 图片/视频上传通道（请核对 config/selectors.json 中的 fileInputMedia）');
    }
  }

  const settled = await waitForAttachmentsSettled(page, before, expectedTotal, selectors, Math.max(timeoutMs, 30000));
  return { count: expectedTotal, settled, channel: 'input_files' };
}

async function isToolControlActive(locator) {
  return locator.evaluate((el) => (
    el.getAttribute('aria-checked') === 'true'
    || el.getAttribute('aria-pressed') === 'true'
  )).catch(() => false);
}

async function dismissOpenMenus(page, times = 2) {
  for (let i = 0; i < times; i += 1) {
    await page.keyboard.press('Escape').catch(() => {});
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
  if (inputLocator) {
    await focusInputSafely(inputLocator);
    if (focusSettleMs > 0) {
      await new Promise((r) => setTimeout(r, focusSettleMs));
    }
  }

  if (!geminiTool) {
    const cleared = await deactivateActiveGeminiTools(page, selectors).catch(() => 0);
    return { toolActivated: false, reused: false, cleared };
  }

  const cleared = await deactivateActiveGeminiTools(page, selectors, { keepTool: geminiTool }).catch(() => 0);
  if (await hasActiveToolChip(page, geminiTool, selectors).catch(() => false)) {
    return { toolActivated: true, reused: true, cleared };
  }
  const toolActivated = await activateGeminiTool(page, geminiTool, selectors);
  return { toolActivated, reused: false, cleared };
}

export async function deactivateActiveGeminiTools(page, selectors, options = {}) {
  const closeSelectors = selectors.gemini?.activeToolCloseButton || [];
  if (closeSelectors.length === 0) return 0;

  const keepPattern = getToolMatchPattern(options?.keepTool);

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

        await item.click({ timeout: 2000 }).catch(() => item.evaluate((el) => el.click()));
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

export async function activateGeminiTool(page, toolName, selectors) {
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
    await direct.locator.click({ timeout: 2500 }).catch(() => direct.locator.evaluate((el) => el.click()));
    await new Promise((r) => setTimeout(r, 250));
    return true;
  }

  // 2. Open "Upload & tools" menu and locate matching tool item (supporting nested "More tools" submenu)
  const toolsBtn = await findFirstVisibleLocator(page, selectors.gemini?.uploadToolsButton || [], 1800);
  if (!toolsBtn) return false;

  await toolsBtn.locator.click({ timeout: 2500 }).catch(() => toolsBtn.locator.evaluate((el) => el.click()));
  let menuItem = await findFirstVisibleLocator(page, toolSelectors, 500);

  if (!menuItem) {
    const moreItem = await findFirstVisibleLocator(page, selectors.gemini?.moreToolsMenuItem || [], 1500);
    if (moreItem) {
      await moreItem.locator.hover({ timeout: 2000 }).catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
      menuItem = await findFirstVisibleLocator(page, toolSelectors, 1000);
      if (!menuItem) {
        await moreItem.locator.click({ timeout: 2000 }).catch(() => moreItem.locator.evaluate((el) => el.click()));
        menuItem = await findFirstVisibleLocator(page, toolSelectors, 1500);
      }
    }
  }

  if (menuItem) {
    if (await isToolControlActive(menuItem.locator)) {
      await dismissOpenMenus(page, 2);
      return true;
    }
    await menuItem.locator.click({ timeout: 2500 }).catch(() => menuItem.locator.evaluate((el) => el.click()));
    await new Promise((r) => setTimeout(r, 250));
    return true;
  }

  await dismissOpenMenus(page, 2);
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

async function insertTextIntoInput(page, inputLocator, text) {
  await focusInputSafely(inputLocator);
  try {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send('Input.insertText', { text });
    } finally {
      await cdp.detach().catch(() => {});
    }
  } catch {
    await page.keyboard.insertText(text);
  }

  // Fire input event so frameworks enable the send button
  await inputLocator.evaluate((el) => {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }).catch(() => {});
}

async function clickSendOrEnter(page, selectors, timeoutMs = 5000) {
  const sendSelectors = selectors.gemini?.sendButton || [];
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    for (const sel of sendSelectors) {
      try {
        const loc = page.locator(sel).first();
        if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) {
          const disabled = await loc.evaluate((el) => {
            return Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true');
          }).catch(() => true);
          if (!disabled) {
            try {
              await loc.click({ timeout: 3000 });
            } catch {
              await loc.evaluate((el) => el.click());
            }
            return { sentVia: sel };
          }
        }
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  await page.keyboard.press('Enter');
  return { sentVia: 'Enter' };
}

function watchAndBindNewChatUrl(page, workspaceRoot, conversationId, transcriptPath, timeoutMs, onBound, syncGlobal = false, lastSentPreset = null, sentBundleKeys = []) {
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

  const attachments = Array.isArray(payload?.attachments) && payload.attachments.length > 0
    ? payload.attachments
    : (Array.isArray(payload?.images) ? payload.images : []);
  const workspaceFiles = Array.isArray(payload?.workspaceFiles) ? payload.workspaceFiles : [];
  const workspaceAttachmentPaths = Array.isArray(payload?.workspaceAttachmentPaths)
    ? payload.workspaceAttachmentPaths
    : [];
  const includeGitDiff = Boolean(payload?.includeGitDiff);
  const geminiTool = payload?.geminiTool || '';

  const resolvedWorkspaceAttachments = resolveSafeWorkspaceAttachments(
    workspaceRoot,
    workspaceAttachmentPaths
  );

  let bundleFile = null;
  if (workspaceFiles.length > 0 || includeGitDiff) {
    bundleFile = await createWorkspaceBundleFile(workspaceRoot, {
      filePaths: workspaceFiles,
      includeGitDiff,
    });
  }

  const preContextSlots = attachments.length + resolvedWorkspaceAttachments.length + (bundleFile ? 1 : 0);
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
  const sentBundleKeysToPersist = rawTextOverride === null && Array.isArray(payload?.sentBundleKeys)
    ? payload.sentBundleKeys.filter((k) => typeof k === 'string' && k.trim())
    : [];
  const activeSddManifest = deps.sddManifest !== undefined
    ? deps.sddManifest
    : (loadWorkspaceSddManifest(workspaceRoot, { checkExistence: false }).manifest || null);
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
    });
  }

  const extraDocFiles = [bundleFile, contextNotesFile, ...resolvedWorkspaceAttachments].filter(Boolean);

  const debugSnapshot = {
    timestamp: new Date().toISOString(),
    status: 'preparing',
    conversationId,
    pageUrl: page.url(),
    intentModeId: currentPreset,
    lastSentPreset: directiveState.lastSentPreset,
    isPresetSwitch: directiveState.isPresetSwitch,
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
        const newChat = await findFirstVisibleLocator(page, selectors.gemini?.newChatButton || [], 2000);
        if (newChat) {
          await newChat.locator.click().catch(async () => {
            await page.goto(config.modeB.appUrl, { waitUntil: 'domcontentloaded', timeout: navTimeout });
          });
          await new Promise((r) => setTimeout(r, 400));
        } else {
          await page.goto(config.modeB.appUrl, { waitUntil: 'domcontentloaded', timeout: navTimeout });
        }
      }
    }

    // 2. Locate Gemini input box
    const inputFound = await findFirstVisibleLocator(page, selectors.gemini?.input || [], 12000);
    if (!inputFound) {
      throw new Error('未在 Gemini 页面找到输入框（请确认已登录并核对 config/selectors.json）');
    }

    // 3. Focus input (to expand collapsed bar) and reconcile sticky Gemini tool chips before sending
    const toolState = await reconcileGeminiToolState(page, inputFound.locator, geminiTool, selectors);
    const toolActivated = Boolean(toolState.toolActivated);

    // 4. Dual-channel attachment upload (pure images -> paste; docs/videos/bundle/notes -> setInputFiles / filechooser)
    const uploadResult = await uploadFilesDualChannel(
      page,
      inputFound.locator,
      workspaceRoot,
      attachments,
      extraDocFiles,
      selectors,
      uploadTimeout
    );

    // 5. Insert text and click send
    if (promptText.trim().length > 0) {
      await insertTextIntoInput(page, inputFound.locator, promptText);
    }
    const sendInfo = await clickSendOrEnter(page, selectors, 6000);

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
            newUrlTimeout,
            () => {
              if (typeof onStateChanged === 'function') onStateChanged();
            },
            syncGlobal,
            presetToPersist,
            sentBundleKeysToPersist
          );
        }
      }
    }

    writeSendDebugSnapshot(workspaceRoot, {
      ...debugSnapshot,
      status: 'sent',
      sentVia: sendInfo.sentVia,
      uploadChannel: uploadResult.channel,
      uploadSettled: uploadResult.settled,
      toolActivated,
      finishedAt: new Date().toISOString(),
    });

    const parts = [];
    if (uploadResult.count > 0) parts.push(`含 ${uploadResult.count} 个附件`);
    if (contextNotesFile) parts.push('含背景文档');
    if (geminiTool) parts.push(toolActivated ? `已开启 ${geminiTool}` : `未自动匹配 ${geminiTool} 按钮`);
    const warnSuffix = uploadResult.settled === false ? '（部分附件仍在上传，请留意 Gemini 状态）' : '';
    return {
      ok: true,
      sentVia: sendInfo.sentVia,
      uploadChannel: uploadResult.channel,
      attachmentCount: uploadResult.count,
      message: `✅ 已发送至 Gemini${parts.length > 0 ? `（${parts.join('，')}）` : ''}${warnSuffix}`,
    };
  } catch (err) {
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
