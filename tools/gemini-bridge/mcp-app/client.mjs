import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const $ = (id) => document.getElementById(id);

const app = new App({ name: 'Hi Gemini', version: '2.4.0' }, {});

const BUDGET_PRESETS = {
  balanced: {
    standard: { latestTurnChars: 3500, olderTurnChars: 1500, totalMaxChars: 8000 },
    deep: { latestTurnChars: 6000, olderTurnChars: 2500, totalMaxChars: 15000 },
  },
  compact: {
    standard: { latestTurnChars: 1800, olderTurnChars: 800, totalMaxChars: 4000 },
    deep: { latestTurnChars: 3200, olderTurnChars: 1200, totalMaxChars: 8000 },
  },
  generous: {
    standard: { latestTurnChars: 6500, olderTurnChars: 3000, totalMaxChars: 16000 },
    deep: { latestTurnChars: 12000, olderTurnChars: 5000, totalMaxChars: 30000 },
  },
};

function detectBudgetPreset(std, deep) {
  for (const [name, p] of Object.entries(BUDGET_PRESETS)) {
    if (
      std.latestTurnChars === p.standard.latestTurnChars
      && std.olderTurnChars === p.standard.olderTurnChars
      && std.totalMaxChars === p.standard.totalMaxChars
      && deep.latestTurnChars === p.deep.latestTurnChars
      && deep.olderTurnChars === p.deep.olderTurnChars
      && deep.totalMaxChars === p.deep.totalMaxChars
    ) {
      return name;
    }
  }
  return 'custom';
}

function showNotice(id, message, kind = 'ok') {
  const el = $(id);
  if (!el) return;
  if (!message) {
    el.className = 'notice';
    el.textContent = '';
    return;
  }
  el.textContent = message;
  el.className = `notice show ${kind}`;
}

function parseEnvLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && line.includes('=') && !line.startsWith('#'))
    .map((line) => {
      const idx = line.indexOf('=');
      return { key: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() };
    });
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

function applyThemeContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles && ctx.styles.variables) applyHostStyleVariables(ctx.styles.variables);
}

let currentState = null;
let selectedSourcePath = '';
let writeMode = 'in-place';
let customPickedSources = [];
let pendingConfirmAction = null;
let autoSaveTimer = null;
let autoSaveHintTimer = null;
let activePreset = 'balanced';

function getAllSources() {
  const scanSources = (currentState && currentState.launcherScan && Array.isArray(currentState.launcherScan.sources))
    ? currentState.launcherScan.sources
    : [];
  const merged = [...scanSources];
  for (const extra of customPickedSources) {
    if (!merged.some((s) => s.path === extra.path)) {
      merged.unshift(extra);
    }
  }
  return merged;
}

function getSelectedSource() {
  const sources = getAllSources();
  return sources.find((s) => s.path === selectedSourcePath) || sources[0] || null;
}

function fillFormFromSource(src) {
  if (!src) return;
  if (src.hostAppPath) $('hostAppPath').value = src.hostAppPath;
  const fallbackPort = (currentState && currentState.config && currentState.config.modeA && currentState.config.modeA.port) || 19222;
  $('debugPort').value = src.parsedPort || fallbackPort;
  $('envVarsText').value = (src.envVars || []).map((ev) => `${ev.key}=${ev.value}`).join('\n');
  $('extraArgsText').value = (src.extraArgs || []).join(' ');

  if (src.canInPlace) {
    writeMode = 'in-place';
    $('wm-in-place').checked = true;
    $('wm-create-new').checked = false;
  } else {
    writeMode = 'create-new';
    $('wm-in-place').checked = false;
    $('wm-create-new').checked = true;
  }
  hideConfirmBar();
  renderTargetCard();
}

function hideConfirmBar() {
  pendingConfirmAction = null;
  const bar = $('confirm-bar');
  if (bar) bar.hidden = true;
}

function showConfirmBar(text, onConfirm) {
  pendingConfirmAction = onConfirm;
  $('confirm-text').textContent = text;
  $('confirm-bar').hidden = false;
}

