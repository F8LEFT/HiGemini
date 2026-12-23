import fs from 'node:fs';
import path from 'node:path';

export const SDD_MANIFEST_SCHEMA_VERSION = '1.0';
export const SDD_MANIFEST_REL_PATH = '.agents/sdd-manifest.json';

export const VALID_ARCHETYPES = Object.freeze([
  'fullstack-app',
  'backend-or-data',
  'plugin-or-cli',
  'library-sdk',
]);

export const VALID_PROTOTYPE_CARRIERS = Object.freeze([
  'none',
  'gemini-canvas',
  'app-route',
  'canvas-and-route',
]);

const SENSITIVE_BASENAME_RE =
  /^(?:\.env(?:[.*?].*)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx|.*\.jks|.*\.kdbx|id_rsa(?:\..+)?|id_ed25519(?:\..+)?|credentials(?:\..+)?|.*secret.*)$/i;

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:(?:\/|$)/;
const PROTOCOL_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const PARTNER_SKILL_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_PARTNER_SKILL_LEN = 64;

/**
 * Validates and normalizes a Gemini Partner Skill identifier.
 * Strips optional leading `@` and/or `user:`, enforces strict lowercase slug
 * format (`/^[a-z0-9]+(?:-[a-z0-9]+)*$/`, length <= 64), and fails closed (`null`)
 * on invalid values without silently lowercasing uppercase input.
 */
export function normalizePartnerSkillName(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .replace(/^@+/, '')
    .replace(/^user:/i, '')
    .replace(/^@+/, '')
    .trim();
  if (!cleaned || cleaned.length > MAX_PARTNER_SKILL_LEN) return null;
  if (!PARTNER_SKILL_RE.test(cleaned)) return null;
  return cleaned;
}

const RISK_CATEGORIES = Object.freeze([
  { key: 'l4Constitution', flag: 'touchesL4Constitution' },
  { key: 'pureCoreDomain', flag: 'touchesPureCore' },
  { key: 'contracts', flag: 'touchesContracts' },
  { key: 'migrations', flag: 'touchesMigrations' },
]);

function normalizeStringArray(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Validates and normalizes a workspace-relative POSIX path or glob pattern.
 * Fails closed on absolute paths, protocol URIs, `..` traversal, control chars,
 * and sensitive credential/env filenames.
 */
export function sanitizeManifestRelPath(rawPath, { allowGlob = false } = {}) {
  if (typeof rawPath !== 'string') {
    return { ok: false, path: '', reason: 'non_string' };
  }
  let normalized = rawPath.trim();
  if (!normalized) {
    return { ok: false, path: '', reason: 'empty' };
  }
  if (CONTROL_CHAR_RE.test(normalized)) {
    return { ok: false, path: '', reason: 'control_char' };
  }
  if (PROTOCOL_RE.test(normalized)) {
    return { ok: false, path: '', reason: 'protocol_uri' };
  }

  normalized = normalized.replace(/\\/g, '/');
  if (normalized.startsWith('/') || WINDOWS_DRIVE_RE.test(normalized)) {
    return { ok: false, path: '', reason: 'absolute_path' };
  }

  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  normalized = normalized.replace(/\/{2,}/g, '/');
  if (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  if (!normalized || normalized === '.') {
    return { ok: false, path: '', reason: 'empty' };
  }

  if (!allowGlob && /[*?]/.test(normalized)) {
    return { ok: false, path: '', reason: 'glob_disallowed' };
  }

  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '..') {
      return { ok: false, path: '', reason: 'path_traversal' };
    }
    if (seg !== '.' && SENSITIVE_BASENAME_RE.test(seg)) {
      return { ok: false, path: '', reason: 'sensitive_path' };
    }
  }

  const clean = segments.filter((s) => s !== '.').join('/');
  if (!clean) {
    return { ok: false, path: '', reason: 'empty' };
  }

  return { ok: true, path: clean, reason: '' };
}

function defaultFileExists(workspaceRoot, relPath) {
  if (!workspaceRoot) return true;
  const root = path.resolve(workspaceRoot);
  const abs = path.resolve(root, relPath);
  const relBack = path.relative(root, abs);
  if (!relBack || relBack.startsWith('..') || path.isAbsolute(relBack)) {
    return false;
  }
  try {
    return fs.existsSync(abs);
  } catch {
    return false;
  }
}

