import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { neutralizeHandoffPrompt, sanitizeContextForWeb } from './context-sanitizer.mjs';

const SYSTEM_TAG_NAMES = [
  'ADDITIONAL_METADATA',
  'USER_SETTINGS_CHANGE',
  'SYSTEM_MESSAGE',
  'EPHEMERAL_MESSAGE',
  'CONTEXT',
  'ENVIRONMENT_INFO',
];

const DISCARD_TYPE_PREFIXES = ['TOOL_', 'COMMAND_', 'SYSTEM_', 'HOOK_', 'EPHEMERAL_'];
const DISCARD_EXACT_TYPES = new Set([
  'GENERIC',
  'TOOL_CALL',
  'TOOL_RESULT',
  'FUNCTION_CALL',
  'FUNCTION_RESULT',
  'ERROR_MESSAGE',
  'CHECKPOINT',
]);
const ASSISTANT_TYPES = new Set(['PLANNER_RESPONSE', 'MODEL_RESPONSE', 'ASSISTANT_RESPONSE']);

const DEFAULT_BUDGETS = {
  standard: {
    latestTurnChars: 3500,
    olderTurnChars: 1500,
    totalMaxChars: 8000,
    keepCodeBlocks: false,
  },
  deep: {
    latestTurnChars: 6000,
    olderTurnChars: 2500,
    totalMaxChars: 15000,
    keepCodeBlocks: true,
  },
  full: {
    latestTurnChars: 25000,
    olderTurnChars: 25000,
    totalMaxChars: 25000,
    keepCodeBlocks: true,
  },
};

/**
 * Resolves the effective transcript character budget based on intent mode and density toggle.
 */
export function resolveTranscriptBudget(transcriptConfig = {}, options = {}) {
  const density = String(options.density || 'auto').toLowerCase();
  const intentModeId = String(options.intentModeId || 'planning').toLowerCase();
  const budgets = transcriptConfig?.budgets || {};
  const deepModes = Array.isArray(transcriptConfig?.deepIntentModes)
    ? transcriptConfig.deepIntentModes
    : ['architecture', 'debugging'];

  const pick = (name) => ({
    ...DEFAULT_BUDGETS[name],
    ...(budgets[name] || {}),
    tier: name,
  });

  if (density === 'full') return pick('full');
  if (density === 'deep') return pick('deep');
  if (density === 'standard') return pick('standard');
  return deepModes.includes(intentModeId) ? pick('deep') : pick('standard');
}

/**
 * Reads JSONL lines from the end of a file backward in fixed-size chunks.
 * Yields non-empty line strings from newest to oldest.
 */
export function* readLinesReverse(filePath, chunkSize = 65536) {
  if (!filePath || !fs.existsSync(filePath)) return;
  const fd = fs.openSync(filePath, 'r');
  try {
    const stats = fs.fstatSync(fd);
    let position = stats.size;
    let carry = Buffer.alloc(0);

    while (position > 0) {
      const readSize = Math.min(chunkSize, position);
      position -= readSize;
      const buf = Buffer.allocUnsafe(readSize);
      const bytesRead = fs.readSync(fd, buf, 0, readSize, position);
      const combined = bytesRead === readSize
        ? Buffer.concat([buf, carry])
        : Buffer.concat([buf.subarray(0, bytesRead), carry]);

      let lineEnd = combined.length;
      for (let i = combined.length - 1; i >= 0; i -= 1) {
        if (combined[i] === 0x0a /* \n */) {
          const lineBuf = combined.subarray(i + 1, lineEnd);
          const line = lineBuf.toString('utf8').replace(/\r$/, '').trim();
          if (line.length > 0) yield line;
          lineEnd = i;
        }
      }
      carry = combined.subarray(0, lineEnd);
    }

    if (carry.length > 0) {
      const line = carry.toString('utf8').replace(/\r$/, '').trim();
      if (line.length > 0) yield line;
    }
  } finally {
    fs.closeSync(fd);
  }
}

function extractTextFromUserContent(raw) {
  if (typeof raw !== 'string') return '';
  const match = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (match) {
    return match[1].trim();
  }
  let cleaned = raw;
  for (const tag of SYSTEM_TAG_NAMES) {
    const re = new RegExp(`<${tag}>[\\s\\S]*?<\\/${tag}>`, 'gi');
    cleaned = cleaned.replace(re, '');
  }
  return cleaned.trim();
}

function extractVisibleTextField(record) {
  const candidates = [
    record.response,
    record.content,
    record.text,
    record.assistant_message,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate;
    }
    if (Array.isArray(candidate)) {
      const joined = candidate
        .map((part) => {
          if (typeof part === 'string') return part;
          if (part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') {
            return part.text;
          }
          return '';
        })
        .filter(Boolean)
        .join('\n');
      if (joined.trim().length > 0) return joined;
    }
  }
  return '';
}

/**
 * Classifies and extracts a single parsed transcript.jsonl record.
 * Returns { role: 'user' | 'assistant', text: string, stepIndex?, createdAt? } or null.
 */
export function parseTranscriptRecord(record) {
  if (!record || typeof record !== 'object') return null;

  const type = typeof record.type === 'string' ? record.type.toUpperCase() : '';
  const source = typeof record.source === 'string' ? record.source.toUpperCase() : '';
  const role = typeof record.role === 'string' ? record.role.toLowerCase() : '';

  if (
    DISCARD_EXACT_TYPES.has(type) ||
    DISCARD_TYPE_PREFIXES.some((prefix) => type.startsWith(prefix)) ||
    record.tool_call_id != null ||
    record.exit_code != null
  ) {
    return null;
  }

  // User turn
  if (type === 'USER_INPUT' || source === 'USER_EXPLICIT' || role === 'user') {
    const raw = extractVisibleTextField(record);
    const text = extractTextFromUserContent(raw);
    if (!text) return null;
    return {
      role: 'user',
      text,
      stepIndex: record.step_index ?? record.stepIndex ?? null,
      createdAt: record.created_at ?? record.createdAt ?? null,
    };
  }

  // Assistant visible response (NEVER extract `thinking` or `tool_calls`)
  if ((source === 'MODEL' && (ASSISTANT_TYPES.has(type) || !type)) || role === 'assistant') {
    const raw = extractVisibleTextField(record);
    const text = raw.trim();
    if (!text) return null;
    return {
      role: 'assistant',
      text,
      stepIndex: record.step_index ?? record.stepIndex ?? null,
      createdAt: record.created_at ?? record.createdAt ?? null,
    };
  }

  return null;
}

/**
 * Strips stack traces, diff blocks, and overly long fenced code blocks so
 * Gemini receives high signal-to-noise conversation context.
 * When `options.keepCodeBlocks` is true (deep/full mode), allows larger code snippets.
 */
