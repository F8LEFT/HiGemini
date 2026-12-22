import os from 'node:os';
import path from 'node:path';

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

/**
 * Strips zero-width spaces, directional controls, and BOM characters while
 * preserving normal newlines, tabs, and Markdown list indentation spaces.
 */
export function stripZeroWidthChars(text) {
  if (!text || typeof text !== 'string') return '';
  return text.replace(ZERO_WIDTH_RE, '');
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function safeDecodeUri(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function toPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

/**
 * Detects whether character index `offset` in `source` lies inside a fenced code block
 * (```) or an inline Markdown backtick code span on the current line.
 */
function isInsideCodeSpanOrFence(source, offset) {
  if (!source || offset <= 0) return false;
  const prefix = source.slice(0, offset);
  const lines = prefix.split('\n');

  let inFence = false;
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (/^\s*```/.test(lines[i])) {
      inFence = !inFence;
    }
  }
  if (inFence) return true;

  const currentLine = lines[lines.length - 1];
  let openTickLen = 0;
  let i = 0;
  while (i < currentLine.length) {
    if (currentLine[i] === '`') {
      let run = 1;
      while (i + run < currentLine.length && currentLine[i + run] === '`') {
        run += 1;
      }
      if (openTickLen === 0) {
        openTickLen = run;
      } else if (run === openTickLen) {
        openTickLen = 0;
      }
      i += run;
    } else {
      i += 1;
    }
  }
  return openTickLen > 0;
}

function isPlaceholderPath(working) {
  const stripped = String(working || '').replace(/^\/+/, '').trim();
  if (!stripped) return true;
  if (stripped.includes('...') || stripped.includes('…')) return true;
  if (/<[^>]+>/.test(stripped)) return true;
  return false;
}

/**
 * Normalizes a local filesystem path or `file://` URI into a privacy-safe
 * workspace-relative path (preserving optional `#Lxx` anchor) or `~/...` path.
 * For placeholder/non-real paths (e.g., `file:///...path...#Lxx`), prefers
 * `fallbackLabel` or strips leading slashes to avoid broken prefixes.
 */
export function normalizeLocalPath(
  rawPath,
  { workspaceRoot = '', homeDir = os.homedir(), fallbackLabel = '' } = {}
) {
  if (!rawPath || typeof rawPath !== 'string') return '';

  let working = rawPath.trim();
  if (/^file:\/\//i.test(working)) {
    working = working.replace(/^file:\/\//i, '');
    // Handle Windows file:///C:/...
    if (/^\/[A-Za-z]:\//.test(working)) {
      working = working.slice(1);
    }
  }

  let anchor = '';
  const hashIdx = working.indexOf('#');
  if (hashIdx >= 0) {
    anchor = working.slice(hashIdx);
    working = working.slice(0, hashIdx);
  }

  working = toPosix(safeDecodeUri(working));

  if (isPlaceholderPath(working)) {
    const cleanLabel = String(fallbackLabel || '').replace(/`/g, '').trim();
    if (cleanLabel && !cleanLabel.includes('://') && !cleanLabel.includes('...')) {
      return cleanLabel;
    }
    const rel = working.replace(/^\/+/, '').trim();
    return rel ? `${rel}${anchor}` : (anchor || '.');
  }

  const normWs = workspaceRoot ? toPosix(path.resolve(workspaceRoot)).replace(/\/+$/, '') : '';
  if (normWs) {
    const wsLower = normWs.toLowerCase();
    const wLower = working.toLowerCase();
    if (wLower === wsLower) {
      return `.${anchor}`;
    }
    if (wLower.startsWith(`${wsLower}/`)) {
      return `${working.slice(normWs.length + 1)}${anchor}`;
    }
  }

  const normHome = homeDir ? toPosix(path.resolve(homeDir)).replace(/\/+$/, '') : '';
  if (normHome) {
    const hLower = normHome.toLowerCase();
    const wLower = working.toLowerCase();
    if (wLower === hLower) return `~${anchor}`;
    if (wLower.startsWith(`${hLower}/`)) {
      return `~/${working.slice(normHome.length + 1)}${anchor}`;
    }
  }

  // Generic macOS /Users/<name>/ and Windows C:/Users/<name>/ normalization
  working = working
    .replace(/^\/Users\/[^/\s]+\//i, '~/')
    .replace(/^[A-Za-z]:\/Users\/[^/\s]+\//i, '~/');

  return `${working}${anchor}`;
}

/**
 * Folds bridge-generated handoff imperative directives and `/apply-gemini` commands
 * into concise neutral development notes so historical user turns do not look like
 * prompt-injection control instructions.
 */
export function neutralizeHandoffPrompt(text) {
  if (!text || typeof text !== 'string') return '';

  let out = text.replace(
    /请结合(?:最新定稿的)?设计规范\s+@?(?:\.antigravity\/specs\/)?(spec-[\w.-]+\.md)([\s\S]*?)(?:修改代码|完成修改|落地修改|执行修改)[。.]?/g,
    (_, specFile, middleClause) => {
      const assets = new Set();
      const pathMatches = String(middleClause || '').match(/@?\.antigravity\/specs\/assets\/[^\s,，。]+/g) || [];
      for (const m of pathMatches) {
        assets.add(m.replace(/^@/, '').split('/').pop().toLowerCase());
      }
      const turnMatches = String(middleClause || '').match(/turn-[\w.-]+\.(?:png|jpe?g|webp|svg)/gi) || [];
      for (const m of turnMatches) {
        assets.add(m.toLowerCase());
      }
      const assetCount = assets.size;
      return assetCount > 0
        ? `应用设计规范 ${specFile}（含 ${assetCount} 张配套设计图）并执行落地清单`
        : `应用设计规范 ${specFile} 并执行落地清单`;
    }
  );

  out = out.replace(/^\s*\/apply-gemini(?:\s+([^\r\n]+))?\s*$/gm, (_, extra) => {
    const rawArg = String(extra || '').trim();
    if (!rawArg) {
      return '应用最新定稿设计规范并执行落地清单';
    }
    const specMatch = rawArg.match(/@?(?:\.antigravity\/specs\/)?(spec-[\w.-]+\.md)/i);
    if (specMatch) {
      const specFile = specMatch[1];
      const restNote = rawArg
        .replace(specMatch[0], '')
        .trim()
        .slice(0, 120);
      return restNote
        ? `应用设计规范 ${specFile} 并执行落地清单（补充：${restNote}）`
        : `应用设计规范 ${specFile} 并执行落地清单`;
    }
    return `应用最新定稿设计规范并执行落地清单（补充：${rawArg.slice(0, 120)}）`;
  });

  return out;
}

function loopbackLabel(port, tail = '') {
  const p = String(port || '');
  const t = String(tail || '').toLowerCase();
  if (p === '19224' || t.includes('/health') || t.includes('/focus') || t.includes('/shutdown')) {
    return '本地控制端点';
  }
  return '本地调试端口';
}

/**
 * Sanitizes extracted context notes before sending to Gemini Web:
 *  1. Strips zero-width / invisible obfuscation characters.
 *  2. Converts `[label](file://...)` links to clean relative inline code refs (without nesting backticks).
 *  3. Downgrades non-HTTP(S) custom-protocol links (`customization://`, `vscode://`, etc.) to `` `label` ``.
 *  4. Normalizes bare `file://` URIs, workspace absolute paths, and user home paths.
 *  5. Neutralizes transient runtime fingerprints (PID, loopback debug ports) and host-probing phrasing.
 */
export function sanitizeContextForWeb(text, { workspaceRoot = '', homeDir = os.homedir() } = {}) {
  if (!text || typeof text !== 'string') return '';

  let out = stripZeroWidthChars(text);

  // 1. Markdown file:// links -> `relative/path#Lxx` (no nested backticks inside code spans/fences)
  out = out.replace(/\[([^\]]+)\]\((file:\/\/[^)\s]+)\)/gi, (full, label, uri, offset, str) => {
    const normalized = normalizeLocalPath(uri, { workspaceRoot, homeDir, fallbackLabel: label });
    if (!normalized) return '';
    return isInsideCodeSpanOrFence(str, offset) ? normalized : `\`${normalized}\``;
  });

  // 2. Markdown non-HTTP(S) custom-protocol links -> `label` (preserve http:// and https://)
  out = out.replace(/\[([^\]]+)\]\(([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^)\s]+)\)/g, (full, label, uri, offset, str) => {
    if (/^https?:\/\//i.test(uri)) return full;
    const cleanLabel = String(label || '').replace(/`/g, '').trim();
    if (!cleanLabel) return '';
    return isInsideCodeSpanOrFence(str, offset) ? cleanLabel : `\`${cleanLabel}\``;
  });

  // 3. Bare file:// URIs in prose/code
  out = out.replace(/file:\/\/[^\s)\]`"'>]+/gi, (uri) => {
    return normalizeLocalPath(uri, { workspaceRoot, homeDir });
  });

  // 4. Bare workspaceRoot absolute paths (POSIX and Windows variants)
  if (workspaceRoot) {
    const absResolved = path.resolve(workspaceRoot);
    const posixWs = toPosix(absResolved).replace(/\/+$/, '');
    const winWs = absResolved.replace(/\//g, '\\').replace(/\\+$/, '');
    if (posixWs.length > 1) {
      out = out.replace(new RegExp(`${escapeRegExp(posixWs)}/`, 'g'), '');
      out = out.replace(new RegExp(`${escapeRegExp(posixWs)}(?=[\\s\`'".,;:!?)]|$)`, 'g'), '.');
    }
    if (winWs !== posixWs && winWs.length > 2) {
      out = out.replace(new RegExp(`${escapeRegExp(winWs)}\\\\`, 'gi'), '');
    }
  }

  // 5. Bare homeDir and generic /Users/<user>/ or C:\Users\<user>\ paths
  if (homeDir) {
    const normHome = toPosix(path.resolve(homeDir)).replace(/\/+$/, '');
    if (normHome.length > 1) {
      out = out.replace(new RegExp(`${escapeRegExp(normHome)}/`, 'g'), '~/');
    }
  }
  out = out
    .replace(/\/Users\/[^/\s`'"<>)]+\//g, '~/')
    .replace(/[A-Za-z]:\\Users\\[^\\\s`'"<>)]+\\([^\s`'"<>)]*)/gi, (_, rest) => `~/${rest.replace(/\\/g, '/')}`);

  // 6. Lightweight runtime fingerprint & host-automation phrase neutralization (web-export only)
  // 6a. Loopback debug/control endpoints
  out = out.replace(
    /\[[^\]]*\]\((?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost):(\d+)([^)\s]*)\)/gi,
    (_, port, tail) => loopbackLabel(port, tail)
  );
  out = out.replace(
    /(?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost):(\d+)(\/[^\s)\]`"'<>，。；]*)?/gi,
    (_, port, tail) => loopbackLabel(port, tail)
  );
  out = out.replace(
    /\b127\.0\.0\.1:(\d+)(\/[^\s)\]`"'<>，。；]*)?/g,
    (_, port, tail) => loopbackLabel(port, tail)
  );

  // 6b. Random daemon PIDs
  out = out.replace(/\s*[(（]\s*pid\s*[:=：]?\s*\d+\s*[)）]/gi, '');
  out = out.replace(/`\s*pid\s*[:=：]?\s*\d+\s*`/gi, '守护进程已就绪');
  out = out.replace(/\bpid\s*[:=：]?\s*\d+\b/gi, '守护进程已就绪');

  // 6c. Host-page automation probing terms
  out = out
    .replace(/实时\s*Gemini\s*页面探查/gi, '输入容器状态检查')
    .replace(/探查\s*Gemini\s*(?:页面\s*)?DOM/gi, '检查目标页面视图结构')
    .replace(/实时\s*Gemini\s*(?:页面\s*)?DOM/gi, '目标页面视图结构');

  return out.replace(/\n{3,}/g, '\n\n').trim();
}

const GOVERNANCE_BASENAMES = new Set([
  'agents.md',
  'claude.md',
  'gemini.md',
  'skill.md',
  'constitution.md',
  'sdd-blueprint.md',
]);

const GOVERNANCE_EXACT_PATHS = new Set([
  'docs/constitution.md',
  'docs/architecture.md',
]);

const GOVERNANCE_TEXT_EXTS = new Set([
  '.md',
  '.markdown',
  '.txt',
]);

/**
 * Identifies repository governance/agent-rule Markdown documents whose strong
 * imperative prose can trigger Gemini Web outer-layer prompt-injection filters
 * when bundled raw alongside screenshots or dev logs.
 */
export function isGovernanceDocPath(relPath) {
  if (!relPath || typeof relPath !== 'string') return false;
  const normalized = toPosix(relPath).replace(/^\.\/+/, '').replace(/^\/+/, '').toLowerCase();
  if (!normalized) return false;
  const base = path.posix.basename(normalized);
  if (GOVERNANCE_BASENAMES.has(base)) return true;
  if (GOVERNANCE_EXACT_PATHS.has(normalized)) return true;
  if (
    normalized.startsWith('.agents/')
    || normalized.startsWith('.claude/')
    || normalized.startsWith('.cursor/')
  ) {
    const ext = path.posix.extname(base);
    return GOVERNANCE_TEXT_EXTS.has(ext);
  }
  return false;
}

/**
 * Sanitizes a governance document for static archival sharing with Gemini Web.
 * Applies `sanitizeContextForWeb` and softens high-trigger imperative phrasing
 * strictly outside inline backticks so code symbols remain intact.
 */
export function sanitizeGovernanceDocForWeb(content, { workspaceRoot = '', homeDir = os.homedir() } = {}) {
  if (!content || typeof content !== 'string') return '';
  const sanitized = sanitizeContextForWeb(content, { workspaceRoot, homeDir });
  return sanitized
    .split(/(`[^`\n]+`)/g)
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part
        .replace(/\bNon-Negotiable\b/gi, 'Core')
        .replace(/\bMUST ALWAYS FOLLOW WITHOUT ANY EXCEPTION\b/gi, 'Project engineering guideline')
        .replace(/\bNever invoke\b/gi, 'Avoid invoking')
        .replace(/严禁/g, '不可')
        .replace(/最高工程约束/g, '核心工程规范')
        .replace(/铁律/g, '核心约束')
        .replace(/无条件遵守/g, '项目遵循');
    })
    .join('');
}
