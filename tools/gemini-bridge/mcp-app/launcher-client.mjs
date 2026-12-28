import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

const $ = (id) => document.getElementById(id);

const app = new App({ name: 'Hi Gemini', version: '2.6.0' }, {});

let isConnected = false;
let pendingUrl = '';
let autoOpened = false;
let currentState = null;
let pinnedConversationId = '';
let lastFocusRefreshAt = 0;

function applyThemeContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles && ctx.styles.variables) applyHostStyleVariables(ctx.styles.variables);
}

function parseToolJson(result) {
  if (result && result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  const textPart = result && Array.isArray(result.content)
    ? result.content.find((c) => c && c.type === 'text' && typeof c.text === 'string')
    : null;
  if (textPart) {
    try { return JSON.parse(textPart.text); } catch {}
  }
  return null;
}

function setMessage(text, kind = 'info') {
  const el = $('jump-notice');
  if (!el) return;
  if (!text) {
    el.className = 'notice';
    el.textContent = '';
    return;
  }
  el.textContent = text;
  el.className = `notice show ${kind}`;
}

function getCurrentConversationId() {
  if (pinnedConversationId) return pinnedConversationId;
  const active = (currentState && (currentState.activeSession || (currentState.status && currentState.status.activeSession))) || null;
  return (active && active.conversationId) || '';
}

function renderState(state, { preserveInput = false } = {}) {
  if (!state || typeof state !== 'object') return;
  currentState = state;

  const status = state.status || {};
  const badgeMode = $('badge-mode');
  const badgeConv = $('badge-conv');
  const badgeSession = $('badge-session');
  const urlInput = $('bind-url-input');
  const unbindBtn = $('btn-unbind');
  const modeBRow = $('mode-b-row');
  const modeBBtn = $('btn-open-mode-b');
  const active = state.activeSession || status.activeSession;
  if (!pinnedConversationId && active && active.conversationId) {
    pinnedConversationId = active.conversationId;
  }
  const ownedId = pinnedConversationId || (active && active.conversationId) || '';
  const binding = state.binding || null;
  const isBound = Boolean(binding && binding.url);
  const modeAPort = status.modeAPort || (state.config && state.config.modeA && state.config.modeA.port) || 19222;
  const isWaitingModeA = Boolean(
    status.waitingModeA
    || status.mode === 'waiting_mode_a'
    || (!status.modeAReachable && status.mode !== 'B')
  );

  if (badgeMode) {
    if (status.running && status.mode === 'A' && !status.waitingModeA) {
      badgeMode.textContent = `🟢 ${status.modeLabel || 'Mode A (内置)'} 运行中`;
      badgeMode.className = 'badge ok';
    } else if (status.running && status.mode === 'B') {
      badgeMode.textContent = `🟢 ${status.modeLabel || 'Mode B (并排)'} 运行中`;
      badgeMode.className = 'badge ok';
    } else if (isWaitingModeA) {
      badgeMode.textContent = `🟡 待开启内置端口 (${modeAPort})`;
      badgeMode.className = 'badge warn';
    } else if (status.modeAReachable) {
      badgeMode.textContent = '🟡 Mode A 就绪（待启动）';
      badgeMode.className = 'badge warn';
    } else {
      badgeMode.textContent = '⚪ 守护进程未启动';
      badgeMode.className = 'badge warn';
    }
  }

  if (modeBRow && modeBBtn) {
    const showEmergency = Boolean(isWaitingModeA && status.mode !== 'B');
    modeBRow.hidden = !showEmergency;
    modeBBtn.hidden = !showEmergency;
  }

  if (badgeConv) {
    if (ownedId) {
      const wsPart = active && active.workspaceName ? ` · ${active.workspaceName}` : '';
      badgeConv.textContent = `📌 #${ownedId.slice(0, 6)}${wsPart}`;
      badgeConv.title = `当前卡片已隔离锁定至反重力会话: ${ownedId}`;
      badgeConv.hidden = false;
    } else {
      badgeConv.hidden = true;
    }
  }

  if (badgeSession) {
    const tooltip = ownedId
      ? `反重力会话: ${ownedId}${active && active.workspaceName ? ` (${active.workspaceName})` : ''}`
      : '尚未检测到活跃反重力会话';
    badgeSession.title = tooltip;
    if (isBound) {
      const chatShort = binding.chatId ? binding.chatId.slice(0, 6) : 'active';
      badgeSession.textContent = `🔗 已绑定专属会话 (${chatShort})`;
      badgeSession.className = 'badge ok';
    } else {
      badgeSession.textContent = '⚪ 当前会话尚未绑定';
      badgeSession.className = 'badge';
    }
  }

  if (unbindBtn) {
    unbindBtn.hidden = !isBound;
  }

  if (urlInput && !preserveInput && document.activeElement !== urlInput) {
    urlInput.value = isBound ? binding.url : '';
  }

  const a11yBar = $('a11y-alert-bar');
  const a11y = state.accessibility || (status && status.accessibility) || null;
  if (a11yBar) {
    const showA11yAlert = Boolean(
      !isWaitingModeA
      && status.modeAReachable
      && a11y
      && a11y.supported
      && !a11y.trusted
    );
    a11yBar.hidden = !showA11yAlert;
  }
}

async function callAppTool(name, args = {}) {
  const result = await app.callServerTool({ name, arguments: args });
  if (result && result.isError) {
    const textPart = Array.isArray(result.content)
      ? result.content.find((c) => c && c.type === 'text')
      : null;
    throw new Error((textPart && textPart.text) || `${name} failed`);
  }
  return parseToolJson(result);
}

async function openInSidePaneBrowser(url) {
  try {
    const resp = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'browserView', uri: url },
      },
      z.object({ isError: z.boolean().optional() }).passthrough()
    );
    return !(resp && resp.isError);
  } catch {
    return false;
  }
}