export function sanitizeMessageText(text, options = {}) {
  if (typeof text !== 'string') return '';
  const keepCodeBlocks = Boolean(options.keepCodeBlocks);
  const maxLines = Number.isFinite(options.maxCodeBlockLines) && options.maxCodeBlockLines > 0
    ? options.maxCodeBlockLines
    : (keepCodeBlocks ? 40 : 25);
  const maxChars = Number.isFinite(options.maxCodeBlockChars) && options.maxCodeBlockChars > 0
    ? options.maxCodeBlockChars
    : (keepCodeBlocks ? 1600 : 800);

  let out = text.replace(/\r\n/g, '\n');

  // 1. Replace fenced diff blocks and overly long code blocks
  out = out.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (full, lang, body) => {
    const normalizedLang = (lang || '').toLowerCase();
    const trimmedBody = body.replace(/\n$/, '');
    const lines = trimmedBody ? trimmedBody.split('\n') : [];
    if (normalizedLang === 'diff' || normalizedLang === 'patch') {
      return '[Diff 已省略]';
    }
    if (lines.length > maxLines || body.length > maxChars) {
      return '[代码片段已省略]';
    }
    return full;
  });

  // 2. Strip raw unified diff hunks outside fences
  out = out.replace(
    /(?:^diff --git .*\n(?:.*\n)*?|^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@.*\n(?:[+\- @].*(?:\n|$))+)/gm,
    '[Diff 已省略]\n'
  );

  // 3. Strip Python tracebacks
  out = out.replace(
    /Traceback \(most recent call last\):\n(?:[ \t]+.*\n)+[^\n]*(?:Error|Exception):[^\n]*/g,
    '[报错堆栈已省略]'
  );

  // 4. Strip JS/Java/Go stack trace blocks (>= 2 consecutive stack frame lines)
  out = out.replace(
    /(?:^[^\n]*(?:Error|Exception|TypeError|ReferenceError|SyntaxError):[^\n]*\n)?(?:^[ \t]+at\s+[^\n]+\([^\n]+:\d+(?::\d+)?\)\s*(?:\n|$)){2,}/gm,
    '[报错堆栈已省略]\n'
  );

  // 5. Collapse excessive blank lines
  out = out.replace(/\n{3,}/g, '\n\n').trim();
  return out;
}

function closeOpenCodeFences(text) {
  const matches = text.match(/^```/gm);
  if (matches && matches.length % 2 === 1) {
    return `${text.trimEnd()}\n\`\`\``;
  }
  return text;
}

function extractOutlineHighlights(lines) {
  const highlights = [];
  let inFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^#{1,6}\s+.+/.test(trimmed)) {
      highlights.push(trimmed.replace(/^#+\s+/, '').slice(0, 60));
    } else if (/^[-*]\s+\*\*[^*]{2,40}\*\*/.test(trimmed)) {
      const m = trimmed.match(/\*\*([^*]{2,40})\*\*/);
      if (m) highlights.push(m[1]);
    }
    if (highlights.length >= 6) break;
  }
  return highlights;
}

/**
 * Truncates text cleanly on paragraph/line boundaries while preserving Markdown heading outline
 * and closing any dangling fenced code block.
 */
