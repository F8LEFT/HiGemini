import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SDD_BLUEPRINT_PATH = path.resolve(__dirname, '../config/sdd-blueprint.md');

const IGNORED_ENTRIES = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  'dist',
  'build',
  '.next',
  'target',
  '.antigravity',
  'coverage',
  '.cache',
  'out',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.DS_Store',
]);

const SUBPACKAGE_CANDIDATE_ROOTS = ['packages', 'apps', 'tools', 'services'];
const DIRECT_SUBPACKAGE_DIRS = ['frontend', 'backend', 'quant', 'core', 'api', 'web', 'mobile', 'server', 'client'];
const MAX_DIR_ENTRIES_PER_LEVEL = 24;
const MAX_DEP_NAMES = 18;
const MAX_SCRIPT_ENTRIES = 18;
const MAX_MAKEFILE_TARGETS = 20;

function readTextSafe(filePath, maxBytes = 64 * 1024) {
  try {
    if (!fs.existsSync(filePath)) return '';
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return '';
    const raw = fs.readFileSync(filePath, 'utf8');
    return raw.length > maxBytes ? raw.slice(0, maxBytes) : raw;
  } catch {
    return '';
  }
}

function readJsonSafeLocal(filePath) {
  const raw = readTextSafe(filePath);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function listVisibleEntries(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => !IGNORED_ENTRIES.has(entry.name))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
  } catch {
    return [];
  }
}

function parsePackageJsonSummary(pkgPath, relLabel) {
  const pkg = readJsonSafeLocal(pkgPath);
  if (!pkg || typeof pkg !== 'object') return null;
  const scripts = pkg.scripts && typeof pkg.scripts === 'object'
    ? Object.entries(pkg.scripts).slice(0, MAX_SCRIPT_ENTRIES).map(([k, v]) => `${k}: ${String(v).slice(0, 60)}`)
    : [];
  const deps = pkg.dependencies && typeof pkg.dependencies === 'object'
    ? Object.keys(pkg.dependencies).slice(0, MAX_DEP_NAMES)
    : [];
  const devDeps = pkg.devDependencies && typeof pkg.devDependencies === 'object'
    ? Object.keys(pkg.devDependencies).slice(0, MAX_DEP_NAMES)
    : [];
  return {
    path: relLabel,
    name: typeof pkg.name === 'string' ? pkg.name : '',
    type: typeof pkg.type === 'string' ? pkg.type : '',
    scripts,
    dependencies: deps,
    devDependencies: devDeps,
  };
}

