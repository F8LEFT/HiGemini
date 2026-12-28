import { sendDesktopNotification, writeClipboardText } from './clipboard-helper.mjs';
import { findFirstVisibleLocator } from './gemini-sender.mjs';
import {
  collectBrowserPages,
  extractConversationIdFromAntigravityUrl,
  rankAntigravityPages,
} from './mode-resolver.mjs';

/**
 * Formats the standard Antigravity handoff execution command using prompts.json template.
 */
export function formatHandoffCommand(promptsConfig, specRelPath, assetRelPaths = [], canvasRelPath = '') {
  const extras = [];
  if (Array.isArray(assetRelPaths) && assetRelPaths.length > 0) {
    extras.push(`配套设计图 ${assetRelPaths.map((p) => `@${p}`).join(' ')}`);
  }
  if (canvasRelPath) {
    extras.push(`Canvas 产物 @${canvasRelPath}`);
  }
  const assetsClause = extras.length > 0 ? ` 与${extras.join('、')}` : '';

  const template =
    promptsConfig?.handoffCommandTemplate ||
    '/apply-gemini @{{SPEC_PATH}} 请按规范执行';

  return template
    .replace(/\{\{SPEC_PATH\}\}/g, specRelPath)
    .replace(/\{\{ASSETS_CLAUSE\}\}/g, assetsClause);
}

async function resolveAntigravityCandidates(runtime, targetConversationId = '') {
  const rawPages = [];
  if (
    runtime?.browser
    && typeof runtime.browser.contexts === 'function'
    && (typeof runtime.browser.isConnected !== 'function' || runtime.browser.isConnected())
  ) {
    for (const p of collectBrowserPages(runtime.browser)) {
      rawPages.push(p);
    }
  }
  if (runtime?.antigravityPage && !rawPages.includes(runtime.antigravityPage)) {
    rawPages.push(runtime.antigravityPage);
  }

  const ranked = rankAntigravityPages(rawPages, {
    conversationId: targetConversationId,
    preferredPage: runtime?.antigravityPage || null,
  });

  // For generic localhost/127.0.0.1 candidates (without /c/<id> and not vscode-file:/file:),
  // prioritize pages whose title mentions "Antigravity" ahead of dev server previews.
  const isGenericLocal = (p) => {
    if (!p || typeof p.url !== 'function') return false;
    const url = p.url() || '';
    if (extractConversationIdFromAntigravityUrl(url)) return false;
    if (/^(?:vscode-file|file):\/\//i.test(url)) return false;
    return /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(url);
  };

  const genericIndices = [];
  for (let i = 0; i < ranked.length; i += 1) {
    if (isGenericLocal(ranked[i])) genericIndices.push(i);
  }
  if (genericIndices.length >= 2) {
    const entries = await Promise.all(
      genericIndices.map(async (origIdx) => {
        const page = ranked[origIdx];
        const title = typeof page.title === 'function'
          ? await page.title().catch(() => '')
          : '';
        return {
          page,
          origIdx,
          isAntigravityTitle: /antigravity/i.test(String(title || '')),
        };
      })
    );
    entries.sort((a, b) => (Number(b.isAntigravityTitle) - Number(a.isAntigravityTitle)) || (a.origIdx - b.origIdx));
    for (let j = 0; j < genericIndices.length; j += 1) {
      ranked[genericIndices[j]] = entries[j].page;
    }
  }

  return ranked;
}

async function tryPrefillAntigravityInput(antigravityPage, selectors, command, timeoutMs = 2500) {
  if (!antigravityPage || (typeof antigravityPage.isClosed === 'function' && antigravityPage.isClosed())) {
    return { injected: false, reason: 'no_page' };
  }
  const inputFound = await findFirstVisibleLocator(
    antigravityPage,
    selectors.antigravity?.input || [],
    timeoutMs
  );
  if (!inputFound) {
    return { injected: false, reason: 'selector_miss' };
  }

  try {
    if (typeof antigravityPage.bringToFront === 'function') {
      await antigravityPage.bringToFront().catch(() => {});
    }
    await inputFound.locator.click({ timeout: 2500 });
    const cdp = await antigravityPage.context().newCDPSession(antigravityPage);
    try {
      await cdp.send('Input.insertText', { text: command });
    } finally {
      await cdp.detach().catch(() => {});
    }
    await inputFound.locator.evaluate((el) => {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      if (typeof window !== 'undefined' && typeof window.focus === 'function') {
        window.focus();
      }
      if (typeof el.focus === 'function') {
        el.focus();
      }
    }).catch(() => {});
    return { injected: true, selector: inputFound.selector };
  } catch (err) {
    return { injected: false, reason: err?.message || 'insert_failed' };
  }
}

/**
 * Delivers harvested spec + asset references back to Antigravity.
 * - Mode A: dynamically resolves live Antigravity workbench page(s) and pre-fills left-pane input via pure CDP bringToFront + click + Input.insertText + focus (never auto-submits); falls back to Mode B on miss.
 * - Mode B (and fallback): writes command to clipboard + triggers desktop notification.
 */
export async function deliverHandoff(harvestResult, runtime, config, selectors, promptsConfig, options = {}) {
  const command = formatHandoffCommand(
    promptsConfig,
    harvestResult.specRelPath,
    harvestResult.assetRelPaths,
    harvestResult.canvasRelPath || ''
  );
  const imgCount = harvestResult.imageCount ?? (harvestResult.assetRelPaths?.length || 0);
  const specLabel = harvestResult.specFilename || (harvestResult.specRelPath ? harvestResult.specRelPath.split('/').pop() : 'latest-spec.md');
  const canvasNote = harvestResult.canvasRelPath ? ' 及 Canvas 产物' : '';
  const targetConversationId = String(options?.conversationId || harvestResult?.conversationId || '').trim();

  let prefillReason = '';
  if (runtime?.mode === 'A') {
    const candidates = await resolveAntigravityCandidates(runtime, targetConversationId);
    prefillReason = candidates.length === 0 ? 'no_workbench_page' : '';
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      const timeoutMs = i === 0 ? 2500 : 1200;
      const attempt = await tryPrefillAntigravityInput(
        candidate,
        selectors,
        command,
        timeoutMs
      );
      if (attempt.injected) {
        runtime.antigravityPage = candidate;
        return {
          deliveredVia: 'mode_a_cdp',
          command,
          message: `✅ 已提取 ${specLabel}（${imgCount} 张原图${canvasNote}）！口令已预填至左侧 Antigravity 输入框，确认后按回车执行。`,
        };
      }
      prefillReason = attempt.reason || 'prefill_failed';
    }
    console.warn(`[gemini-bridge] Antigravity prefill fallback to clipboard (${prefillReason}, candidates=${candidates.length})`);
  }

  const copied = await writeClipboardText(command);
  await sendDesktopNotification(
    'Hi Gemini 已回传',
    `已提取 ${specLabel}（${imgCount} 张原图${canvasNote}），口令已${copied ? '复制至剪贴板' : '生成'}`
  );

  const fallback = {
    deliveredVia: copied ? 'mode_b_clipboard' : 'manual_only',
    command,
    message: copied
      ? `✅ 已提取 ${specLabel}（${imgCount} 张原图${canvasNote}）！口令已复制，点击左屏粘贴回车执行。`
      : `✅ 已提取 ${specLabel}（${imgCount} 张原图${canvasNote}）！请在左屏输入 ${command} 执行。`,
  };
  if (prefillReason) fallback.prefillReason = prefillReason;
  return fallback;
}