export function truncateMarkdownAware(text, maxChars = 3500) {
  if (typeof text !== 'string') return '';
  const clean = text.trim();
  if (maxChars <= 0 || clean.length <= maxChars) return clean;

  const lines = clean.split('\n');
  if (lines.length <= 2) {
    // Fallback for a single huge line: break at whitespace if possible so words/filenames survive
    const headLen = Math.max(20, Math.floor(maxChars * 0.6));
    const tailLen = Math.max(10, Math.floor(maxChars * 0.3));
    const rawHead = clean.slice(0, headLen);
    const rawTail = clean.slice(clean.length - tailLen);
    const headBreak = rawHead.lastIndexOf(' ');
    const tailBreak = rawTail.indexOf(' ');
    const head = headBreak > headLen * 0.5 ? rawHead.slice(0, headBreak) : rawHead;
    const tail = tailBreak >= 0 && tailBreak < tailLen * 0.4 ? rawTail.slice(tailBreak + 1) : rawTail;
    return closeOpenCodeFences(
      `${head.trimEnd()}\n\n> *(…中间细节略…)*\n\n${tail.trimStart()}`
    );
  }

  const headBudget = Math.max(40, Math.floor(maxChars * 0.55));
  const tailBudget = Math.max(30, Math.floor(maxChars * 0.3));

  const headLines = [];
  let headChars = 0;
  let headEnd = 0;
  while (headEnd < lines.length) {
    const nextLen = lines[headEnd].length + 1;
    if (headLines.length > 0 && headChars + nextLen > headBudget) break;
    headLines.push(lines[headEnd]);
    headChars += nextLen;
    headEnd += 1;
  }

  const tailLines = [];
  let tailChars = 0;
  let tailStart = lines.length;
  while (tailStart > headEnd) {
    const nextLen = lines[tailStart - 1].length + 1;
    if (tailLines.length > 0 && tailChars + nextLen > tailBudget) break;
    tailStart -= 1;
    tailLines.unshift(lines[tailStart]);
    tailChars += nextLen;
  }

  const omittedLines = lines.slice(headEnd, tailStart);
  if (omittedLines.length === 0) {
    return closeOpenCodeFences(clean);
  }

  const highlights = extractOutlineHighlights(omittedLines);
  const marker = highlights.length > 0
    ? `> *(…中间细节略，章节要点：${highlights.join(' | ')})*`
    : '> *(…中间细节略…)*';

  // Ensure code fences inside head part are properly closed before the omission marker
  const safeHead = closeOpenCodeFences(headLines.join('\n').trimEnd());
  const tailText = tailLines.join('\n').trimStart();
  const tailFenceCount = (tailText.match(/^```/gm) || []).length;
  const safeTail = tailFenceCount % 2 === 1 ? `\`\`\`\n${tailText}` : tailText;

  return closeOpenCodeFences(`${safeHead}\n\n${marker}\n\n${safeTail}`);
}

/**
 * Backwards-compatible alias delegating to Markdown-aware truncation.
 */
export function truncateHeadTail(text, maxChars = 800) {
  return truncateMarkdownAware(text, maxChars);
}

const TRIVIAL_COMMIT_RE = /^(?:请?\s*(?:帮我)?\s*)?(?:确认没问题[，,、\s]*)?(?:那先\s*)?(?:进行\s*)?(?:git\s*)?(?:commit|提交代码|提交吧|推代码|push)(?:\s*吧|\s*一下)?[。！!?.？]*$/i;
const HANDOFF_TAG_RE = /应用(?:最新定稿)?设计规范|请结合(?:最新定稿的)?设计规范|\/apply-gemini/i;
const PURE_CONFIRM_RE = /^(?:好|好的|行|可以|确认|继续|是的|对|对的|没问题|ok|okay|yes|y|go|lgtm|开始|开始吧|就这样|采用方案\s*[A-Za-z0-9]+|方案\s*[A-Za-z0-9]+|选\s*[A-Za-z0-9]+|\d+)[。！!.]*$/i;
const DEBUG_TAG_RE = /报错|失败|bug|异常|排查|卡死|卡顿|不生效|拦截|闪烁|看不到|找不到|出错|崩溃|超时|死等/i;
const DISCUSS_TAG_RE = /[？?]|怎么|如何|要不要|什么程度|还能怎么|怎样|是不是|为何|为什么|能否|对比|方案/i;
const BOILERPLATE_TOPIC_RE = /^(?:先提交|提交|验证与运行状态|验证|运行状态|变更统计|总结|Commit|提示|注意)$/i;

function matchesAnyKeyword(text, keywords) {
  if (!text || !Array.isArray(keywords) || keywords.length === 0) return false;
  const lower = text.toLowerCase();
  for (const kw of keywords) {
    if (typeof kw !== 'string') continue;
    const trimmed = kw.trim();
    if (trimmed && lower.includes(trimmed.toLowerCase())) return true;
  }
  return false;
}

/**
 * Classifies a turn into at most one high-signal semantic tag and whether it is trivial.
 * Priority: handoff > debug > gate > commit / confirm > discuss.
 * Turns matching `domainRedLines` or `l3L4Escalation` are never marked trivial.
 */
export function classifyTurnTag(userText, options = {}) {
  const clean = String(userText || '').trim();
  const assistantText = typeof options?.assistantText === 'string' ? options.assistantText : '';
  const monitoredKeywords = options?.monitoredKeywords && typeof options.monitoredKeywords === 'object'
    ? options.monitoredKeywords
    : null;
  const combined = assistantText ? `${clean}\n${assistantText}` : clean;

  const hasRedLine = monitoredKeywords
    ? (matchesAnyKeyword(combined, monitoredKeywords.domainRedLines)
      || matchesAnyKeyword(combined, monitoredKeywords.l3L4Escalation))
    : false;
  const withRedLineGuard = (res) => (hasRedLine ? { ...res, isTrivial: false } : res);

  if (!clean) {
    return withRedLineGuard({ tag: { type: 'confirm', label: '确认' }, isTrivial: true });
  }
  if (HANDOFF_TAG_RE.test(clean)) {
    return { tag: { type: 'handoff', label: '回传' }, isTrivial: false };
  }
  const isDebug = DEBUG_TAG_RE.test(clean);
  const hitsGate = monitoredKeywords ? matchesAnyKeyword(combined, monitoredKeywords.gateCommands) : false;
  const assistantShowsFailure = hitsGate && /(?:fail\s+[1-9]|failed|error:|assertionerror|traceback|退出码\s*[1-9]|未通过|失败\s*[1-9])/i.test(assistantText);
  if (isDebug || assistantShowsFailure) {
    return { tag: { type: 'debug', label: '排错' }, isTrivial: false };
  }
  if (hitsGate) {
    return { tag: { type: 'gate', label: '门禁' }, isTrivial: false };
  }
  if (TRIVIAL_COMMIT_RE.test(clean)) {
    return withRedLineGuard({ tag: { type: 'commit', label: '提交' }, isTrivial: true });
  }
  if (clean.length <= 10 && PURE_CONFIRM_RE.test(clean)) {
    return withRedLineGuard({ tag: { type: 'confirm', label: '确认' }, isTrivial: true });
  }
  if (DISCUSS_TAG_RE.test(clean)) {
    return { tag: { type: 'discuss', label: '探讨' }, isTrivial: false };
  }
  return withRedLineGuard({ tag: null, isTrivial: false });
}

function cleanTopicSnippet(raw) {
  let s = String(raw || '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/^(?:模块\s*\d+\s*[:：]|Step\s*\d+\s*[:：]|第\s*\d+\s*[步项]\s*[:：])\s*/i, '')
    .replace(/[：:。\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > 28) {
    s = `${s.slice(0, 28)}…`;
  }
  return s;
}

/**
 * Extracts a concise implementation topic from an assistant reply to a handoff turn,
 * so multiple `spec-*.md` handoff rows are immediately distinguishable.
 */
export function extractHandoffTopic(assistantText, { workspaceRoot = '' } = {}) {
  const clean = sanitizeContextForWeb(String(assistantText || ''), { workspaceRoot });
  if (!clean) return '';

  const lines = clean.split('\n');
  let firstBoldFallback = '';

  for (const line of lines) {
    const headingMatch = line.match(/^\s*#{1,4}\s+(.+)/);
    if (headingMatch) {
      const candidate = cleanTopicSnippet(headingMatch[1]);
      if (candidate.length >= 4 && !BOILERPLATE_TOPIC_RE.test(candidate)) {
        return candidate;
      }
    }
    const boldItemMatch = line.match(/^\s*(?:\d+\.|[-*])\s+\*\*(.+?)\*\*/);
    if (boldItemMatch) {
      const candidate = cleanTopicSnippet(boldItemMatch[1]);
      if (candidate.length >= 4) {
        if (!firstBoldFallback) firstBoldFallback = candidate;
        if (!BOILERPLATE_TOPIC_RE.test(candidate) && !/^先提交/.test(candidate)) {
          return candidate;
        }
      }
    }
  }

  if (firstBoldFallback && !BOILERPLATE_TOPIC_RE.test(firstBoldFallback)) {
    return firstBoldFallback;
  }

  const boldMatches = clean.match(/\*\*([^*\n]{4,40})\*\*/g) || [];
  for (const m of boldMatches) {
    const candidate = cleanTopicSnippet(m);
    if (
      candidate.length >= 4
      && !BOILERPLATE_TOPIC_RE.test(candidate)
      && !/开发落地清单|^\d+\/\d+\s*通过/.test(candidate)
    ) {
      return candidate;
    }
  }

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const stripped = trimmed
      .replace(/^已按\s+.*?【开发落地清单】[^：:\n]*[:：]?\s*/, '')
      .replace(/^已(?:完成|按).*?(?:修改|落地)[，,：:\s]*/, '');
    const candidate = cleanTopicSnippet(stripped || trimmed);
    if (candidate.length >= 4 && !BOILERPLATE_TOPIC_RE.test(candidate)) {
      return candidate;
    }
  }

  return '';
}

function extractShortSpecLabel(userText) {
  const shortMatch = String(userText || '').match(/spec-(?:\d{8}-)?(\d{6})\.md/i);
  if (shortMatch) return `spec-${shortMatch[1]}`;
  const genericMatch = String(userText || '').match(/(spec-[\w.-]+)\.md/i);
  return genericMatch ? genericMatch[1] : '';
}

function extractCommitHash(assistantText) {
  const s = String(assistantText || '');
  const m = s.match(/Commit\*?\*?\s*[:：]\s*`?([0-9a-f]{7,10})`?/i)
    || s.match(/\[(?:main|master|[a-zA-Z0-9._/-]+)\s+([0-9a-f]{7,10})\]/);
  return m ? m[1] : '';
}

function buildTurnId(turn, seenIds) {
  let base = '';
  if (turn.stepIndex != null && turn.stepIndex !== '') {
    base = `step-${turn.stepIndex}`;
  } else {
    const hash = crypto
      .createHash('sha256')
      .update(`${turn.createdAt || ''}|${turn.user || ''}|${turn.assistant || ''}`)
      .digest('hex')
      .slice(0, 10);
    base = `h-${hash}`;
  }
  if (!seenIds.has(base)) {
    seenIds.add(base);
    return base;
  }
  let suffix = 2;
  while (seenIds.has(`${base}-${suffix}`)) suffix += 1;
  const unique = `${base}-${suffix}`;
  seenIds.add(unique);
  return unique;
}

const DEFAULT_REF_MAX_BYTES = 20 * 1024 * 1024;
const REF_IGNORED_SEGMENTS = new Set([
  '.git',
  '.antigravity',
  'node_modules',
  '.venv',
  '__pycache__',
  '.next',
  '.cache',
  'coverage',
  '.DS_Store',
]);
const REF_SENSITIVE_EXTS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.kdbx',
  '.crt',
  '.cer',
  '.der',
]);
const REF_SENSITIVE_BASENAME_RES = [
  /^\.env(?:\.|$)/i,
  /^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)(?:\.pub)?$/i,
  /^(?:\.npmrc|\.pypirc|\.netrc|\.htpasswd|\.pgpass)$/i,
  /(?:^|[._-])(?:credentials?|secrets?|private[_-]?key)(?:[._-]|$)/i,
];
const REF_REPORT_EXTS = new Set(['.csv', '.tsv', '.json', '.jsonl', '.parquet', '.xlsx', '.xls', '.html', '.htm']);
const REF_DOC_EXTS = new Set(['.pdf', '.md', '.markdown', '.txt', '.docx', '.doc', '.rtf', '.yaml', '.yml', '.xml']);
const REF_MEDIA_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp', '.mp4', '.mov', '.webm']);
const REF_TEST_BASENAME_RE = /(?:\.|_)(?:test|spec)\.[a-z0-9]+$/i;
const REF_TEST_SEGMENTS = new Set(['test', 'tests', '__tests__']);
const REF_CONFIG_JSON_BASENAME_RES = [
  /^package(?:-lock)?\.json$/i,
  /^(?:tsconfig|jsconfig)(?:\.[^/]+)?\.json$/i,
  /config[^/]*\.json$/i,
  /manifest[^/]*\.json$/i,
  /^(?:selectors|prompts|hooks|plugin|mcp_config|mcp|eslint|prettier|babel|vitest|jest|biome|turbo|nx|lerna|composer|renovate|dependabot|settings|launch|tasks|extensions)\.json$/i,
  /^schema[^/]*\.json$/i,
  /\.schema\.json$/i,
];
const REF_REPORT_JSON_HINT_RE = /(?:report|stats|summary|result|metrics|benchmark|backtest)/i;
const REF_ROOT_README_RE = /^README(?:\.[^/]+)?\.md$/i;
const REF_AGENT_META_DIRS = new Set(['.agents', '.claude', '.cursor']);
const SDD_SPEC_ARCHIVE_RE = /^specs\/(?:_templates\/|\d{3}-[^/]+\/(?:spec|plan|tasks)\.md$)/i;
const BRAIN_URI_PREFIX = 'brain://';
const BRAIN_SESSION_ID_RE = /^[a-zA-Z0-9_-]+$/;
const BRAIN_DENIED_SEGMENTS = new Set(['.system_generated', 'browser_sandbox']);
const BRAIN_SIDECAR_RES = [
  /\.metadata\.json$/i,
  /\.resolved$/i,
  /\.resolved\.[^/]+$/i,
  /\.tmp$/i,
  /\.lock$/i,
];
const BRAIN_ALLOWED_EXTS = new Set([
  '.md',
  '.txt',
  '.json',
  '.csv',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.svg',
  '.pdf',
]);

/**
 * Resolves the single-session Antigravity artifact root (`~/.gemini/antigravity/brain/<cid>`)
 * strictly from the active conversation's `transcriptPath` or `conversationId`.
 * Fails closed (`''`) if no safe existing session directory can be verified.
 */
export function resolveSessionBrainRoot({ transcriptPath = '', conversationId = '', homeDir = os.homedir() } = {}) {
  const isSafeDir = (dir) => {
    try {
      return Boolean(dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory());
    } catch {
      return false;
    }
  };

  if (typeof transcriptPath === 'string' && transcriptPath.trim()) {
    const absTranscript = path.resolve(transcriptPath.trim());
    const logsDir = path.dirname(absTranscript);
    const sysDir = path.dirname(logsDir);
    if (
      path.basename(logsDir) === 'logs'
      && path.basename(sysDir) === '.system_generated'
    ) {
      const candidate = path.dirname(sysDir);
      if (BRAIN_SESSION_ID_RE.test(path.basename(candidate)) && isSafeDir(candidate)) {
        return candidate;
      }
    }
  }

  const cid = typeof conversationId === 'string' ? conversationId.trim() : '';
  if (cid && BRAIN_SESSION_ID_RE.test(cid) && typeof homeDir === 'string' && homeDir.trim()) {
    const candidate = path.join(path.resolve(homeDir.trim()), '.gemini', 'antigravity', 'brain', cid);
    if (isSafeDir(candidate)) return candidate;
  }

  return '';
}

function isLexicallyInsideDir(rootPath, targetPath) {
  const rel = path.relative(rootPath, targetPath);
  return Boolean(rel && rel !== '.' && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function validateBrainArtifactCandidate(brainRoot, rawPath, { maxBytes = DEFAULT_REF_MAX_BYTES, isBrainUri = false } = {}) {
  if (!brainRoot || typeof brainRoot !== 'string') {
    return { ok: false, reason: 'outside_workspace' };
  }
  const rawBrainRoot = path.resolve(brainRoot);
  let realBrainRoot;
  try {
    realBrainRoot = fs.realpathSync(rawBrainRoot);
  } catch {
    return { ok: false, reason: 'outside_workspace' };
  }

  let resolved;
  if (isBrainUri) {
    const subRaw = String(rawPath || '').trim().replace(/\\/g, '/');
    if (!subRaw || subRaw.includes('\0') || subRaw.startsWith('/')) {
      return { ok: false, reason: 'outside_workspace' };
    }
    const subSegs = subRaw.split('/');
    if (subSegs.some((seg) => !seg || seg === '..' || seg === '.')) {
      return { ok: false, reason: 'outside_workspace' };
    }
    if (subSegs.some((seg) => seg.startsWith('.') || BRAIN_DENIED_SEGMENTS.has(seg.toLowerCase()))) {
      return { ok: false, reason: 'ignored_path' };
    }
    resolved = path.resolve(realBrainRoot, subRaw);
  } else {
    resolved = path.resolve(rawPath);
  }

  if (!isLexicallyInsideDir(realBrainRoot, resolved) && !isLexicallyInsideDir(rawBrainRoot, resolved)) {
    return { ok: false, reason: 'outside_workspace' };
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync(resolved);
  } catch {
    return { ok: false, reason: 'not_found' };
  }

  const realRel = path.relative(realBrainRoot, realTarget);
  if (!realRel || realRel === '.' || realRel.startsWith('..') || path.isAbsolute(realRel)) {
    return { ok: false, reason: 'outside_workspace' };
  }

  const relSubPath = realRel.split(path.sep).join('/');
  const segments = relSubPath.split('/');
  // Layer 1: deny internal subdirs, hidden segments, and sensitive/credential files
  if (segments.some((seg) => seg.startsWith('.') || BRAIN_DENIED_SEGMENTS.has(seg.toLowerCase()))) {
    return { ok: false, reason: 'ignored_path' };
  }

  const baseName = path.basename(relSubPath);
  const ext = path.extname(baseName).toLowerCase();
  if (REF_SENSITIVE_EXTS.has(ext) || REF_SENSITIVE_BASENAME_RES.some((re) => re.test(baseName))) {
    return { ok: false, reason: 'sensitive_file' };
  }

  // Layer 2: exclude Artifact sidecar snapshots and temp/lock files
  if (BRAIN_SIDECAR_RES.some((re) => re.test(baseName))) {
    return { ok: false, reason: 'brain_sidecar' };
  }

  // Layer 3: allow only explicit artifact report/image/document extensions
  if (!BRAIN_ALLOWED_EXTS.has(ext)) {
    return { ok: false, reason: 'disallowed_brain_ext' };
  }

  let stat;
  try {
    stat = fs.statSync(realTarget);
  } catch {
    return { ok: false, reason: 'not_found' };
  }
  if (!stat.isFile()) {
    return { ok: false, reason: 'not_a_file' };
  }
  if (Number.isFinite(maxBytes) && maxBytes > 0 && stat.size > maxBytes) {
    return { ok: false, reason: 'too_large' };
  }

  const { category, isTest, isConfig } = classifyRefMetadata(relSubPath, ext);
  return {
    ok: true,
    relPath: `${BRAIN_URI_PREFIX}${relSubPath}`,
    realPath: realTarget,
    ext,
    sizeBytes: stat.size,
    category,
    isTest,
    isConfig,
    source: 'brain',
  };
}

function classifyRefMetadata(relPath, ext) {
  const normalizedRel = String(relPath || '').split(path.sep).join('/');
  const segments = normalizedRel.split('/');
  const baseName = segments[segments.length - 1] || '';
  const isTest = REF_TEST_BASENAME_RE.test(baseName)
    || segments.slice(0, -1).some((seg) => REF_TEST_SEGMENTS.has(seg.toLowerCase()));

  let isConfig = false;
  if (ext === '.json') {
    const inConfigDir = (
      /^(?:\.vscode|\.github|\.agents|config)\//.test(normalizedRel)
      || /^tools\/[^/]+\/config\//.test(normalizedRel)
    );
    if (
      REF_CONFIG_JSON_BASENAME_RES.some((re) => re.test(baseName))
      || (inConfigDir && !REF_REPORT_JSON_HINT_RE.test(baseName))
    ) {
      isConfig = true;
    }
  }

  let category = 'code';
  if (!isConfig && REF_REPORT_EXTS.has(ext)) category = 'report';
  else if (REF_DOC_EXTS.has(ext)) category = 'doc';
  else if (REF_MEDIA_EXTS.has(ext)) category = 'media';

  return { category, isTest, isConfig };
}

/**
 * Computes deterministic reference priority tier (0 = P0 highest, 3 = P3 lowest, 4 = drop).
 */
export function computeRefPriorityTier({ clickable = false, category = 'code', isTest = false, isConfig = false } = {}) {
  const isReportOrMedia = category === 'report' || category === 'media';
  if (clickable && isReportOrMedia) return 0;
  if ((!clickable && isReportOrMedia) || (clickable && category === 'doc')) return 1;
  if (clickable && category === 'code' && !isTest && !isConfig) return 2;
  if ((!clickable && category === 'doc') || (clickable && (isTest || isConfig))) return 3;
  return 4;
}

function cleanRefCandidate(rawCandidate) {
  if (typeof rawCandidate !== 'string') return '';
  let s = rawCandidate.trim();
  if (!s) return '';
  if ((s.startsWith('<') && s.endsWith('>')) || (s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[.,;:!?）)\]】。，；：]+$/u, '').trim();
  if (!s || s.includes('\0')) return '';

  // Strip fragment (#L10-L25) and query (?foo=bar)
  const hashIdx = s.indexOf('#');
  if (hashIdx >= 0) s = s.slice(0, hashIdx);
  const queryIdx = s.indexOf('?');
  if (queryIdx >= 0) s = s.slice(0, queryIdx);
  s = s.trim();
  if (!s) return '';

  // Strip trailing :line or :line:col (keep Windows drive prefixes intact)
  if (!/^file:\/\//i.test(s)) {
    s = s.replace(/(?<=[^:\s]):\d+(?::\d+)?$/, '');
  }
  s = s.replace(/[.,;:!?）)\]】。，；：]+$/u, '').trim();
  return s;
}