function parsePyprojectSummary(tomlPath, relLabel) {
  const raw = readTextSafe(tomlPath);
  if (!raw) return null;
  const nameMatch = raw.match(/^\s*name\s*=\s*["']([^"']+)["']/m);
  const tools = [];
  for (const m of raw.matchAll(/^\[tool\.([a-zA-Z0-9_-]+)/gm)) {
    if (!tools.includes(m[1])) tools.push(m[1]);
  }
  const deps = [];
  const depsBlock = raw.match(/dependencies\s*=\s*\[([\s\S]*?)\]/m);
  if (depsBlock) {
    for (const m of depsBlock[1].matchAll(/["']([a-zA-Z0-9_.-]+)/g)) {
      if (!deps.includes(m[1]) && deps.length < MAX_DEP_NAMES) deps.push(m[1]);
    }
  }
  return {
    path: relLabel,
    name: nameMatch ? nameMatch[1] : '',
    tools: tools.slice(0, 12),
    dependencies: deps,
  };
}

function parseMakefileTargets(makefilePath) {
  const raw = readTextSafe(makefilePath);
  if (!raw) return [];
  const targets = [];
  const seen = new Set();
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^([a-zA-Z0-9_.-]+)\s*:(?!=)/);
    if (!m) continue;
    const name = m[1];
    if (name.startsWith('.') || seen.has(name)) continue;
    seen.add(name);
    targets.push(name);
    if (targets.length >= MAX_MAKEFILE_TARGETS) break;
  }
  return targets;
}

function parseWorkflowSummaries(rootDir) {
  const wfDir = path.join(rootDir, '.github', 'workflows');
  if (!fs.existsSync(wfDir)) return [];
  const out = [];
  for (const entry of listVisibleEntries(wfDir)) {
    if (!entry.isFile() || !/\.ya?ml$/i.test(entry.name)) continue;
    const raw = readTextSafe(path.join(wfDir, entry.name));
    const jobs = [];
    const lines = raw.split(/\r?\n/);
    let inJobs = false;
    for (const line of lines) {
      if (/^jobs\s*:/.test(line)) {
        inJobs = true;
        continue;
      }
      if (inJobs) {
        if (/^\S/.test(line)) break;
        const m = line.match(/^  ([a-zA-Z0-9_-]+)\s*:/);
        if (m && !jobs.includes(m[1])) jobs.push(m[1]);
      }
    }
    out.push({
      file: `.github/workflows/${entry.name}`,
      jobs: jobs.slice(0, 10),
    });
  }
  return out;
}

function discoverSubpackageDirs(rootDir) {
  const found = [];
  const seen = new Set();
  const add = (rel) => {
    const normalized = rel.split(path.sep).join('/');
    if (!seen.has(normalized) && fs.existsSync(path.join(rootDir, rel))) {
      seen.add(normalized);
      found.push(normalized);
    }
  };
  for (const direct of DIRECT_SUBPACKAGE_DIRS) {
    if (fs.existsSync(path.join(rootDir, direct)) && fs.statSync(path.join(rootDir, direct)).isDirectory()) {
      add(direct);
    }
  }
  for (const parent of SUBPACKAGE_CANDIDATE_ROOTS) {
    const parentAbs = path.join(rootDir, parent);
    if (!fs.existsSync(parentAbs) || !fs.statSync(parentAbs).isDirectory()) continue;
    for (const child of listVisibleEntries(parentAbs).slice(0, 12)) {
      if (child.isDirectory()) add(path.join(parent, child.name));
    }
  }
  return found.slice(0, 12);
}

function detectGovernanceAssets(rootDir) {
  const docsDir = path.join(rootDir, 'docs');
  const docsFiles = fs.existsSync(docsDir)
    ? listVisibleEntries(docsDir)
        .filter((e) => e.isFile() && /\.md$/i.test(e.name))
        .slice(0, 12)
        .map((e) => `docs/${e.name}`)
    : [];
  const skillsDir = path.join(rootDir, '.agents', 'skills');
  const skills = fs.existsSync(skillsDir)
    ? listVisibleEntries(skillsDir)
        .filter((e) => e.isDirectory())
        .slice(0, 12)
        .map((e) => e.name)
    : [];
  return {
    hasAgentsMd: fs.existsSync(path.join(rootDir, 'AGENTS.md')),
    hasSddManifest: fs.existsSync(path.join(rootDir, '.agents', 'sdd-manifest.json')),
    hasSpecsDir: fs.existsSync(path.join(rootDir, 'specs')),
    hasContractsDir: fs.existsSync(path.join(rootDir, 'contracts')),
    hasEnvExample: fs.existsSync(path.join(rootDir, '.env.example')),
    docsFiles,
    skills,
  };
}

function truncateFingerprint(markdown, maxChars) {
  const limit = Number.isFinite(maxChars) && maxChars > 200 ? Math.floor(maxChars) : 2800;
  if (markdown.length <= limit) return markdown;
  const suffix = '\n\n*(…指纹已按字符上限截断…)*\n';
  return markdown.slice(0, Math.max(0, limit - suffix.length)).trimEnd() + suffix;
}

/**
 * Generates a lightweight zero-quota repository fingerprint (`< 3000` chars)
 * for Pass 1 SDD Blueprint compilation in Gemini Web.
 */
export function inspectWorkspaceRepo(workspaceRoot, { maxChars = 2800 } = {}) {
  const root = workspaceRoot ? path.resolve(workspaceRoot) : '';
  const projectName = root ? path.basename(root) : 'workspace';

  if (!root || !fs.existsSync(root)) {
    const md = `# Repository Fingerprint: ${projectName}\n\n- **Status**: Greenfield Workspace (directory missing or empty)\n`;
    return {
      workspaceRoot: root,
      projectName,
      isGreenfield: true,
      topLevelEntries: [],
      treeLines: [],
      packages: [],
      pythonProjects: [],
      makefileTargets: [],
      workflows: [],
      governance: detectGovernanceAssets(root || '/nonexistent'),
      fingerprintMarkdown: truncateFingerprint(md, maxChars),
    };
  }

  const topEntries = listVisibleEntries(root);
  const isGreenfield = topEntries.length === 0;
  const topLevelEntries = topEntries
    .slice(0, MAX_DIR_ENTRIES_PER_LEVEL)
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));

  const treeLines = [];
  for (const entry of topEntries.slice(0, MAX_DIR_ENTRIES_PER_LEVEL)) {
    if (entry.isDirectory()) {
      treeLines.push(`- \`${entry.name}/\``);
      const children = listVisibleEntries(path.join(root, entry.name)).slice(0, 12);
      if (children.length > 0) {
        const preview = children.map((c) => (c.isDirectory() ? `${c.name}/` : c.name)).join(', ');
        treeLines.push(`  - ${preview}`);
      }
    } else {
      treeLines.push(`- \`${entry.name}\``);
    }
  }

  const packages = [];
  const pythonProjects = [];

  const rootPkg = parsePackageJsonSummary(path.join(root, 'package.json'), 'package.json');
  if (rootPkg) packages.push(rootPkg);
  const rootPy = parsePyprojectSummary(path.join(root, 'pyproject.toml'), 'pyproject.toml');
  if (rootPy) pythonProjects.push(rootPy);

  for (const sub of discoverSubpackageDirs(root)) {
    const pkg = parsePackageJsonSummary(path.join(root, sub, 'package.json'), `${sub}/package.json`);
    if (pkg) packages.push(pkg);
    const py = parsePyprojectSummary(path.join(root, sub, 'pyproject.toml'), `${sub}/pyproject.toml`);
    if (py) pythonProjects.push(py);
  }

  const makefileTargets = parseMakefileTargets(path.join(root, 'Makefile'));
  const workflows = parseWorkflowSummaries(root);
  const governance = detectGovernanceAssets(root);

  const lines = [
    `# Repository Fingerprint: ${projectName}`,
    '',
  ];

  if (isGreenfield) {
    lines.push('- **Status**: Greenfield Workspace (no source files detected yet)');
  } else {
    lines.push(`- **Status**: Existing Workspace (${topEntries.length} top-level entries)`);
    lines.push('');
    lines.push('## Directory Structure (Depth ≤ 2)');
    lines.push(...treeLines);
  }

  if (packages.length > 0) {
    lines.push('');
    lines.push('## Node / JS Packages');
    for (const p of packages) {
      lines.push(`### \`${p.path}\`${p.name ? ` (${p.name})` : ''}`);
      if (p.scripts.length > 0) lines.push(`- Scripts: ${p.scripts.map((s) => `\`${s}\``).join('; ')}`);
      if (p.dependencies.length > 0) lines.push(`- Deps: ${p.dependencies.join(', ')}`);
      if (p.devDependencies.length > 0) lines.push(`- DevDeps: ${p.devDependencies.join(', ')}`);
    }
  }

  if (pythonProjects.length > 0) {
    lines.push('');
    lines.push('## Python Projects');
    for (const py of pythonProjects) {
      lines.push(`### \`${py.path}\`${py.name ? ` (${py.name})` : ''}`);
      if (py.tools.length > 0) lines.push(`- Tools: ${py.tools.join(', ')}`);
      if (py.dependencies.length > 0) lines.push(`- Deps: ${py.dependencies.join(', ')}`);
    }
  }

  if (makefileTargets.length > 0) {
    lines.push('');
    lines.push(`## Makefile Targets\n- ${makefileTargets.map((t) => `\`${t}\``).join(', ')}`);
  }

  if (workflows.length > 0) {
    lines.push('');
    lines.push('## CI Workflows');
    for (const wf of workflows) {
      lines.push(`- \`${wf.file}\`${wf.jobs.length > 0 ? ` (jobs: ${wf.jobs.join(', ')})` : ''}`);
    }
  }

  lines.push('');
  lines.push('## Existing Governance Assets');
  lines.push(`- AGENTS.md: ${governance.hasAgentsMd ? 'yes' : 'no'}`);
  lines.push(`- .agents/sdd-manifest.json: ${governance.hasSddManifest ? 'yes' : 'no'}`);
  lines.push(`- specs/: ${governance.hasSpecsDir ? 'yes' : 'no'} | contracts/: ${governance.hasContractsDir ? 'yes' : 'no'} | .env.example: ${governance.hasEnvExample ? 'yes' : 'no'}`);
  if (governance.docsFiles.length > 0) lines.push(`- docs/: ${governance.docsFiles.join(', ')}`);
  if (governance.skills.length > 0) lines.push(`- .agents/skills/: ${governance.skills.join(', ')}`);

  const fingerprintMarkdown = truncateFingerprint(lines.join('\n') + '\n', maxChars);

  return {
    workspaceRoot: root,
    projectName,
    isGreenfield,
    topLevelEntries,
    treeLines,
    packages,
    pythonProjects,
    makefileTargets,
    workflows,
    governance,
    fingerprintMarkdown,
  };
}

