import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { probeCdp } from './mode-resolver.mjs';

const execFileAsync = promisify(execFile);

export const HI_GEMINI_SCRIPT_MARKER = '# Hi Gemini Launcher';
export const HI_GEMINI_PLIST_KEY = 'HiGeminiGenerated';
export const MAX_WRAPPER_BUNDLE_BYTES = 2 * 1024 * 1024;
export const MAX_LAUNCHER_SCRIPT_BYTES = 64 * 1024;
export const DEFAULT_LAUNCHER_APP_NAME = 'Antigravity (Hi Gemini)';

/**
 * Detects the default Antigravity application path on the current OS.
 */
export function detectHostAppPath(platform = process.platform) {
  if (platform === 'darwin') {
    const candidates = [
      '/Applications/Antigravity.app',
      path.join(os.homedir(), 'Applications', 'Antigravity.app'),
    ];
    return candidates.find((p) => fs.existsSync(p)) || '/Applications/Antigravity.app';
  }
  if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const candidates = [
      path.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'),
      path.join(pf, 'Antigravity', 'Antigravity.exe'),
    ];
    return candidates.find((p) => fs.existsSync(p)) || candidates[0];
  }
  return '/usr/bin/antigravity';
}

function unquoteShellValue(raw) {
  const s = String(raw || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function escapeShellDoubleQuoted(value) {
  return String(value || '').replace(/(["\\$`])/g, '\\$1');
}

function escapeXml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Ensures NO_PROXY / no_proxy include localhost,127.0.0.1,::1 whenever proxy vars are set,
 * so local CDP loopback calls never get routed through an HTTP proxy.
 */
export function ensureLocalNoProxy(envVars = []) {
  const list = Array.isArray(envVars)
    ? envVars.filter((e) => e && e.key).map((e) => ({ key: String(e.key).trim(), value: String(e.value ?? '') }))
    : [];

  const hasProxy = list.some((e) => /^(HTTP_PROXY|HTTPS_PROXY|ALL_PROXY)$/i.test(e.key) && e.value.trim().length > 0);
  if (!hasProxy) return list;

  const requiredHosts = ['localhost', '127.0.0.1', '::1'];
  for (const key of ['NO_PROXY', 'no_proxy']) {
    const existing = list.find((e) => e.key === key);
    if (!existing) {
      list.push({ key, value: requiredHosts.join(',') });
    } else {
      const tokens = existing.value.split(',').map((t) => t.trim()).filter(Boolean);
      for (const h of requiredHosts) {
        if (!tokens.includes(h)) tokens.push(h);
      }
      existing.value = tokens.join(',');
    }
  }
  return list;
}

/**
 * Parses an existing macOS `.app` launcher bundle (e.g., Antigravity (No-TUN).app)
 * or shell launcher script to preserve its `--env` variables, host app path, and extra args.
 */
export function parseExistingLauncher(launcherPath) {
  if (!launcherPath || !fs.existsSync(launcherPath)) {
    throw new Error(`启动器路径不存在: ${launcherPath}`);
  }

  let scriptPath = launcherPath;
  const stat = fs.statSync(launcherPath);
  if (stat.isDirectory()) {
    const macOsDir = path.join(launcherPath, 'Contents', 'MacOS');
    const plistPath = path.join(launcherPath, 'Contents', 'Info.plist');
    let execName = 'launcher';
    if (fs.existsSync(plistPath)) {
      const plist = fs.readFileSync(plistPath, 'utf8');
      const m = plist.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/);
      if (m && m[1]) execName = m[1].trim();
    }
    scriptPath = path.join(macOsDir, execName);
    if (!fs.existsSync(scriptPath) && fs.existsSync(macOsDir)) {
      const entries = fs.readdirSync(macOsDir);
      if (entries.length > 0) scriptPath = path.join(macOsDir, entries[0]);
    }
  }

  if (!fs.existsSync(scriptPath)) {
    throw new Error(`未找到启动脚本: ${scriptPath}`);
  }

  const content = fs.readFileSync(scriptPath, 'utf8');
  // Join backslash-continued lines for reliable parsing
  const normalized = content.replace(/\\\r?\n/g, ' ');

  let hostAppPath = '';
  const appMatch = normalized.match(/open\s+-a\s+("([^"]+)"|'([^']+)'|(\S+))/);
  if (appMatch) {
    hostAppPath = appMatch[2] || appMatch[3] || appMatch[4] || '';
  }

  const envVars = [];
  const envRe = /--env\s+([A-Za-z_][A-Za-z0-9_]*)=("([^"]*)"|'([^']*)'|(\S+))/g;
  let envMatch;
  while ((envMatch = envRe.exec(normalized)) !== null) {
    envVars.push({
      key: envMatch[1],
      value: envMatch[3] ?? envMatch[4] ?? envMatch[5] ?? '',
    });
  }

  let debugPort = null;
  const extraArgs = [];
  const argsIdx = normalized.indexOf('--args');
  if (argsIdx >= 0) {
    const rawArgs = normalized.slice(argsIdx + '--args'.length).trim();
    const tokens = rawArgs.match(/"[^"]*"|'[^']*'|[^\s]+/g) || [];
    for (const tok of tokens) {
      const clean = unquoteShellValue(tok);
      if (!clean || clean === '$@' || clean === '"$@"') continue;
      const portMatch = clean.match(/^--remote-debugging-port=(\d+)$/);
      if (portMatch) {
        debugPort = Number(portMatch[1]);
      } else if (/^--remote-debugging-address=/.test(clean)) {
        // Re-emitted deterministically as 127.0.0.1 when generating scripts
      } else {
        extraArgs.push(clean);
      }
    }
  }

  return {
    scriptPath,
    hostAppPath: hostAppPath || detectHostAppPath('darwin'),
    debugPort,
    envVars,
    extraArgs,
  };
}

export function buildMacLauncherScript({
  hostAppPath,
  debugPort = 19222,
  envVars = [],
  extraArgs = [],
  includeMarker = true,
}) {
  const safeEnv = ensureLocalNoProxy(envVars);
  const lines = ['#!/bin/sh'];
  if (includeMarker) lines.push(HI_GEMINI_SCRIPT_MARKER);
  lines.push(`exec /usr/bin/open -a "${escapeShellDoubleQuoted(hostAppPath)}" \\`);

  for (const { key, value } of safeEnv) {
    if (!key) continue;
    lines.push(`  --env ${key}="${escapeShellDoubleQuoted(value)}" \\`);
  }

  const argParts = [
    `--remote-debugging-port=${Number(debugPort) || 19222}`,
    '--remote-debugging-address=127.0.0.1',
  ];
  for (const arg of extraArgs || []) {
    const trimmed = String(arg || '').trim();
    if (!trimmed || trimmed.startsWith('--remote-debugging-port=') || trimmed.startsWith('--remote-debugging-address=')) continue;
    argParts.push(`"${escapeShellDoubleQuoted(trimmed)}"`);
  }
  argParts.push('"$@"');
  lines.push(`  --args ${argParts.join(' ')}`);

  return lines.join('\n') + '\n';
}

export function buildMacInfoPlist({ appName, bundleId, iconFileName = 'app.icns' }) {
  const safeId = bundleId || `com.higemini.launcher.${appName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'launcher'}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>launcher</string>
  <key>CFBundleIdentifier</key>
  <string>${escapeXml(safeId)}</string>
  <key>CFBundleName</key>
  <string>${escapeXml(appName)}</string>
  <key>CFBundleDisplayName</key>
  <string>${escapeXml(appName)}</string>
  <key>CFBundleIconFile</key>
  <string>${escapeXml(iconFileName)}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>${HI_GEMINI_PLIST_KEY}</key>
  <true/>
</dict>
</plist>
`;
}

export function buildWindowsShortcutScript({
  appName = 'Antigravity (Hi Gemini)',
  hostAppPath,
  debugPort = 19222,
  extraArgs = [],
  destDir,
}) {
  const psEscape = (v) => String(v || '').replace(/'/g, "''");
  const filteredExtra = (extraArgs || []).filter((a) => {
    const t = String(a || '').trim();
    return t && !t.startsWith('--remote-debugging-port=') && !t.startsWith('--remote-debugging-address=');
  });
  const argsList = [
    `--remote-debugging-port=${Number(debugPort) || 19222}`,
    '--remote-debugging-address=127.0.0.1',
    ...filteredExtra,
  ].join(' ');
  const shortcutPath = path.join(destDir, `${appName}.lnk`);
  return `$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut('${psEscape(shortcutPath)}')
$Shortcut.TargetPath = '${psEscape(hostAppPath)}'
$Shortcut.Arguments = '${psEscape(argsList)}'
$Shortcut.IconLocation = '${psEscape(hostAppPath)},0'
$Shortcut.Save()
Write-Output '${psEscape(shortcutPath)}'
`;
}

function findMacIconFile(hostAppPath) {
  const resDir = path.join(hostAppPath, 'Contents', 'Resources');
  if (!fs.existsSync(resDir)) return '';
  const plistPath = path.join(hostAppPath, 'Contents', 'Info.plist');
  if (fs.existsSync(plistPath)) {
    const plist = fs.readFileSync(plistPath, 'utf8');
    const m = plist.match(/<key>CFBundleIconFile<\/key>\s*<string>([^<]+)<\/string>/);
    if (m && m[1]) {
      const candidate = m[1].endsWith('.icns') ? m[1] : `${m[1]}.icns`;
      const full = path.join(resDir, candidate);
      if (fs.existsSync(full)) return full;
    }
  }
  const files = fs.readdirSync(resDir).filter((f) => f.endsWith('.icns'));
  return files.length > 0 ? path.join(resDir, files[0]) : '';
}

function resolveDestinationDir(destination = 'desktop', platform = process.platform) {
  if (destination && path.isAbsolute(destination)) return destination;
  if (destination === 'applications') {
    if (platform === 'darwin') return path.join(os.homedir(), 'Applications');
    if (platform === 'linux') return path.join(os.homedir(), '.local', 'share', 'applications');
  }
  return path.join(os.homedir(), 'Desktop');
}

function computeDirSizeUpTo(dirPath, limitBytes) {
  let total = 0;
  function walk(cur) {
    if (total > limitBytes) return;
    let entries;
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (total > limitBytes) return;
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {}
      }
    }
  }
  walk(dirPath);
  return total;
}

/**
 * Inspects a macOS .app bundle to determine whether it is a lightweight shell wrapper
 * (safe for in-place patching) and whether it was generated by Hi Gemini (safe for removal).
 */
export function inspectMacAppBundle(bundlePath) {
  const result = {
    exists: false,
    isLightweightWrapper: false,
    isHiGeminiGenerated: false,
    hasBackup: false,
    scriptPath: '',
    bundleSize: 0,
    reason: '',
  };
  if (!bundlePath || typeof bundlePath !== 'string') {
    result.reason = '路径为空';
    return result;
  }
  const resolved = path.resolve(bundlePath);
  if (!fs.existsSync(resolved)) {
    result.reason = '路径不存在';
    return result;
  }
  result.exists = true;

  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    result.reason = '无法读取路径信息';
    return result;
  }
  if (!stat.isDirectory() || !resolved.endsWith('.app')) {
    result.reason = '不是有效的 .app 目录';
    return result;
  }

  // Strictly forbid treating standard host app installs as wrappers
  const forbiddenHosts = new Set([
    path.resolve('/Applications/Antigravity.app'),
    path.resolve(path.join(os.homedir(), 'Applications', 'Antigravity.app')),
  ]);
  if (forbiddenHosts.has(resolved)) {
    result.reason = '原版 Antigravity 主程序受保护，禁止就地修改或删除';
    return result;
  }

  // Refuse bundles containing real Electron/native app binaries
  const binaryMarkers = [
    path.join(resolved, 'Contents', 'Frameworks', 'Electron Framework.framework'),
    path.join(resolved, 'Contents', 'MacOS', 'Electron'),
    path.join(resolved, 'Contents', 'MacOS', 'Antigravity'),
  ];
  for (const marker of binaryMarkers) {
    if (fs.existsSync(marker)) {
      result.reason = '包含 Electron 原生二进制，属于真实应用程序';
      return result;
    }
  }

  const bundleSize = computeDirSizeUpTo(resolved, MAX_WRAPPER_BUNDLE_BYTES + 1);
  result.bundleSize = bundleSize;
  if (bundleSize > MAX_WRAPPER_BUNDLE_BYTES) {
    result.reason = '应用包体积超过 2MB，属于真实应用程序而非轻量启动壳';
    return result;
  }

  const macOsDir = path.join(resolved, 'Contents', 'MacOS');
  const plistPath = path.join(resolved, 'Contents', 'Info.plist');
  let plistText = '';
  let execName = 'launcher';
  if (fs.existsSync(plistPath)) {
    try {
      plistText = fs.readFileSync(plistPath, 'utf8');
      const m = plistText.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/);
      if (m && m[1]) execName = m[1].trim();
    } catch {}
  }

  let scriptPath = path.join(macOsDir, execName);
  if (!fs.existsSync(scriptPath) && fs.existsSync(macOsDir)) {
    try {
      const entries = fs.readdirSync(macOsDir).filter((n) => !n.endsWith('.bak'));
      if (entries.length > 0) scriptPath = path.join(macOsDir, entries[0]);
    } catch {}
  }
  if (!fs.existsSync(scriptPath)) {
    result.reason = '未找到 Contents/MacOS 启动脚本';
    return result;
  }

  let scriptStat;
  try {
    scriptStat = fs.statSync(scriptPath);
  } catch {
    result.reason = '无法读取启动脚本属性';
    return result;
  }
  if (!scriptStat.isFile() || scriptStat.size > MAX_LAUNCHER_SCRIPT_BYTES) {
    result.reason = '启动脚本不是轻量文本文件';
    return result;
  }

  const buf = fs.readFileSync(scriptPath);
  if (buf.includes(0)) {
    result.reason = '启动文件为二进制可执行程序，非文本脚本';
    return result;
  }
  const scriptText = buf.toString('utf8');
  if (!scriptText.trimStart().startsWith('#!')) {
    result.reason = '启动脚本缺少 shebang (#!)，安全起见拒绝操作';
    return result;
  }

  result.isLightweightWrapper = true;
  result.scriptPath = scriptPath;
  result.hasBackup = fs.existsSync(`${scriptPath}.bak`);
  result.isHiGeminiGenerated = Boolean(
    plistText.includes(`<key>${HI_GEMINI_PLIST_KEY}</key>`)
    || plistText.includes('com.higemini.launcher.')
    || plistText.includes('com.antigravity.gemini-bridge.')
    || scriptText.includes(HI_GEMINI_SCRIPT_MARKER)
  );
  return result;
}