/**
 * Fail-Closed path sandbox validator for workspace file references and direct attachments.
 * Allows real, regular files strictly inside `fs.realpathSync(workspaceRoot)`, plus an
 * optional narrow single-session Antigravity artifact root (`brainRoot`) via `brain://<rel>`
 * or explicit absolute / `file://` / `~/` paths under strict 3-layer filtering.
 */
export function validateWorkspaceFileSandbox(
  workspaceRoot,
  rawCandidate,
  { maxBytes = DEFAULT_REF_MAX_BYTES, brainRoot = '', homeDir = os.homedir() } = {}
) {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') {
    return { ok: false, reason: 'invalid_workspace' };
  }
  const rawRoot = path.resolve(workspaceRoot);
  let realRoot;
  try {
    realRoot = fs.realpathSync(rawRoot);
  } catch {
    return { ok: false, reason: 'invalid_workspace' };
  }

  let cleaned = cleanRefCandidate(rawCandidate);
  if (!cleaned) return { ok: false, reason: 'empty' };

  if (cleaned.toLowerCase().startsWith(BRAIN_URI_PREFIX)) {
    if (!brainRoot) return { ok: false, reason: 'outside_workspace' };
    return validateBrainArtifactCandidate(brainRoot, cleaned.slice(BRAIN_URI_PREFIX.length), {
      maxBytes,
      isBrainUri: true,
    });
  }

  if (/^file:\/\//i.test(cleaned)) {
    try {
      cleaned = fileURLToPath(cleaned);
    } catch {
      return { ok: false, reason: 'invalid_uri' };
    }
  } else if (/^(?:https?|mailto|conversation|data|javascript):/i.test(cleaned)) {
    return { ok: false, reason: 'unsupported_scheme' };
  } else if (cleaned.startsWith('@') && !cleaned.startsWith('@/')) {
    cleaned = cleaned.slice(1).trim();
  }

  if (!cleaned || cleaned.includes('\0')) {
    return { ok: false, reason: 'empty' };
  }

  const isHomePrefixed = cleaned.startsWith('~/') && typeof homeDir === 'string' && homeDir.trim().length > 0;
  const candidateForAbsCheck = isHomePrefixed
    ? path.join(path.resolve(homeDir.trim()), cleaned.slice(2))
    : cleaned;
  const isAbsoluteCandidate = path.isAbsolute(candidateForAbsCheck);
  const resolved = isAbsoluteCandidate
    ? path.resolve(candidateForAbsCheck)
    : path.resolve(realRoot, cleaned);

  if (!isLexicallyInsideDir(realRoot, resolved) && !isLexicallyInsideDir(rawRoot, resolved)) {
    if (isAbsoluteCandidate && brainRoot) {
      return validateBrainArtifactCandidate(brainRoot, resolved, { maxBytes, isBrainUri: false });
    }
    return { ok: false, reason: 'outside_workspace' };
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync(resolved);
  } catch {
    return { ok: false, reason: 'not_found' };
  }

  const realRel = path.relative(realRoot, realTarget);
  if (!realRel || realRel === '.' || realRel.startsWith('..') || path.isAbsolute(realRel)) {
    return { ok: false, reason: 'outside_workspace' };
  }

  const relPath = realRel.split(path.sep).join('/');
  const segments = relPath.split('/');
  if (segments.some((seg) => REF_IGNORED_SEGMENTS.has(seg))) {
    return { ok: false, reason: 'ignored_path' };
  }

  const baseName = path.basename(relPath);
  const ext = path.extname(baseName).toLowerCase();
  if (REF_SENSITIVE_EXTS.has(ext) || REF_SENSITIVE_BASENAME_RES.some((re) => re.test(baseName))) {
    return { ok: false, reason: 'sensitive_file' };
  }

  let stat;
  try {
    stat = fs.statSync(realTarget);
  } catch {
    return { ok: false, reason: 'not_found' };
  }
  if (!stat.isFile()) {
    return { ok: false, reason: 'not_a_file' };
  }
  if (Number.isFinite(maxBytes) && maxBytes > 0 && stat.size > maxBytes) {
    return { ok: false, reason: 'too_large' };
  }

  const { category, isTest, isConfig } = classifyRefMetadata(relPath, ext);
  return {
    ok: true,
    relPath,
    realPath: realTarget,
    ext,
    sizeBytes: stat.size,
    category,
    isTest,
    isConfig,
  };
}