/**
 * Packages the workspace fingerprint together with the built-in SDD Meta-Blueprint
 * for Pass 1 interactive constitution compilation in Gemini Web.
 */
export function buildSddInitPayload(workspaceRoot, options = {}) {
  const blueprintPath = options.blueprintPath || SDD_BLUEPRINT_PATH;
  const blueprintMarkdown = readTextSafe(blueprintPath, 128 * 1024);
  const fingerprint = inspectWorkspaceRepo(workspaceRoot, {
    maxChars: options.maxChars ?? 2800,
  });

  return {
    projectName: fingerprint.projectName,
    isGreenfield: fingerprint.isGreenfield,
    blueprintFilename: path.basename(blueprintPath),
    blueprintAvailable: blueprintMarkdown.length > 0,
    blueprintSize: Buffer.byteLength(blueprintMarkdown, 'utf8'),
    blueprintMarkdown,
    fingerprintFilename: 'repo-fingerprint.md',
    fingerprintSize: Buffer.byteLength(fingerprint.fingerprintMarkdown, 'utf8'),
    fingerprintMarkdown: fingerprint.fingerprintMarkdown,
    fingerprint,
  };
}

export const SDD_INIT_RECOMMENDED_PROMPT =
  '请结合附件中的元宪章蓝图与仓库嗅探指纹，先按 Pass 1 给出本项目的架构槽位推断、文件裁剪建议以及需要我确认的几个关键问题。';

