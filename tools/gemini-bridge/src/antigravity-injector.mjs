import { sendDesktopNotification, writeClipboardText } from './clipboard-helper.mjs';
import { findFirstVisibleLocator } from './gemini-sender.mjs';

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

async function tryPrefillAntigravityInput(antigravityPage, selectors, command) {
  if (!antigravityPage || antigravityPage.isClosed()) {
    return { injected: false, reason: 'no_page' };
  }
  const inputFound = await findFirstVisibleLocator(
    antigravityPage,
    selectors.antigravity?.input || [],
    2500
  );
  if (!inputFound) {
    return { injected: false, reason: 'selector_miss' };
  }

  try {
    if (typeof antigravityPage.bringToFront === 'function') {
      await antigravityPage.bringToFront().catch(() => {});
    }
    await inputFound.locator.click();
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
 * - Mode A: pre-fills Antigravity left-pane input via pure CDP bringToFront + click + Input.insertText + focus (never auto-submits); falls back to Mode B on miss.
 * - Mode B (and fallback): writes command to clipboard + triggers desktop notification.
 */
export async function deliverHandoff(harvestResult, runtime, config, selectors, promptsConfig) {
  const command = formatHandoffCommand(
    promptsConfig,
    harvestResult.specRelPath,
    harvestResult.assetRelPaths,
    harvestResult.canvasRelPath || ''
  );
  const imgCount = harvestResult.imageCount ?? (harvestResult.assetRelPaths?.length || 0);
  const specLabel = harvestResult.specFilename || (harvestResult.specRelPath ? harvestResult.specRelPath.split('/').pop() : 'latest-spec.md');
  const canvasNote = harvestResult.canvasRelPath ? ' 及 Canvas 产物' : '';

  if (runtime?.mode === 'A' && runtime?.antigravityPage) {
    const attempt = await tryPrefillAntigravityInput(
      runtime.antigravityPage,
      selectors,
      command
    );
    if (attempt.injected) {
      return {
        deliveredVia: 'mode_a_cdp',
        command,
        message: `✅ 已提取 ${specLabel}（${imgCount} 张原图${canvasNote}）！口令已预填至左侧 Antigravity 输入框，确认后按回车执行。`,
      };
    }
  }

  const copied = await writeClipboardText(command);
  await sendDesktopNotification(
    'Hi Gemini 已回传',
    `已提取 ${specLabel}（${imgCount} 张原图${canvasNote}），口令已${copied ? '复制至剪贴板' : '生成'}`
  );

  return {
    deliveredVia: copied ? 'mode_b_clipboard' : 'manual_only',
    command,
    message: copied
      ? `✅ 已提取 ${specLabel}（${imgCount} 张原图${canvasNote}）！口令已复制，点击左屏粘贴回车执行。`
      : `✅ 已提取 ${specLabel}（${imgCount} 张原图${canvasNote}）！请在左屏输入 ${command} 执行。`,
  };
}