function sanitizePathList(rawList, { allowGlob, warnings, fieldLabel, checkExistence = false, workspaceRoot = '', fileExists = null }) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  const existsFn = typeof fileExists === 'function' ? fileExists : defaultFileExists;

  for (const raw of rawList) {
    const res = sanitizeManifestRelPath(raw, { allowGlob });
    if (!res.ok) {
      warnings.push(`Stripped unsafe or invalid path in ${fieldLabel}: "${String(raw)}" (${res.reason})`);
      continue;
    }
    if (checkExistence && !allowGlob && workspaceRoot) {
      if (!existsFn(workspaceRoot, res.path)) {
        warnings.push(`Filtered missing file in ${fieldLabel}: "${res.path}"`);
        continue;
      }
    }
    if (!seen.has(res.path)) {
      seen.add(res.path);
      out.push(res.path);
    }
  }
  return out;
}

/**
 * Validates and normalizes a raw `.agents/sdd-manifest.json` object (Schema v1.0).
 * Never throws on malformed input; returns `{ valid, manifest, warnings, errors }`.
 */
export function validateAndNormalizeSddManifest(rawJson, options = {}) {
  const { workspaceRoot = '', checkExistence = false, fileExists = null } = options;
  const warnings = [];
  const errors = [];

  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    errors.push('Manifest must be a JSON object.');
    return { valid: false, manifest: null, warnings, errors };
  }

  const schemaVersion = typeof rawJson.schemaVersion === 'string' ? rawJson.schemaVersion.trim() : '';
  if (schemaVersion !== SDD_MANIFEST_SCHEMA_VERSION) {
    errors.push(`Unsupported or missing schemaVersion: expected "${SDD_MANIFEST_SCHEMA_VERSION}", got "${schemaVersion || '(empty)'}".`);
  }

  const projectName = typeof rawJson.projectName === 'string' ? rawJson.projectName.trim() : '';
  if (!projectName) {
    errors.push('Missing required non-empty field: projectName.');
  }

  const archetype = typeof rawJson.archetype === 'string' ? rawJson.archetype.trim() : '';
  if (!VALID_ARCHETYPES.includes(archetype)) {
    errors.push(`Invalid archetype "${archetype || '(empty)'}". Expected one of: ${VALID_ARCHETYPES.join(', ')}.`);
  }

  if (errors.length > 0) {
    return { valid: false, manifest: null, warnings, errors };
  }

  const stackSummary = typeof rawJson.stackSummary === 'string' ? rawJson.stackSummary.trim() : '';

  // --- partnerSkill (optional) ---
  let partnerSkill = null;
  if (rawJson.partnerSkill !== undefined && rawJson.partnerSkill !== null) {
    if (typeof rawJson.partnerSkill === 'string' && rawJson.partnerSkill.trim() === '') {
      partnerSkill = null;
    } else {
      const normalizedSkill = normalizePartnerSkillName(rawJson.partnerSkill);
      if (normalizedSkill) {
        partnerSkill = normalizedSkill;
      } else {
        warnings.push(
          `Ignored invalid partnerSkill "${String(rawJson.partnerSkill)}" (expected lowercase slug /^[a-z0-9]+(?:-[a-z0-9]+)*$/, <= ${MAX_PARTNER_SKILL_LEN} chars).`
        );
      }
    }
  }

  // --- uiPrototype ---
  const rawUi = rawJson.uiPrototype && typeof rawJson.uiPrototype === 'object' && !Array.isArray(rawJson.uiPrototype)
    ? rawJson.uiPrototype
    : {};
  const uiEnabled = rawUi.enabled === true;
  let carrier = typeof rawUi.carrier === 'string' ? rawUi.carrier.trim() : (uiEnabled ? 'gemini-canvas' : 'none');
  if (!VALID_PROTOTYPE_CARRIERS.includes(carrier)) {
    warnings.push(`Unknown uiPrototype.carrier "${carrier}", normalized to "${uiEnabled ? 'gemini-canvas' : 'none'}".`);
    carrier = uiEnabled ? 'gemini-canvas' : 'none';
  }
  let routePattern = typeof rawUi.routePattern === 'string' && rawUi.routePattern.trim()
    ? rawUi.routePattern.trim()
    : null;
  if (!uiEnabled) {
    if (carrier !== 'none') {
      warnings.push(`uiPrototype.enabled is false; forced uiPrototype.carrier from "${carrier}" to "none".`);
      carrier = 'none';
    }
    if (routePattern !== null) {
      warnings.push('uiPrototype.enabled is false; cleared uiPrototype.routePattern.');
      routePattern = null;
    }
  } else if (routePattern) {
    const cleanRoute = sanitizeManifestRelPath(routePattern, { allowGlob: true });
    if (!cleanRoute.ok) {
      warnings.push(`Stripped unsafe uiPrototype.routePattern: "${routePattern}" (${cleanRoute.reason}).`);
      routePattern = null;
    } else {
      routePattern = cleanRoute.path;
    }
  }

  const uiPrototype = {
    enabled: uiEnabled,
    carrier,
    routePattern,
    viewports: normalizeStringArray(rawUi.viewports),
    requiredStates: normalizeStringArray(rawUi.requiredStates),
    designTokensSummary: typeof rawUi.designTokensSummary === 'string' ? rawUi.designTokensSummary.trim() : '',
    antiPatterns: normalizeStringArray(rawUi.antiPatterns),
  };

  // --- contextBundles ---
  const rawBundles = rawJson.contextBundles && typeof rawJson.contextBundles === 'object' && !Array.isArray(rawJson.contextBundles)
    ? rawJson.contextBundles
    : {};
  const contextBundles = {};
  for (const [bundleKey, entry] of Object.entries(rawBundles)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      warnings.push(`Ignored invalid contextBundles.${bundleKey} entry.`);
      continue;
    }
    const files = sanitizePathList(entry.files, {
      allowGlob: false,
      warnings,
      fieldLabel: `contextBundles.${bundleKey}.files`,
      checkExistence,
      workspaceRoot,
      fileExists,
    });
    if (!uiEnabled && bundleKey === 'design' && files.length === 0) {
      continue;
    }
    if (files.length === 0) {
      warnings.push(`Dropped empty contextBundles.${bundleKey} capsule (no valid existing files).`);
      continue;
    }
    const label = typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : bundleKey;
    contextBundles[bundleKey] = {
      label,
      files,
      defaultForPresets: normalizeStringArray(entry.defaultForPresets),
    };
  }

  // --- monitoredPaths ---
  const rawMonitored = rawJson.monitoredPaths && typeof rawJson.monitoredPaths === 'object' && !Array.isArray(rawJson.monitoredPaths)
    ? rawJson.monitoredPaths
    : {};
  const monitoredPaths = {
    l4Constitution: sanitizePathList(rawMonitored.l4Constitution, {
      allowGlob: true,
      warnings,
      fieldLabel: 'monitoredPaths.l4Constitution',
    }),
    pureCoreDomain: sanitizePathList(rawMonitored.pureCoreDomain, {
      allowGlob: true,
      warnings,
      fieldLabel: 'monitoredPaths.pureCoreDomain',
    }),
    contracts: sanitizePathList(rawMonitored.contracts, {
      allowGlob: true,
      warnings,
      fieldLabel: 'monitoredPaths.contracts',
    }),
    migrations: sanitizePathList(rawMonitored.migrations, {
      allowGlob: true,
      warnings,
      fieldLabel: 'monitoredPaths.migrations',
    }),
  };

  // --- monitoredKeywords ---
  const rawKeywords = rawJson.monitoredKeywords && typeof rawJson.monitoredKeywords === 'object' && !Array.isArray(rawJson.monitoredKeywords)
    ? rawJson.monitoredKeywords
    : {};
  const monitoredKeywords = {
    domainRedLines: normalizeStringArray(rawKeywords.domainRedLines),
    l3L4Escalation: normalizeStringArray(rawKeywords.l3L4Escalation),
    gateCommands: normalizeStringArray(rawKeywords.gateCommands),
  };

  // --- executionWorkflow ---
  const rawWorkflow = rawJson.executionWorkflow && typeof rawJson.executionWorkflow === 'object' && !Array.isArray(rawJson.executionWorkflow)
    ? rawJson.executionWorkflow
    : {};
  const executionWorkflow = {
    layerOrder: normalizeStringArray(rawWorkflow.layerOrder),
    contractSyncCmd: typeof rawWorkflow.contractSyncCmd === 'string' && rawWorkflow.contractSyncCmd.trim()
      ? rawWorkflow.contractSyncCmd.trim()
      : null,
    verifyCommands: normalizeStringArray(rawWorkflow.verifyCommands),
  };

  return {
    valid: true,
    manifest: {
      schemaVersion: SDD_MANIFEST_SCHEMA_VERSION,
      projectName,
      archetype,
      stackSummary,
      partnerSkill,
      contextBundles,
      monitoredPaths,
      monitoredKeywords,
      uiPrototype,
      executionWorkflow,
    },
    warnings,
    errors,
  };
}