function normalizeExcludedRelSet(excludedRelPaths) {
  const out = new Set();
  if (!excludedRelPaths) return out;
  for (const raw of excludedRelPaths) {
    if (typeof raw !== 'string') continue;
    const norm = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
    if (norm) out.add(norm);
  }
  return out;
}

function compareRankedRefs(a, b) {
  if (a.priorityTier !== b.priorityTier) return a.priorityTier - b.priorityTier;
  if ((b.turnNumber ?? 0) !== (a.turnNumber ?? 0)) return (b.turnNumber ?? 0) - (a.turnNumber ?? 0);
  if (Number(Boolean(b.clickable)) !== Number(Boolean(a.clickable))) {
    return Number(Boolean(b.clickable)) - Number(Boolean(a.clickable));
  }
  if (Number(Boolean(b.isUserAt)) !== Number(Boolean(a.isUserAt))) {
    return Number(Boolean(b.isUserAt)) - Number(Boolean(a.isUserAt));
  }
  if ((b.mentionOrder ?? 0) !== (a.mentionOrder ?? 0)) return (b.mentionOrder ?? 0) - (a.mentionOrder ?? 0);
  return String(a.relPath || '').localeCompare(String(b.relPath || ''));
}

/**
 * Extracts and validates workspace file references from raw (pre-sanitization) turn text.
 * Strips fenced code blocks before scanning, distinguishes clickable links/@refs from
 * unclickable inline backticks, drops unclickable code/test/config paths, and sorts by
 * deterministic priority tier.
 */