function renderTargetCard() {
  const src = getSelectedSource();
  const scan = (currentState && currentState.launcherScan) || {};
  const status = (currentState && currentState.status) || {};
  const debugPort = Number($('debugPort').value) || scan.debugPort || 19222;
  const dest = $('destination').value || 'desktop';
  const appName = $('appName').value.trim() || 'Antigravity (Hi Gemini)';
  const envVars = parseEnvLines($('envVarsText').value);
  const hostPath = $('hostAppPath').value.trim() || scan.hostAppPath || '';
  const portReachable = Boolean(status.modeAReachable && (status.modeAPort || debugPort) === debugPort);

  const canInPlace = Boolean(src && src.canInPlace);
  $('write-mode-row').hidden = !canInPlace;
  const hostNote = $('host-mode-note');
  if (!canInPlace) {
    hostNote.hidden = false;
    hostNote.textContent = src && src.kind === 'host' && scan.hostMissing
      ? '⚠️ 标准目录未检测到原版 Antigravity.app，请点右上角「📂 浏览」手动指定。'
      : '原版应用受代码签名保护，将创建独立轻量启动器（不修改原版包体）。';
  } else {
    hostNote.hidden = true;
  }

  const effectiveMode = canInPlace ? writeMode : 'create-new';
  $('appName-wrap').hidden = effectiveMode === 'in-place';
  $('destination-wrap').hidden = effectiveMode === 'in-place';

  const statusBadge = $('target-status-badge');
  const runtimeBadge = $('target-runtime-badge');
  const primaryBtn = $('btn-generate-launcher');
  const dangerBtn = $('btn-remove-restore');
  const iconEl = $('target-icon');

  runtimeBadge.hidden = !portReachable;

  if (effectiveMode === 'in-place' && src) {
    $('target-name').textContent = src.name;
    iconEl.textContent = '🚀';
    const injected = Boolean(src.parsedPort && src.parsedPort === debugPort);
    const otherPort = Boolean(src.parsedPort && src.parsedPort !== debugPort);
    if (injected) {
      statusBadge.textContent = portReachable ? `🟢 已注入 ${debugPort} 端口` : `🟡 已注入 ${debugPort} · 需重启生效`;
      statusBadge.className = portReachable ? 'badge ok' : 'badge warn';
      primaryBtn.textContent = '🔄 更新注入';
      dangerBtn.hidden = false;
      dangerBtn.textContent = '↺ 恢复原状';
      dangerBtn.dataset.action = 'restore';
      dangerBtn.dataset.target = src.path;
    } else if (otherPort) {
      statusBadge.textContent = `🟡 当前端口 ${src.parsedPort}（目标 ${debugPort}）`;
      statusBadge.className = 'badge warn';
      primaryBtn.textContent = `⚡ 更新为 ${debugPort}`;
      dangerBtn.hidden = false;
      dangerBtn.textContent = '↺ 恢复原状';
      dangerBtn.dataset.action = 'restore';
      dangerBtn.dataset.target = src.path;
    } else {
      statusBadge.textContent = '⚪ 未注入 Debug 端口';
      statusBadge.className = 'badge';
      primaryBtn.textContent = '⚡ 注入 Debug 端口';
      dangerBtn.hidden = !src.hasBackup;
      dangerBtn.textContent = '↺ 恢复原状';
      dangerBtn.dataset.action = 'restore';
      dangerBtn.dataset.target = src.path;
    }
  } else {
    const extSuffix = scan.platform === 'win32' ? '.lnk' : (scan.platform === 'linux' ? '.desktop' : '.app');
    const displayName = appName.endsWith(extSuffix) ? appName : `${appName}${extSuffix}`;
    $('target-name').textContent = displayName;
    iconEl.textContent = '📦';

    const genTarget = (scan.generatedTargets && scan.generatedTargets[dest]) || null;
    const targetExists = Boolean(genTarget && genTarget.exists);
    const sameDefaultName = /^Antigravity \(Hi Gemini\)(\.app|\.lnk|\.desktop)?$/i.test(displayName);
    const matchedExists = sameDefaultName && targetExists;

    if (matchedExists) {
      const injected = Boolean(genTarget.parsedPort && genTarget.parsedPort === debugPort);
      statusBadge.textContent = injected
        ? (portReachable ? `🟢 已创建 (${debugPort})` : `🟡 已创建 · 需重启生效`)
        : `🟡 图标已存在`;
      statusBadge.className = injected && portReachable ? 'badge ok' : 'badge warn';
      primaryBtn.textContent = '🔄 更新配置';
      if (genTarget.canRemove) {
        dangerBtn.hidden = false;
        dangerBtn.textContent = '🗑 移除图标';
        dangerBtn.dataset.action = 'remove';
        dangerBtn.dataset.target = genTarget.path;
      } else {
        dangerBtn.hidden = true;
      }
    } else {
      statusBadge.textContent = '⚪ 未创建 Debug 启动图标';
      statusBadge.className = 'badge';
      primaryBtn.textContent = '🚀 创建桌面图标';
      dangerBtn.hidden = true;
    }
  }

  const summaryParts = [];
  if (hostPath) summaryParts.push(`宿主: ${hostPath}`);
  if (envVars.length > 0) summaryParts.push(`已自动继承 ${envVars.length} 项环境变量`);
  else summaryParts.push('无附加环境变量');
  $('target-summary').textContent = summaryParts.join(' · ');

  const envNames = envVars.map((e) => e.key).slice(0, 3);
  const envSuffix = envVars.length > 0
    ? ` · ${envNames.join(', ')}${envVars.length > 3 ? ` 等 ${envVars.length} 项` : ''}`
    : '';
  $('advanced-summary').textContent = `⚙️ 高级参数与环境变量微调（端口 ${debugPort}${envSuffix}）`;
}