async function refreshState(opts) {
  const forceRefresh = Boolean(opts && opts.forceRefresh);
  const state = await callAppTool('bridge_get_state', {
    scope: 'session',
    conversationId: pinnedConversationId || undefined,
    ...(forceRefresh ? { forceRefresh: true } : {}),
  });
  if (state) renderState(state, opts);
  return state;
}

async function tryAutoOpen() {
  if (!isConnected || !pendingUrl || autoOpened) return;
  autoOpened = true;
  const url = pendingUrl;
  const isBound = Boolean(currentState && currentState.binding && currentState.binding.url);
  setMessage('⏳ 正在打开 Gemini 标签页…', 'info');
  const opened = await openInSidePaneBrowser(url);
  if (opened) {
    setMessage(
      isBound
        ? '✅ 已跳转至当前会话专属 Gemini 网页。'
        : '⚪ 当前会话暂未绑定 Gemini 会话，首次发送后自动 1:1 绑定。',
      isBound ? 'ok' : 'info'
    );
  } else {
    setMessage(
      isBound
        ? `已就绪，请点击下方按钮打开 Gemini 网页。`
        : '⚪ 当前会话暂未绑定 Gemini 会话，点击下方打开或首次发送后自动 1:1 绑定。',
      'warn'
    );
  }
}