export function extractTurnFileReferences(
  rawText,
  {
    workspaceRoot = '',
    maxBytes = DEFAULT_REF_MAX_BYTES,
    speaker = 'assistant',
    excludedRelPaths = null,
    sddInitialized = false,
    baseOffset = 0,
    brainRoot = '',
    homeDir = os.homedir(),
  } = {}
) {
  if (!rawText || typeof rawText !== 'string' || !workspaceRoot) return [];

  const excludedSet = normalizeExcludedRelSet(excludedRelPaths);
  const strippedText = rawText.replace(/```[\s\S]*?```/g, (m) => ' '.repeat(m.length));

  const hits = [];
  const pushHit = (value, index, { clickable, isUserAt = false }) => {
    if (!value) return;
    hits.push({ value, index, clickable: Boolean(clickable), isUserAt: Boolean(isUserAt) });
  };

  // Source 1: clickable Markdown links, bare file:// / brain:// URIs, and @rel/path.ext references
  for (const m of strippedText.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    pushHit(m[1], m.index ?? 0, { clickable: true, isUserAt: false });
  }
  for (const m of strippedText.matchAll(/(?:file:\/\/\/|brain:\/\/)[^\s)\]`"'<>]+/gi)) {
    pushHit(m[0], m.index ?? 0, { clickable: true, isUserAt: false });
  }
  for (const m of strippedText.matchAll(/(?:^|[\s(（:：,，、])@([A-Za-z0-9._/-]+\.[A-Za-z0-9]{1,12})(?=$|[\s)）.,;:!?，。；：])/gm)) {
    pushHit(m[1], m.index ?? 0, { clickable: true, isUserAt: speaker === 'user' });
  }

  // Source 2: unclickable inline backtick paths (outside fenced code blocks)
  for (const m of strippedText.matchAll(/`([^`\r\n]{2,260})`/g)) {
    const token = m[1].trim();
    if (!token || /\s/.test(token)) continue;
    if (/^(?:file|brain):\/\//i.test(token) || /\.[A-Za-z0-9]{1,12}(?:[#:]|$)/.test(token)) {
      pushHit(token, m.index ?? 0, { clickable: false, isUserAt: false });
    }
  }

  const byRelPath = new Map();
  for (const hit of hits) {
    const checked = validateWorkspaceFileSandbox(workspaceRoot, hit.value, { maxBytes, brainRoot, homeDir });
    if (!checked.ok) continue;
    if (excludedSet.has(checked.relPath) || REF_ROOT_README_RE.test(checked.relPath)) continue;
    if (checked.relPath.split('/').some((seg) => REF_AGENT_META_DIRS.has(seg))) continue;
    if (sddInitialized && SDD_SPEC_ARCHIVE_RE.test(checked.relPath)) continue;

    const mentionOrder = (Number(baseOffset) || 0) + (Number(hit.index) || 0);
    const prev = byRelPath.get(checked.relPath);
    if (prev) {
      prev.clickable = prev.clickable || hit.clickable;
      prev.isUserAt = prev.isUserAt || hit.isUserAt;
      prev.mentionOrder = Math.max(prev.mentionOrder, mentionOrder);
    } else {
      byRelPath.set(checked.relPath, {
        relPath: checked.relPath,
        ext: checked.ext,
        sizeBytes: checked.sizeBytes,
        category: checked.category,
        isTest: Boolean(checked.isTest),
        isConfig: Boolean(checked.isConfig),
        clickable: hit.clickable,
        isUserAt: hit.isUserAt,
        mentionOrder,
      });
    }
  }

  const admitted = [];
  for (const entry of byRelPath.values()) {
    // Drop unclickable source/test/config inline-code noise
    if (!entry.clickable && (entry.category === 'code' || entry.isTest || entry.isConfig)) {
      continue;
    }
    const priorityTier = computeRefPriorityTier(entry);
    if (priorityTier > 3) continue;
    admitted.push({ ...entry, priorityTier, turnNumber: 0 });
  }

  return admitted
    .sort(compareRankedRefs)
    .map(({
      relPath,
      ext,
      sizeBytes,
      category,
      clickable,
      priorityTier,
      isTest,
      isConfig,
      isUserAt,
      mentionOrder,
    }) => ({
      relPath,
      ext,
      sizeBytes,
      category,
      clickable,
      priorityTier,
      isTest,
      isConfig,
      isUserAt,
      mentionOrder,
    }));
}

/**
 * Aggregates and deterministically sorts referenced files across selected turns using
 * the 4-tuple lexicographical model:
 *   (priorityTier ASC, turnNumber DESC, clickable DESC, isUserAt DESC / mentionOrder DESC).
 */
export function rankReferencedFilesAcrossTurns(selectedTurns = []) {
  if (!Array.isArray(selectedTurns) || selectedTurns.length === 0) return [];

  const byRelPath = new Map();
  for (const turn of selectedTurns) {
    if (!turn) continue;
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

      const prev = byRelPath.get(ref.relPath);
      if (prev) {
        if (tNum > prev.turnNumber) {
          prev.turnNumber = tNum;
          prev.mentionOrder = mentionOrder;
        } else if (tNum === prev.turnNumber) {
          prev.mentionOrder = Math.max(prev.mentionOrder, mentionOrder);
        }
        if (tNum > 0 && !prev.turnNumbers.includes(tNum)) {
          prev.turnNumbers.push(tNum);
        }
        prev.clickable = prev.clickable || clickable;
        prev.isUserAt = prev.isUserAt || isUserAt;
        prev.isTest = prev.isTest || isTest;
        prev.isConfig = prev.isConfig || isConfig;
        prev.priorityTier = computeRefPriorityTier({
          clickable: prev.clickable,
          category: prev.category,
          isTest: prev.isTest,
          isConfig: prev.isConfig,
        });
      } else {
        const priorityTier = computeRefPriorityTier({ clickable, category, isTest, isConfig });
        if (priorityTier > 3) continue;
        byRelPath.set(ref.relPath, {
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

  return Array.from(byRelPath.values())
    .map((item) => ({
      ...item,
      turnNumbers: item.turnNumbers.slice().sort((a, b) => b - a),
    }))
    .sort(compareRankedRefs);
}

function extractChronologicalTurns(transcriptPath, scanLimit, { chunkSize = 65536, keepCodeBlocks = false, collectRawText = false } = {}) {
  const targetUsers = Math.max(0, Math.floor(Number(scanLimit) || 0));
  if (targetUsers === 0 || !transcriptPath || !fs.existsSync(transcriptPath)) {
    return [];
  }

  const collectedReversed = [];
  let userCount = 0;

  for (const line of readLinesReverse(transcriptPath, chunkSize)) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const parsed = parseTranscriptRecord(record);
    if (!parsed) continue;
    const rawText = parsed.role === 'user' ? neutralizeHandoffPrompt(parsed.text) : parsed.text;
    const sanitized = sanitizeMessageText(rawText, { keepCodeBlocks });
    if (!sanitized) continue;

    collectedReversed.push({
      role: parsed.role,
      text: sanitized,
      rawText: collectRawText ? parsed.text : '',
      stepIndex: parsed.stepIndex,
      createdAt: parsed.createdAt,
    });

    if (parsed.role === 'user') {
      userCount += 1;
      if (userCount >= targetUsers) break;
    }
  }

  const messages = collectedReversed.reverse();
  const turns = [];
  let current = null;

  for (const msg of messages) {
    if (msg.role === 'user') {
      if (current) turns.push(current);
      current = {
        user: msg.text,
        assistant: '',
        ...(collectRawText ? { rawUser: msg.rawText, rawAssistant: '' } : {}),
        stepIndex: msg.stepIndex,
        createdAt: msg.createdAt,
      };
    } else if (msg.role === 'assistant') {
      if (!current) {
        current = {
          user: '',
          assistant: msg.text,
          ...(collectRawText ? { rawUser: '', rawAssistant: msg.rawText } : {}),
          stepIndex: msg.stepIndex,
          createdAt: msg.createdAt,
        };
      } else {
        current.assistant = current.assistant
          ? `${current.assistant}\n\n${msg.text}`
          : msg.text;
        if (collectRawText) {
          current.rawAssistant = current.rawAssistant
            ? `${current.rawAssistant}\n\n${msg.rawText}`
            : msg.rawText;
        }
      }
    }
  }
  if (current) turns.push(current);

  const sliced = turns.slice(-targetUsers);
  const seenIds = new Set();
  return sliced.map((turn) => ({
    ...turn,
    id: buildTurnId(turn, seenIds),
  }));
}

function resolveEffectiveBudget(options = {}) {
  return options.budget
    ? options.budget
    : (options.transcriptConfig || options.density || options.intentModeId)
      ? resolveTranscriptBudget(options.transcriptConfig, {
          intentModeId: options.intentModeId,
          density: options.density,
        })
      : {
          latestTurnChars: options.maxCharsPerMessage ?? DEFAULT_BUDGETS.standard.latestTurnChars,
          olderTurnChars: options.maxCharsPerMessage ?? DEFAULT_BUDGETS.standard.olderTurnChars,
          totalMaxChars: DEFAULT_BUDGETS.standard.totalMaxChars,
          keepCodeBlocks: false,
        };
}

/**
 * Extracts recent pure dialogue turns ({ id, user, assistant }) from a transcript JSONL file.
 * Supports optional `options.selectedTurnIds` to pick non-contiguous turns while preserving
 * chronological order. Applies recency-weighted budgets and totalMaxChars cap.
 */
export function readRecentTurns(transcriptPath, count = 3, options = {}) {
  const hasSelectedIds = Array.isArray(options.selectedTurnIds);
  if (hasSelectedIds && options.selectedTurnIds.length === 0) {
    return [];
  }
  const maxTurns = Math.max(0, Math.floor(Number(count) || 0));
  if (!hasSelectedIds && maxTurns === 0) {
    return [];
  }
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return [];
  }

  const chunkSize = options.chunkSize ?? 65536;
  const resolvedBudget = resolveEffectiveBudget(options);
  const scanLimit = hasSelectedIds
    ? Math.max(20, maxTurns, options.selectedTurnIds.length * 2)
    : maxTurns;

  const chronological = extractChronologicalTurns(transcriptPath, scanLimit, {
    chunkSize,
    keepCodeBlocks: resolvedBudget.keepCodeBlocks,
  });

  const selectedSet = hasSelectedIds ? new Set(options.selectedTurnIds) : null;
  const sliced = selectedSet
    ? chronological.filter((t) => selectedSet.has(t.id))
    : chronological.slice(-maxTurns);

  if (sliced.length === 0) return [];

  // Apply recency-weighted per-turn truncation
  const weighted = sliced.map((turn, idx) => {
    const isLatest = idx === sliced.length - 1;
    const turnBudget = isLatest ? resolvedBudget.latestTurnChars : resolvedBudget.olderTurnChars;
    return {
      ...turn,
      user: turn.user ? truncateMarkdownAware(turn.user, turnBudget) : '',
      assistant: turn.assistant ? truncateMarkdownAware(turn.assistant, turnBudget) : '',
    };
  });

  // Enforce total character cap across all turns (drop oldest first if still above budget)
  const totalCap = resolvedBudget.totalMaxChars ?? DEFAULT_BUDGETS.standard.totalMaxChars;
  let totalChars = weighted.reduce((sum, t) => sum + t.user.length + t.assistant.length, 0);
  while (weighted.length > 1 && totalChars > totalCap) {
    const dropped = weighted.shift();
    totalChars -= dropped.user.length + dropped.assistant.length;
  }
  if (weighted.length === 1 && totalChars > totalCap) {
    const only = weighted[0];
    const half = Math.max(100, Math.floor(totalCap * 0.5));
    if (only.user.length > half && only.assistant.length > half) {
      only.user = truncateMarkdownAware(only.user, half);
      only.assistant = truncateMarkdownAware(only.assistant, totalCap - only.user.length);
    } else if (only.assistant.length > only.user.length) {
      only.assistant = truncateMarkdownAware(only.assistant, Math.max(100, totalCap - only.user.length));
    } else {
      only.user = truncateMarkdownAware(only.user, Math.max(100, totalCap - only.assistant.length));
    }
  }

  return weighted;
}

/**
 * Lists recent candidate turns (newest-first) for the HUD selectable summary picker.
 */
export function listRecentTurnCandidates(transcriptPath, options = {}) {
  const maxCandidates = Math.max(1, Math.min(30, Math.floor(Number(options.maxCandidates ?? 10) || 10)));
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return [];
  }

  const chunkSize = options.chunkSize ?? 65536;
  const workspaceRoot = options.workspaceRoot || '';
  const resolvedBudget = resolveEffectiveBudget(options);
  const turns = extractChronologicalTurns(transcriptPath, maxCandidates, {
    chunkSize,
    keepCodeBlocks: resolvedBudget.keepCodeBlocks,
    collectRawText: Boolean(workspaceRoot),
  });

  const candidates = turns.map((turn, idx) => {
    const isLatest = idx === turns.length - 1;
    const turnBudget = isLatest ? resolvedBudget.latestTurnChars : resolvedBudget.olderTurnChars;
    const truncatedTurn = {
      ...turn,
      user: turn.user ? truncateMarkdownAware(turn.user, turnBudget) : '',
      assistant: turn.assistant ? truncateMarkdownAware(turn.assistant, turnBudget) : '',
    };
    const sanitizedFullText = formatTurnsForPrompt([truncatedTurn], { workspaceRoot });

    const { tag, isTrivial } = classifyTurnTag(turn.user, {
      assistantText: turn.assistant,
      monitoredKeywords: options.monitoredKeywords || null,
    });
    const cleanTitleRaw = sanitizeContextForWeb(neutralizeHandoffPrompt(turn.user || ''), { workspaceRoot })
      .replace(/^[#>*\-\s]+/, '')
      .replace(/\s+/g, ' ')
      .trim();

    let userTitle = '';
    if (tag && tag.type === 'handoff') {
      const topic = extractHandoffTopic(turn.assistant, { workspaceRoot });
      const shortSpec = extractShortSpecLabel(turn.user);
      if (topic) {
        userTitle = shortSpec ? `${topic} · ${shortSpec}` : topic;
      } else {
        userTitle = cleanTitleRaw || '应用设计规范并执行落地清单';
      }
    } else if (tag && tag.type === 'commit') {
      const hash = extractCommitHash(turn.assistant);
      if (hash && !cleanTitleRaw.includes(hash)) {
        userTitle = `${cleanTitleRaw || '提交代码'} (${hash})`;
      } else {
        userTitle = cleanTitleRaw || '提交代码';
      }
    } else {
      userTitle = cleanTitleRaw
        ? (cleanTitleRaw.length > 72 ? `${cleanTitleRaw.slice(0, 71)}…` : cleanTitleRaw)
        : '（无用户输入）';
    }

    const cleanPreviewRaw = sanitizeContextForWeb(turn.assistant || '', { workspaceRoot })
      .replace(/\s+/g, ' ')
      .trim();
    const previewSnippet = cleanPreviewRaw.length > 120
      ? `${cleanPreviewRaw.slice(0, 119)}…`
      : cleanPreviewRaw;

    let referencedFiles = [];
    if (workspaceRoot) {
      const rawUser = turn.rawUser || '';
      const rawAssistant = turn.rawAssistant || '';
      const excludedRelPaths = options.excludedRelPaths || null;
      const sddInitialized = Boolean(options.sddInitialized);
      const brainRoot = options.brainRoot !== undefined
        ? options.brainRoot
        : resolveSessionBrainRoot({ transcriptPath, conversationId: options.conversationId || '' });
      const userRefs = extractTurnFileReferences(rawUser, {
        workspaceRoot,
        speaker: 'user',
        excludedRelPaths,
        sddInitialized,
        baseOffset: 0,
        brainRoot,
      });
      const assistantRefs = extractTurnFileReferences(rawAssistant, {
        workspaceRoot,
        speaker: 'assistant',
        excludedRelPaths,
        sddInitialized,
        baseOffset: rawUser.length + 1,
        brainRoot,
      });
      referencedFiles = rankReferencedFilesAcrossTurns([
        { turnNumber: idx + 1, referencedFiles: [...userRefs, ...assistantRefs] },
      ]).map(({
        relPath,
        ext,
        sizeBytes,
        category,
        clickable,
        priorityTier,
        isTest,
        isConfig,
        isUserAt,
        mentionOrder,
      }) => ({
        relPath,
        ext,
        sizeBytes,
        category,
        clickable,
        priorityTier,
        isTest,
        isConfig,
        isUserAt,
        mentionOrder,
      }));
    }

    return {
      id: turn.id,
      turnNumber: idx + 1,
      isLatest,
      tag,
      userTitle,
      previewSnippet,
      sanitizedFullText,
      charCount: sanitizedFullText.length,
      isTrivial,
      referencedFiles,
    };
  });

  return candidates.reverse();
}

function toBlockquoteField(label, text) {
  const lines = String(text || '').split('\n');
  if (lines.length === 0) return '';
  const first = `> - **${label}**：${lines[0]}`;
  if (lines.length === 1) return first;
  const rest = lines.slice(1).map((line) => (line.trim() ? `>   ${line}` : '>'));
  return [first, ...rest].join('\n');
}

/**
 * Formats extracted turns as sanitized, neutral Markdown development notes
 * (no XML tags, no dialogue roleplay headers, zero-width chars & local URIs scrubbed).
 */
export function formatTurnsForPrompt(turns, options = {}) {
  if (!Array.isArray(turns) || turns.length === 0) return '';
  const sanitizeOpts = { workspaceRoot: options.workspaceRoot || '' };
  return turns
    .map((turn, idx) => {
      const parts = [`> **记录 ${idx + 1}**`];
      const userClean = turn.user ? sanitizeContextForWeb(neutralizeHandoffPrompt(turn.user), sanitizeOpts) : '';
      const assistantClean = turn.assistant ? sanitizeContextForWeb(turn.assistant, sanitizeOpts) : '';
      if (userClean) parts.push(toBlockquoteField('背景诉求', userClean));
      if (assistantClean) parts.push(toBlockquoteField('阶段结论', assistantClean));
      return parts.join('\n');
    })
    .join('\n\n');
}