/**
 * Loads and validates `<workspaceRoot>/.agents/sdd-manifest.json`.
 * Gracefully returns `{ initialized: false, manifest: null }` for non-SDD workspaces.
 */
export function loadWorkspaceSddManifest(workspaceRoot, options = {}) {
  const root = workspaceRoot ? path.resolve(workspaceRoot) : '';
  const manifestPath = root ? path.join(root, '.agents', 'sdd-manifest.json') : '';
  if (!root || !manifestPath || !fs.existsSync(manifestPath)) {
    return {
      initialized: false,
      manifestPath,
      valid: false,
      manifest: null,
      warnings: [],
      errors: [],
    };
  }

  let parsed;
  try {
    const raw = fs.readFileSync(manifestPath, 'utf8');
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      initialized: false,
      manifestPath,
      valid: false,
      manifest: null,
      warnings: [],
      errors: [`Failed to parse ${SDD_MANIFEST_REL_PATH}: ${err?.message || String(err)}`],
    };
  }

  const checkExistence = options.checkExistence ?? true;
  const result = validateAndNormalizeSddManifest(parsed, {
    workspaceRoot: root,
    checkExistence,
    fileExists: options.fileExists,
  });

  return {
    initialized: Boolean(result.valid && result.manifest),
    manifestPath,
    ...result,
  };
}