async function focusAndOpenManual() {
  const btn = $('btn-open-gemini');
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ 正在打开…';
  try {
    const res = await callAppTool('bridge_start_or_focus', {
      conversationId: getCurrentConversationId() || undefined,
    });
    if (res && res.waitingModeA) {
      await refreshState().catch(() => {});
      setMessage(
        res.message || `当前未开启内置协同端口 (${res.modeAPort || 19222})，请前往左侧 Plugins -> Hi Gemini 一键启用桌面启动器并重启反重力。`,
        'warn'
      );
      return;
    }
    const targetUrl = (res && (res.desiredUrl || res.url)) || 'https://gemini.google.com/app';
    pendingUrl = targetUrl;
    if (res && res.mode === 'B') {
      await refreshState().catch(() => {});
      setMessage(`✅ 已在外部独立 Chrome 窗口打开 Gemini（Mode B）。`, 'ok');
      return;
    }
    const opened = await openInSidePaneBrowser(targetUrl);
    await refreshState().catch(() => {});
    if (opened) {
      setMessage('✅ 已切换至当前会话专属 Gemini 标签页。', 'ok');
    } else {
      setMessage(`已就绪（${res && res.mode ? `Mode ${res.mode}` : '已连接'}）：${targetUrl}`, 'warn');
    }
  } catch (err) {
    setMessage(`❌ 打开失败：${err.message || err}`, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

async function handleRebind() {
  const input = $('bind-url-input');
  const btn = $('btn-rebind');
  const url = input.value.trim();
  if (!url) {
    setMessage('请先粘贴要绑定的 Gemini 会话链接（/app/<id>）。', 'warn');
    input.focus();
    return;
  }
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '换绑中…';
  try {
    const res = await callAppTool('bridge_set_binding', {
      conversationId: getCurrentConversationId() || undefined,
      url,
    });
    const targetUrl = (res && res.url) || url;
    await refreshState().catch(() => {});
    const opened = await openInSidePaneBrowser(targetUrl);
    setMessage(
      `${(res && res.message) || '🔗 已完成换绑'}${opened ? '，已切换至该网页。' : '。'}`,
      'ok'
    );
  } catch (err) {
    setMessage(`❌ 换绑失败：${err.message || err}`, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

async function handleNewSession() {
  const btn = $('btn-new-session');
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ 开启中…';
  try {
    await callAppTool('bridge_clear_binding', {
      conversationId: getCurrentConversationId() || undefined,
    });
    $('bind-url-input').value = '';
    await refreshState().catch(() => {});
    const opened = await openInSidePaneBrowser('https://gemini.google.com/app');
    setMessage(
      opened
        ? '🆕 已解除旧绑定并在右侧打开全新 Gemini 会话（首次发送自动绑定）。'
        : '🆕 已解除旧绑定，请点击上方按钮打开新 Gemini 会话。',
      'ok'
    );
  } catch (err) {
    setMessage(`❌ 开启新会话失败：${err.message || err}`, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

async function handleUnbind() {
  const btn = $('btn-unbind');
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '解绑中…';
  try {
    await callAppTool('bridge_clear_binding', {
      conversationId: getCurrentConversationId() || undefined,
    });
    $('bind-url-input').value = '';
    await refreshState().catch(() => {});
    setMessage('⚪ 已解除当前会话绑定（下次发送将自动重新 1:1 绑定）。', 'info');
  } catch (err) {
    setMessage(`❌ 解绑失败：${err.message || err}`, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

async function launchModeBEmergency() {
  const btn = $('btn-open-mode-b');
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ 正在启动外部窗口…';
  try {
    const res = await callAppTool('bridge_start_or_focus', {
      forceModeB: true,
      conversationId: getCurrentConversationId() || undefined,
    });
    await refreshState().catch(() => {});
    if (res && res.mode === 'B') {
      setMessage('✅ 已临时以独立 Chrome 窗口打开 Gemini（Mode B，全局 Profile 持久记住登录态）。', 'ok');
    } else if (res && res.message) {
      setMessage(res.message, 'warn');
    } else {
      setMessage('⚠️ 外部浏览器启动未完成，请确认本机已安装 Chrome 或 Edge。', 'warn');
    }
  } catch (err) {
    setMessage(`❌ 启动外部浏览器失败：${err.message || err}`, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

function formatWaitingModeAMessage(lr, state) {
  const hint = state && state.launcherHint;
  const port = (lr && lr.modeAPort) || (hint && hint.debugPort) || 19222;
  if (hint && hint.injected) {
    return `启动器（${hint.launcherName || '桌面启动器'}）已写入 ${port} 端口参数，请按 ⌘Q 完全退出当前 Antigravity，再从桌面双击启动器重新打开。`;
  }
  return (lr && lr.message) || `当前未开启内置协同端口 (${port})，请前往左侧 Plugins -> Hi Gemini 一键启用桌面启动器并重启反重力。`;
}

function handleIncomingData(data) {
  if (!data || typeof data !== 'object') return;
  renderState(data);
  const lr = data.autoLaunchResult;
  if (lr && lr.waitingModeA) {
    setMessage(formatWaitingModeAMessage(lr, data), 'warn');
    return;
  }
  if (lr && lr.ok && lr.autoOpenBrowser) {
    pendingUrl = lr.desiredUrl || lr.url || 'https://gemini.google.com/app';
    tryAutoOpen().catch(() => {});
  } else if (lr && !lr.ok && lr.error) {
    setMessage(`❌ 自动启动失败：${lr.error}`, 'err');
  }
}

$('btn-open-gemini').addEventListener('click', focusAndOpenManual);
$('btn-open-mode-b').addEventListener('click', launchModeBEmergency);
$('btn-rebind').addEventListener('click', handleRebind);
$('bind-url-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    handleRebind();
  }
});
$('btn-new-session').addEventListener('click', handleNewSession);
$('btn-unbind').addEventListener('click', handleUnbind);

$('btn-refresh').addEventListener('click', async () => {
  try {
    await refreshState({ forceRefresh: true });
  } catch (err) {
    setMessage(`❌ 刷新失败：${err.message || err}`, 'err');
  }
});

const launcherA11yBtn = $('btn-launcher-a11y');
if (launcherA11yBtn) {
  launcherA11yBtn.addEventListener('click', async () => {
    const oldText = launcherA11yBtn.textContent;
    launcherA11yBtn.disabled = true;
    launcherA11yBtn.textContent = '打开设置…';
    try {
      const res = await callAppTool('bridge_request_accessibility', {});
      await refreshState({ forceRefresh: true });
      setMessage(
        res && res.trusted
          ? '✅ macOS 辅助功能权限已就绪！'
          : '🔑 已打开「系统设置 → 隐私与安全性 → 辅助功能」，勾选 Antigravity 后切回将自动检测。',
        res && res.trusted ? 'ok' : 'warn'
      );
    } catch (err) {
      setMessage(`❌ 唤起授权失败：${err.message || err}`, 'err');
    } finally {
      launcherA11yBtn.disabled = false;
      launcherA11yBtn.textContent = oldText;
    }
  });
}

const triggerLauncherFocusRefresh = () => {
  const now = Date.now();
  if (now - lastFocusRefreshAt < 1500) return;
  lastFocusRefreshAt = now;
  refreshState({ forceRefresh: true }).catch(() => {});
};
window.addEventListener('focus', triggerLauncherFocusRefresh);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') triggerLauncherFocusRefresh();
});

// Register handlers BEFORE connect() so no initial notification is missed
app.ontoolinput = () => {
  setMessage('正在自动拉起 Hi Gemini…', 'info');
};
app.ontoolresult = (result) => {
  const data = parseToolJson(result);
  handleIncomingData(data);
};
app.onhostcontextchanged = (ctx) => {
  applyThemeContext(ctx);
};

(async () => {
  try {
    await app.connect();
    isConnected = true;
    applyThemeContext(app.getHostContext());

    if (pendingUrl && !autoOpened) {
      await tryAutoOpen();
      return;
    }

    // If ontoolresult didn't arrive within 350ms (e.g. direct cached mount), proactively launch
    setTimeout(async () => {
      if (autoOpened || currentState) return;
      await focusAndOpenManual();
    }, 350);
  } catch (err) {
    setMessage(`❌ 连接宿主失败：${err.message || err}`, 'err');
  }
})();