export function isLightweightMacWrapper(bundlePath) {
  return inspectMacAppBundle(bundlePath).isLightweightWrapper;
}

/**
 * Scans standard host app locations and lightweight wrapper launchers across
 * Desktop & ~/Applications, returning a unified source list with parsed metadata.
 */
export function scanLauncherSources(options = {}) {
  const platform = options.platform || process.platform;
  const debugPort = Number(options.debugPort) || 19222;
  const desktopDir = options.desktopDir || resolveDestinationDir('desktop', platform);
  const userAppsDir = options.userAppsDir || resolveDestinationDir('applications', platform);
  const systemAppsDir = options.systemAppsDir || (platform === 'darwin' ? '/Applications' : '');

  const hostCandidates = platform === 'darwin'
    ? [
        systemAppsDir ? path.join(systemAppsDir, 'Antigravity.app') : '',
        userAppsDir ? path.join(userAppsDir, 'Antigravity.app') : '',
      ].filter(Boolean)
    : [detectHostAppPath(platform)];

  const foundHost = hostCandidates.find((p) => fs.existsSync(p)) || '';
  const hostAppPath = foundHost || hostCandidates[0] || detectHostAppPath(platform);
  const hostExists = Boolean(foundHost);
  const hostMissing = !hostExists;

  const sources = [];
  const seenPaths = new Set();

  if (platform === 'darwin') {
    const scanDirs = [
      { dir: desktopDir, location: 'desktop', locationLabel: '桌面' },
      { dir: userAppsDir, location: 'applications', locationLabel: '应用程序' },
    ];
    for (const { dir, location, locationLabel } of scanDirs) {
      if (!dir || !fs.existsSync(dir)) continue;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.endsWith('.app')) continue;
        if (!/antigravity|hi[\s-]?gemini/i.test(entry.name)) continue;
        const full = path.resolve(path.join(dir, entry.name));
        if (seenPaths.has(full)) continue;
        if (foundHost && full === path.resolve(foundHost)) continue;

        const info = inspectMacAppBundle(full);
        if (!info.isLightweightWrapper) continue;
        seenPaths.add(full);

        let parsed = null;
        try {
          parsed = parseExistingLauncher(full);
        } catch {
          parsed = null;
        }
        const parsedPort = parsed?.debugPort || null;
        sources.push({
          id: full,
          kind: 'wrapper',
          name: entry.name,
          label: `🚀 ${entry.name} (${locationLabel})`,
          path: full,
          location,
          hostAppPath: parsed?.hostAppPath || hostAppPath,
          envVars: parsed?.envVars || [],
          extraArgs: parsed?.extraArgs || [],
          parsedPort,
          isInjected: Boolean(parsedPort && parsedPort === debugPort),
          isHiGeminiGenerated: info.isHiGeminiGenerated,
          hasBackup: info.hasBackup,
          exists: true,
          canInPlace: true,
          canRemove: info.isHiGeminiGenerated,
        });
      }
    }

    // Prioritize third-party No-TUN/custom wrappers first (or existing Hi Gemini wrapper)
    sources.sort((a, b) => {
      const score = (x) => {
        if (/no-tun/i.test(x.name)) return 0;
        if (!x.isHiGeminiGenerated) return 1;
        return 2;
      };
      const diff = score(a) - score(b);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name);
    });
  } else {
    const scanDirs = [
      { dir: desktopDir, location: 'desktop', locationLabel: '桌面' },
      { dir: userAppsDir, location: 'applications', locationLabel: '应用程序' },
    ];
    const validExts = platform === 'win32' ? ['.lnk', '.cmd'] : ['.desktop'];
    for (const { dir, location, locationLabel } of scanDirs) {
      if (!dir || !fs.existsSync(dir)) continue;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!validExts.includes(ext)) continue;
        if (!/antigravity|hi[\s-]?gemini/i.test(entry.name)) continue;
        const full = path.resolve(path.join(dir, entry.name));
        if (seenPaths.has(full)) continue;
        seenPaths.add(full);
        let content = '';
        try {
          content = fs.readFileSync(full, 'utf8');
        } catch {}
        const portMatch = content.match(/--remote-debugging-port=(\d+)/);
        const parsedPort = portMatch ? Number(portMatch[1]) : null;
        const isGenerated = /hi[\s-]?gemini/i.test(entry.name) || content.includes(HI_GEMINI_SCRIPT_MARKER);
        sources.push({
          id: full,
          kind: 'wrapper',
          name: entry.name,
          label: `🚀 ${entry.name} (${locationLabel})`,
          path: full,
          location,
          hostAppPath,
          envVars: [],
          extraArgs: [],
          parsedPort,
          isInjected: Boolean(parsedPort && parsedPort === debugPort),
          isHiGeminiGenerated: isGenerated,
          hasBackup: false,
          exists: true,
          canInPlace: false,
          canRemove: isGenerated,
        });
      }
    }
  }

  // Always include original host app entry as baseline/fallback
  if (hostAppPath) {
    const resolvedHost = path.resolve(hostAppPath);
    sources.push({
      id: resolvedHost,
      kind: 'host',
      name: path.basename(resolvedHost),
      label: hostExists
        ? `📦 原版应用: ${resolvedHost}`
        : `⚠️ 未检测到原版应用 (${resolvedHost})`,
      path: resolvedHost,
      location: 'system',
      hostAppPath: resolvedHost,
      envVars: [],
      extraArgs: [],
      parsedPort: null,
      isInjected: false,
      isHiGeminiGenerated: false,
      hasBackup: false,
      exists: hostExists,
      canInPlace: false,
      canRemove: false,
    });
  }

  const extSuffix = platform === 'darwin' ? '.app' : (platform === 'win32' ? '.lnk' : '.desktop');
  const defaultFileName = platform === 'linux'
    ? 'antigravity-hi-gemini.desktop'
    : `${DEFAULT_LAUNCHER_APP_NAME}${extSuffix}`;

  const defaultTargetPaths = {
    desktop: path.resolve(path.join(desktopDir, defaultFileName)),
    applications: path.resolve(path.join(userAppsDir, defaultFileName)),
  };

  const generatedTargets = {};
  for (const loc of ['desktop', 'applications']) {
    const p = defaultTargetPaths[loc];
    if (platform === 'darwin') {
      const info = inspectMacAppBundle(p);
      let parsedPort = null;
      if (info.isLightweightWrapper) {
        try {
          parsedPort = parseExistingLauncher(p).debugPort || null;
        } catch {}
      }
      generatedTargets[loc] = {
        path: p,
        exists: info.exists,
        isLightweightWrapper: info.isLightweightWrapper,
        isHiGeminiGenerated: info.isHiGeminiGenerated,
        parsedPort,
        isInjected: Boolean(parsedPort && parsedPort === debugPort),
        canRemove: info.isLightweightWrapper && info.isHiGeminiGenerated,
      };
    } else {
      const exists = fs.existsSync(p);
      generatedTargets[loc] = {
        path: p,
        exists,
        isLightweightWrapper: exists,
        isHiGeminiGenerated: exists,
        parsedPort: exists ? debugPort : null,
        isInjected: exists,
        canRemove: exists,
      };
    }
  }

  return {
    platform,
    debugPort,
    hostAppPath,
    hostExists,
    hostMissing,
    sources,
    defaultSourcePath: sources[0]?.path || '',
    defaultTargetPaths,
    generatedTargets,
  };
}