function escapeRegexChar(ch) {
  return ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

/**
 * Lightweight zero-dependency POSIX glob matcher supporting `*`, `**`, `**/`, `/**`, and `?`.
 */
export function matchGlobPattern(filePath, pattern) {
  const cleanFile = sanitizeManifestRelPath(filePath, { allowGlob: false });
  const cleanPat = sanitizeManifestRelPath(pattern, { allowGlob: true });
  if (!cleanFile.ok || !cleanPat.ok) return false;

  const target = cleanFile.path;
  const pat = cleanPat.path;
  let reStr = '^';
  for (let i = 0; i < pat.length; i += 1) {
    const ch = pat[i];
    if (ch === '*') {
      if (pat[i + 1] === '*') {
        if (pat[i + 2] === '/') {
          reStr += '(?:.*/)?';
          i += 2;
        } else {
          reStr += '.*';
          i += 1;
        }
      } else {
        reStr += '[^/]*';
      }
    } else if (ch === '?') {
      reStr += '[^/]';
    } else {
      reStr += escapeRegexChar(ch);
    }
  }
  reStr += '$';
  return new RegExp(reStr).test(target);
}

/**
 * Classifies changed Git workspace paths against `manifest.monitoredPaths`.
 */
export function classifyChangedFilesByManifest(changedFiles, manifest) {
  const empty = {
    touchesL4Constitution: false,
    touchesPureCore: false,
    touchesContracts: false,
    touchesMigrations: false,
    matchedRules: [],
  };
  if (!Array.isArray(changedFiles) || changedFiles.length === 0 || !manifest?.monitoredPaths) {
    return empty;
  }

  const result = { ...empty, matchedRules: [] };
  const seenMatches = new Set();

  for (const rawFile of changedFiles) {
    const candidate = typeof rawFile === 'string'
      ? rawFile
      : (rawFile?.relPath || rawFile?.path || '');
    const cleanFile = sanitizeManifestRelPath(candidate, { allowGlob: false });
    if (!cleanFile.ok) continue;

    for (const { key, flag } of RISK_CATEGORIES) {
      const patterns = manifest.monitoredPaths[key];
      if (!Array.isArray(patterns) || patterns.length === 0) continue;
      for (const pattern of patterns) {
        if (matchGlobPattern(cleanFile.path, pattern)) {
          result[flag] = true;
          const sig = `${key}|${pattern}|${cleanFile.path}`;
          if (!seenMatches.has(sig)) {
            seenMatches.add(sig);
            result.matchedRules.push({
              category: key,
              pattern,
              file: cleanFile.path,
            });
          }
          break;
        }
      }
    }
  }

  return result;
}