function renderBudgetPresets() {
  const pills = document.querySelectorAll('#budget-presets .preset-pill');
  pills.forEach((btn) => {
    btn.setAttribute('data-active', String(btn.dataset.preset === activePreset));
  });
  $('custom-budget-grid').hidden = activePreset !== 'custom';
}

function applyState(state) {
  if (!state || typeof state !== 'object') return;
  currentState = state;

  const status = state.status || {};
  const badgeDaemon = $('badge-daemon');
  const badgeModeA = $('badge-modea');
  const managedCount = $('managed-count');

  if (status.running && (status.waitingModeA || status.mode === 'waiting_mode_a')) {
    badgeDaemon.textContent = `🟡 待命 (待开启 Mode A · PID ${status.pid})`;
    badgeDaemon.className = 'badge warn';
  } else if (status.running) {
    badgeDaemon.textContent = `🟢 运行中 (${status.modeLabel || `Mode ${status.mode}`} · PID ${status.pid})`;
    badgeDaemon.className = 'badge ok';
  } else {
    badgeDaemon.textContent = '⚪ 守护进程未启动';
    badgeDaemon.className = 'badge warn';
  }

  if (status.modeAReachable) {
    badgeModeA.textContent = `🟢 端口 (${status.modeAPort || 19222}) 就绪`;
    badgeModeA.className = 'badge ok';
  } else {
    badgeModeA.textContent = `🟡 端口 (${status.modeAPort || 19222}) 未开启`;
    badgeModeA.className = 'badge warn';
  }

  if (managedCount) {
    const count = Array.isArray(state.bindings) ? state.bindings.length : 0;
    if (count > 0) {
      managedCount.textContent = `已托管 ${count} 个会话映射`;
      managedCount.hidden = false;
    } else {
      managedCount.hidden = true;
    }
  }

  // Config & Presets
  const cfg = state.config || {};
  if (cfg.transcript) {
    $('defaultTurns').value = cfg.transcript.defaultTurns ?? 3;
    const std = (cfg.transcript.budgets && cfg.transcript.budgets.standard) || {};
    const deep = (cfg.transcript.budgets && cfg.transcript.budgets.deep) || {};
    const stdVals = {
      latestTurnChars: std.latestTurnChars ?? 3500,
      olderTurnChars: std.olderTurnChars ?? 1500,
      totalMaxChars: std.totalMaxChars ?? 8000,
    };
    const deepVals = {
      latestTurnChars: deep.latestTurnChars ?? 6000,
      olderTurnChars: deep.olderTurnChars ?? 2500,
      totalMaxChars: deep.totalMaxChars ?? 15000,
    };
    $('stdLatest').value = stdVals.latestTurnChars;
    $('stdOlder').value = stdVals.olderTurnChars;
    $('stdTotal').value = stdVals.totalMaxChars;
    $('deepLatest').value = deepVals.latestTurnChars;
    $('deepOlder').value = deepVals.olderTurnChars;
    $('deepTotal').value = deepVals.totalMaxChars;
    if (activePreset !== 'custom') {
      activePreset = detectBudgetPreset(stdVals, deepVals);
    }
    renderBudgetPresets();
  }
  if (cfg.tiling && cfg.tiling.leftRatio !== undefined) {
    const ratioStr = String(cfg.tiling.leftRatio);
    const sel = $('leftRatio');
    if (Array.from(sel.options).some((o) => Number(o.value) === Number(ratioStr))) {
      sel.value = Array.from(sel.options).find((o) => Number(o.value) === Number(ratioStr)).value;
    }
  }
  $('autoStartToggle').checked = state.autoStartEnabled !== false;
  if ($('allowAutoFallbackModeB')) {
    $('allowAutoFallbackModeB').checked = Boolean(cfg.allowAutoFallbackModeB);
  }

  // Populate unified source selector
  const select = $('launcherSelect');
  const sources = getAllSources();
  const prevSelected = selectedSourcePath;
  while (select.firstChild) select.removeChild(select.firstChild);
  for (const s of sources) {
    const opt = document.createElement('option');
    opt.value = s.path;
    opt.textContent = s.label || s.name;
    select.appendChild(opt);
  }

  const hasPrev = prevSelected && sources.some((s) => s.path === prevSelected);
  if (hasPrev) {
    select.value = prevSelected;
    renderTargetCard();
  } else if (sources.length > 0) {
    selectedSourcePath = (state.launcherScan && state.launcherScan.defaultSourcePath) || sources[0].path;
    if (!sources.some((s) => s.path === selectedSourcePath)) selectedSourcePath = sources[0].path;
    select.value = selectedSourcePath;
    fillFormFromSource(getSelectedSource());
  } else {
    renderTargetCard();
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

async function refreshState() {
  const state = await callAppTool('bridge_get_state', {});
  if (state) applyState(state);
  return state;
}

async function setBusy(btn, label, fn) {
  const oldText = btn.textContent;
  btn.disabled = true;
  if (label) btn.textContent = label;
  try {
    await fn();
  } finally {
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

async function saveConfigNow() {
  try {
    const leftRatio = Number($('leftRatio').value) || 0.55;
    await callAppTool('bridge_save_config', {
      autoStartEnabled: $('autoStartToggle').checked,
      allowAutoFallbackModeB: Boolean($('allowAutoFallbackModeB') && $('allowAutoFallbackModeB').checked),
      modeAPort: Number($('debugPort').value) || 19222,
      defaultTurns: Number($('defaultTurns').value) || 3,
      leftRatio,
      rightRatio: Number((1 - leftRatio).toFixed(2)),
      budgets: {
        standard: {
          latestTurnChars: Number($('stdLatest').value) || 3500,
          olderTurnChars: Number($('stdOlder').value) || 1500,
          totalMaxChars: Number($('stdTotal').value) || 8000,
        },
        deep: {
          latestTurnChars: Number($('deepLatest').value) || 6000,
          olderTurnChars: Number($('deepOlder').value) || 2500,
          totalMaxChars: Number($('deepTotal').value) || 15000,
        },
      },
    });
    const hint = $('autosave-hint');
    if (hint) {
      hint.hidden = false;
      if (autoSaveHintTimer) clearTimeout(autoSaveHintTimer);
      autoSaveHintTimer = setTimeout(() => { hint.hidden = true; }, 2200);
    }
    showNotice('config-notice', '', 'ok');
  } catch (err) {
    showNotice('config-notice', `❌ 自动保存失败：${err.message || err}`, 'err');
  }
}

function scheduleAutoSave() {
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => {
    saveConfigNow();
  }, 450);
}

function wireEvents() {
  $('launcherSelect').addEventListener('change', (e) => {
    selectedSourcePath = e.target.value;
    fillFormFromSource(getSelectedSource());
  });

  $('btn-browse-launcher').addEventListener('click', (e) =>
    setBusy(e.currentTarget, '打开中…', async () => {
      try {
        const res = await callAppTool('bridge_pick_launcher_file', {});
        if (!res || !res.ok || !res.path) {
          if (res && res.message) showNotice('launcher-notice', res.message, 'warn');
          return;
        }
        const parsed = res.parsed || null;
        const entry = {
          id: res.path,
          kind: res.isWrapper ? 'wrapper' : 'host',
          name: res.name || res.path.split('/').pop(),
          label: `${res.isWrapper ? '🚀' : '📦'} ${res.name || res.path} (已选)`,
          path: res.path,
          location: 'custom',
          hostAppPath: (parsed && parsed.hostAppPath) || res.path,
          envVars: (parsed && parsed.envVars) || [],
          extraArgs: (parsed && parsed.extraArgs) || [],
          parsedPort: (parsed && parsed.debugPort) || null,
          isInjected: false,
          isHiGeminiGenerated: Boolean(res.isHiGeminiGenerated),
          hasBackup: Boolean(res.hasBackup),
          exists: true,
          canInPlace: Boolean(res.isWrapper),
          canRemove: Boolean(res.isWrapper && res.isHiGeminiGenerated),
        };
        customPickedSources = [entry, ...customPickedSources.filter((x) => x.path !== entry.path)];
        selectedSourcePath = entry.path;
        if (currentState) applyState(currentState);
        fillFormFromSource(entry);
        showNotice(
          'launcher-notice',
          entry.canInPlace
            ? `已载入启动壳 ${entry.name}（自动解析 ${entry.envVars.length} 项环境变量）。`
            : `已选择原版应用 ${entry.path}（受保护，将创建独立启动器）。`,
          'ok'
        );
      } catch (err) {
        showNotice('launcher-notice', `❌ 浏览失败：${err.message || err}`, 'err');
      }
    })
  );

  for (const id of ['wm-in-place', 'wm-create-new']) {
    $(id).addEventListener('change', (e) => {
      if (e.target.checked) {
        writeMode = e.target.value;
        hideConfirmBar();
        renderTargetCard();
      }
    });
  }

  for (const id of ['hostAppPath', 'debugPort', 'appName', 'destination', 'envVarsText', 'extraArgsText']) {
    $(id).addEventListener('input', renderTargetCard);
    $(id).addEventListener('change', renderTargetCard);
  }

  $('btn-refresh').addEventListener('click', (e) =>
    setBusy(e.currentTarget, '检测中…', async () => {
      try {
        await refreshState();
        showNotice('status-notice', '', 'ok');
      } catch (err) {
        showNotice('status-notice', `❌ 刷新失败：${err.message || err}`, 'err');
      }
    })
  );

  $('btn-restart').addEventListener('click', (e) =>
    setBusy(e.currentTarget, '重启中…', async () => {
      try {
        await callAppTool('bridge_restart_daemon', {});
        await refreshState();
        showNotice('status-notice', '✅ 桥接守护进程已重启。', 'ok');
      } catch (err) {
        showNotice('status-notice', `❌ 重启失败：${err.message || err}`, 'err');
      }
    })
  );

  $('btn-stop').addEventListener('click', (e) =>
    setBusy(e.currentTarget, '停止中…', async () => {
      try {
        await callAppTool('bridge_stop_daemon', {});
        await refreshState();
        showNotice('status-notice', '守护进程已停止。', 'warn');
      } catch (err) {
        showNotice('status-notice', `❌ 停止失败：${err.message || err}`, 'err');
      }
    })
  );

  $('btn-toggle-logs').addEventListener('click', async () => {
    const panel = $('log-panel');
    const willOpen = panel.hidden;
    panel.hidden = !willOpen;
    if (!willOpen) return;
    $('log-content').textContent = '正在加载排障日志…';
    try {
      const data = await callAppTool('bridge_read_logs', { maxLines: 80 });
      const parts = [];
      parts.push('=== last_send_debug.json ===');
      parts.push(data && data.lastSendDebug ? JSON.stringify(data.lastSendDebug, null, 2) : '（暂无记录）');
      parts.push('');
      parts.push('=== bridge.log (tail) ===');
      parts.push((data && data.logTail) || '（日志为空）');
      $('log-content').textContent = parts.join('\n');
    } catch (err) {
      $('log-content').textContent = `读取失败: ${err.message || err}`;
    }
  });

  $('btn-generate-launcher').addEventListener('click', (e) =>
    setBusy(e.currentTarget, '处理中…', async () => {
      try {
        const src = getSelectedSource();
        const effectiveMode = (src && src.canInPlace) ? writeMode : 'create-new';
        const extraRaw = $('extraArgsText').value.trim();
        const result = await callAppTool('bridge_generate_launcher', {
          writeMode: effectiveMode,
          targetPath: effectiveMode === 'in-place' && src ? src.path : undefined,
          hostAppPath: $('hostAppPath').value.trim(),
          debugPort: Number($('debugPort').value) || 19222,
          appName: $('appName').value.trim() || 'Antigravity (Hi Gemini)',
          destination: $('destination').value,
          envVars: parseEnvLines($('envVarsText').value),
          extraArgs: extraRaw ? extraRaw.split(/\s+/) : [],
        });
        showNotice(
          'launcher-notice',
          `${result.message}\n路径：${result.outputPath}`,
          result.needsRestart ? 'warn' : 'ok'
        );
        await refreshState();
      } catch (err) {
        showNotice('launcher-notice', `❌ 操作失败：${err.message || err}`, 'err');
      }
    })
  );

  $('btn-remove-restore').addEventListener('click', () => {
    const btn = $('btn-remove-restore');
    const action = btn.dataset.action;
    const targetPath = btn.dataset.target;
    if (!action || !targetPath) return;
    const label = action === 'remove'
      ? `确认将桌面启动图标「${targetPath.split('/').pop()}」移至废纸篓？`
      : `确认从「${targetPath.split('/').pop()}」移除 Debug 端口并恢复原状？（代理环境变量将完整保留）`;
    showConfirmBar(label, async () => {
      try {
        const res = await callAppTool('bridge_remove_or_restore_launcher', {
          mode: action,
          targetPath,
          debugPort: Number($('debugPort').value) || 19222,
        });
        hideConfirmBar();
        showNotice('launcher-notice', res.message || '操作已完成。', 'ok');
        await refreshState();
        fillFormFromSource(getSelectedSource());
      } catch (err) {
        hideConfirmBar();
        showNotice('launcher-notice', `❌ 操作失败：${err.message || err}`, 'err');
      }
    });
  });

  $('btn-confirm-cancel').addEventListener('click', hideConfirmBar);
  $('btn-confirm-ok').addEventListener('click', () => {
    const fn = pendingConfirmAction;
    pendingConfirmAction = null;
    if (typeof fn === 'function') fn();
  });

  document.querySelectorAll('#budget-presets .preset-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.dataset.preset;
      activePreset = preset;
      if (preset !== 'custom' && BUDGET_PRESETS[preset]) {
        const p = BUDGET_PRESETS[preset];
        $('stdLatest').value = p.standard.latestTurnChars;
        $('stdOlder').value = p.standard.olderTurnChars;
        $('stdTotal').value = p.standard.totalMaxChars;
        $('deepLatest').value = p.deep.latestTurnChars;
        $('deepOlder').value = p.deep.olderTurnChars;
        $('deepTotal').value = p.deep.totalMaxChars;
        scheduleAutoSave();
      }
      renderBudgetPresets();
    });
  });

  for (const id of ['autoStartToggle', 'allowAutoFallbackModeB', 'defaultTurns', 'leftRatio', 'stdLatest', 'stdOlder', 'stdTotal', 'deepLatest', 'deepOlder', 'deepTotal']) {
    if (!$(id)) continue;
    $(id).addEventListener('change', () => {
      if (['stdLatest', 'stdOlder', 'stdTotal', 'deepLatest', 'deepOlder', 'deepTotal'].includes(id)) {
        activePreset = 'custom';
        renderBudgetPresets();
      }
      scheduleAutoSave();
    });
  }
}

// Register handlers BEFORE connect() so no initial notification is missed
app.ontoolinput = () => {
  const b = $('badge-daemon');
  if (b) b.textContent = '正在加载 Hi Gemini 状态…';
};
app.ontoolresult = (result) => {
  const data = parseToolJson(result);
  if (data) applyState(data);
};
app.onhostcontextchanged = (ctx) => {
  applyThemeContext(ctx);
};

wireEvents();

(async () => {
  try {
    await app.connect();
    applyThemeContext(app.getHostContext());
    if (!currentState) {
      await refreshState().catch(() => {});
    }
  } catch (err) {
    showNotice('status-notice', `❌ 连接宿主失败：${err.message || err}`, 'err');
  }
})();
