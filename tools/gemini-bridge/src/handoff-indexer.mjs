import fs from 'node:fs';
import path from 'node:path';
import { classifyChangedFilesByManifest, loadWorkspaceSddManifest } from './sdd-manifest-schema.mjs';
import { validateWorkspaceFileSandbox } from './transcript-parser.mjs';

export const HANDOFF_INDEX_START = '<!-- HIGEMINI_HANDOFF_INDEX_START -->';
export const HANDOFF_INDEX_END = '<!-- HIGEMINI_HANDOFF_INDEX_END -->';

const RISK_CATEGORY_LABELS = {
  l4Constitution: 'L4宪章',
  pureCoreDomain: '核心域',
  contracts: '契约',
  migrations: '迁移',
};

const IGNORED_SEGMENTS = new Set([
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

const SENSITIVE_EXTS = new Set([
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

const SENSITIVE_BASENAME_RES = [
  /^\.env(?:\.|$)/i,
  /^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)(?:\.pub)?$/i,
  /^(?:\.npmrc|\.pypirc|\.netrc|\.htpasswd|\.pgpass)$/i,
  /(?:^|[._-])(?:credentials?|secrets?|private[_-]?key)(?:[._-]|$)/i,
];

const SYMBOL_STOP_WORDS = new Set([
  'true', 'false', 'null', 'undefined', 'const', 'return', 'async', 'await',
  'import', 'export', 'function', 'string', 'number', 'boolean', 'object',
  'array', 'none', 'modify', 'new', 'test', 'spec', 'code', 'file', 'path',
  'json', 'html', 'node', 'bash', 'text', 'markdown', 'plaintext',
  'find', 'glob', 'grep', 'anchors', 'artifacts', 'handoff', 'read_file',
  'canvas', 'images', 'target', 'files', 'lines', 'tags',
]);

const PSEUDO_SELECTOR_STOP = new Set([
  '.env', '.class', '.md', '.mjs', '.json', '.html', '.css', '.png',
  '.svg', '.csv', '.txt', '.sh', '.yml', '.yaml', '.js', '.ts', '.py',
]);

const SHORTHAND_PREFIXES = ['src/', 'config/', 'hud/', 'test/', 'mcp-app/', 'scripts/'];
const CREATE_SEMANTIC_RE = /(?:新建|创建|新增|\badd\b|\bcreate\b|\bnew\s+file\b)/i;
const MAX_READ_BYTES = 1024 * 1024;
const DEFAULT_MAX_ANCHORS = 6;

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripExistingHandoffIndex(markdown) {
  const s = String(markdown || '');
  const trimmed = s.trimStart();
  if (!trimmed.startsWith(HANDOFF_INDEX_START)) {
    return s;
  }
  const endIdx = trimmed.indexOf(HANDOFF_INDEX_END);
  if (endIdx > 0) {
    return trimmed.slice(endIdx + HANDOFF_INDEX_END.length).trimStart();
  }
  return s;
}

function sliceActionableRegion(cleanMarkdown) {
  const headingMatch = cleanMarkdown.match(/^#{1,4}\s+[^\n]*开发落地清单/m);
  if (headingMatch && headingMatch.index != null) {
    return cleanMarkdown.slice(headingMatch.index);
  }
  const markerMatch = cleanMarkdown.match(/【\s*开发落地清单\s*】|开发落地清单/);
  if (markerMatch && markerMatch.index != null) {
    return cleanMarkdown.slice(markerMatch.index);
  }
  return cleanMarkdown;
}

function extractCandidateSymbols(region) {
  const seen = new Set();
  const symbols = [];
  for (const m of region.matchAll(/`([^`\r\n]{3,64})`/g)) {
    const raw = m[1].trim();
    if (!raw || raw.includes('/') || /\s/.test(raw)) continue;
    const isSelector = /^[#.][A-Za-z][A-Za-z0-9_-]{2,62}$/.test(raw)
      && (raw.includes('-') || raw.includes('_'))
      && !PSEUDO_SELECTOR_STOP.has(raw.toLowerCase());
    const isIdent = /^[A-Za-z_$][A-Za-z0-9_$]{3,63}$/.test(raw);
    if (!isSelector && !isIdent) continue;
    if (SYMBOL_STOP_WORDS.has(raw.toLowerCase())) continue;
    if (raw.length < 4 || raw.length > 64) continue;
    if (!seen.has(raw)) {
      seen.add(raw);
      symbols.push(raw);
    }
  }
  return symbols;
}

function isSafeNewRelativePath(workspaceRoot, rawCandidate) {
  if (!rawCandidate || typeof rawCandidate !== 'string') return { ok: false, relPath: '' };
  let cleaned = rawCandidate.trim().replace(/^@/, '').replace(/\\/g, '/');
  cleaned = cleaned.replace(/#.*$/, '').replace(/\?.*$/, '').replace(/[.,;:!?）)\]】。，；：]+$/u, '').trim();
  cleaned = cleaned.replace(/^\.\//, '');
  if (!cleaned || cleaned.includes('\0') || cleaned.includes('://')) return { ok: false, relPath: '' };
  if (path.isAbsolute(cleaned) || /^[A-Za-z]:\//.test(cleaned)) return { ok: false, relPath: '' };
  if (/[*<>{}]/.test(cleaned)) return { ok: false, relPath: '' };
  if (!/\.[A-Za-z0-9]{1,12}$/.test(cleaned)) return { ok: false, relPath: '' };

  const segments = cleaned.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || IGNORED_SEGMENTS.has(seg))) {
    return { ok: false, relPath: '' };
  }

  const baseName = segments[segments.length - 1];
  const ext = path.extname(baseName).toLowerCase();
  if (SENSITIVE_EXTS.has(ext) || SENSITIVE_BASENAME_RES.some((re) => re.test(baseName))) {
    return { ok: false, relPath: '' };
  }

  if (workspaceRoot) {
    const absRoot = path.resolve(workspaceRoot);
    const resolved = path.resolve(absRoot, cleaned);
    const rel = path.relative(absRoot, resolved);
    if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
      return { ok: false, relPath: '' };
    }
  }

  return { ok: true, relPath: cleaned };
}

function buildRiskTagsForFile(relPath, manifest) {
  if (!manifest || typeof manifest !== 'object') return [];
  const risk = classifyChangedFilesByManifest([relPath], manifest);
  const rules = Array.isArray(risk?.matchedRules) ? risk.matchedRules : [];
  const tags = [];
  for (const r of rules) {
    if (r?.file !== relPath || !r.category) continue;
    const label = RISK_CATEGORY_LABELS[r.category] || r.category;
    if (!tags.includes(label)) tags.push(label);
  }
  return tags;
}

/**
 * Locates up to `maxAnchors` compact `symbol@L<line>` anchors inside `fileContent`.
 * Prefers definition lines over plain reference occurrences.
 */
export function locateSymbolAnchors(fileContent, candidateSymbols = [], { maxAnchors = DEFAULT_MAX_ANCHORS } = {}) {
  if (typeof fileContent !== 'string' || !fileContent || !Array.isArray(candidateSymbols) || candidateSymbols.length === 0) {
    return [];
  }
  const lines = fileContent.split(/\r?\n/);
  const seen = new Set();
  const anchors = [];

  for (const rawSym of candidateSymbols) {
    if (anchors.length >= maxAnchors) break;
    const sym = String(rawSym || '').trim();
    if (sym.length < 4 || sym.length > 64 || seen.has(sym)) continue;
    seen.add(sym);

    const isSelector = sym.startsWith('#') || sym.startsWith('.');
    const idAttr = sym.startsWith('#') ? `id="${sym.slice(1)}"` : '';
    const escaped = escapeRegExp(sym);
    const wordRe = isSelector
      ? new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`)
      : new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`);
    const defRe = isSelector
      ? new RegExp(`(?:^\\s*${escaped}(?:[\\s,{:.\\[]|$)|${idAttr ? escapeRegExp(idAttr) : escaped})`)
      : new RegExp(`\\b(?:export\\s+(?:default\\s+)?(?:async\\s+)?(?:function|const|let|var|class)|function|const|let|var|class)\\s+${escaped}(?![A-Za-z0-9_$])|^\\s*(?:async\\s+)?${escaped}\\s*\\([^)]*\\)\\s*\\{`);

    let firstDefLine = 0;
    let firstRefLine = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const matchesLine = isSelector
        ? (wordRe.test(line) || Boolean(idAttr && line.includes(idAttr)))
        : wordRe.test(line);
      if (!matchesLine) continue;
      if (!/^\s*(?:\/\/|\*|\/\*)/.test(line) && defRe.test(line)) {
        firstDefLine = i + 1;
        break;
      }
      if (!firstRefLine) firstRefLine = i + 1;
    }

    const chosenLine = firstDefLine || firstRefLine;
    if (chosenLine > 0) {
      anchors.push(`${sym}@L${chosenLine}`);
    }
  }

  return anchors;
}

function collectPathCandidates(region) {
  const hits = [];
  const push = (value, index) => {
    if (!value) return;
    hits.push({ value, index: Number(index) || 0 });
  };

  for (const m of region.matchAll(/`([^`\r\n]{2,260})`/g)) {
    const token = m[1].trim();
    if (!token || /\s/.test(token)) continue;
    if (/\.[A-Za-z0-9]{1,12}(?:[#:]|$)/.test(token) || /^file:\/\//i.test(token)) {
      push(token, m.index ?? 0);
    }
  }
  for (const m of region.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    push(m[1], m.index ?? 0);
  }
  for (const m of region.matchAll(/(?:^|[\s(（:：,，、])@([A-Za-z0-9._/-]+\.[A-Za-z0-9]{1,12})(?=$|[\s)）.,;:!?，。；：])/gm)) {
    push(m[1], m.index ?? 0);
  }

  hits.sort((a, b) => a.index - b.index);
  return hits;
}

/**
 * Extracts `[MODIFY]` and `[NEW]` target workspace file paths from a harvested spec Markdown.
 * Scans after `【开发落地清单】` when present, enforces Fail-Closed path sandboxing, and
 * resolves SDD risk tags + symbol line anchors for existing files.
 */
export function extractTargetPathsFromSpec(markdown, { workspaceRoot = '', manifest = null } = {}) {
  if (!markdown || typeof markdown !== 'string' || !workspaceRoot) return [];

  const clean = stripExistingHandoffIndex(markdown);
  const region = sliceActionableRegion(clean);
  const candidateSymbols = extractCandidateSymbols(region);
  const hits = collectPathCandidates(region);
  const absRoot = path.resolve(workspaceRoot);

  const byRelPath = new Map();

  for (const hit of hits) {
    const raw = String(hit.value || '').trim();
    if (!raw || /^(?:https?|mailto|conversation|data|javascript):/i.test(raw)) continue;
    if (/[*<>{}]/.test(raw) || raw.includes('\0')) continue;
    if (!/\.[A-Za-z0-9]{1,12}(?:[#:]|$)/.test(raw)) continue;

    let checked = validateWorkspaceFileSandbox(absRoot, raw);
    if (!checked.ok && checked.reason === 'not_found') {
      const stripped = raw.replace(/^@/, '').replace(/^\.\//, '');
      if (SHORTHAND_PREFIXES.some((p) => stripped.startsWith(p))) {
        const prefixed = validateWorkspaceFileSandbox(absRoot, `tools/gemini-bridge/${stripped}`);
        if (prefixed.ok) checked = prefixed;
      }
    }

    if (checked.ok) {
      if (byRelPath.get(checked.relPath)?.status === 'MODIFY') continue;
      let lineCount = 0;
      let anchors = [];
      if (checked.sizeBytes <= MAX_READ_BYTES) {
        try {
          const content = fs.readFileSync(checked.realPath, 'utf8');
          lineCount = content ? content.split(/\r?\n/).length : 0;
          anchors = locateSymbolAnchors(content, candidateSymbols, { maxAnchors: DEFAULT_MAX_ANCHORS });
        } catch {
          // Non-readable or transient error stays empty
        }
      }
      byRelPath.set(checked.relPath, {
        status: 'MODIFY',
        relPath: checked.relPath,
        lineCount,
        tags: buildRiskTagsForFile(checked.relPath, manifest),
        anchors,
      });
      continue;
    }

    if (checked.reason !== 'not_found') continue;

    const newCheck = isSafeNewRelativePath(absRoot, raw);
    if (!newCheck.ok) continue;
    if (byRelPath.has(newCheck.relPath)) continue;

    const firstSeg = newCheck.relPath.split('/')[0];
    let firstSegIsExistingDir = false;
    if (firstSeg && newCheck.relPath.includes('/')) {
      try {
        firstSegIsExistingDir = fs.statSync(path.join(absRoot, firstSeg)).isDirectory();
      } catch {
        firstSegIsExistingDir = false;
      }
    }
    const lookback = region.slice(Math.max(0, hit.index - 48), hit.index);
    const hasCreateHint = CREATE_SEMANTIC_RE.test(lookback);

    if (!firstSegIsExistingDir && !hasCreateHint) continue;

    byRelPath.set(newCheck.relPath, {
      status: 'NEW',
      relPath: newCheck.relPath,
      lineCount: 0,
      tags: buildRiskTagsForFile(newCheck.relPath, manifest),
      anchors: [],
    });
  }

  return Array.from(byRelPath.values());
}

/**
 * Builds the deterministic `HiGemini Handoff Index` Markdown header prepended to harvested specs.
 */
export function buildHandoffIndexHeader({
  workspaceRoot = '',
  sourceSpecRelPath = '',
  canvasRelPath = '',
  assetRelPaths = [],
  markdown = '',
  manifest,
} = {}) {
  let initialized = false;
  let effectiveManifest = null;
  if (manifest !== undefined) {
    effectiveManifest = manifest;
    initialized = Boolean(manifest && typeof manifest === 'object');
  } else if (workspaceRoot) {
    const loaded = loadWorkspaceSddManifest(workspaceRoot, { checkExistence: false });
    initialized = Boolean(loaded.initialized && loaded.manifest);
    effectiveManifest = initialized ? loaded.manifest : null;
  }

  const targets = workspaceRoot
    ? extractTargetPathsFromSpec(markdown, { workspaceRoot, manifest: effectiveManifest })
    : [];

  const images = Array.isArray(assetRelPaths)
    ? assetRelPaths.map((p) => String(p || '').trim()).filter(Boolean)
    : [];

  const lines = [
    HANDOFF_INDEX_START,
    '## 🧭 HiGemini Handoff Index',
    `- **Source-Spec**: \`${sourceSpecRelPath || '.antigravity/specs/latest-spec.md'}\``,
    '- **Artifacts**:',
    `  - Canvas: ${canvasRelPath ? `\`${canvasRelPath}\`` : '`none`'}`,
    `  - Images: ${images.length > 0 ? images.map((p) => `\`${p}\``).join(', ') : '`none`'}`,
  ];

  if (initialized && effectiveManifest) {
    const archetype = effectiveManifest.archetype || 'general';
    const layerOrder = Array.isArray(effectiveManifest.executionWorkflow?.layerOrder)
      ? effectiveManifest.executionWorkflow.layerOrder.join(' -> ')
      : '';
    const snapshotParts = [`initialized=true`, `archetype=${archetype}`];
    if (layerOrder) snapshotParts.push(`layerOrder=${layerOrder}`);
    lines.push(`- **SDD-Snapshot**: ${snapshotParts.map((p) => `\`${p}\``).join(' | ')}`);

    const gates = Array.isArray(effectiveManifest.executionWorkflow?.verifyCommands)
      ? effectiveManifest.executionWorkflow.verifyCommands.filter(Boolean)
      : [];
    if (gates.length > 0) {
      lines.push(`- **Verify-Gates**: ${gates.map((g) => `\`${g}\``).join(' ; ')}`);
    }
  } else {
    lines.push('- **SDD-Snapshot**: `initialized=false`');
  }

  lines.push('- **Target-Files (Pre-Indexed)**:');
  if (targets.length === 0) {
    lines.push('  - `none`');
  } else {
    for (const item of targets) {
      if (item.status === 'NEW') {
        const tagNote = item.tags.length > 0 ? ` tags: ${item.tags.map((t) => `\`${t}\``).join(', ')}` : '';
        lines.push(`  - \`[NEW]\` \`${item.relPath}\` (do NOT search workspace)${tagNote ? ` —${tagNote}` : ''}`);
      } else {
        const metaParts = [`${item.lineCount} lines`];
        if (item.tags.length > 0) {
          metaParts.push(`tags: ${item.tags.map((t) => `\`${t}\``).join(', ')}`);
        }
        const anchorSuffix = item.anchors.length > 0
          ? ` — anchors: ${item.anchors.map((a) => `\`${a}\``).join(', ')}`
          : '';
        lines.push(`  - \`[MODIFY]\` \`${item.relPath}\` (${metaParts.join(', ')})${anchorSuffix}`);
      }
    }
  }

  lines.push(HANDOFF_INDEX_END);
  return lines.join('\n');
}

/**
 * Idempotently prepends or replaces the `HiGemini Handoff Index` header block in a spec Markdown string.
 */
export function prependOrReplaceHandoffIndex(markdown, indexHeader) {
  const cleanHeader = String(indexHeader || '').trim();
  const body = stripExistingHandoffIndex(markdown).trimStart();
  if (!cleanHeader) return body;
  return body ? `${cleanHeader}\n\n${body}` : `${cleanHeader}\n`;
}