/**
 * Merges the built-in SDD Meta-Blueprint and current workspace fingerprint into a temporary
 * Markdown attachment under `~/.gemini/hi-gemini/tmp/` without touching the workspace.
 */
function resolveSddInitTmpDir(explicitTmpDir) {
  if (typeof explicitTmpDir === 'string' && explicitTmpDir.trim()) {
    return path.resolve(explicitTmpDir.trim());
  }
  const globalDir = process.env.HI_GEMINI_GLOBAL_DIR
    ? path.resolve(process.env.HI_GEMINI_GLOBAL_DIR)
    : path.join(os.homedir(), '.gemini', 'hi-gemini');
  return path.join(globalDir, 'tmp');
}

export function createSddInitAttachmentFile(workspaceRoot, options = {}) {
  const payload = buildSddInitPayload(workspaceRoot, options);
  const tmpDir = resolveSddInitTmpDir(options.tmpDir);
  fs.mkdirSync(tmpDir, { recursive: true });
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const filename = `sdd-init-context-${now}.md`;
  const filePath = path.join(tmpDir, filename);

  const sections = [
    `# SDD 宪章初始化上下文：${payload.projectName}`,
    '',
    '## 第一部分：仓库嗅探指纹（repo-fingerprint.md）',
    '',
    payload.fingerprintMarkdown.trim(),
    '',
    '---',
    '',
    '## 第二部分：元宪章配置蓝图（sdd-blueprint.md）',
    '',
    payload.blueprintMarkdown.trim(),
    '',
  ];
  const body = sections.join('\n');
  fs.writeFileSync(filePath, body, 'utf8');
  const buf = Buffer.from(body, 'utf8');

  return {
    filePath,
    filename,
    name: filename,
    mimeType: 'text/markdown',
    size: buf.byteLength,
    base64: buf.toString('base64'),
    isImage: false,
    isVideo: false,
    isGreenfield: payload.isGreenfield,
    projectName: payload.projectName,
    recommendedPrompt: SDD_INIT_RECOMMENDED_PROMPT,
  };
}