/**
 * Generates a new desktop/applications launcher OR patches an existing lightweight wrapper in-place.
 * Never modifies the original Antigravity.app bundle in-place.
 */
export async function generateDebugLauncher(options = {}) {
  const platform = options.platform || process.platform;
  const writeMode = options.writeMode === 'in-place' ? 'in-place' : 'create-new';
  const appName = String(options.appName || DEFAULT_LAUNCHER_APP_NAME).trim() || DEFAULT_LAUNCHER_APP_NAME;
  const debugPort = Number(options.debugPort) || 19222;
  const hostAppPath = options.hostAppPath || detectHostAppPath(platform);
  const envVars = ensureLocalNoProxy(options.envVars || []);
  const extraArgs = Array.isArray(options.extraArgs) ? options.extraArgs : [];
  let outputPath = '';
  let backupPath = '';

  if (writeMode === 'in-place') {
    if (platform !== 'darwin') {
      throw new Error('当前平台暂不支持就地修改现有启动器，请使用「另存为新桌面图标」模式。');
    }
    const targetPath = options.targetPath ? path.resolve(options.targetPath) : '';
    const info = inspectMacAppBundle(targetPath);
    if (!info.isLightweightWrapper) {
      throw new Error(`禁止对原版应用或非脚本应用执行就地修改：${info.reason || targetPath}`);
    }
    outputPath = targetPath;
    backupPath = `${info.scriptPath}.bak`;
    if (!fs.existsSync(backupPath)) {
      fs.copyFileSync(info.scriptPath, backupPath);
    }
    // Preserve third-party ownership (only include Hi Gemini marker if it was already generated by Hi Gemini)
    const launcherScript = buildMacLauncherScript({
      hostAppPath,
      debugPort,
      envVars,
      extraArgs,
      includeMarker: info.isHiGeminiGenerated,
    });
    fs.writeFileSync(info.scriptPath, launcherScript, 'utf8');
    fs.chmodSync(info.scriptPath, 0o755);
    try {
      await execFileAsync('touch', [outputPath], { timeout: 3000 });
    } catch {}
  } else {
    const destDir = resolveDestinationDir(options.destination || 'desktop', platform);
    fs.mkdirSync(destDir, { recursive: true });

    if (platform === 'darwin') {
      const bundleName = appName.endsWith('.app') ? appName : `${appName}.app`;
      outputPath = path.join(destDir, bundleName);
      const macOsDir = path.join(outputPath, 'Contents', 'MacOS');
      const resourcesDir = path.join(outputPath, 'Contents', 'Resources');
      fs.mkdirSync(macOsDir, { recursive: true });
      fs.mkdirSync(resourcesDir, { recursive: true });

      const sourceIcon = options.iconSourcePath || findMacIconFile(hostAppPath);
      const iconFileName = 'app.icns';
      if (sourceIcon && fs.existsSync(sourceIcon)) {
        fs.copyFileSync(sourceIcon, path.join(resourcesDir, iconFileName));
      }

      const plistContent = buildMacInfoPlist({
        appName: appName.replace(/\.app$/i, ''),
        bundleId: options.bundleId,
        iconFileName,
      });
      fs.writeFileSync(path.join(outputPath, 'Contents', 'Info.plist'), plistContent, 'utf8');

      const launcherScript = buildMacLauncherScript({
        hostAppPath,
        debugPort,
        envVars,
        extraArgs,
        includeMarker: true,
      });
      const launcherPath = path.join(macOsDir, 'launcher');
      fs.writeFileSync(launcherPath, launcherScript, 'utf8');
      fs.chmodSync(launcherPath, 0o755);

      try {
        await execFileAsync('touch', [outputPath], { timeout: 3000 });
      } catch {}
    } else if (platform === 'win32') {
      let targetPath = hostAppPath;
      if (envVars.length > 0) {
        const cmdPath = path.join(destDir, `${appName}.cmd`);
        const cmdLines = ['@echo off'];
        for (const { key, value } of envVars) {
          if (key) cmdLines.push(`set "${key}=${value}"`);
        }
        const filteredExtra = (extraArgs || []).filter((a) => {
          const t = String(a || '').trim();
          return t && !t.startsWith('--remote-debugging-port=') && !t.startsWith('--remote-debugging-address=');
        });
        const argsStr = [`--remote-debugging-port=${debugPort}`, '--remote-debugging-address=127.0.0.1', ...filteredExtra].join(' ');
        cmdLines.push(`start "" "${hostAppPath}" ${argsStr} %*`);
        fs.writeFileSync(cmdPath, cmdLines.join('\r\n') + '\r\n', 'utf8');
        targetPath = cmdPath;
      }

      const ps = buildWindowsShortcutScript({
        appName,
        hostAppPath: targetPath,
        debugPort: envVars.length > 0 ? 0 : debugPort,
        extraArgs: envVars.length > 0 ? [] : extraArgs,
        destDir,
      });
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', ps], {
        timeout: 8000,
      });
      outputPath = stdout.trim() || path.join(destDir, `${appName}.lnk`);
    } else {
      const fileName = `${appName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.desktop`;
      outputPath = path.join(destDir, fileName);
      const envPrefix = envVars.map((e) => `${e.key}="${escapeShellDoubleQuoted(e.value)}"`).join(' ');
      const filteredExtra = (extraArgs || []).filter((a) => {
        const t = String(a || '').trim();
        return t && !t.startsWith('--remote-debugging-port=') && !t.startsWith('--remote-debugging-address=');
      });
      const execCmd = [envPrefix ? `env ${envPrefix}` : '', `"${hostAppPath}"`, `--remote-debugging-port=${debugPort}`, '--remote-debugging-address=127.0.0.1', ...filteredExtra]
        .filter(Boolean)
        .join(' ');
      const desktop = `[Desktop Entry]
Type=Application
Name=${appName}
Exec=${execCmd}
Terminal=false
Categories=Development;
`;
      fs.writeFileSync(outputPath, desktop, 'utf8');
      fs.chmodSync(outputPath, 0o755);
    }
  }

  const probe = options.skipProbe ? { ok: false } : await probeCdp('127.0.0.1', debugPort, 600);
  const portReachable = Boolean(probe.ok);
  const needsRestart = !portReachable;

  const actionVerb = writeMode === 'in-place' ? 'Debug 端口已注入启动器' : '启动图标已生成';
  return {
    ok: true,
    platform,
    writeMode,
    outputPath,
    backupPath,
    debugPort,
    envCount: envVars.length,
    portReachable,
    needsRestart,
    message: needsRestart
      ? `✅ ${actionVerb}！请先彻底退出当前 Antigravity（macOS 按 Cmd+Q），再双击该图标启动以激活 Mode A 内联模式（端口 ${debugPort}）。`
      : `✅ ${actionVerb}！当前端口 ${debugPort} 已处于就绪状态（Mode A）。`,
  };
}

