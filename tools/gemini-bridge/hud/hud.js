/**
 * In-Page Shadow DOM HUD controller (Floating Pill + 3-Layer Compact Chatbox Card).
 * Uses createElement/createTextNode strictly to comply with Trusted Types on gemini.google.com.
 */
(function initAgGeminiBridgeHud(payload) {
  if (!payload || !payload.ast) return;
  if (!/^https:\/\/gemini\.google\.com(\/|$)/i.test(location.href)) return;

  const ROOT_ID = 'ag-gemini-bridge-root';
  const LEGACY_OFFSET_STYLE_ID = 'ag-gemini-bridge-offset-style';
  const OFFSET_STYLE_ID = 'ag-hi-gemini-offset-style';
  const OFFSET_BODY_CLASS = 'ag-hi-gemini-offset';

  // Keep Gemini's native DOM & fixed top bar 100% untouched: remove any legacy offset styles/classes
  for (const id of [LEGACY_OFFSET_STYLE_ID, OFFSET_STYLE_ID]) {
    const stale = document.getElementById(id);
    if (stale) stale.remove();
  }
  if (document.body) {
    document.body.classList.remove(OFFSET_BODY_CLASS);
  }

  const existing = document.getElementById(ROOT_ID);
  if (existing && window.__agHudUpdateState) {
    existing.style.pointerEvents = 'none';
    const existingStyle = existing.shadowRoot && existing.shadowRoot.querySelector('style');
    if (existingStyle && typeof payload.css === 'string') {
      existingStyle.textContent = payload.css;
    }
    if (payload.initialState) window.__agHudUpdateState(payload.initialState);
    return;
  }

  function buildDomFromAst(node) {
    if (node.type === 'text') {
      return document.createTextNode(node.text || '');
    }
    const el = document.createElement(node.tag);
    if (node.attrs) {
      for (const [key, val] of Object.entries(node.attrs)) {
        el.setAttribute(key, val);
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        el.appendChild(buildDomFromAst(child));
      }
    }
    return el;
  }

  function rpc(action, data) {
    if (typeof window.__agBridgeCall !== 'function') {
      return Promise.reject(new Error('Bridge RPC 未就绪'));
    }
    return window.__agBridgeCall(action, data || {});
  }

  function detectHostTheme() {
    try {
      const rootEl = document.documentElement;
      const bodyEl = document.body;
      const classText = `${rootEl ? rootEl.className : ''} ${bodyEl ? bodyEl.className : ''}`;
      if (/\b(dark-theme|theme-dark|dark)\b/i.test(classText)) return 'dark';
      if (/\b(light-theme|theme-light|light)\b/i.test(classText)) return 'light';

      const target = bodyEl || rootEl;
      if (target) {
        const bg = window.getComputedStyle(target).backgroundColor || '';
        const match = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
        if (match) {
          const alpha = match[4] !== undefined ? Number(match[4]) : 1;
          if (alpha > 0.1) {
            const r = Number(match[1]);
            const g = Number(match[2]);
            const b = Number(match[3]);
            const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            return luminance < 128 ? 'dark' : 'light';
          }
        }
      }
    } catch {}
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  }

  const host = existing || document.createElement('div');
  host.id = ROOT_ID;
  host.style.pointerEvents = 'none';
  const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
  while (shadow.firstChild) shadow.removeChild(shadow.firstChild);

  const styleEl = document.createElement('style');
  styleEl.textContent = payload.css || '';
  shadow.appendChild(styleEl);

  const tree = buildDomFromAst(payload.ast);
  shadow.appendChild(tree);

  (document.documentElement || document.body).appendChild(host);

  // --- Element References ---
  const $ = (id) => shadow.getElementById(id);
  const shell = shadow.querySelector('.ag-shell');
  const backdrop = $('ag-backdrop');
  const sessionMenuBtn = $('ag-session-menu-btn');
  const statusText = $('ag-status-text');
  const statusTextShort = $('ag-status-text-short');
  const sessionPopover = $('ag-session-popover');
  const popoverMeta = $('ag-popover-meta');
  const sessionListEl = $('ag-session-list');
  const bindBtn = $('ag-bind-btn');
  const newChatBtn = $('ag-new-chat-btn');
  const tileBtn = $('ag-tile-btn');
  const toggleDrawerBtn = $('ag-toggle-drawer-btn');
  const summarizeToggle = $('ag-summarize-toggle');
  const harvestBtn = $('ag-harvest-btn');
  const minimizeBtn = $('ag-minimize-btn');
  const orbBtn = $('ag-orb-btn');
  const a11yPillBadge = $('ag-a11y-pill-badge');
  const a11yBanner = $('ag-a11y-banner');
  const a11yAuthBtn = $('ag-a11y-auth-btn');
  const a11yRecheckBtn = $('ag-a11y-recheck-btn');
  const genSubpill = $('ag-gen-subpill');
  const subpillStatus = $('ag-subpill-status');
  const subpillSep = $('ag-subpill-sep');
  const subpillAuth = $('ag-subpill-auth');
  const subpillAction = $('ag-subpill-action');
  const subpillDismiss = $('ag-subpill-dismiss');
  const toastEl = $('ag-toast');
  const toastText = $('ag-toast-text');
  const toastClose = $('ag-toast-close');
  const drawer = $('ag-drawer');
  const pillsContainer = $('ag-intent-pills');
  const contextInline = $('ag-context-inline');
  const includeContext = $('ag-include-context');
  const turnsStepper = $('ag-turns-stepper');
  const turnsDec = $('ag-turns-dec');
  const turnsVal = $('ag-turns-val');
  const turnsInc = $('ag-turns-inc');
  const turnsUnit = $('ag-turns-unit');
  const customTurnsBadge = $('ag-custom-turns-badge');
  const customTurnsText = $('ag-custom-turns-text');
  const densityToggle = $('ag-density-toggle');
  const previewBtn = $('ag-preview-btn');
  const previewBox = $('ag-preview-box');
  const tpStatus = $('ag-tp-status');
  const tpStripTrivialBtn = $('ag-tp-strip-trivial-btn');
  const tpClearBtn = $('ag-tp-clear-btn');
  const tpResetBtn = $('ag-tp-reset-btn');
  const tpCloseBtn = $('ag-tp-close-btn');
  const tpList = $('ag-tp-list');
  const modeHintEl = $('ag-mode-hint');
  const skillWrap = $('ag-skill-wrap');
  const skillPillGroup = $('ag-skill-pill-group');
  const skillMainBtn = $('ag-skill-main-btn');
  const skillLabel = $('ag-skill-label');
  const skillMenuBtn = $('ag-skill-menu-btn');
  const skillPopover = $('ag-skill-popover');
  const skillBindForm = $('ag-skill-bind-form');
  const skillBindTitle = $('ag-skill-bind-title');
  const skillNameInput = $('ag-skill-name-input');
  const skillError = $('ag-skill-error');
  const skillSaveBtn = $('ag-skill-save-btn');
  const skillInitBtn = $('ag-skill-init-btn');
  const skillMenu = $('ag-skill-menu');
  const skillPopMeta = $('ag-skill-pop-meta');
  const skillActSync = $('ag-skill-act-sync');
  const skillActDistill = $('ag-skill-act-distill');
  const skillActHandoff = $('ag-skill-act-handoff');
  const skillActRename = $('ag-skill-act-rename');
  const skillActUnbind = $('ag-skill-act-unbind');
  const toolCanvasBtn = $('ag-tool-canvas');
  const toolResearchBtn = $('ag-tool-research');
  const refBar = $('ag-ref-bar');
  const refBarLabel = refBar ? refBar.querySelector('.ag-ref-bar-label') : null;
  const refBarChips = $('ag-ref-bar-chips');
  const refMoreBtn = $('ag-ref-more-btn');
  const promptInput = $('ag-prompt-input');
  const pasteClipBtn = $('ag-paste-clip-btn');
  const fileInput = $('ag-file-input');
  const workspaceBtn = $('ag-workspace-btn');
  const workspacePopover = $('ag-workspace-popover');
  const wsSddInit = $('ag-ws-sdd-init');
  const wsSddInitBtn = $('ag-ws-sdd-init-btn');
  const wsSddBundles = $('ag-ws-sdd-bundles');
  const wsSddRisk = $('ag-ws-sdd-risk');
  const wsSddBundleRow = $('ag-ws-sdd-bundle-row');
  const wsRefSection = $('ag-ws-ref-section');
  const wsRefTitle = $('ag-ws-ref-title');
  const wsRefList = $('ag-ws-ref-list');
  const gitDiffCheck = $('ag-git-diff-check');
  const wsSearchInput = $('ag-ws-search');
  const wsSectionLabel = $('ag-ws-section-label');
  const wsFileList = $('ag-ws-file-list');
  const wsSummary = $('ag-ws-summary');
  const wsClearBtn = $('ag-ws-clear-btn');
  const wsDoneBtn = $('ag-ws-done-btn');
  const thumbs = $('ag-thumbs');
  const imageHint = $('ag-image-hint');
  const collapseBtn = $('ag-collapse-btn');
  const sendBtn = $('ag-send-btn');
  const sendLabel = $('ag-send-label');
  const thumbPreview = $('ag-thumb-preview');
  const thumbPreviewImg = $('ag-thumb-preview-img');
  const pathTooltip = $('ag-path-tooltip');
  const lightbox = $('ag-lightbox');
  const lightboxImg = $('ag-lightbox-img');
  const lightboxClose = $('ag-lightbox-close');

  const intentModes = Array.isArray(payload.intentModes) && payload.intentModes.length > 0
    ? payload.intentModes
    : [
        { id: 'planning', label: '📋 一般规划', compactLabel: '📋 规划', autoSniffClipboard: false },
        { id: 'architecture', label: '🏗️ 架构/逻辑审计', compactLabel: '🏗️ 架构', autoSniffClipboard: false },
        { id: 'ui_review', label: '🎨 UI/交互走查', compactLabel: '🎨 UI走查', autoSniffClipboard: true },
        { id: 'debugging', label: '🐛 疑难会诊', compactLabel: '🐛 会诊', autoSniffClipboard: false },
      ];

  const MAX_ATTACHMENTS = 10;
  const MAX_FILE_BYTES = 100 * 1024 * 1024;
  const MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024;
  const CLIPBOARD_POLL_INTERVAL_MS = 900;
  const WATCHDOG_POLL_MS = 900;
  const WATCHDOG_GRACE_MS = 4000;
  const WATCHDOG_WARN_MS = 20000;
  const WATCHDOG_MAX_MS = 240000;
  const REFUSAL_FALLBACK_RE = /我只是一个(?:语言模型|文本\s*AI)|超出了我的程序逻辑范畴|你已停止(?:生成|此回复|回答)|已停止(?:生成|回答)|You stopped this response|I(?:'m| am) (?:just )?a (?:language model|text-based AI)/i;
  const GEMINI_INPUT_SELECTORS = [
    "rich-textarea div[contenteditable='true']",
    "div[contenteditable='true'][role='textbox']",
    "div[role='textbox'][aria-label*='Gemini']",
    "div[role='textbox'][aria-label*='prompt']",
    "div[role='textbox'][aria-label*='输入']",
    "textarea[aria-label*='prompt']",
    "div[contenteditable='true']",
  ];
  const STOP_BUTTON_SELECTORS = [
    "button[aria-label*='Stop response']",
    "button[aria-label*='Stop generating']",
    "button[aria-label*='Stop' i]",
    "button[aria-label*='停止']",
    'button.stop-button',
    "button[data-test-id='stop-button']",
  ];

  let watchdogTimer = null;
  const watchdog = {
    stage: 'hidden',
    startedAt: 0,
    baselineResponseCount: 0,
    sawStopBtn: false,
    hasFirstToken: false,
  };

  const state = {
    mode: 'B',
    modeLabel: 'Mode B (并排)',
    conversationId: '',
    shortConversationId: '',
    workspaceName: '',
    boundUrl: '',
    boundChatId: '',
    isLockedToPage: false,
    availableSessions: [],
    defaultTurns: 3,
    minTurns: 0,
    maxTurns: 10,
    expanded: false,
    minimized: false,
    popoverOpen: false,
    wsPopoverOpen: false,
    summarizeFirst: false,
    intentModeId: 'none',
    lastSentPreset: null,
    lastSentUserInput: '',
    geminiTool: '',
    turns: 3,
    contextDensity: 'auto',
    images: [],
    workspaceFiles: [],
    selectedRefAttachments: new Map(),
    includeGitDiff: false,
    sddStatus: null,
    sentBundleKeys: [],
    selectedBundleKeys: [],
    partnerSkill: null,
    partnerSkillSource: null,
    partnerSkillColdStarted: false,
    coldStartDismissed: false,
    usePartnerSkill: false,
    usePartnerSkillManual: false,
    skillPopoverOpen: false,
    skillPopoverMode: 'menu',
    includeRepoBootstrap: false,
    includeGitPulse: false,
    wsCandidates: [],
    wsSectionLabel: '',
    wsSectionTitle: '',
    turnCandidates: [],
    selectedTurnIds: null,
    contextAsFileThreshold: 0,
    turnPickerLoading: false,
    turnPickerError: '',
    previewOpen: false,
    lightboxOpen: false,
    accessibility: { supported: false, trusted: true },
    busy: false,
    busyKind: '',
  };

  let lastA11yRecheckAt = 0;

  const expandedTurnIds = new Set();
  const dismissedBundleKeys = new Set();
  const autoAddedBundleKeys = new Set();

  let wsSearchTimer = null;
  let silentTurnsInFlight = false;

  let toastTimer = null;
  let hintTimer = null;
  let buttonResetTimer = null;
  let dragDepth = 0;

  const seenClipboardHashes = new Set();
  const dismissedHashes = new Set();
  let clipboardPollTimer = null;
  let clipboardPollInFlight = false;
  let clipboardWatchEpoch = 0;
  let activeHoverAnchor = null;
  const viewportOrigin = { x: null, y: null, updatedAt: 0 };

  function captureViewportOrigin(e) {
    if (!e || !e.isTrusted) return;
    if (!Number.isFinite(e.screenX) || !Number.isFinite(e.clientX)) return;
    if (!Number.isFinite(e.screenY) || !Number.isFinite(e.clientY)) return;
    viewportOrigin.x = Math.round(e.screenX - e.clientX);
    viewportOrigin.y = Math.round(e.screenY - e.clientY);
    viewportOrigin.updatedAt = Date.now();
  }

  function getViewportOriginSnapshot() {
    if (viewportOrigin.x !== null && viewportOrigin.y !== null) {
      return { x: viewportOrigin.x, y: viewportOrigin.y, calibrated: true };
    }
    const sx = Number(window.screenX || 0);
    const sy = Number(window.screenY || 0);
    const outerW = Number(window.outerWidth || 0);
    const outerH = Number(window.outerHeight || 0);
    const innerW = Number(window.innerWidth || 0);
    const innerH = Number(window.innerHeight || 0);
    if (outerW > 0 && outerH > 0 && innerW > 0 && innerH > 0) {
      const topChrome = Math.max(0, outerH - innerH);
      const isRightPane = state.mode === 'A' && outerW > innerW + 80;
      const estX = isRightPane ? sx + (outerW - innerW) : sx + Math.round((outerW - innerW) / 2);
      const estY = sy + topChrome;
      return { x: Math.round(estX), y: Math.round(estY), calibrated: false };
    }
    return null;
  }

  function getGeminiComposerScreenPoint() {
    const el = findGeminiComposerEl();
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    const origin = getViewportOriginSnapshot();
    if (!origin) return null;
    try {
      const rect = el.getBoundingClientRect();
      if (!rect || rect.width <= 4 || rect.height <= 4) return null;
      const localX = rect.left + Math.min(Math.max(24, rect.width * 0.35), Math.max(24, rect.width - 24));
      const localY = rect.top + Math.min(Math.max(10, rect.height * 0.5), Math.max(10, rect.height - 8));
      return {
        x: Math.round(origin.x + localX),
        y: Math.round(origin.y + localY),
        calibrated: Boolean(origin.calibrated),
      };
    } catch {
      return null;
    }
  }

  // --- Theme Sync ---
  function applyTheme() {
    shell.setAttribute('data-theme', detectHostTheme());
  }
  applyTheme();
  if (typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver(applyTheme);
    if (document.documentElement) {
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    }
    if (document.body) {
      observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
    }
  }
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', applyTheme);
    }
  }

  // --- Helpers ---
  function showToast(message, kind = 'info', autoHideMs = 4500) {
    if (!message) {
      toastEl.hidden = true;
      return;
    }
    toastText.textContent = message;
    toastEl.setAttribute('data-kind', kind);
    toastEl.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    if (autoHideMs > 0) {
      toastTimer = setTimeout(() => {
        toastEl.hidden = true;
      }, autoHideMs);
    }
  }

  function showMicroHint(message, autoHideMs = 3000) {
    if (!message) {
      imageHint.hidden = true;
      return;
    }
    imageHint.textContent = message;
    imageHint.hidden = false;
    if (hintTimer) clearTimeout(hintTimer);
    if (autoHideMs > 0) {
      hintTimer = setTimeout(() => {
        imageHint.hidden = true;
      }, autoHideMs);
    }
  }

  function normalHarvestLabel() {
    return state.summarizeFirst ? '✦ 汇总并回传' : '📥 回传反重力';
  }

  function syncHarvestButton() {
    summarizeToggle.setAttribute('data-active', String(state.summarizeFirst));
    summarizeToggle.setAttribute('aria-pressed', String(state.summarizeFirst));
    if (!state.busy || state.busyKind !== 'harvest') {
      harvestBtn.textContent = normalHarvestLabel();
    }
  }

  function isAccessibilityUntrusted() {
    return Boolean(state.accessibility && state.accessibility.supported && !state.accessibility.trusted);
  }

  function normalSendLabel() {
    return isAccessibilityUntrusted() ? '⚠️ 兼容填入' : '✨ 填入';
  }

  function scheduleButtonRestore(delayMs = 2500) {
    if (buttonResetTimer) clearTimeout(buttonResetTimer);
    buttonResetTimer = setTimeout(() => {
      if (!state.busy) {
        harvestBtn.textContent = normalHarvestLabel();
        sendLabel.textContent = normalSendLabel();
      }
    }, delayMs);
  }

  function showProgress(message, kind = 'info') {
    if (!message) return;
    if (state.busy && state.busyKind === 'harvest') {
      harvestBtn.textContent = message;
    } else if (state.busy && state.busyKind === 'send') {
      sendLabel.textContent = message;
    }
    showToast(message, kind, kind === 'info' ? 0 : 4500);
  }

  function renderStatusBadge() {
    shell.setAttribute('data-mode', state.mode === 'A' ? 'A' : 'B');
    const fullMode = state.mode === 'A' ? 'Mode A (内置)' : 'Mode B (并排)';
    const shortMode = state.mode === 'A' ? 'Mode A' : 'Mode B';
    const shortId = state.shortConversationId || '';
    const short4 = shortId.slice(0, 4);

    if (state.boundUrl && shortId) {
      statusText.textContent = `${fullMode} · #${shortId}`;
      statusTextShort.textContent = `${shortMode} · #${short4}`;
    } else if (shortId) {
      statusText.textContent = `${fullMode} · #${shortId}`;
      statusTextShort.textContent = `${shortMode} · #${short4}`;
    } else {
      statusText.textContent = `${fullMode} · 未绑定`;
      statusTextShort.textContent = `${shortMode} · 未绑定`;
    }

    tileBtn.setAttribute('data-hidden', state.mode === 'B' ? 'false' : 'true');

    if (state.conversationId) {
      const wsSuffix = state.workspaceName ? ` (${state.workspaceName})` : '';
      const bindInfo = state.isLockedToPage && state.boundUrl
        ? `🔒 已锁定绑定 Gemini #${state.boundChatId ? state.boundChatId.slice(0, 6) : 'active'}`
        : state.boundUrl
          ? `已绑定 Gemini #${state.boundChatId ? state.boundChatId.slice(0, 6) : 'active'}`
          : '尚未绑定（点击下方绑定，或发送后自动绑定）';
      popoverMeta.textContent = `反重力会话: #${shortId}${wsSuffix}\n${bindInfo}`;
    } else {
      popoverMeta.textContent = '尚未检测到活跃反重力会话';
    }

    // Show session picker ONLY on unbound tabs when multiple sessions exist.
    // Bound tabs show zero noise from other conversations.
    if (sessionListEl) {
      while (sessionListEl.firstChild) sessionListEl.removeChild(sessionListEl.firstChild);
      const showPicker = !state.isLockedToPage && Array.isArray(state.availableSessions) && state.availableSessions.length > 1;
      sessionListEl.hidden = !showPicker;
      if (showPicker) {
        const titleEl = document.createElement('div');
        titleEl.className = 'ag-session-list-title';
        titleEl.textContent = '切换此标签页对应的反重力会话：';
        sessionListEl.appendChild(titleEl);

        for (const item of state.availableSessions) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ag-session-opt';
          btn.setAttribute('data-active', String(Boolean(item.isCurrent)));
          const labelSpan = document.createElement('span');
          const wsPart = item.workspaceName ? ` · ${item.workspaceName}` : '';
          labelSpan.textContent = `#${item.shortId}${wsPart}`;
          const badgeSpan = document.createElement('span');
          badgeSpan.className = 'ag-session-opt-badge';
          badgeSpan.textContent = item.isCurrent
            ? '当前'
            : (item.boundChatId ? '已绑' : '未绑');
          btn.appendChild(labelSpan);
          btn.appendChild(badgeSpan);
          btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            try {
              const res = await rpc('selectSession', { conversationId: item.conversationId });
              if (res && res.state) applyServerState(res.state);
              if (res && res.message) showToast(res.message, res.ok ? 'success' : 'warn', 2600);
            } catch (err) {
              showToast(`切换失败: ${err.message || err}`, 'error', 4000);
            }
          });
          sessionListEl.appendChild(btn);
        }
      }
    }
  }

  function applyServerState(next) {
    if (!next || typeof next !== 'object') return;
    const prevConvId = state.conversationId;
    const prevChatId = state.boundChatId;
    const prevPartnerSkill = state.partnerSkill;
    if (next.mode) state.mode = next.mode;
    if (next.modeLabel) state.modeLabel = next.modeLabel;
    if (typeof next.conversationId === 'string') state.conversationId = next.conversationId;
    if (typeof next.shortConversationId === 'string') state.shortConversationId = next.shortConversationId;
    if (typeof next.workspaceName === 'string') state.workspaceName = next.workspaceName;
    if (typeof next.boundUrl === 'string') state.boundUrl = next.boundUrl;
    if (typeof next.boundChatId === 'string') state.boundChatId = next.boundChatId;
    if ('lastSentPreset' in next) {
      state.lastSentPreset = typeof next.lastSentPreset === 'string' && next.lastSentPreset.trim()
        ? next.lastSentPreset.trim()
        : null;
    }
    if (typeof next.isLockedToPage === 'boolean') state.isLockedToPage = next.isLockedToPage;
    if (Array.isArray(next.availableSessions)) state.availableSessions = next.availableSessions;
    if (Array.isArray(next.sentBundleKeys)) state.sentBundleKeys = next.sentBundleKeys.slice();
    if ('partnerSkill' in next) {
      state.partnerSkill = typeof next.partnerSkill === 'string' && next.partnerSkill.trim()
        ? next.partnerSkill.trim()
        : null;
    }
    if ('partnerSkillSource' in next) {
      state.partnerSkillSource = typeof next.partnerSkillSource === 'string' && next.partnerSkillSource.trim()
        ? next.partnerSkillSource.trim()
        : null;
    }
    if (typeof next.partnerSkillColdStarted === 'boolean') {
      state.partnerSkillColdStarted = next.partnerSkillColdStarted;
    } else if (state.partnerSkill) {
      state.partnerSkillColdStarted = state.sentBundleKeys.includes(`partnerSkill:${state.partnerSkill}`);
    } else {
      state.partnerSkillColdStarted = false;
    }
    if (typeof next.coldStartDismissed === 'boolean') {
      state.coldStartDismissed = next.coldStartDismissed;
    }
    if (next.sddStatus && typeof next.sddStatus === 'object') {
      state.sddStatus = next.sddStatus;
      if (Array.isArray(next.sddStatus.sentBundleKeys) && !Array.isArray(next.sentBundleKeys)) {
        state.sentBundleKeys = next.sddStatus.sentBundleKeys.slice();
      }
    }
    if (next.accessibility && typeof next.accessibility === 'object') {
      state.accessibility = {
        supported: Boolean(next.accessibility.supported),
        trusted: Boolean(next.accessibility.trusted),
      };
    }
    const sessionChanged = Boolean(
      (prevConvId && state.conversationId && prevConvId !== state.conversationId)
      || (prevChatId && state.boundChatId !== prevChatId)
    );
    if (sessionChanged) {
      state.selectedBundleKeys = [];
      dismissedBundleKeys.clear();
      autoAddedBundleKeys.clear();
      state.selectedRefAttachments.clear();
      state.turnCandidates = [];
      state.selectedTurnIds = null;
      state.intentModeId = 'none';
      state.lastSentUserInput = '';
      state.usePartnerSkillManual = false;
      state.includeRepoBootstrap = false;
      state.includeGitPulse = false;
      if (typeof next.coldStartDismissed !== 'boolean') state.coldStartDismissed = false;
      stopGenerationWatchdog({ hide: true });
      renderPills();
      syncDensityButton();
      syncClipboardWatcher();
    } else if (prevPartnerSkill !== state.partnerSkill) {
      state.usePartnerSkillManual = false;
      state.includeRepoBootstrap = false;
      state.includeGitPulse = false;
    }
    if (!state.partnerSkill) {
      state.usePartnerSkill = false;
      state.usePartnerSkillManual = false;
    } else if (!state.usePartnerSkillManual) {
      state.usePartnerSkill = Boolean(!state.partnerSkillColdStarted && !state.coldStartDismissed);
    }
    if (Number.isFinite(next.defaultTurns)) {
      state.defaultTurns = next.defaultTurns;
      if (!state._turnsTouched) state.turns = next.defaultTurns;
    }
    if (Number.isFinite(next.minTurns)) state.minTurns = next.minTurns;
    if (Number.isFinite(next.maxTurns)) state.maxTurns = next.maxTurns;
    turnsVal.textContent = String(state.turns);
    syncContextControls();
    renderStatusBadge();
    renderPartnerSkillUi();
    renderAccessibilityGuardUi();
    syncPresetBundlesForMode(state.intentModeId);
    if (state.wsPopoverOpen) {
      renderSddWorkspaceHeader();
      renderWsRefSection();
    }
    renderRefQuickBar();
    renderImages();
    if (state.expanded && prevConvId && state.conversationId && prevConvId !== state.conversationId) {
      refreshTurnCandidatesSilent();
    }
  }

  function setPopoverOpen(open) {
    state.popoverOpen = Boolean(open);
    if (state.popoverOpen && state.skillPopoverOpen) {
      setSkillPopoverOpen(false);
    }
    sessionPopover.hidden = !state.popoverOpen;
    sessionMenuBtn.setAttribute('aria-expanded', String(state.popoverOpen));
    syncBackdrop();
  }

  function positionHoverPreview(anchorEl) {
    if (!anchorEl || !thumbPreview || !thumbPreviewImg) return;
    const chipRect = anchorEl.getBoundingClientRect();
    const drawerRect = drawer.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const margin = 12;
    const gap = 10;
    const preferredTop = Math.round(Math.max(chipRect.bottom + gap, drawerRect.bottom + 6));
    const spaceBelow = vh - preferredTop - margin;
    const spaceAbove = chipRect.top - gap - margin;
    const previewMaxW = Math.min(480, Math.floor(vw * 0.9));

    thumbPreview.style.maxWidth = `${previewMaxW}px`;
    if (spaceBelow < 180 && spaceAbove > spaceBelow) {
      thumbPreview.style.top = 'auto';
      thumbPreview.style.bottom = `${Math.max(margin, Math.round(vh - chipRect.top + gap))}px`;
      thumbPreviewImg.style.maxHeight = `${Math.max(120, Math.floor(spaceAbove - 14))}px`;
    } else {
      thumbPreview.style.top = `${preferredTop}px`;
      thumbPreview.style.bottom = 'auto';
      thumbPreviewImg.style.maxHeight = `${Math.max(120, Math.floor(spaceBelow - 14))}px`;
    }

    const boxW = thumbPreview.offsetWidth || Math.min(320, previewMaxW);
    const desiredLeft = chipRect.left + chipRect.width / 2 - boxW / 2;
    const clampedLeft = Math.max(margin, Math.min(vw - boxW - margin, Math.round(desiredLeft)));
    thumbPreview.style.left = `${clampedLeft}px`;
  }

  function showHoverPreview(anchorEl, src) {
    if (!thumbPreview || !thumbPreviewImg || !src) return;
    activeHoverAnchor = anchorEl;
    thumbPreviewImg.src = src;
    thumbPreview.hidden = false;
    positionHoverPreview(anchorEl);
  }

  function hideHoverPreview() {
    activeHoverAnchor = null;
    if (thumbPreview) thumbPreview.hidden = true;
  }

  function hidePathTooltip() {
    if (pathTooltip) pathTooltip.hidden = true;
  }

  function showPathTooltip(anchorEl, fullPath) {
    if (!pathTooltip || !anchorEl || !fullPath) return;
    while (pathTooltip.firstChild) pathTooltip.removeChild(pathTooltip.firstChild);
    const slashIdx = fullPath.lastIndexOf('/');
    if (slashIdx >= 0) {
      const dirSpan = document.createElement('span');
      dirSpan.className = 'ag-path-tip-dir';
      dirSpan.textContent = fullPath.slice(0, slashIdx + 1);
      const baseSpan = document.createElement('span');
      baseSpan.className = 'ag-path-tip-base';
      baseSpan.textContent = fullPath.slice(slashIdx + 1);
      pathTooltip.appendChild(dirSpan);
      pathTooltip.appendChild(baseSpan);
    } else {
      const baseSpan = document.createElement('span');
      baseSpan.className = 'ag-path-tip-base';
      baseSpan.textContent = fullPath;
      pathTooltip.appendChild(baseSpan);
    }

    pathTooltip.style.left = '0px';
    pathTooltip.style.top = '0px';
    pathTooltip.style.bottom = 'auto';
    pathTooltip.hidden = false;

    const anchorRect = anchorEl.getBoundingClientRect();
    const tipRect = pathTooltip.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const margin = 12;
    const gap = 6;

    const clampedLeft = Math.max(
      margin,
      Math.min(vw - tipRect.width - margin, Math.round(anchorRect.left))
    );
    pathTooltip.style.left = `${clampedLeft}px`;

    const spaceAbove = anchorRect.top - gap - margin;
    if (spaceAbove >= tipRect.height) {
      pathTooltip.style.top = `${Math.round(anchorRect.top - tipRect.height - gap)}px`;
      pathTooltip.style.bottom = 'auto';
    } else {
      const topBelow = Math.min(vh - tipRect.height - margin, Math.round(anchorRect.bottom + gap));
      pathTooltip.style.top = `${Math.max(margin, topBelow)}px`;
      pathTooltip.style.bottom = 'auto';
    }
  }

  function openLightbox(src, alt) {
    if (!lightbox || !lightboxImg || !src) return;
    hideHoverPreview();
    lightboxImg.src = src;
    lightboxImg.alt = alt || '高清大图预览';
    lightbox.hidden = false;
    state.lightboxOpen = true;
  }

  function closeLightbox() {
    if (!lightbox) return;
    lightbox.hidden = true;
    state.lightboxOpen = false;
  }

  function isUiReviewActive() {
    const mode = intentModes.find((m) => m.id === state.intentModeId);
    return Boolean(state.expanded && !state.minimized && !document.hidden && mode && mode.autoSniffClipboard);
  }

  function stopClipboardPolling() {
    clipboardWatchEpoch += 1;
    if (clipboardPollTimer !== null) {
      clearInterval(clipboardPollTimer);
      clipboardPollTimer = null;
    }
    clipboardPollInFlight = false;
  }

  async function pollClipboardOnce(epoch) {
    if (epoch !== clipboardWatchEpoch || !isUiReviewActive()) {
      stopClipboardPolling();
      return;
    }
    if (clipboardPollInFlight) return;
    if (getUsedAttachmentSlots() >= MAX_ATTACHMENTS) return;
    clipboardPollInFlight = true;
    try {
      const res = await rpc('readClipboardSnapshot', {});
      if (epoch !== clipboardWatchEpoch || !isUiReviewActive()) return;
      if (res && res.hasImage && res.hash && res.image) {
        if (
          !seenClipboardHashes.has(res.hash) &&
          !dismissedHashes.has(res.hash) &&
          !state.images.some((x) => x.hash === res.hash)
        ) {
          seenClipboardHashes.add(res.hash);
          if (addImageObject(res.image)) {
            showMicroHint(`✨ 已自动添加新截图 (#${state.images.length})`, 3200);
          }
        }
      }
    } catch {
      // Transient read errors stay silent during active window
    } finally {
      clipboardPollInFlight = false;
    }
  }

  async function startClipboardPolling() {
    if (!isUiReviewActive() || clipboardPollTimer !== null) return;
    const epoch = ++clipboardWatchEpoch;
    try {
      const res = await rpc('readClipboardSnapshot', {});
      if (epoch !== clipboardWatchEpoch || !isUiReviewActive()) return;
      if (res && res.hasImage && res.hash) {
        seenClipboardHashes.add(res.hash);
      }
      showMicroHint('UI 走查中：现在新截的图将自动连续添加，已有截图可点「贴图」或 ⌘V', 4500);
      clipboardPollTimer = setInterval(() => {
        pollClipboardOnce(epoch);
      }, CLIPBOARD_POLL_INTERVAL_MS);
    } catch {
      // Fail silently without breaking drawer interaction
    }
  }

  function syncClipboardWatcher() {
    if (isUiReviewActive()) {
      startClipboardPolling();
    } else {
      stopClipboardPolling();
    }
  }

  function setMinimized(minimized) {
    state.minimized = Boolean(minimized);
    shell.setAttribute('data-minimized', String(state.minimized));
    orbBtn.hidden = !state.minimized;
    if (state.minimized) {
      setPopoverOpen(false);
      setExpanded(false);
    } else {
      syncClipboardWatcher();
    }
  }

  function syncBackdrop() {
    backdrop.hidden = !(state.expanded || state.popoverOpen);
  }

  function autoResizeTextarea() {
    promptInput.style.height = 'auto';
    const nextH = Math.min(180, Math.max(76, promptInput.scrollHeight));
    promptInput.style.height = `${nextH}px`;
  }

  function setExpanded(nextExpanded) {
    state.expanded = Boolean(nextExpanded);
    if (state.expanded && state.minimized) {
      state.minimized = false;
      shell.setAttribute('data-minimized', 'false');
      orbBtn.hidden = true;
    }
    if (state.expanded) setPopoverOpen(false);
    shell.setAttribute('data-expanded', String(state.expanded));
    drawer.hidden = !state.expanded;
    syncBackdrop();
    if (state.expanded) {
      syncPresetBundlesForMode(state.intentModeId);
      renderRefQuickBar();
      refreshTurnCandidatesSilent();
      autoResizeTextarea();
      setTimeout(() => {
        promptInput.focus();
      }, 0);
    } else {
      setSkillPopoverOpen(false);
      hideHoverPreview();
      hidePathTooltip();
      closeLightbox();
    }
    syncClipboardWatcher();
  }

  function renderPills() {
    while (pillsContainer.firstChild) pillsContainer.removeChild(pillsContainer.firstChild);
    for (const mode of intentModes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ag-pill';
      btn.setAttribute('role', 'button');
      const active = mode.id === state.intentModeId;
      btn.setAttribute('aria-pressed', String(active));
      btn.setAttribute('data-active', String(active));
      btn.setAttribute('data-mode-id', mode.id);
      const baseLabel = mode.label || mode.compactLabel || mode.id;
      btn.title = active
        ? `${baseLabel}（已启用，再次点击取消恢复自由提问）`
        : `${baseLabel}（按需点选启用模板）`;
      btn.textContent = mode.compactLabel || mode.label;
      btn.addEventListener('click', () => selectIntentMode(mode.id, { toggle: true }));
      pillsContainer.appendChild(btn);
    }
  }

  function positionWsPopover() {
    if (!workspacePopover || !workspaceBtn) return;
    workspacePopover.style.left = '0px';
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const btnRect = workspaceBtn.getBoundingClientRect();
    const popRect = workspacePopover.getBoundingClientRect();
    const margin = 12;
    const availBelow = Math.floor(vh - btnRect.bottom - 8 - margin);
    const maxH = Math.max(180, Math.min(420, availBelow));
    workspacePopover.style.maxHeight = `${maxH}px`;
    const popW = popRect.width || Math.min(360, Math.floor(vw * 0.88));
    if (btnRect.left + popW > vw - margin) {
      const shift = Math.round(btnRect.left + popW - (vw - margin));
      const clampedShift = Math.min(shift, Math.max(0, Math.round(btnRect.left - margin)));
      workspacePopover.style.left = `-${clampedShift}px`;
    }
  }

  function setWsPopoverOpen(open) {
    state.wsPopoverOpen = Boolean(open);
    if (state.wsPopoverOpen && state.previewOpen) {
      state.previewOpen = false;
      previewBox.hidden = true;
      syncContextControls();
    }
    if (state.wsPopoverOpen && state.skillPopoverOpen) {
      setSkillPopoverOpen(false);
    }
    if (workspacePopover) workspacePopover.hidden = !state.wsPopoverOpen;
    if (workspaceBtn) workspaceBtn.setAttribute('aria-expanded', String(state.wsPopoverOpen));
    if (state.wsPopoverOpen) {
      renderSddWorkspaceHeader();
      renderWsRefSection();
      renderWorkspaceSummary();
      positionWsPopover();
      refreshWorkspaceFiles(wsSearchInput ? wsSearchInput.value : '');
    } else {
      hidePathTooltip();
    }
  }

  function suggestDefaultSkillSlug() {
    const raw = (state.sddStatus && state.sddStatus.projectName) || state.workspaceName || 'project';
    const slug = String(raw)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/-partner$/i, '');
    const base = (slug || 'project').slice(0, 56).replace(/-+$/g, '') || 'project';
    return `${base}-partner`;
  }

  function normalizeClientSkillName(raw) {
    if (typeof raw !== 'string') return null;
    const cleaned = raw
      .trim()
      .replace(/^@+/, '')
      .replace(/^user:/i, '')
      .replace(/^@+/, '')
      .trim();
    if (!cleaned || cleaned.length > 64) return null;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(cleaned)) return null;
    return cleaned;
  }

  function positionSkillPopover() {
    if (!skillPopover || !skillPillGroup) return;
    skillPopover.style.left = '0px';
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const anchorRect = skillPillGroup.getBoundingClientRect();
    const popRect = skillPopover.getBoundingClientRect();
    const margin = 12;
    const availBelow = Math.floor(vh - anchorRect.bottom - 6 - margin);
    const maxH = Math.max(160, Math.min(360, availBelow));
    skillPopover.style.maxHeight = `${maxH}px`;
    const popW = popRect.width || Math.min(280, Math.floor(vw * 0.88));
    if (anchorRect.left + popW > vw - margin) {
      const shift = Math.round(anchorRect.left + popW - (vw - margin));
      const clampedShift = Math.min(shift, Math.max(0, Math.round(anchorRect.left - margin)));
      skillPopover.style.left = `-${clampedShift}px`;
    }
  }

  function renderPartnerSkillUi() {
    if (!skillPillGroup || !skillMainBtn || !skillLabel) return;
    const bound = Boolean(state.partnerSkill);
    const active = Boolean(bound && state.usePartnerSkill);
    skillPillGroup.setAttribute('data-bound', String(bound));
    skillPillGroup.setAttribute('data-active', String(active));
    skillMainBtn.setAttribute('aria-pressed', String(active));
    if (bound) {
      skillLabel.textContent = `🧠 @${state.partnerSkill}`;
      const srcLabel = state.partnerSkillSource === 'sdd' ? 'SDD 清单' : '本地全局';
      const statusLabel = active
        ? '本轮将前置唤醒（点击关闭）'
        : (state.partnerSkillColdStarted ? '本会话已冷启动（点击单次唤醒）' : '已关闭（点击单次唤醒）');
      skillMainBtn.title = `@${state.partnerSkill}（${srcLabel}）· ${statusLabel}`;
      if (skillMenuBtn) skillMenuBtn.hidden = false;
      if (skillPopMeta) {
        const tail = state.partnerSkillColdStarted ? '已冷启动' : (state.coldStartDismissed ? '已跳过首轮' : '待首轮唤醒');
        skillPopMeta.textContent = `@${state.partnerSkill} · ${srcLabel} · ${tail}`;
      }
    } else {
      skillLabel.textContent = '🧠 绑定 Skill';
      skillMainBtn.title = '绑定或初始化当前工作区的 Gemini Partner Skill';
      if (skillMenuBtn) {
        skillMenuBtn.hidden = true;
        skillMenuBtn.setAttribute('aria-expanded', 'false');
      }
    }
  }

  function setSkillPopoverOpen(open, mode = '') {
    const nextOpen = Boolean(open);
    state.skillPopoverOpen = nextOpen;
    if (nextOpen) {
      state.skillPopoverMode = mode || (state.partnerSkill ? 'menu' : 'bind');
      if (state.wsPopoverOpen) setWsPopoverOpen(false);
      if (state.previewOpen) {
        state.previewOpen = false;
        if (previewBox) previewBox.hidden = true;
        syncContextControls();
      }
      if (skillError) {
        skillError.textContent = '';
        skillError.hidden = true;
      }
      const showBind = state.skillPopoverMode === 'bind' || !state.partnerSkill;
      if (skillBindForm) skillBindForm.hidden = !showBind;
      if (skillMenu) skillMenu.hidden = showBind;
      if (showBind && skillNameInput) {
        if (skillBindTitle) {
          skillBindTitle.textContent = state.partnerSkill
            ? '✏️ 修改项目 Partner Skill'
            : '🧠 绑定项目 Partner Skill';
        }
        skillNameInput.value = state.partnerSkill || suggestDefaultSkillSlug();
      }
      renderPartnerSkillUi();
    }
    if (skillPopover) skillPopover.hidden = !nextOpen;
    if (skillMenuBtn) skillMenuBtn.setAttribute('aria-expanded', String(nextOpen && state.skillPopoverMode === 'menu'));
    if (nextOpen) {
      positionSkillPopover();
      if ((state.skillPopoverMode === 'bind' || !state.partnerSkill) && skillNameInput) {
        setTimeout(() => {
          skillNameInput.focus();
          skillNameInput.select();
        }, 0);
      }
    }
  }

  function attachSkillArchitectureContext() {
    const bundles = getSddBundlesMap();
    if (bundles.constitution && Array.isArray(bundles.constitution.files) && bundles.constitution.files.length > 0) {
      if (!state.selectedBundleKeys.includes('constitution')) {
        state.selectedBundleKeys.push('constitution');
      }
      dismissedBundleKeys.delete('constitution');
      autoAddedBundleKeys.delete('constitution');
      const hasSpecsReadme = Boolean(state.sddStatus && state.sddStatus.hasSpecsReadme);
      if (hasSpecsReadme && !state.workspaceFiles.includes('specs/README.md')) {
        state.workspaceFiles.push('specs/README.md');
      }
      state.includeRepoBootstrap = false;
      state.includeGitPulse = true;
      return hasSpecsReadme ? 'constitution-4pack' : 'constitution';
    }
    state.includeRepoBootstrap = true;
    state.includeGitPulse = false;
    return 'repo-bootstrap';
  }

  function prefillSkillLifecyclePrompt(kind, explicitSkillName = '') {
    const skillName = explicitSkillName || state.partnerSkill || suggestDefaultSkillSlug();
    const projectLabel = (state.sddStatus && state.sddStatus.projectName) || state.workspaceName || '当前项目';
    let text = '';
    if (kind === 'init') {
      const ctxKind = attachSkillArchitectureContext();
      state.usePartnerSkill = false;
      state.usePartnerSkillManual = true;
      const ctxHint = ctxKind === 'constitution-4pack'
        ? '已附带黄金四件套（AGENTS.md、constitution.md、architecture.md、specs/README.md）与 Git 基线锚点'
        : (ctxKind === 'constitution'
            ? '已附带当前项目的核心规范文档与 Git 基线锚点'
            : '已附带仓库结构指纹、README 摘要与 Git 基线锚点');
      text = `我想为 ${projectLabel} 从 0 创建一个叫 \`${skillName}\` 的个人 Skill（${ctxHint}），作为跨会话架构记忆库（仅通过 \`@${skillName}\` 手动显式唤醒，不希望日常对话自动触发）。\n\n请帮我按“快慢分离”原则直接创建 \`${skillName}\`（全文控制在 120~150 行内）：\n1. **纯显式 \`description\`（防全账号串台）**：frontmatter \`description\` 控制在 80 字以内，不罗列任何目录名、文件名、业务术语或反面排除词，直接写为：“\`${projectLabel} 项目的跨会话架构记忆库（被动记忆技能，仅限显式点名调用）。仅当用户当前消息显式包含 @${skillName} 或 ${skillName} 时加载；未显式点名该技能名称的对话请勿自动触发。\`”；\`When to Use\` 同样只写显式唤醒后的协作职责；\n2. **只沉淀慢变量**：按项目真实代码拓扑提炼核心分层与单向依赖边界（勿套固定层数）、不可违反的工程约束与精确验证门禁命令；头部保留 1 行代码基线锚点（\`版本 / 分支 @ commit\`），请勿写入近期 Git 提交流水、临时分支、具体行号或未验证猜想；\n3. **双屏二阶段协作规约**：默认先给精炼判断、根因或方案取舍；确认收口后再按真实依赖序输出实际触及模块的【开发落地清单】（跳过无关层级并标明 \`Non-Goals\`；遇宪章先行或 UI 原型签收等前置人工门禁须分批截断回传，勿跨门禁连跑；响应交接胶囊时限 25 行内并附 \`@${skillName}\` 新窗口起手句）；\n4. **精简里程碑与实战 Gotchas**：用紧凑列表概括已封版底座与演进方向（不用排大号 Markdown 管道表格，注明实时进展以当轮记录为准）；\`Gotchas\` 聚焦契约生成顺序、配额/内存陷阱或静态守卫红线，不复读前文架构定义。完成后简述沉淀了哪些模块。`;
    } else if (kind === 'sync') {
      const ctxKind = attachSkillArchitectureContext();
      state.usePartnerSkill = true;
      state.usePartnerSkillManual = true;
      const ctxHint = ctxKind === 'constitution-4pack'
        ? '最新黄金四件套（AGENTS.md、constitution.md、architecture.md、specs/README.md）与 Git 变更雷达'
        : (ctxKind === 'constitution'
            ? '最新核心规范文档与 Git 变更雷达'
            : '最新仓库结构指纹、README 摘要与 Git 变更雷达');
      text = `我附上了 ${projectLabel} 的最新资料（${ctxHint}），想请你帮我同步维护个人 Skill \`${skillName}\`（若我当前个人技能中还没有 \`${skillName}\`，请直接从 0 创建；若已存在，请先读取现有内容再原地覆盖校准，全文控制在 120~150 行左右）：\n1. **保持纯显式 \`description\`**：frontmatter \`description\` 维持 80 字以内的纯显式点名声明（仅在消息显式包含 \`@${skillName}\` 或 \`${skillName}\` 时加载，不罗列目录名、文件名、业务词或工作流口令），\`When to Use\` 亦不写通用触发词；\n2. **架构与门禁对齐最新附件**：按真实代码拓扑同步分层依赖边界、硬约束与验证门禁命令，刷新头部 1 行代码基线锚点，并用紧凑列表更新里程碑概况（避免易塌缩的大号管道表格）；保持双屏二阶段协作规约（先研判后输出裁剪清单、附 \`Non-Goals\`、前置人工门禁分批截断、25 行交接胶囊附 \`@${skillName}\` 起手句）；\n3. **保留旧版独有实战 Gotchas**：若 \`${skillName}\` 已存在，请择优保留其中尚未写进正式文档、但依然成立的实战避坑经验，清理已过时条目，避免与前文规则复读；\n4. **过滤快变量**：附件中的近期 Git 提交仅作变动雷达对照，请勿把提交流水、具体行号或临时 TODO 写进 \`SKILL.md\`。完成后简要告诉我新建或调整了哪几处。`;
    } else if (kind === 'distill') {
      state.usePartnerSkill = true;
      state.usePartnerSkillManual = true;
      text = `我们刚对齐了几个长期有效的结论，想请你先读取现有的 \`${skillName}\`，把它们原地合并进去：\n- 仅合入**已确认 / 已验证落地**的避坑经验、协议细节或架构约束，顺手删掉已被推翻或重复的旧条目，保持篇幅精炼；\n- **保持 frontmatter \`description\` 原有的纯显式点名简短声明**，不要往 \`description\` 中追加新的业务词、文件名或排障关键词；\n- 不要写入单次任务进度、具体行号或未验证猜想。\n（若我在下方补充了指定重点，请优先按补充提炼；若下方为空，请直接从刚才这轮对话已拍板的结论中归纳，完成后简述更新了哪几条。）\n`;
    } else if (kind === 'handoff') {
      state.usePartnerSkill = false;
      state.usePartnerSkillManual = true;
      text = `这个窗口聊得比较长了，我准备切个新窗口继续推进。请帮我整理一份不超过 25 行的【跨窗交接胶囊】，方便我直接粘贴到新会话开场：\n1. 当前代码基线与本轮已拍板的结论（剔除中途放弃的设想）；\n2. 接下来待推进的具体事项与防回退边界（Non-Goals）；\n3. 最后附一行带 \`@${skillName}\` 的新窗口续聊起手句。`;
    }
    setSkillPopoverOpen(false);
    promptInput.value = text;
    autoResizeTextarea();
    renderPartnerSkillUi();
    syncPresetBundlesForMode(state.intentModeId);
    renderSddWorkspaceHeader();
    renderWorkspaceSummary();
    renderImages();
    setTimeout(() => {
      promptInput.focus();
      const len = promptInput.value.length;
      promptInput.setSelectionRange(len, len);
    }, 0);
  }

  async function savePartnerSkillBinding(rawName) {
    const normalized = normalizeClientSkillName(rawName);
    if (!normalized) {
      if (skillError) {
        skillError.textContent = '仅支持小写字母、数字与连字符（≤64 字符）';
        skillError.hidden = false;
      }
      return null;
    }
    if (skillError) {
      skillError.textContent = '';
      skillError.hidden = true;
    }
    const res = await rpc('setPartnerSkill', {
      partnerSkill: normalized,
      pageUrl: location.href,
    });
    if (!res || !res.ok) {
      if (skillError) {
        skillError.textContent = (res && res.message) || '保存 Skill 名称失败';
        skillError.hidden = false;
      }
      return null;
    }
    if (res.state) applyServerState(res.state);
    if (res.message) showToast(res.message, 'success', 2800);
    return normalized;
  }

  function syncToolButtons() {
    if (toolCanvasBtn) {
      const on = state.geminiTool === 'canvas';
      toolCanvasBtn.setAttribute('data-active', String(on));
      toolCanvasBtn.setAttribute('aria-pressed', String(on));
    }
    if (toolResearchBtn) {
      const on = state.geminiTool === 'deep_research';
      toolResearchBtn.setAttribute('data-active', String(on));
      toolResearchBtn.setAttribute('aria-pressed', String(on));
    }
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n}B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)}KB`;
    return `${(n / (1024 * 1024)).toFixed(1)}MB`;
  }

  function fileIconForName(name, isVideo) {
    if (isVideo) return '🎬';
    const lower = String(name || '').toLowerCase();
    if (/\.(png|jpe?g|webp|gif|svg|bmp)$/.test(lower)) return '🖼️';
    if (/\.pdf$/.test(lower)) return '📕';
    if (/\.(csv|tsv|json|jsonl|parquet|xlsx?)$/.test(lower)) return '📊';
    if (/\.(html?|htm)$/.test(lower)) return '🌐';
    if (/\.(zip|tar|gz|7z|rar)$/.test(lower)) return '🗜';
    if (/\.(md|markdown|txt|docx?|rtf|ya?ml)$/.test(lower)) return '📄';
    return '🧾';
  }

  function refIconForPath(relPath) {
    return String(relPath || '').startsWith('brain://') ? '🧠' : fileIconForName(relPath, false);
  }

  function baseNameOfPath(relPath) {
    const s = String(relPath || '');
    const idx = s.lastIndexOf('/');
    return idx >= 0 ? s.slice(idx + 1) : s;
  }

  function activeBundleCount() {
    return (state.workspaceFiles.length > 0 || state.includeGitDiff || state.selectedBundleKeys.length > 0) ? 1 : 0;
  }

  function activeContextNoteSlot() {
    if (!includeContext || !includeContext.checked) return 0;
    const selectedSet = getEffectiveSelectedIdSet();
    return selectedSet.size > 0 ? 1 : 0;
  }

  function getUsedAttachmentSlots() {
    return state.images.length
      + state.selectedRefAttachments.size
      + activeBundleCount()
      + (state.includeRepoBootstrap ? 1 : 0)
      + activeContextNoteSlot();
  }

  function computeHudRefPriorityTier({ clickable = false, category = 'code', isTest = false, isConfig = false } = {}) {
    const isReportOrMedia = category === 'report' || category === 'media';
    if (clickable && isReportOrMedia) return 0;
    if ((!clickable && isReportOrMedia) || (clickable && category === 'doc')) return 1;
    if (clickable && category === 'code' && !isTest && !isConfig) return 2;
    if ((!clickable && category === 'doc') || (clickable && (isTest || isConfig))) return 3;
    return 4;
  }

  function getSelectedTurnReferencedFiles() {
    if (!includeContext || !includeContext.checked) return [];
    const selectedSet = getEffectiveSelectedIdSet();
    if (selectedSet.size === 0 || !Array.isArray(state.turnCandidates) || state.turnCandidates.length === 0) {
      return [];
    }
    const byRel = new Map();
    for (const turn of state.turnCandidates) {
      if (!turn || !selectedSet.has(turn.id)) continue;
      const tNum = Number(turn.turnNumber) || 0;
      const refs = Array.isArray(turn.referencedFiles) ? turn.referencedFiles : [];
      for (const ref of refs) {
        if (!ref || !ref.relPath) continue;
        const clickable = Boolean(ref.clickable);
        const isUserAt = Boolean(ref.isUserAt);
        const isTest = Boolean(ref.isTest);
        const isConfig = Boolean(ref.isConfig);
        const category = ref.category || 'code';
        const mentionOrder = Number(ref.mentionOrder) || 0;
        const existing = byRel.get(ref.relPath);
        if (existing) {
          if (tNum > existing.turnNumber) {
            existing.turnNumber = tNum;
            existing.mentionOrder = mentionOrder;
          } else if (tNum === existing.turnNumber) {
            existing.mentionOrder = Math.max(existing.mentionOrder, mentionOrder);
          }
          if (tNum > 0 && !existing.turnNumbers.includes(tNum)) {
            existing.turnNumbers.push(tNum);
          }
          existing.clickable = existing.clickable || clickable;
          existing.isUserAt = existing.isUserAt || isUserAt;
          existing.isTest = existing.isTest || isTest;
          existing.isConfig = existing.isConfig || isConfig;
          existing.priorityTier = computeHudRefPriorityTier({
            clickable: existing.clickable,
            category: existing.category,
            isTest: existing.isTest,
            isConfig: existing.isConfig,
          });
        } else {
          const priorityTier = computeHudRefPriorityTier({ clickable, category, isTest, isConfig });
          if (priorityTier > 3) continue;
          byRel.set(ref.relPath, {
            relPath: ref.relPath,
            ext: ref.ext || '',
            sizeBytes: Number(ref.sizeBytes) || 0,
            category,
            clickable,
            priorityTier,
            isTest,
            isConfig,
            isUserAt,
            mentionOrder,
            turnNumber: tNum,
            turnNumbers: tNum > 0 ? [tNum] : [],
          });
        }
      }
    }
    return Array.from(byRel.values())
      .map((item) => ({
        ...item,
        turnNumbers: item.turnNumbers.slice().sort((a, b) => b - a),
      }))
      .sort((a, b) => {
        if (a.priorityTier !== b.priorityTier) return a.priorityTier - b.priorityTier;
        if (b.turnNumber !== a.turnNumber) return b.turnNumber - a.turnNumber;
        if (Number(b.clickable) !== Number(a.clickable)) return Number(b.clickable) - Number(a.clickable);
        if (Number(b.isUserAt) !== Number(a.isUserAt)) return Number(b.isUserAt) - Number(a.isUserAt);
        if (b.mentionOrder !== a.mentionOrder) return b.mentionOrder - a.mentionOrder;
        return String(a.relPath).localeCompare(String(b.relPath));
      });
  }

  function preserveScrollTops(elements, fn) {
    const saved = [];
    for (const el of elements) {
      if (el) saved.push([el, el.scrollTop]);
    }
    fn();
    for (const [el, top] of saved) {
      if (top > 0) el.scrollTop = top;
    }
  }

  function toggleRefAttachment(item, options = {}) {
    if (!item || !item.relPath) return false;
    if (state.selectedRefAttachments.has(item.relPath)) {
      state.selectedRefAttachments.delete(item.relPath);
      syncRefAttachmentViews(options);
      return true;
    }
    if (getUsedAttachmentSlots() >= MAX_ATTACHMENTS) {
      showToast('单次最多附带 10 个附件', 'warn', 3200);
      return false;
    }
    state.selectedRefAttachments.set(item.relPath, {
      relPath: item.relPath,
      ext: item.ext || '',
      sizeBytes: Number(item.sizeBytes) || 0,
      category: item.category || 'code',
      turnNumbers: Array.isArray(item.turnNumbers) ? item.turnNumbers.slice() : [],
    });
    syncRefAttachmentViews(options);
    return true;
  }

  function createRefChipButton(item, { includeSize = false } = {}) {
    const selected = state.selectedRefAttachments.has(item.relPath);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ag-ref-chip';
    btn.setAttribute('data-selected', String(selected));
    btn.setAttribute('aria-pressed', String(selected));
    btn.setAttribute('data-rel-path', item.relPath);
    btn.setAttribute('data-clickable', String(Boolean(item.clickable)));
    btn.setAttribute('data-tier', String(item.priorityTier !== undefined ? item.priorityTier : 3));

    const markSpan = document.createElement('span');
    markSpan.textContent = selected ? '✓' : '+';
    const iconSpan = document.createElement('span');
    iconSpan.textContent = refIconForPath(item.relPath);
    const nameSpan = document.createElement('span');
    nameSpan.className = 'ag-ref-chip-name';
    nameSpan.textContent = baseNameOfPath(item.relPath);

    btn.appendChild(markSpan);
    btn.appendChild(iconSpan);
    btn.appendChild(nameSpan);

    if (includeSize && Number(item.sizeBytes) > 0) {
      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'ag-ref-chip-size';
      sizeSpan.textContent = formatBytes(item.sizeBytes);
      btn.appendChild(sizeSpan);
    }

    btn.addEventListener('mouseenter', () => {
      showPathTooltip(btn, item.relPath);
    });
    btn.addEventListener('mouseleave', hidePathTooltip);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hidePathTooltip();
      toggleRefAttachment(item);
    });
    return btn;
  }

  function renderRefQuickBar() {
    if (!refBar || !refBarChips || !refMoreBtn) return;
    while (refBarChips.firstChild) refBarChips.removeChild(refBarChips.firstChild);
    const allRefs = getSelectedTurnReferencedFiles();
    if (!includeContext.checked || allRefs.length === 0) {
      refBar.hidden = true;
      refBar.setAttribute('data-compact', 'false');
      if (refBarLabel) refBarLabel.hidden = false;
      refMoreBtn.hidden = true;
      return;
    }

    const highValue = allRefs.filter((r) => (r.priorityTier !== undefined ? r.priorityTier : 3) <= 1);
    const p2Sources = allRefs.filter((r) => r.priorityTier === 2);

    // Case A: P0/P1 reports, media, or clickable docs -> inline up to 3 chips
    if (highValue.length > 0) {
      refBar.setAttribute('data-compact', 'false');
      if (refBarLabel) refBarLabel.hidden = false;
      const inlineItems = highValue.slice(0, 3);
      for (const item of inlineItems) {
        refBarChips.appendChild(createRefChipButton(item, { includeSize: false }));
      }
      if (allRefs.length > inlineItems.length) {
        refMoreBtn.textContent = `全部 ${allRefs.length} 项 ▸`;
        refMoreBtn.hidden = false;
      } else {
        refMoreBtn.hidden = true;
      }
      refBar.hidden = false;
      return;
    }

    // Case B: only clickable P2 source files (no P0/P1 reports/docs) -> compact link trigger only
    if (p2Sources.length > 0) {
      refBar.setAttribute('data-compact', 'true');
      if (refBarLabel) refBarLabel.hidden = true;
      refMoreBtn.textContent = `🔗 日志提及 ${allRefs.length} 个关联源码 ▸`;
      refMoreBtn.hidden = false;
      refBar.hidden = false;
      return;
    }

    // Case C: only P3 secondary items -> hide quick bar completely
    refBar.setAttribute('data-compact', 'false');
    if (refBarLabel) refBarLabel.hidden = false;
    refMoreBtn.hidden = true;
    refBar.hidden = true;
  }

  function renderWsRefSection() {
    if (!wsRefSection || !wsRefList) return;
    preserveScrollTops([wsRefList, workspacePopover], () => {
      while (wsRefList.firstChild) wsRefList.removeChild(wsRefList.firstChild);
      const allRefs = getSelectedTurnReferencedFiles();
      if (allRefs.length === 0) {
        wsRefSection.hidden = true;
        return;
      }
      if (wsRefTitle) {
        wsRefTitle.textContent = `🔗 选中日志提及的文件（独立附件 · ${allRefs.length}）`;
      }
      const visibleRefs = allRefs.slice(0, 12);
      for (const item of visibleRefs) {
        const row = document.createElement('label');
        row.className = 'ag-ws-file-item ag-ws-ref-item';
        row.setAttribute('data-clickable', String(Boolean(item.clickable)));
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = state.selectedRefAttachments.has(item.relPath);
        cb.addEventListener('change', () => {
          const wantsOn = cb.checked;
          const alreadyOn = state.selectedRefAttachments.has(item.relPath);
          if (wantsOn !== alreadyOn) {
            const ok = toggleRefAttachment(item, { skipWsRefRebuild: true });
            if (!ok && wantsOn) {
              cb.checked = false;
            }
          }
        });

        const iconSpan = document.createElement('span');
        iconSpan.className = 'ag-ws-ref-icon';
        iconSpan.textContent = refIconForPath(item.relPath);

        const pSpan = document.createElement('span');
        pSpan.className = 'ag-ws-file-path';
        pSpan.textContent = item.relPath;

        row.appendChild(cb);
        row.appendChild(iconSpan);
        row.appendChild(pSpan);

        const srcBadge = document.createElement('span');
        srcBadge.className = 'ag-ws-ref-src';
        srcBadge.setAttribute('data-clickable', String(Boolean(item.clickable)));
        srcBadge.textContent = item.clickable ? '🔗' : '反引号';
        srcBadge.title = item.clickable ? '日志中可点击链接或 @ 引用' : '正文中反引号提及的数据/文档';
        row.appendChild(srcBadge);

        if (Array.isArray(item.turnNumbers) && item.turnNumbers.length > 0) {
          const turnBadge = document.createElement('span');
          turnBadge.className = 'ag-ws-ref-turn';
          turnBadge.textContent = `#${item.turnNumbers[0]}`;
          turnBadge.title = `来源轮次: ${item.turnNumbers.map((n) => `#${n}`).join(', ')}`;
          row.appendChild(turnBadge);
        }

        const sSpan = document.createElement('span');
        sSpan.className = 'ag-ws-file-size';
        sSpan.textContent = formatBytes(item.sizeBytes);
        row.appendChild(sSpan);

        row.addEventListener('mouseenter', () => {
          if (pSpan.scrollWidth > pSpan.clientWidth + 1) {
            showPathTooltip(row, item.relPath);
          }
        });
        row.addEventListener('mouseleave', hidePathTooltip);

        wsRefList.appendChild(row);
      }
      wsRefSection.hidden = false;
    });
  }

  function syncRefAttachmentViews(options = {}) {
    renderRefQuickBar();
    renderImages();
    if (state.wsPopoverOpen) {
      if (!options || !options.skipWsRefRebuild) {
        renderWsRefSection();
      }
      renderWorkspaceSummary();
    }
    if (state.previewOpen) {
      renderTurnPicker();
    }
  }

  function getSddBundlesMap() {
    const sdd = state.sddStatus;
    if (!sdd || !sdd.initialized || !sdd.contextBundles || typeof sdd.contextBundles !== 'object') {
      return {};
    }
    return sdd.contextBundles;
  }

  function syncPresetBundlesForMode(modeId) {
    const bundles = getSddBundlesMap();
    const isFree = !modeId || modeId === 'none';
    const skipAutoBundles = Boolean(
      state.partnerSkill && (state.usePartnerSkill || state.partnerSkillColdStarted)
    );
    let changed = false;

    // Unmount previously auto-added bundles that no longer match the active template
    // or are redundant once a Partner Skill handles cold-start context.
    for (const key of Array.from(autoAddedBundleKeys)) {
      const entry = bundles[key];
      const defaults = Array.isArray(entry && entry.defaultForPresets) ? entry.defaultForPresets : [];
      if (isFree || skipAutoBundles || !defaults.includes(modeId)) {
        autoAddedBundleKeys.delete(key);
        if (state.selectedBundleKeys.includes(key)) {
          state.selectedBundleKeys = state.selectedBundleKeys.filter((k) => k !== key);
          changed = true;
        }
      }
    }

    if (!isFree && !skipAutoBundles) {
      for (const key of Object.keys(bundles)) {
        const entry = bundles[key];
        if (!entry || !Array.isArray(entry.files) || entry.files.length === 0) continue;
        const defaults = Array.isArray(entry.defaultForPresets) ? entry.defaultForPresets : [];
        if (!defaults.includes(modeId)) continue;
        if (state.sentBundleKeys.includes(key)) continue;
        if (dismissedBundleKeys.has(key)) continue;
        if (state.selectedBundleKeys.includes(key)) continue;
        state.selectedBundleKeys.push(key);
        autoAddedBundleKeys.add(key);
        changed = true;
      }
    }

    if (changed) {
      renderImages();
      renderSddWorkspaceHeader();
      renderWorkspaceSummary();
    }
  }

  function renderSddRiskBanner() {
    if (!wsSddRisk) return;
    const hitLabels = new Set();
    for (const item of state.wsCandidates || []) {
      if (!state.workspaceFiles.includes(item.relPath)) continue;
      if (!Array.isArray(item.riskTags)) continue;
      for (const tag of item.riskTags) {
        if (tag && (tag.category === 'l4Constitution' || tag.category === 'pureCoreDomain')) {
          hitLabels.add(tag.label || tag.category);
        }
      }
    }
    if (hitLabels.size > 0) {
      wsSddRisk.textContent = `⚠️ 勾选含 [${Array.from(hitLabels).join('/')}] 变更，留意纯度守卫`;
      wsSddRisk.hidden = false;
    } else {
      wsSddRisk.hidden = true;
    }
  }

  function renderSddWorkspaceHeader() {
    const sdd = state.sddStatus;
    const initialized = Boolean(sdd && sdd.initialized);
    if (wsSddInit) wsSddInit.hidden = initialized;
    if (wsSddBundles) wsSddBundles.hidden = !initialized;
    if (!initialized) {
      if (wsSddRisk) wsSddRisk.hidden = true;
      return;
    }
    renderSddRiskBanner();
    if (!wsSddBundleRow) return;
    preserveScrollTops([workspacePopover], () => {
      while (wsSddBundleRow.firstChild) wsSddBundleRow.removeChild(wsSddBundleRow.firstChild);
      const bundles = getSddBundlesMap();
      const keys = Object.keys(bundles);
      for (const key of keys) {
        const entry = bundles[key];
        const files = Array.isArray(entry && entry.files) ? entry.files : [];
        if (files.length === 0) continue;
        const active = state.selectedBundleKeys.includes(key);
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'ag-ws-sdd-pill';
        pill.setAttribute('data-active', String(active));
        pill.setAttribute('aria-pressed', String(active));
        pill.title = files.join('\n');
        const sentMark = state.sentBundleKeys.includes(key) && !active ? ' · 已发' : '';
        pill.textContent = `${entry.label || key} (${files.length})${active ? ' ✓' : sentMark}`;
        pill.addEventListener('click', (e) => {
          e.stopPropagation();
          if (state.selectedBundleKeys.includes(key)) {
            state.selectedBundleKeys = state.selectedBundleKeys.filter((k) => k !== key);
            dismissedBundleKeys.add(key);
            autoAddedBundleKeys.delete(key);
          } else {
            state.selectedBundleKeys.push(key);
            dismissedBundleKeys.delete(key);
            autoAddedBundleKeys.delete(key);
          }
          renderSddWorkspaceHeader();
          renderWorkspaceSummary();
          renderImages();
        });
        wsSddBundleRow.appendChild(pill);
      }
    });
  }

  function renderWorkspaceSummary() {
    if (!wsSummary) return;
    const parts = [];
    if (state.selectedBundleKeys.length > 0) parts.push(`${state.selectedBundleKeys.length} 规范包`);
    if (state.includeGitDiff) parts.push('Git Diff');
    parts.push(`${state.workspaceFiles.length} 个文件`);
    const base = `已选 ${parts.join(' + ')}（合并占 1 个槽位）`;
    const refCount = state.selectedRefAttachments.size;
    wsSummary.textContent = refCount > 0 ? `${base} + ${refCount} 独立附件` : base;
  }

  function renderWorkspaceCandidates() {
    renderSddWorkspaceHeader();
    if (wsSectionLabel) {
      if (state.wsSectionLabel) {
        wsSectionLabel.textContent = state.wsSectionLabel;
        wsSectionLabel.title = state.wsSectionTitle || state.wsSectionLabel;
        wsSectionLabel.hidden = false;
      } else {
        wsSectionLabel.hidden = true;
      }
    }
    if (!wsFileList) return;
    preserveScrollTops([wsFileList, workspacePopover], () => {
      while (wsFileList.firstChild) wsFileList.removeChild(wsFileList.firstChild);
      const list = state.wsCandidates || [];
      if (list.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'ag-ws-file-size';
        empty.textContent = '（未匹配到工作区文本文件）';
        wsFileList.appendChild(empty);
        return;
      }
      for (const item of list) {
        const row = document.createElement('label');
        row.className = 'ag-ws-file-item';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = state.workspaceFiles.includes(item.relPath);
        cb.addEventListener('change', () => {
          if (cb.checked) {
            if (!state.workspaceFiles.includes(item.relPath)) {
              state.workspaceFiles.push(item.relPath);
            }
          } else {
            state.workspaceFiles = state.workspaceFiles.filter((p) => p !== item.relPath);
          }
          renderSddRiskBanner();
          renderWorkspaceSummary();
          renderImages();
        });
        row.appendChild(cb);
        if (item.gitStatus) {
          const stSpan = document.createElement('span');
          stSpan.className = 'ag-ws-file-status';
          stSpan.setAttribute('data-status', item.gitStatus);
          stSpan.textContent = item.gitStatus;
          row.appendChild(stSpan);
        }
        const pSpan = document.createElement('span');
        pSpan.className = 'ag-ws-file-path';
        pSpan.textContent = item.relPath;
        row.appendChild(pSpan);
        row.addEventListener('mouseenter', () => {
          if (pSpan.scrollWidth > pSpan.clientWidth + 1) {
            showPathTooltip(row, item.relPath);
          }
        });
        row.addEventListener('mouseleave', hidePathTooltip);
        if (Array.isArray(item.riskTags) && item.riskTags.length > 0) {
          for (const rt of item.riskTags) {
            const badge = document.createElement('span');
            badge.className = 'ag-ws-risk-badge';
            badge.setAttribute('data-category', rt.category || '');
            badge.textContent = rt.label || rt.category;
            row.appendChild(badge);
          }
        }
        const sSpan = document.createElement('span');
        sSpan.className = 'ag-ws-file-size';
        sSpan.textContent = formatBytes(item.size);
        row.appendChild(sSpan);
        wsFileList.appendChild(row);
      }
    });
  }

  async function refreshWorkspaceFiles(query = '') {
    try {
      const res = await rpc('listWorkspaceFiles', { query, pageUrl: location.href });
      state.wsCandidates = Array.isArray(res && res.files) ? res.files : [];
      state.wsSectionLabel = res && typeof res.label === 'string' ? res.label : '';
      state.wsSectionTitle = res && res.commitSubject
        ? `${res.label}\n${res.commitSubject}`
        : state.wsSectionLabel;
      if (res && res.sddStatus && typeof res.sddStatus === 'object') {
        state.sddStatus = res.sddStatus;
        if (Array.isArray(res.sddStatus.sentBundleKeys)) {
          state.sentBundleKeys = res.sddStatus.sentBundleKeys.slice();
        }
      }
      renderWorkspaceCandidates();
      renderWorkspaceSummary();
    } catch (err) {
      showToast(`读取工作区文件失败: ${err.message || err}`, 'warn', 3000);
    }
  }

  function renderImages() {
    while (thumbs.firstChild) thumbs.removeChild(thumbs.firstChild);

    // 0. Render selected SDD context bundle chips (removable via ×)
    const sddBundles = getSddBundlesMap();
    for (const key of state.selectedBundleKeys) {
      const entry = sddBundles[key];
      const files = Array.isArray(entry && entry.files) ? entry.files : [];
      if (files.length === 0) continue;
      const chip = document.createElement('div');
      chip.className = 'ag-file-chip sdd-bundle';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'ag-file-chip-name';
      nameSpan.textContent = `${entry.label || key} (${files.length})`;
      nameSpan.title = files.join('\n');
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'ag-file-chip-rm';
      rm.setAttribute('aria-label', `移除 ${entry.label || key}`);
      rm.textContent = '×';
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        state.selectedBundleKeys = state.selectedBundleKeys.filter((k) => k !== key);
        dismissedBundleKeys.add(key);
        autoAddedBundleKeys.delete(key);
        renderSddWorkspaceHeader();
        renderWorkspaceSummary();
        renderImages();
      });
      chip.appendChild(nameSpan);
      chip.appendChild(rm);
      thumbs.appendChild(chip);
    }

    // 1. Render workspace bundle chip if files or git diff selected (counts as 1 slot)
    if (state.workspaceFiles.length > 0 || state.includeGitDiff) {
      const chip = document.createElement('div');
      chip.className = 'ag-file-chip bundle';
      const parts = [];
      if (state.workspaceFiles.length > 0) parts.push(`${state.workspaceFiles.length}文件`);
      if (state.includeGitDiff) parts.push('Diff');
      const nameSpan = document.createElement('span');
      nameSpan.className = 'ag-file-chip-name';
      nameSpan.textContent = `📦 项目(${parts.join('+')})`;
      nameSpan.title = [state.includeGitDiff ? 'Git Diff' : '', ...state.workspaceFiles].filter(Boolean).join('\n');
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'ag-file-chip-rm';
      rm.setAttribute('aria-label', '移除项目打包');
      rm.textContent = '×';
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        state.workspaceFiles = [];
        state.includeGitDiff = false;
        if (gitDiffCheck) gitDiffCheck.checked = false;
        renderWorkspaceCandidates();
        renderWorkspaceSummary();
        renderImages();
      });
      chip.appendChild(nameSpan);
      chip.appendChild(rm);
      thumbs.appendChild(chip);
    }

    // 1.2 Render temporary non-SDD repository bootstrap overview chip (removable via ×)
    if (state.includeRepoBootstrap) {
      const chip = document.createElement('div');
      chip.className = 'ag-file-chip repo-bootstrap';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'ag-file-chip-name';
      nameSpan.textContent = '📦 仓库概览';
      nameSpan.title = '发送时自动在 ~/.gemini/hi-gemini/tmp 生成脱敏仓库指纹与 README 摘要（不污染工作区）';
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'ag-file-chip-rm';
      rm.setAttribute('aria-label', '移除仓库概览');
      rm.textContent = '×';
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        state.includeRepoBootstrap = false;
        renderImages();
      });
      chip.appendChild(nameSpan);
      chip.appendChild(rm);
      thumbs.appendChild(chip);
    }

    // 1.5 Render standalone workspace attachments picked from transcript references
    for (const refItem of state.selectedRefAttachments.values()) {
      const chip = document.createElement('div');
      chip.className = 'ag-file-chip ref-file';
      const icon = document.createElement('span');
      icon.textContent = refIconForPath(refItem.relPath);
      const nameSpan = document.createElement('span');
      nameSpan.className = 'ag-file-chip-name';
      nameSpan.textContent = baseNameOfPath(refItem.relPath);
      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'ag-file-chip-size';
      sizeSpan.textContent = formatBytes(refItem.sizeBytes);
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'ag-file-chip-rm';
      rm.setAttribute('aria-label', `移除关联文件 ${baseNameOfPath(refItem.relPath)}`);
      rm.textContent = '×';
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        hidePathTooltip();
        state.selectedRefAttachments.delete(refItem.relPath);
        syncRefAttachmentViews();
      });
      chip.addEventListener('mouseenter', () => {
        showPathTooltip(chip, refItem.relPath);
      });
      chip.addEventListener('mouseleave', hidePathTooltip);
      chip.appendChild(icon);
      chip.appendChild(nameSpan);
      chip.appendChild(sizeSpan);
      chip.appendChild(rm);
      thumbs.appendChild(chip);
    }

    // 2. Render uploaded images (thumbnail) & docs/videos (chip)
    state.images.forEach((item, idx) => {
      const isImg = item.isImage !== undefined
        ? item.isImage
        : String(item.mimeType || '').startsWith('image/');

      if (isImg) {
        const src = item.dataUrl || `data:${item.mimeType || 'image/png'};base64,${item.base64}`;
        const wrap = document.createElement('div');
        wrap.className = 'ag-thumb';
        const el = document.createElement('img');
        el.src = src;
        el.alt = item.name || `image-${idx + 1}`;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'ag-thumb-rm';
        rm.setAttribute('aria-label', '移除图片');
        rm.textContent = '×';
        rm.addEventListener('click', (e) => {
          e.stopPropagation();
          hideHoverPreview();
          const removed = state.images[idx];
          if (removed && removed.hash) {
            dismissedHashes.add(removed.hash);
            seenClipboardHashes.add(removed.hash);
          }
          state.images.splice(idx, 1);
          renderImages();
        });
        wrap.addEventListener('mouseenter', () => {
          showHoverPreview(wrap, src);
        });
        wrap.addEventListener('mouseleave', () => {
          hideHoverPreview();
        });
        wrap.addEventListener('click', () => {
          openLightbox(src, item.name);
        });
        wrap.appendChild(el);
        wrap.appendChild(rm);
        thumbs.appendChild(wrap);
        return;
      }

      const chip = document.createElement('div');
      chip.className = 'ag-file-chip';
      chip.title = `${item.name || 'file'} (${formatBytes(item.size)})`;
      const icon = document.createElement('span');
      icon.textContent = fileIconForName(item.name, item.isVideo);
      const nameSpan = document.createElement('span');
      nameSpan.className = 'ag-file-chip-name';
      nameSpan.textContent = item.name || 'file';
      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'ag-file-chip-size';
      sizeSpan.textContent = formatBytes(item.size);
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'ag-file-chip-rm';
      rm.setAttribute('aria-label', '移除文件');
      rm.textContent = '×';
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        state.images.splice(idx, 1);
        renderImages();
      });
      chip.appendChild(icon);
      chip.appendChild(nameSpan);
      chip.appendChild(sizeSpan);
      chip.appendChild(rm);
      thumbs.appendChild(chip);
    });
  }

  function addImageObject(img) {
    if (!img || !img.base64) return false;
    if (img.hash && state.images.some((x) => x.hash === img.hash)) {
      return false;
    }
    if (getUsedAttachmentSlots() >= MAX_ATTACHMENTS) {
      showToast(`单次最多附带 ${MAX_ATTACHMENTS} 个附件`, 'warn', 3500);
      return false;
    }
    const mimeType = img.mimeType || 'image/png';
    const isImage = img.isImage !== undefined ? Boolean(img.isImage) : mimeType.startsWith('image/');
    const isVideo = img.isVideo !== undefined ? Boolean(img.isVideo) : mimeType.startsWith('video/');
    state.images.push({
      base64: img.base64,
      mimeType,
      name: img.name || `image-${Date.now()}.png`,
      size: Number(img.size) || Math.floor(img.base64.length * 0.75),
      hash: img.hash || '',
      isImage,
      isVideo,
      dataUrl: isImage ? `data:${mimeType};base64,${img.base64}` : '',
    });
    renderImages();
    return true;
  }

  function readFilesAsImages(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (files.length === 0) return false;
    for (const file of files) {
      if (getUsedAttachmentSlots() >= MAX_ATTACHMENTS) {
        showToast(`单次最多附带 ${MAX_ATTACHMENTS} 个附件`, 'warn', 4000);
        break;
      }
      const mimeType = file.type || 'application/octet-stream';
      const isVideo = mimeType.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(file.name || '');
      const isImage = mimeType.startsWith('image/') && !isVideo;
      const maxBytes = isVideo ? MAX_VIDEO_BYTES : MAX_FILE_BYTES;
      if (file.size > maxBytes) {
        showToast(
          `${file.name} 超过上限（${isVideo ? '视频 2GB' : '单文件 100MB'}）`,
          'warn',
          4000
        );
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        const commaIdx = dataUrl.indexOf(',');
        const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
        if (!base64) return;
        addImageObject({
          base64,
          mimeType,
          name: file.name || `file-${Date.now()}`,
          size: file.size,
          isImage,
          isVideo,
        });
      };
      reader.readAsDataURL(file);
    }
    return true;
  }

  function syncModeMeta() {
    if (!state.intentModeId || state.intentModeId === 'none') {
      promptInput.placeholder = '自由提问：直接输入问题、核对要点或附带日志/文件…（上方 4 个模板按需点选，⌘↵ 发送）';
      if (modeHintEl) {
        modeHintEl.textContent = state.contextDensity === 'full'
          ? '📚 完整上下文 (25k) · 已关闭单轮截断，保留全部所选纯对话'
          : '💬 自由提问 · 仅传递所选日志与附件，不附加视角引导（上方模板按需点选）';
      }
      return;
    }
    const mode = intentModes.find((m) => m.id === state.intentModeId);
    if (mode && mode.placeholder) {
      promptInput.placeholder = mode.placeholder;
    }
    if (modeHintEl && mode) {
      if (state.contextDensity === 'full') {
        modeHintEl.textContent = '📚 完整上下文 (25k) · 已关闭单轮截断，保留全部所选纯对话';
      } else {
        modeHintEl.textContent = mode.modeHint || '';
      }
    }
  }

  function syncDensityButton() {
    if (!densityToggle) return;
    const isFull = state.contextDensity === 'full';
    const isDeepAuto = !isFull && (state.intentModeId === 'architecture' || state.intentModeId === 'debugging');
    densityToggle.setAttribute('data-density', isFull ? 'full' : 'auto');
    densityToggle.setAttribute('aria-pressed', String(isFull));
    densityToggle.textContent = isFull ? '完整' : (isDeepAuto ? '深度' : '标准');
    syncModeMeta();
  }

  function selectIntentMode(modeId, { toggle = true } = {}) {
    const nextMode = toggle && modeId === state.intentModeId ? 'none' : (modeId || 'none');
    state.intentModeId = nextMode;
    renderPills();
    syncDensityButton();
    syncPresetBundlesForMode(nextMode);
    if (state.previewOpen) refreshTranscriptPreview();
    syncClipboardWatcher();
  }

  function formatCharCount(n) {
    const count = Number(n) || 0;
    if (count < 1000) return `${count}字`;
    return `${(count / 1000).toFixed(1)}k字`;
  }

  function getEffectiveSelectedIdSet() {
    if (!includeContext.checked) return new Set();
    if (Array.isArray(state.selectedTurnIds)) {
      return new Set(state.selectedTurnIds);
    }
    return new Set(state.turnCandidates.slice(0, state.turns).map((c) => c.id));
  }

  function syncContextControls() {
    const isEnabled = Boolean(includeContext.checked);
    const isCustom = isEnabled && Array.isArray(state.selectedTurnIds);
    const customCount = isCustom ? state.selectedTurnIds.length : 0;

    if (contextInline) {
      contextInline.setAttribute('data-enabled', String(isEnabled));
      contextInline.setAttribute('data-custom', String(isCustom));
    }
    if (turnsStepper) turnsStepper.hidden = isCustom;
    if (turnsUnit) turnsUnit.hidden = isCustom;
    if (customTurnsBadge) customTurnsBadge.hidden = !isCustom;
    if (customTurnsText) customTurnsText.textContent = `已选 ${customCount} 条`;
    turnsVal.textContent = String(state.turns);
    if (previewBtn) {
      previewBtn.setAttribute('aria-expanded', String(state.previewOpen));
      previewBtn.setAttribute('data-custom', String(isCustom));
    }
    if (tpResetBtn) {
      const def = Math.max(1, state.defaultTurns || 3);
      tpResetBtn.textContent = `近${def}轮`;
    }
  }

  function applySelectionSet(nextSet) {
    const orderedIds = state.turnCandidates.map((c) => c.id);
    const chosenOrdered = orderedIds.filter((id) => nextSet.has(id));
    if (chosenOrdered.length === 0) {
      includeContext.checked = false;
      state.selectedTurnIds = null;
    } else {
      const k = chosenOrdered.length;
      const isContiguousPrefix = orderedIds.slice(0, k).every((id, i) => chosenOrdered[i] === id);
      includeContext.checked = true;
      if (isContiguousPrefix) {
        state._turnsTouched = true;
        state.turns = Math.min(state.maxTurns, k);
        state.selectedTurnIds = null;
      } else {
        state.selectedTurnIds = chosenOrdered;
      }
    }
    syncContextControls();
    renderTurnPicker();
    renderRefQuickBar();
    if (state.wsPopoverOpen) {
      renderWsRefSection();
      renderWorkspaceSummary();
    }
  }

  function renderTurnPicker() {
    if (!tpList || !tpStatus) return;
    preserveScrollTops([tpList], () => {
      while (tpList.firstChild) tpList.removeChild(tpList.firstChild);

      if (state.turnPickerLoading) {
        if (tpStripTrivialBtn) tpStripTrivialBtn.hidden = true;
        const loading = document.createElement('div');
        loading.className = 'ag-tp-empty';
        loading.textContent = '正在读取最近对话记录…';
        tpList.appendChild(loading);
        tpStatus.textContent = '正在读取近期记录…';
        return;
      }

      if (state.turnPickerError) {
        if (tpStripTrivialBtn) tpStripTrivialBtn.hidden = true;
        const errEl = document.createElement('div');
        errEl.className = 'ag-tp-empty';
        errEl.textContent = `读取失败: ${state.turnPickerError}`;
        tpList.appendChild(errEl);
        tpStatus.textContent = '暂无法加载候选轮次';
        return;
      }

      if (!Array.isArray(state.turnCandidates) || state.turnCandidates.length === 0) {
        if (tpStripTrivialBtn) tpStripTrivialBtn.hidden = true;
        const emptyEl = document.createElement('div');
        emptyEl.className = 'ag-tp-empty';
        emptyEl.textContent = '（暂无可提取的反重力纯对话记录）';
        tpList.appendChild(emptyEl);
        tpStatus.textContent = '暂无研发记录';
        return;
      }

      const selectedSet = getEffectiveSelectedIdSet();
      let selectedCount = 0;
      let totalChars = 0;
      let hasSelectedTrivial = false;

      for (const item of state.turnCandidates) {
        const isChecked = selectedSet.has(item.id);
        if (isChecked) {
          selectedCount += 1;
          totalChars += Number(item.charCount) || 0;
          if (item.isTrivial) hasSelectedTrivial = true;
        }
        const isExpanded = expandedTurnIds.has(item.id);

        const row = document.createElement('div');
        row.className = 'ag-tp-row';
        row.setAttribute('data-checked', String(isChecked));
        row.setAttribute('data-trivial', String(Boolean(item.isTrivial)));

        const main = document.createElement('label');
        main.className = 'ag-tp-row-main';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = isChecked;
        checkbox.addEventListener('change', () => {
          const next = new Set(getEffectiveSelectedIdSet());
          if (checkbox.checked) next.add(item.id);
          else next.delete(item.id);
          applySelectionSet(next);
        });

        const numSpan = document.createElement('span');
        numSpan.className = 'ag-tp-num';
        numSpan.textContent = `#${item.turnNumber}`;

        main.appendChild(checkbox);
        main.appendChild(numSpan);

        if (item.tag && item.tag.type && item.tag.label) {
          const tagSpan = document.createElement('span');
          tagSpan.className = 'ag-tp-tag';
          tagSpan.setAttribute('data-tag', item.tag.type);
          tagSpan.textContent = item.tag.label;
          main.appendChild(tagSpan);
        } else if (item.isLatest) {
          const latestSpan = document.createElement('span');
          latestSpan.className = 'ag-tp-latest';
          latestSpan.textContent = '最新';
          main.appendChild(latestSpan);
        }

        const titleSpan = document.createElement('span');
        titleSpan.className = 'ag-tp-text';
        titleSpan.textContent = item.userTitle || '（无用户输入）';
        titleSpan.title = item.userTitle || '';
        main.appendChild(titleSpan);

        const previewPill = document.createElement('button');
        previewPill.type = 'button';
        previewPill.className = 'ag-tp-preview-pill';
        previewPill.setAttribute('aria-expanded', String(isExpanded));
        previewPill.title = isExpanded ? '收起净化后的正文预览' : '展开净化后的正文预览';
        previewPill.textContent = `${formatCharCount(item.charCount)} ${isExpanded ? '▴' : '▾'}`;
        previewPill.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (expandedTurnIds.has(item.id)) expandedTurnIds.delete(item.id);
          else expandedTurnIds.add(item.id);
          renderTurnPicker();
        });

        main.appendChild(previewPill);
        row.appendChild(main);

        if (isExpanded) {
          const detail = document.createElement('div');
          detail.className = 'ag-tp-detail';
          if (Array.isArray(item.referencedFiles) && item.referencedFiles.length > 0) {
            const refRow = document.createElement('div');
            refRow.className = 'ag-tp-ref-bar';
            const refLabel = document.createElement('span');
            refLabel.className = 'ag-tp-ref-label';
            refLabel.textContent = '📎 本轮提及:';
            refRow.appendChild(refLabel);
            for (const ref of item.referencedFiles.slice(0, 6)) {
              refRow.appendChild(createRefChipButton({
                ...ref,
                turnNumbers: item.turnNumber != null ? [item.turnNumber] : [],
              }, { includeSize: true }));
            }
            detail.appendChild(refRow);
          }
          const pre = document.createElement('pre');
          pre.className = 'ag-tp-detail-pre';
          pre.textContent = item.sanitizedFullText || item.previewSnippet || '（无正文）';
          detail.appendChild(pre);
          row.appendChild(detail);
        }

        tpList.appendChild(row);
      }

      if (tpStripTrivialBtn) {
        tpStripTrivialBtn.hidden = !hasSelectedTrivial;
      }

      if (selectedCount === 0) {
        tpStatus.textContent = '未选研发记录（点击下方条目勾选附带）';
      } else if (state.contextAsFileThreshold === 0 || totalChars > state.contextAsFileThreshold) {
        tpStatus.textContent = `已选 ${selectedCount} 条 · 约 ${formatCharCount(totalChars)}（将以 .md 附件上传）`;
      } else {
        tpStatus.textContent = `已选 ${selectedCount} 条 · 约 ${formatCharCount(totalChars)}`;
      }
    });
  }

  async function refreshTranscriptPreview() {
    previewBox.hidden = !state.previewOpen;
    syncContextControls();
    if (!state.previewOpen) return;

    state.turnPickerLoading = true;
    state.turnPickerError = '';
    renderTurnPicker();
    try {
      const res = await rpc('getTranscriptPreview', {
        turns: state.turns,
        maxCandidates: 10,
        intentModeId: state.intentModeId,
        contextDensity: state.contextDensity,
        selectedTurnIds: state.selectedTurnIds,
        pageUrl: location.href,
      });
      state.turnCandidates = Array.isArray(res?.candidates) ? res.candidates : [];
      if (Number.isFinite(res?.contextAsFileThreshold) && res.contextAsFileThreshold >= 0) {
        state.contextAsFileThreshold = res.contextAsFileThreshold;
      }
      if (Array.isArray(state.selectedTurnIds)) {
        const validSet = new Set(state.turnCandidates.map((c) => c.id));
        const pruned = state.selectedTurnIds.filter((id) => validSet.has(id));
        state.selectedTurnIds = pruned.length > 0 ? pruned : null;
      }
    } catch (err) {
      state.turnPickerError = err.message || String(err);
    } finally {
      state.turnPickerLoading = false;
      syncContextControls();
      renderTurnPicker();
      renderRefQuickBar();
      if (state.wsPopoverOpen) {
        renderWsRefSection();
        renderWorkspaceSummary();
      }
    }
  }

  async function refreshTurnCandidatesSilent() {
    if (silentTurnsInFlight || state.turnPickerLoading) return;
    if (!includeContext || !includeContext.checked) {
      renderRefQuickBar();
      return;
    }
    silentTurnsInFlight = true;
    try {
      const res = await rpc('getTranscriptPreview', {
        turns: state.turns,
        maxCandidates: Math.max(10, state.turns),
        intentModeId: state.intentModeId,
        contextDensity: state.contextDensity,
        selectedTurnIds: state.selectedTurnIds,
        pageUrl: location.href,
      });
      state.turnCandidates = Array.isArray(res?.candidates) ? res.candidates : [];
      if (Number.isFinite(res?.contextAsFileThreshold) && res.contextAsFileThreshold >= 0) {
        state.contextAsFileThreshold = res.contextAsFileThreshold;
      }
      renderRefQuickBar();
      if (state.wsPopoverOpen) {
        renderWsRefSection();
        renderWorkspaceSummary();
      }
    } catch {
      // Keep silent when drawer opens without disrupting typing
    } finally {
      silentTurnsInFlight = false;
    }
  }

  const DEGRADED_A11Y_TOAST = '⚠️ 本次走兼容模式填入（未开辅助权限）；若发送后被拒答或丢附件，请点抽屉「一键去授权」开启。';

  function renderAccessibilityGuardUi() {
    const untrusted = isAccessibilityUntrusted();
    if (a11yPillBadge) a11yPillBadge.hidden = !untrusted;
    if (a11yBanner) a11yBanner.hidden = !untrusted;
    if (sendBtn) {
      sendBtn.setAttribute('data-degraded', String(untrusted));
      sendBtn.title = untrusted
        ? '未授权 macOS 辅助功能权限：当前走兼容模式填充，极易触发 Gemini 拒答或漏传附件'
        : '将组装后的提示词与附件填入 Gemini 输入框（⌘↵）';
    }
    if (!state.busy && sendLabel) {
      sendLabel.textContent = normalSendLabel();
    }
    renderSubpill();
  }

  async function refreshAccessibilityState(showFeedback = false) {
    const now = Date.now();
    if (!showFeedback && (now - lastA11yRecheckAt < 1200 || state.busy)) return;
    lastA11yRecheckAt = now;
    try {
      const res = await rpc('getState', {
        pageUrl: location.href,
        forceRefreshAccessibility: true,
      });
      if (res) applyServerState(res);
      if (showFeedback) {
        if (isAccessibilityUntrusted()) {
          showToast('🔴 仍未检测到辅助功能权限。若列表开关已开，请先关再开刷新签名。', 'warn', 6500);
        } else {
          showToast('✅ macOS 辅助功能权限已就绪！', 'success', 3500);
        }
      }
    } catch (err) {
      if (showFeedback) showToast(`检测失败: ${err.message || err}`, 'error', 4500);
    }
  }

  async function handleRequestAccessibility() {
    try {
      const res = await rpc('requestAccessibility', { pageUrl: location.href });
      if (res && res.state) applyServerState(res.state);
      else if (res && res.accessibility) {
        state.accessibility = {
          supported: Boolean(res.accessibility.supported),
          trusted: Boolean(res.accessibility.trusted),
        };
        renderAccessibilityGuardUi();
      }
      if (res && res.trusted) {
        showToast('✅ macOS 辅助功能权限已就绪！', 'success', 3500);
      } else {
        showToast('🔑 已打开「系统设置 → 隐私与安全性 → 辅助功能」，勾选 Antigravity 后切回本页将自动生效（若已开请先关再开）。', 'warn', 8000);
      }
    } catch (err) {
      showToast(`唤起辅助权限设置失败: ${err.message || err}`, 'error', 5500);
    }
  }

  async function handleSend() {
    if (state.busy) return;
    const text = promptInput.value.trim();
    const hasBundle = state.workspaceFiles.length > 0 || state.includeGitDiff || state.selectedBundleKeys.length > 0 || state.includeRepoBootstrap;
    const hasRefFiles = state.selectedRefAttachments.size > 0;
    const hasContext = Boolean(
      includeContext && includeContext.checked && (
        Array.isArray(state.selectedTurnIds)
          ? state.selectedTurnIds.length > 0
          : state.turns > 0
      )
    );
    if (!text && state.images.length === 0 && !hasBundle && !hasRefFiles && !hasContext) {
      showToast('请输入诉求、附带近期日志、挂载文件/图片或勾选 @项目', 'warn', 3000);
      promptInput.focus();
      return;
    }
    const draftText = promptInput.value;
    const draftImages = state.images.slice();
    const draftWorkspaceFiles = state.workspaceFiles.slice();
    const draftRefAttachments = new Map(state.selectedRefAttachments);
    const draftIncludeGitDiff = state.includeGitDiff;
    const draftSelectedBundleKeys = state.selectedBundleKeys.slice();
    const draftDismissedBundleKeys = Array.from(dismissedBundleKeys);
    const draftAutoAddedBundleKeys = Array.from(autoAddedBundleKeys);
    const draftIntentModeId = state.intentModeId;
    const draftGeminiTool = state.geminiTool;
    const draftSelectedTurnIds = Array.isArray(state.selectedTurnIds) ? state.selectedTurnIds.slice() : null;
    const draftPartnerSkill = state.partnerSkill;
    const draftUsePartnerSkill = Boolean(state.usePartnerSkill && draftPartnerSkill);
    const draftUsePartnerSkillManual = state.usePartnerSkillManual;
    const draftIncludeRepoBootstrap = state.includeRepoBootstrap;
    const draftIncludeGitPulse = state.includeGitPulse;
    const sddBundles = getSddBundlesMap();
    const mergedWorkspaceFiles = draftWorkspaceFiles.slice();
    for (const key of draftSelectedBundleKeys) {
      const entry = sddBundles[key];
      const files = Array.isArray(entry && entry.files) ? entry.files : [];
      for (const rel of files) {
        if (!mergedWorkspaceFiles.includes(rel)) mergedWorkspaceFiles.push(rel);
      }
    }
    const payloadAttachments = draftImages.map(({ base64, mimeType, name, size, isImage, isVideo }) => ({
      base64, mimeType, name, size, isImage, isVideo,
    }));

    state.busy = true;
    state.busyKind = 'send';
    sendBtn.disabled = true;
    harvestBtn.disabled = true;
    stopGenerationWatchdog({ hide: true });
    sendLabel.textContent = '⏳ 填充中…';
    // Collapse drawer & hide #ag-backdrop BEFORE Playwright interacts with Gemini's input/send button
    setSkillPopoverOpen(false);
    setWsPopoverOpen(false);
    setPopoverOpen(false);
    setExpanded(false);
    showToast('⏳ 正在向 Gemini 输入框填充内容与附件…', 'info', 0);
    try {
      const res = await rpc('sendPrompt', {
        intentModeId: draftIntentModeId,
        contextDensity: state.contextDensity,
        userInput: text,
        turns: includeContext.checked ? state.turns : 0,
        selectedTurnIds: includeContext.checked ? draftSelectedTurnIds : null,
        attachments: payloadAttachments,
        images: payloadAttachments.filter((a) => a.isImage),
        workspaceFiles: mergedWorkspaceFiles,
        workspaceAttachmentPaths: Array.from(draftRefAttachments.keys()),
        includeGitDiff: draftIncludeGitDiff,
        includeGitPulse: draftIncludeGitPulse,
        includeRepoBootstrap: draftIncludeRepoBootstrap,
        sentBundleKeys: draftSelectedBundleKeys,
        partnerSkill: draftPartnerSkill,
        usePartnerSkill: draftUsePartnerSkill,
        coldStartDismissed: Boolean(state.coldStartDismissed),
        geminiTool: draftGeminiTool,
        viewportOrigin: getViewportOriginSnapshot(),
        pageUrl: location.href,
      });
      if (res && res.state) applyServerState(res.state);
      if (draftUsePartnerSkill && draftPartnerSkill) {
        const skillKey = `partnerSkill:${draftPartnerSkill}`;
        if (!state.sentBundleKeys.includes(skillKey)) {
          state.sentBundleKeys.push(skillKey);
        }
        state.partnerSkillColdStarted = true;
        state.coldStartDismissed = false;
      }
      if (text.trim().length > 0) {
        state.lastSentUserInput = text.trim();
        if (!(res && res.filledOnly)) {
          startGenerationWatchdog(res && res.responseBaselineCount);
        }
      }
      promptInput.value = '';
      autoResizeTextarea();
      state.images = [];
      state.workspaceFiles = [];
      state.selectedRefAttachments.clear();
      state.includeGitDiff = false;
      state.includeGitPulse = false;
      state.includeRepoBootstrap = false;
      state.selectedBundleKeys = [];
      state.intentModeId = 'none';
      state.geminiTool = '';
      state.usePartnerSkill = false;
      state.usePartnerSkillManual = false;
      state.selectedTurnIds = null;
      expandedTurnIds.clear();
      dismissedBundleKeys.clear();
      autoAddedBundleKeys.clear();
      state.previewOpen = false;
      previewBox.hidden = true;
      dismissedHashes.clear();
      seenClipboardHashes.clear();
      if (gitDiffCheck) gitDiffCheck.checked = false;
      renderPills();
      syncDensityButton();
      syncContextControls();
      syncToolButtons();
      renderPartnerSkillUi();
      syncClipboardWatcher();
      renderSddWorkspaceHeader();
      renderWorkspaceSummary();
      renderRefQuickBar();
      renderImages();
      if (res && res.filledOnly) {
        const fillText = typeof res.promptText === 'string' ? res.promptText : '';
        const summary = res.filledSummary ? `（${res.filledSummary}）` : '';
        const warn = res.warnSuffix || '';
        const isDegradedFill = Boolean(res.degradedReason === 'accessibility_untrusted' || isAccessibilityUntrusted());
        if (fillText.trim().length > 0) {
          const pasteOutcome = await pasteIntoGeminiComposerViaOs({
            expectedText: fillText,
            summary,
            warn,
            fallbackMessage: res.message,
            textInsertMethod: res.textInsertMethod,
            degradedReason: res.degradedReason || '',
          });
          sendLabel.textContent = pasteOutcome.pasted ? '✅ 已填充' : '📋 已复制';
          showToast(pasteOutcome.toast, pasteOutcome.kind, pasteOutcome.duration);
        } else {
          if (!isGeminiComposerFocused()) focusGeminiComposerDom();
          sendLabel.textContent = '✅ 已填充';
          if (isDegradedFill) {
            showToast(DEGRADED_A11Y_TOAST, 'warn', 7000);
          } else {
            showToast(res.message || `✅ 已上传至 Gemini 输入框${summary}${warn}，请按 Enter 发送`, 'success', 4500);
          }
        }
      } else {
        sendLabel.textContent = '✅ 已发送';
        showToast(res && res.message ? res.message : '✅ 已发送至 Gemini', 'success', 3500);
      }
    } catch (err) {
      // Restore draft text and attachments on failure so nothing is lost
      promptInput.value = draftText;
      autoResizeTextarea();
      state.images = draftImages;
      state.workspaceFiles = draftWorkspaceFiles;
      state.selectedRefAttachments = draftRefAttachments;
      state.includeGitDiff = draftIncludeGitDiff;
      state.includeGitPulse = draftIncludeGitPulse;
      state.includeRepoBootstrap = draftIncludeRepoBootstrap;
      state.selectedBundleKeys = draftSelectedBundleKeys;
      dismissedBundleKeys.clear();
      for (const k of draftDismissedBundleKeys) dismissedBundleKeys.add(k);
      autoAddedBundleKeys.clear();
      for (const k of draftAutoAddedBundleKeys) autoAddedBundleKeys.add(k);
      state.intentModeId = draftIntentModeId;
      state.geminiTool = draftGeminiTool;
      state.usePartnerSkill = draftUsePartnerSkill;
      state.usePartnerSkillManual = draftUsePartnerSkillManual;
      state.selectedTurnIds = draftSelectedTurnIds;
      if (gitDiffCheck) gitDiffCheck.checked = draftIncludeGitDiff;
      renderPills();
      syncDensityButton();
      syncContextControls();
      syncToolButtons();
      renderPartnerSkillUi();
      syncClipboardWatcher();
      renderSddWorkspaceHeader();
      renderWorkspaceSummary();
      renderRefQuickBar();
      renderImages();
      sendLabel.textContent = '❌ 填充失败';
      showToast(`填充失败: ${err.message || err}`, 'error', 8500);
    } finally {
      state.busy = false;
      state.busyKind = '';
      sendBtn.disabled = false;
      harvestBtn.disabled = false;
      scheduleButtonRestore(2500);
    }
  }

  async function handleHarvest() {
    if (state.busy) return;
    state.busy = true;
    state.busyKind = 'harvest';
    harvestBtn.disabled = true;
    sendBtn.disabled = true;
    const summarizeFirst = state.summarizeFirst;
    harvestBtn.textContent = summarizeFirst ? '⏳ 正在汇总...' : '⏳ 提取中...';
    setPopoverOpen(false);
    setExpanded(false);
    showToast(
      summarizeFirst
        ? '⏳ 正在发送多轮汇总指令并等待输出…'
        : '⏳ 正在等待流式结束并无损提取原图…',
      'info',
      0
    );
    try {
      const res = await rpc('harvestLatest', {
        summarizeFirst,
        pageUrl: location.href,
        viewportOrigin: getViewportOriginSnapshot(),
      });
      if (res && res.state) applyServerState(res.state);
      const shortDone = res && res.deliveredVia === 'mode_a_cdp' ? '✅ 已预填至左屏' : '✅ 已回传';
      harvestBtn.textContent = shortDone;
      showToast(res && res.message ? res.message : '✅ 已提取并回传反重力', 'success', 6500);
    } catch (err) {
      harvestBtn.textContent = '❌ 提取失败';
      showToast(`提取回传失败: ${err.message || err}`, 'error', 7500);
    } finally {
      state.busy = false;
      state.busyKind = '';
      harvestBtn.disabled = false;
      sendBtn.disabled = false;
      scheduleButtonRestore(2500);
    }
  }

  function isDomElementVisible(el) {
    if (!el) return false;
    try {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch {
      return false;
    }
  }

  function findGeminiComposerEl() {
    for (const sel of GEMINI_INPUT_SELECTORS) {
      try {
        const list = document.querySelectorAll(sel);
        for (let i = 0; i < list.length; i += 1) {
          if (isDomElementVisible(list[i])) return list[i];
        }
      } catch {}
    }
    return null;
  }

  function getGeminiComposerText() {
    const el = findGeminiComposerEl();
    if (!el) return '';
    try {
      return String(el.value || el.innerText || el.textContent || '').trim();
    } catch {
      return '';
    }
  }

  function isGeminiComposerFocused() {
    const el = findGeminiComposerEl();
    if (!el) return false;
    try {
      return document.activeElement === el || (typeof el.contains === 'function' && el.contains(document.activeElement));
    } catch {
      return false;
    }
  }

  function focusGeminiComposerDom(options = {}) {
    const el = findGeminiComposerEl();
    if (!el || typeof el.focus !== 'function') return false;
    try {
      el.focus();
      if (options && options.selectExisting) {
        const existingText = String(el.value || el.innerText || el.textContent || '').trim();
        if (existingText.length > 0) {
          const tag = String(el.tagName || '').toUpperCase();
          if (tag === 'TEXTAREA' || tag === 'INPUT') {
            if (typeof el.select === 'function') el.select();
          } else if (typeof document.createRange === 'function' && typeof window.getSelection === 'function') {
            const sel = window.getSelection();
            if (sel) {
              const range = document.createRange();
              range.selectNodeContents(el);
              sel.removeAllRanges();
              sel.addRange(range);
            }
          }
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  async function pasteIntoGeminiComposerViaOs(options = {}) {
    const opts = options || {};
    const expectedText = String(opts.expectedText || '');
    const summary = String(opts.summary || '');
    const warn = String(opts.warn || '');
    const fallbackMessage = String(opts.fallbackMessage || '');
    const textInsertMethod = String(opts.textInsertMethod || 'clipboard_only');
    const degradedReason = String(opts.degradedReason || '');
    const degradedA11yFromSend = degradedReason === 'accessibility_untrusted' || isAccessibilityUntrusted();

    if (textInsertMethod !== 'clipboard_only') {
      focusGeminiComposerDom();
      return {
        pasted: true,
        alreadyInserted: true,
        toast: degradedA11yFromSend
          ? DEGRADED_A11Y_TOAST
          : (fallbackMessage || `✅ 已填充至 Gemini 输入框${summary}${warn}，请按 Enter 发送`),
        kind: degradedA11YFromSend ? 'warn' : 'success',
        duration: degradedA11YFromSend ? 7000 : 4500,
      };
    }

    const beforeText = getGeminiComposerText();
    const alreadyFocused = isGeminiComposerFocused();
    const clickPoint = getGeminiComposerScreenPoint();
    if (!alreadyFocused && !clickPoint) {
      const focused = focusGeminiComposerDom({ selectExisting: beforeText.length > 0 });
      if (!focused) {
        return {
          pasted: false,
          reason: 'composer_not_found',
          toast: fallbackMessage || `✅ 提示词已复制到剪贴板${summary}${warn}，请点输入框按 ⌘V + Enter 发送`,
          kind: 'success',
          duration: 5500,
        };
      }
      await new Promise((r) => setTimeout(r, 80));
    }

    const verifyComposerTextChanged = async () => {
      for (let i = 0; i < 5; i += 1) {
        await new Promise((r) => setTimeout(r, 50));
        const afterText = getGeminiComposerText();
        if (afterText.length > 0 && (beforeText.length === 0 || afterText !== beforeText)) {
          return true;
        }
      }
      return false;
    };

    const usedClickPoint = alreadyFocused ? null : clickPoint;
    let osRes = await rpc('triggerOsPaste', {
      expectedLen: expectedText.length,
      ...(usedClickPoint ? { clickPoint: usedClickPoint, selectAllBeforePaste: beforeText.length > 0 } : {}),
      pageUrl: location.href,
    }).catch((e) => ({ ok: false, reason: 'rpc_error', error: e && e.message ? e.message : String(e) }));

    if (osRes && osRes.ok) {
      if (await verifyComposerTextChanged()) {
        return {
          pasted: true,
          reason: 'os_pasted',
          toast: `✅ 已自动粘贴至 Gemini 输入框${summary}${warn}，请按 Enter 发送`,
          kind: 'success',
          duration: 4500,
        };
      }
      if (alreadyFocused && clickPoint) {
        osRes = await rpc('triggerOsPaste', {
          expectedLen: expectedText.length,
          clickPoint,
          selectAllBeforePaste: beforeText.length > 0,
          pageUrl: location.href,
        }).catch((e) => ({ ok: false, reason: 'rpc_error', error: e && e.message ? e.message : String(e) }));
        if (osRes && osRes.ok && (await verifyComposerTextChanged())) {
          return {
            pasted: true,
            reason: 'os_pasted',
            toast: `✅ 已自动粘贴至 Gemini 输入框${summary}${warn}，请按 Enter 发送`,
            kind: 'success',
            duration: 4500,
          };
        }
      }
      if (osRes && osRes.ok) {
        focusGeminiComposerDom();
        return {
          pasted: false,
          reason: 'paste_unverified',
          toast: `✅ 提示词已复制到剪贴板${summary}${warn}，请点输入框按 ⌘V + Enter 发送`,
          kind: 'success',
          duration: 5500,
        };
      }
    }

    if (osRes && osRes.reason === 'accessibility_denied') {
      state.accessibility = { supported: true, trusted: false };
      renderAccessibilityGuardUi();
      return {
        pasted: false,
        reason: 'accessibility_denied',
        toast: DEGRADED_A11Y_TOAST,
        kind: 'warn',
        duration: 7000,
      };
    }

    if (osRes && osRes.reason === 'not_frontmost') {
      return {
        pasted: false,
        reason: 'not_frontmost',
        toast: `✅ 提示词已复制到剪贴板${summary}${warn}（当前前台非目标窗口），切回后按 ⌘V + Enter`,
        kind: 'info',
        duration: 5500,
      };
    }

    if (osRes && osRes.reason === 'out_of_bounds') {
      return {
        pasted: false,
        reason: 'out_of_bounds',
        toast: `✅ 提示词已复制到剪贴板${summary}${warn}（输入框位置超出当前窗口边界），请点击输入框按 ⌘V + Enter`,
        kind: 'info',
        duration: 5500,
      };
    }

    return {
      pasted: false,
      reason: (osRes && osRes.reason) || 'fallback',
      toast: degradedA11yFromSend
        ? DEGRADED_A11Y_TOAST
        : (fallbackMessage || `✅ 提示词已复制并聚焦输入框${summary}${warn}，请按 ⌘V + Enter 发送`),
      kind: degradedA11yFromSend ? 'warn' : 'success',
      duration: degradedA11yFromSend ? 7000 : 5500,
    };
  }

  function probeGeminiGenerationDom() {
    let stopBtnVisible = false;
    const scope = document.querySelector('input-area-v2') || document;
    for (const sel of STOP_BUTTON_SELECTORS) {
      try {
        const btn = scope.querySelector(sel);
        if (btn && isDomElementVisible(btn)) {
          stopBtnVisible = true;
          break;
        }
      } catch {}
    }

    let nodes = [];
    try {
      nodes = Array.from(document.querySelectorAll('model-response'));
    } catch {}
    const responseCount = nodes.length;
    const hasNewResponse = responseCount > watchdog.baselineResponseCount;
    let textLength = 0;
    let isRefusalFallback = false;
    if (hasNewResponse && responseCount > 0) {
      const last = nodes[responseCount - 1];
      const rawText = last ? String(last.innerText || '').trim() : '';
      const stripped = rawText.replace(/^Gemini\s+said\s*/i, '').trim();
      textLength = stripped.length;
      isRefusalFallback = textLength > 0 && textLength <= 120 && REFUSAL_FALLBACK_RE.test(stripped);
    }

    return {
      stopBtnVisible,
      responseCount,
      hasNewResponse,
      textLength,
      hasText: textLength > 0,
      isRefusalFallback,
    };
  }

  function renderSubpill() {
    if (!genSubpill || !subpillStatus || !subpillAction) return;
    const stage = watchdog.stage || 'hidden';
    const visible = stage === 'generating' || stage === 'warning' || stage === 'retrying' || stage === 'recovery';
    genSubpill.hidden = !visible;
    genSubpill.setAttribute('data-stage', stage);
    if (shell) shell.setAttribute('data-subpill', String(visible));
    if (!visible) return;

    const elapsedSec = Math.max(0, Math.floor((Date.now() - watchdog.startedAt) / 1000));
    const a11yUntrusted = isAccessibilityUntrusted();
    if (stage === 'generating') {
      subpillStatus.textContent = `⏳ 生成中 ${elapsedSec}s`;
      if (subpillSep) subpillSep.hidden = false;
      if (subpillAuth) subpillAuth.hidden = true;
      subpillAction.hidden = false;
      subpillAction.disabled = state.busy;
      subpillAction.textContent = '⏹ 中断重发';
      if (subpillDismiss) subpillDismiss.hidden = true;
    } else if (stage === 'warning') {
      subpillStatus.textContent = a11yUntrusted
        ? `⚠️ 等待首字 ${elapsedSec}s · 疑似缺辅助权限触发风控`
        : `⚠️ 等待首字 ${elapsedSec}s`;
      if (subpillSep) subpillSep.hidden = false;
      if (subpillAuth) subpillAuth.hidden = !a11yUntrusted;
      subpillAction.hidden = false;
      subpillAction.disabled = state.busy;
      subpillAction.textContent = '⏹ 中断并裸问重发';
      if (subpillDismiss) subpillDismiss.hidden = true;
    } else if (stage === 'retrying') {
      subpillStatus.textContent = '🔄 正在中断并重新发送…';
      if (subpillSep) subpillSep.hidden = true;
      if (subpillAuth) subpillAuth.hidden = true;
      subpillAction.hidden = true;
      subpillAction.disabled = true;
      if (subpillDismiss) subpillDismiss.hidden = true;
    } else if (stage === 'recovery') {
      subpillStatus.textContent = a11yUntrusted
        ? '⚠️ 疑似缺辅助权限触发风控 · 先点此授权再重发'
        : '⚠️ 未正常回复';
      if (subpillSep) subpillSep.hidden = false;
      if (subpillAuth) subpillAuth.hidden = !a11yUntrusted;
      subpillAction.hidden = false;
      subpillAction.disabled = state.busy;
      subpillAction.textContent = '↺ 裸问重发';
      if (subpillDismiss) subpillDismiss.hidden = false;
    }
  }

  function stopGenerationWatchdog(options = {}) {
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    if (options.hide !== false) {
      watchdog.stage = 'hidden';
      watchdog.startedAt = 0;
      watchdog.sawStopBtn = false;
      watchdog.hasFirstToken = false;
      renderSubpill();
    }
  }

  function tickGenerationWatchdog() {
    if (watchdog.stage === 'hidden' || watchdog.stage === 'retrying' || watchdog.stage === 'recovery') return;
    const elapsed = Date.now() - watchdog.startedAt;
    if (elapsed >= WATCHDOG_MAX_MS) {
      stopGenerationWatchdog({ hide: false });
      if (!watchdog.hasFirstToken) {
        watchdog.stage = 'recovery';
        renderSubpill();
      } else {
        stopGenerationWatchdog({ hide: true });
      }
      return;
    }

    const snap = probeGeminiGenerationDom();
    if (snap.stopBtnVisible) {
      watchdog.sawStopBtn = true;
    }
    if (snap.hasNewResponse && snap.hasText && !snap.isRefusalFallback) {
      watchdog.hasFirstToken = true;
    }

    if (!snap.stopBtnVisible && (watchdog.sawStopBtn || snap.hasNewResponse || elapsed >= 2500)) {
      if (snap.isRefusalFallback || !watchdog.hasFirstToken) {
        stopGenerationWatchdog({ hide: false });
        watchdog.stage = 'recovery';
        renderSubpill();
        return;
      }
      stopGenerationWatchdog({ hide: true });
      return;
    }

    if (elapsed < WATCHDOG_GRACE_MS) {
      watchdog.stage = 'grace';
    } else if (elapsed >= WATCHDOG_WARN_MS && !watchdog.hasFirstToken) {
      watchdog.stage = 'warning';
    } else {
      watchdog.stage = 'generating';
    }
    renderSubpill();
  }

  function startGenerationWatchdog(baselineResponseCount) {
    stopGenerationWatchdog({ hide: true });
    if (!state.lastSentUserInput || !state.lastSentUserInput.trim()) return;
    let fallbackCount = 0;
    try {
      fallbackCount = document.querySelectorAll('model-response').length;
    } catch {}
    watchdog.startedAt = Date.now();
    watchdog.baselineResponseCount = Number.isInteger(baselineResponseCount) ? baselineResponseCount : fallbackCount;
    watchdog.sawStopBtn = false;
    watchdog.hasFirstToken = false;
    watchdog.stage = 'grace';
    renderSubpill();
    watchdogTimer = setInterval(tickGenerationWatchdog, WATCHDOG_POLL_MS);
  }

  async function handleRetryPlain(options = {}) {
    if (state.busy) return;
    const retryText = (state.lastSentUserInput || '').trim();
    if (!retryText) return;
    const fromSubpill = Boolean(options && options.fromSubpill);
    const interruptActiveGeneration = Boolean(options && options.interruptActiveGeneration);
    state.busy = true;
    state.busyKind = 'send';
    sendBtn.disabled = true;
    harvestBtn.disabled = true;
    if (fromSubpill) {
      if (watchdogTimer) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      watchdog.stage = 'retrying';
      renderSubpill();
    } else {
      stopGenerationWatchdog({ hide: true });
    }
    setWsPopoverOpen(false);
    setPopoverOpen(false);
    setExpanded(false);
    showToast(
      interruptActiveGeneration
        ? '⏳ 正在中断当前生成并纯文本重发上一句…'
        : '⏳ 正在纯文本重发上一句（不重复附带日志/附件）…',
      'info',
      0
    );
    try {
      const res = await rpc('sendPrompt', {
        intentModeId: 'none',
        contextDensity: state.contextDensity,
        userInput: retryText,
        turns: 0,
        selectedTurnIds: [],
        attachments: [],
        images: [],
        workspaceFiles: [],
        workspaceAttachmentPaths: [],
        includeGitDiff: false,
        sentBundleKeys: [],
        geminiTool: '',
        interruptActiveGeneration,
        viewportOrigin: getViewportOriginSnapshot(),
        pageUrl: location.href,
      });
      if (res && res.state) applyServerState(res.state);
      if (res && res.filledOnly) {
        const pasteOutcome = await pasteIntoGeminiComposerViaOs({
          expectedText: res.promptText || retryText,
          summary: '',
          warn: '',
          fallbackMessage: res.message,
          textInsertMethod: res.textInsertMethod,
          degradedReason: res.degradedReason || '',
        });
        showToast(pasteOutcome.toast, pasteOutcome.kind, pasteOutcome.duration);
      } else {
        startGenerationWatchdog(res && res.responseBaselineCount);
        showToast(
          interruptActiveGeneration
            ? '✅ 已中断并纯文本重发上一句'
            : '✅ 已纯文本重发上一句（不重复上传附件）',
          'success',
          3500
        );
      }
    } catch (err) {
      if (fromSubpill) {
        watchdog.stage = 'recovery';
        renderSubpill();
      }
      showToast(`裸问重试失败: ${err.message || err}`, 'error', 6500);
    } finally {
      state.busy = false;
      state.busyKind = '';
      sendBtn.disabled = false;
      harvestBtn.disabled = false;
      renderSubpill();
      scheduleButtonRestore(2500);
    }
  }

  // --- Wire Events ---
  shell.addEventListener('pointerdown', captureViewportOrigin, { capture: true, passive: true });
  shell.addEventListener('mousedown', captureViewportOrigin, { capture: true, passive: true });
  shell.addEventListener('click', captureViewportOrigin, { capture: true, passive: true });
  window.addEventListener('mousemove', captureViewportOrigin, { capture: true, passive: true });

  toastClose.addEventListener('click', () => {
    toastEl.hidden = true;
  });

  backdrop.addEventListener('click', () => {
    if (state.popoverOpen) setPopoverOpen(false);
    if (state.expanded) setExpanded(false);
  });

  sessionMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.expanded) setExpanded(false);
    setPopoverOpen(!state.popoverOpen);
  });

  bindBtn.addEventListener('click', async () => {
    setPopoverOpen(false);
    try {
      const res = await rpc('bindCurrentPage', {
        url: location.href,
        conversationId: state.conversationId,
      });
      if (res && res.state) applyServerState(res.state);
      showToast(res && res.message ? res.message : '已绑定当前 Gemini 页面', 'success', 3500);
    } catch (err) {
      showToast(`绑定失败: ${err.message || err}`, 'error', 4500);
    }
  });

  newChatBtn.addEventListener('click', async () => {
    setPopoverOpen(false);
    try {
      const res = await rpc('newChat', {
        pageUrl: location.href,
        viewportOrigin: getViewportOriginSnapshot(),
      });
      state.lastSentUserInput = '';
      state.usePartnerSkillManual = false;
      state.coldStartDismissed = false;
      state.partnerSkillColdStarted = false;
      state.includeRepoBootstrap = false;
      state.includeGitPulse = false;
      stopGenerationWatchdog({ hide: true });
      if (res && res.state) applyServerState(res.state);
      showToast(res && res.message ? res.message : '已新建空白 Gemini 会话', 'info', 3000);
    } catch (err) {
      showToast(`新建会话失败: ${err.message || err}`, 'error', 4500);
    }
  });

  tileBtn.addEventListener('click', async () => {
    setPopoverOpen(false);
    try {
      const res = await rpc('tileWindows', {});
      showToast(
        res && res.message ? res.message : '已执行左右平铺',
        res && res.ok ? 'success' : 'warn',
        5000
      );
    } catch (err) {
      showToast(`平铺失败: ${err.message || err}`, 'error', 4500);
    }
  });

  toggleDrawerBtn.addEventListener('click', () => setExpanded(!state.expanded));
  collapseBtn.addEventListener('click', () => setExpanded(false));

  summarizeToggle.addEventListener('click', () => {
    state.summarizeFirst = !state.summarizeFirst;
    syncHarvestButton();
  });

  harvestBtn.addEventListener('click', handleHarvest);
  if (a11yPillBadge) {
    a11yPillBadge.addEventListener('click', () => {
      setExpanded(true);
    });
  }
  if (a11yAuthBtn) {
    a11yAuthBtn.addEventListener('click', handleRequestAccessibility);
  }
  if (a11yRecheckBtn) {
    a11yRecheckBtn.addEventListener('click', () => refreshAccessibilityState(true));
  }
  if (subpillAuth) {
    subpillAuth.addEventListener('click', handleRequestAccessibility);
  }
  if (subpillAction) {
    subpillAction.addEventListener('click', () => {
      const shouldInterrupt = watchdog.stage === 'generating' || watchdog.stage === 'warning';
      handleRetryPlain({ fromSubpill: true, interruptActiveGeneration: shouldInterrupt });
    });
  }
  if (subpillDismiss) {
    subpillDismiss.addEventListener('click', () => stopGenerationWatchdog({ hide: true }));
  }
  sendBtn.addEventListener('click', handleSend);

  minimizeBtn.addEventListener('click', () => setMinimized(true));
  orbBtn.addEventListener('click', () => setMinimized(false));

  pasteClipBtn.addEventListener('click', async () => {
    try {
      const res = await rpc('readClipboardSnapshot', {});
      if (res && res.hasImage && res.image) {
        if (res.hash) {
          dismissedHashes.delete(res.hash);
          seenClipboardHashes.add(res.hash);
        }
        addImageObject(res.image);
        showMicroHint('已从剪贴板贴入截图', 2500);
      } else {
        showToast('系统剪贴板中当前没有图片', 'warn', 2500);
      }
    } catch (err) {
      showToast(`读取剪贴板失败: ${err.message || err}`, 'error', 3500);
    }
  });

  if (skillMainBtn) {
    skillMainBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!state.partnerSkill) {
        setSkillPopoverOpen(!state.skillPopoverOpen, 'bind');
        return;
      }
      const nextUse = !state.usePartnerSkill;
      state.usePartnerSkill = nextUse;
      state.usePartnerSkillManual = true;
      renderPartnerSkillUi();
      syncPresetBundlesForMode(state.intentModeId);
      if (!nextUse && !state.partnerSkillColdStarted && !state.coldStartDismissed) {
        state.coldStartDismissed = true;
        renderPartnerSkillUi();
        rpc('setColdStartDismissed', { dismissed: true, pageUrl: location.href })
          .then((res) => {
            if (res && res.state) applyServerState(res.state);
          })
          .catch(() => {});
      }
    });
  }
  if (skillMenuBtn) {
    skillMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.skillPopoverOpen && state.skillPopoverMode === 'menu') {
        setSkillPopoverOpen(false);
      } else {
        setSkillPopoverOpen(true, 'menu');
      }
    });
  }
  if (skillSaveBtn) {
    skillSaveBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const saved = await savePartnerSkillBinding(skillNameInput ? skillNameInput.value : '');
      if (saved) setSkillPopoverOpen(false);
    });
  }
  if (skillInitBtn) {
    skillInitBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const saved = await savePartnerSkillBinding(skillNameInput ? skillNameInput.value : '');
      if (saved) prefillSkillLifecyclePrompt('init', saved);
    });
  }
  if (skillNameInput) {
    skillNameInput.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        const saved = await savePartnerSkillBinding(skillNameInput.value);
        if (saved) setSkillPopoverOpen(false);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setSkillPopoverOpen(false);
      }
    });
  }
  if (skillActSync) {
    skillActSync.addEventListener('click', (e) => {
      e.stopPropagation();
      prefillSkillLifecyclePrompt('sync');
    });
  }
  if (skillActDistill) {
    skillActDistill.addEventListener('click', (e) => {
      e.stopPropagation();
      prefillSkillLifecyclePrompt('distill');
    });
  }
  if (skillActHandoff) {
    skillActHandoff.addEventListener('click', (e) => {
      e.stopPropagation();
      prefillSkillLifecyclePrompt('handoff');
    });
  }
  if (skillActRename) {
    skillActRename.addEventListener('click', (e) => {
      e.stopPropagation();
      setSkillPopoverOpen(true, 'bind');
    });
  }
  if (skillActUnbind) {
    skillActUnbind.addEventListener('click', async (e) => {
      e.stopPropagation();
      setSkillPopoverOpen(false);
      try {
        const res = await rpc('setPartnerSkill', { unbind: true, pageUrl: location.href });
        if (res && res.state) applyServerState(res.state);
        if (res && res.message) showToast(res.message, 'info', 2800);
      } catch (err) {
        showToast(`解绑失败: ${err.message || err}`, 'error', 4000);
      }
    });
  }
  if (drawer) {
    drawer.addEventListener('click', (e) => {
      if (state.skillPopoverOpen && skillWrap && !skillWrap.contains(e.target)) {
        setSkillPopoverOpen(false);
      }
    });
  }

  if (toolCanvasBtn) {
    toolCanvasBtn.addEventListener('click', () => {
      state.geminiTool = state.geminiTool === 'canvas' ? '' : 'canvas';
      syncToolButtons();
    });
  }
  if (toolResearchBtn) {
    toolResearchBtn.addEventListener('click', () => {
      state.geminiTool = state.geminiTool === 'deep_research' ? '' : 'deep_research';
      syncToolButtons();
    });
  }

  if (refMoreBtn) {
    refMoreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setWsPopoverOpen(true);
    });
  }
  if (workspaceBtn) {
    workspaceBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setWsPopoverOpen(!state.wsPopoverOpen);
    });
  }
  if (gitDiffCheck) {
    gitDiffCheck.addEventListener('change', () => {
      state.includeGitDiff = gitDiffCheck.checked;
      renderWorkspaceSummary();
      renderImages();
    });
  }
  if (wsSearchInput) {
    wsSearchInput.addEventListener('input', () => {
      if (wsSearchTimer) clearTimeout(wsSearchTimer);
      wsSearchTimer = setTimeout(() => {
        refreshWorkspaceFiles(wsSearchInput.value);
      }, 150);
    });
  }
  if (wsSddInitBtn) {
    wsSddInitBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      setWsPopoverOpen(false);
      selectIntentMode('architecture', { toggle: false });
      showToast('⏳ 正在嗅探仓库结构并打包元宪章蓝图…', 'info', 0);
      try {
        const res = await rpc('prepareSddInit', { pageUrl: location.href });
        if (res && res.base64) {
          addImageObject({
            base64: res.base64,
            mimeType: res.mimeType || 'text/markdown',
            name: res.filename || res.name || 'sdd-init-context.md',
            size: res.size || 0,
            isImage: false,
            isVideo: false,
          });
        }
        if (!promptInput.value.trim() && res && res.recommendedPrompt) {
          promptInput.value = res.recommendedPrompt;
          autoResizeTextarea();
        }
        showToast('✅ 已挂载宪章蓝图与仓库指纹，确认后按 ⌘↵ 发送', 'success', 4000);
        promptInput.focus();
      } catch (err) {
        showToast(`准备宪章初始化包失败: ${err.message || err}`, 'error', 5000);
      }
    });
  }
  if (wsClearBtn) {
    wsClearBtn.addEventListener('click', () => {
      state.workspaceFiles = [];
      state.selectedRefAttachments.clear();
      state.includeGitDiff = false;
      for (const key of state.selectedBundleKeys) dismissedBundleKeys.add(key);
      state.selectedBundleKeys = [];
      autoAddedBundleKeys.clear();
      if (gitDiffCheck) gitDiffCheck.checked = false;
      renderWorkspaceCandidates();
      renderWsRefSection();
      renderWorkspaceSummary();
      renderRefQuickBar();
      renderImages();
    });
  }
  if (wsDoneBtn) {
    wsDoneBtn.addEventListener('click', () => setWsPopoverOpen(false));
  }

  fileInput.addEventListener('change', (e) => {
    readFilesAsImages(e.target.files);
    fileInput.value = '';
  });

  // Whole-card drag & drop hotzone
  drawer.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth += 1;
    drawer.setAttribute('data-drag', 'true');
  });
  drawer.addEventListener('dragover', (e) => {
    e.preventDefault();
    drawer.setAttribute('data-drag', 'true');
  });
  drawer.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) drawer.setAttribute('data-drag', 'false');
  });
  drawer.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    drawer.setAttribute('data-drag', 'false');
    if (e.dataTransfer && e.dataTransfer.files) {
      readFilesAsImages(e.dataTransfer.files);
    }
  });

  // Textarea auto-grow, direct Cmd/Ctrl+V image paste, Cmd/Ctrl+Enter send, Esc close
  promptInput.addEventListener('input', autoResizeTextarea);
  promptInput.addEventListener('paste', (e) => {
    const cd = e.clipboardData;
    if (!cd) return;
    const files = [];
    if (cd.files && cd.files.length > 0) {
      for (const f of cd.files) {
        if (f.type && f.type.startsWith('image/')) files.push(f);
      }
    }
    if (files.length === 0 && cd.items && cd.items.length > 0) {
      for (const item of cd.items) {
        if (item.kind === 'file' && item.type && item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) files.push(blob);
        }
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      readFilesAsImages(files);
      showMicroHint(`已粘贴 ${files.length} 张截图`, 2500);
    }
  });

  promptInput.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      handleSend();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (state.lightboxOpen) {
        closeLightbox();
        return;
      }
      setExpanded(false);
    }
  });

  includeContext.addEventListener('change', () => {
    if (includeContext.checked && state.turns === 0) {
      state.turns = Math.max(1, state.defaultTurns || 3);
    } else if (!includeContext.checked) {
      state.selectedTurnIds = null;
    }
    syncContextControls();
    if (includeContext.checked && state.turnCandidates.length === 0) {
      refreshTurnCandidatesSilent();
    }
    syncRefAttachmentViews();
  });

  turnsDec.addEventListener('click', () => {
    state._turnsTouched = true;
    state.selectedTurnIds = null;
    if (!includeContext.checked) {
      includeContext.checked = true;
      state.turns = Math.max(state.minTurns, state.turns - 1);
    } else {
      state.turns = Math.max(state.minTurns, state.turns - 1);
    }
    if (state.turns === 0) {
      includeContext.checked = false;
    }
    syncContextControls();
    syncRefAttachmentViews();
  });

  turnsInc.addEventListener('click', () => {
    state._turnsTouched = true;
    state.selectedTurnIds = null;
    if (!includeContext.checked) {
      includeContext.checked = true;
      state.turns = Math.min(state.maxTurns, Math.max(1, state.turns + 1));
    } else {
      state.turns = Math.min(state.maxTurns, state.turns + 1);
    }
    syncContextControls();
    if (state.turns > state.turnCandidates.length) {
      refreshTurnCandidatesSilent();
    }
    syncRefAttachmentViews();
  });

  if (customTurnsBadge) {
    customTurnsBadge.addEventListener('click', () => {
      state.selectedTurnIds = null;
      includeContext.checked = true;
      state.turns = Math.max(1, state.defaultTurns || 3);
      syncContextControls();
      syncRefAttachmentViews();
    });
  }

  if (tpStripTrivialBtn) {
    tpStripTrivialBtn.addEventListener('click', () => {
      const next = new Set(getEffectiveSelectedIdSet());
      for (const item of state.turnCandidates) {
        if (item.isTrivial) next.delete(item.id);
      }
      applySelectionSet(next);
    });
  }

  if (tpClearBtn) {
    tpClearBtn.addEventListener('click', () => {
      includeContext.checked = false;
      state.selectedTurnIds = null;
      syncContextControls();
      syncRefAttachmentViews();
    });
  }

  if (tpResetBtn) {
    tpResetBtn.addEventListener('click', () => {
      state.selectedTurnIds = null;
      includeContext.checked = true;
      state.turns = Math.max(1, state.defaultTurns || 3);
      syncContextControls();
      syncRefAttachmentViews();
    });
  }

  if (tpCloseBtn) {
    tpCloseBtn.addEventListener('click', () => {
      state.previewOpen = false;
      previewBox.hidden = true;
      syncContextControls();
    });
  }

  if (densityToggle) {
    densityToggle.addEventListener('click', () => {
      state.contextDensity = state.contextDensity === 'full' ? 'auto' : 'full';
      syncDensityButton();
      if (state.previewOpen) refreshTranscriptPreview();
    });
  }

  previewBtn.addEventListener('click', () => {
    state.previewOpen = !state.previewOpen;
    if (state.previewOpen && state.wsPopoverOpen) {
      setWsPopoverOpen(false);
    }
    if (state.previewOpen && state.skillPopoverOpen) {
      setSkillPopoverOpen(false);
    }
    refreshTranscriptPreview();
  });

  if (thumbPreviewImg) {
    thumbPreviewImg.addEventListener('load', () => {
      if (!thumbPreview.hidden && activeHoverAnchor) {
        positionHoverPreview(activeHoverAnchor);
      }
    });
  }

  if (lightbox) {
    lightbox.addEventListener('click', (e) => {
      if (e.target === lightbox) closeLightbox();
    });
  }

  if (lightboxClose) {
    lightboxClose.addEventListener('click', (e) => {
      e.stopPropagation();
      closeLightbox();
    });
  }

  if (wsFileList) {
    wsFileList.addEventListener('scroll', hidePathTooltip, { passive: true });
  }
  if (wsRefList) {
    wsRefList.addEventListener('scroll', hidePathTooltip, { passive: true });
  }
  if (workspacePopover) {
    workspacePopover.addEventListener('scroll', hidePathTooltip, { passive: true });
  }
  document.addEventListener('visibilitychange', () => {
    syncClipboardWatcher();
    if (document.visibilityState === 'visible') {
      refreshAccessibilityState(false);
    }
  });
  window.addEventListener('focus', () => {
    refreshAccessibilityState(false);
  });
  window.addEventListener('scroll', () => {
    hideHoverPreview();
    hidePathTooltip();
  }, { capture: true, passive: true });
  window.addEventListener('pagehide', () => {
    stopGenerationWatchdog({ hide: true });
  });
  window.addEventListener('resize', () => {
    hideHoverPreview();
    hidePathTooltip();
  }, { passive: true });

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') {
        if (state.lightboxOpen) {
          e.preventDefault();
          e.stopPropagation();
          closeLightbox();
          return;
        }
        if (state.popoverOpen) setPopoverOpen(false);
        else if (state.skillPopoverOpen) setSkillPopoverOpen(false);
        else if (state.expanded) setExpanded(false);
      }
    },
    { capture: true }
  );

  // Expose host-driven hooks
  window.__agHudUpdateState = applyServerState;
  window.__agHudShowToast = showToast;
  window.__agHudShowProgress = showProgress;

  // Initial render + live state pull
  renderPills();
  renderImages();
  renderPartnerSkillUi();
  syncToolButtons();
  syncDensityButton();
  syncContextControls();
  syncHarvestButton();
  renderAccessibilityGuardUi();
  renderSubpill();
  if (payload.initialState) applyServerState(payload.initialState);
  rpc('getState', { pageUrl: location.href })
    .then((res) => {
      if (res) applyServerState(res);
    })
    .catch(() => {});
})