function stripDebugPortFromScript(scriptContent) {
  let out = String(scriptContent || '')
    .replace(/\s*--remote-debugging-port=\d+/g, '')
    .replace(/\s*"?--remote-debugging-address=(?:"[^"]*"|'[^']*'|[^\s"']+)"?/g, '');
  // Clean up dangling `--args "$@"`: leave `--args "$@"` intact so extra launch args still forward safely
  out = out.replace(/[ \t]+\n/g, '\n');
  return out;
}

/**
 * Safely removes a Hi Gemini-generated launcher wrapper OR restores an in-place patched wrapper.
 * Multiple safety checks guarantee the real Antigravity.app bundle can never be modified or deleted.
 */
export async function removeOrRestoreLauncher({
  mode,
  targetPath,
  platform = process.platform,
  skipTrash = false,
} = {}) {
  if (!targetPath || typeof targetPath !== 'string') {
    throw new Error('未指定目标启动器路径');
  }
  const resolved = path.resolve(targetPath);

  if (mode === 'restore') {
    if (platform !== 'darwin') {
      throw new Error('当前平台暂不支持就地恢复启动器。');
    }
    const info = inspectMacAppBundle(resolved);
    if (!info.isLightweightWrapper) {
      throw new Error(`安全校验未通过，拒绝恢复：${info.reason || resolved}`);
    }
    const backupPath = `${info.scriptPath}.bak`;
    let usedBackup = false;
    if (fs.existsSync(backupPath)) {
      fs.copyFileSync(backupPath, info.scriptPath);
      fs.unlinkSync(backupPath);
      usedBackup = true;
    } else {
      const current = fs.readFileSync(info.scriptPath, 'utf8');
      const stripped = stripDebugPortFromScript(current);
      fs.writeFileSync(info.scriptPath, stripped, 'utf8');
    }
    fs.chmodSync(info.scriptPath, 0o755);
    try {
      await execFileAsync('touch', [resolved], { timeout: 3000 });
    } catch {}

    return {
      ok: true,
      action: 'restored',
      targetPath: resolved,
      usedBackup,
      message: usedBackup
        ? `↺ 已从 backup 还原启动器：${path.basename(resolved)}（原有代理环境变量已完整保留）。`
        : `↺ 已剥离 Debug 端口并保留原有启动参数：${path.basename(resolved)}。`,
    };
  }

  if (mode === 'remove') {
    if (platform === 'darwin') {
      const info = inspectMacAppBundle(resolved);
      if (!info.exists) {
        return { ok: true, action: 'removed', targetPath: resolved, message: '目标启动图标已不存在。' };
      }
      if (!info.isLightweightWrapper) {
        throw new Error(`安全校验未通过，拒绝删除：${info.reason || resolved}`);
      }
      if (!info.isHiGeminiGenerated) {
        throw new Error('仅允许删除由 Hi Gemini 生成的独立启动图标；第三方启动器请使用「恢复原状」。');
      }
      if (!skipTrash) {
        try {
          const escaped = resolved.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
          await execFileAsync('osascript', ['-e', `tell application "Finder" to delete POSIX file "${escaped}"`], {
            timeout: 8000,
          });
        } catch {
          fs.rmSync(resolved, { recursive: true, force: true });
        }
      } else {
        fs.rmSync(resolved, { recursive: true, force: true });
      }
      return {
        ok: true,
        action: 'removed',
        targetPath: resolved,
        message: `🗑 已移除桌面启动图标：${path.basename(resolved)}`,
      };
    }

    const ext = path.extname(resolved).toLowerCase();
    if (!['.lnk', '.cmd', '.desktop'].includes(ext)) {
      throw new Error(`安全校验未通过，拒绝删除非快捷方式文件：${resolved}`);
    }
    if (fs.existsSync(resolved)) {
      fs.rmSync(resolved, { force: true });
    }
    return {
      ok: true,
      action: 'removed',
      targetPath: resolved,
      message: `🗑 已移除启动快捷方式：${path.basename(resolved)}`,
    };
  }

  throw new Error(`未知操作模式: ${mode}`);
}

/**
 * Opens a native OS file picker dialog to select an Antigravity .app bundle or wrapper launcher.
 */
export async function pickLauncherFile(platform = process.platform) {
  if (platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync(
        'osascript',
        ['-e', 'POSIX path of (choose file of type {"app"} with prompt "选择 Antigravity 应用或启动器")'],
        { timeout: 60000 }
      );
      const selected = String(stdout || '').trim().replace(/\/+$/, '');
      if (!selected) return { ok: false, canceled: true };
      return { ok: true, path: path.resolve(selected) };
    } catch (err) {
      const msg = String(err?.stderr || err?.message || '');
      if (/cancel|-128/i.test(msg)) {
        return { ok: false, canceled: true };
      }
      return { ok: false, canceled: false, message: msg || '打开文件选择器失败' };
    }
  }
  return {
    ok: false,
    unsupported: true,
    message: '当前平台暂不支持原生弹窗浏览，请直接在高级参数中填写宿主路径。',
  };
}
