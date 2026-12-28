import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function computeSha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function readHashFile(hashFilePath) {
  try {
    if (!hashFilePath || !fs.existsSync(hashFilePath)) return '';
    return fs.readFileSync(hashFilePath, 'utf8').trim();
  } catch {
    return '';
  }
}

function writeHashFile(hashFilePath, hash) {
  if (!hashFilePath) return;
  fs.mkdirSync(path.dirname(hashFilePath), { recursive: true });
  fs.writeFileSync(hashFilePath, `${hash}\n`, 'utf8');
}

/**
 * Reads an image from the OS clipboard and returns { buffer, base64, mimeType, hash } or null.
 * Zero external npm dependencies.
 */
export async function readClipboardImage() {
  try {
    if (process.platform === 'darwin') {
      const jxa = `
        ObjC.import('AppKit');
        const pb = $.NSPasteboard.generalPasteboard;
        let pngData = pb.dataForType($.NSPasteboardTypePNG);
        if (!pngData || pngData.isNil()) {
          const tiffData = pb.dataForType($.NSPasteboardTypeTIFF);
          if (tiffData && !tiffData.isNil()) {
            const rep = $.NSBitmapImageRep.imageRepWithData(tiffData);
            if (rep && !rep.isNil()) {
              pngData = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
            }
          }
        }
        if (!pngData || pngData.isNil()) {
          '';
        } else {
          ObjC.unwrap(pngData.base64EncodedStringWithOptions(0));
        }
      `;
      const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', jxa], {
        maxBuffer: 50 * 1024 * 1024,
        timeout: 6000,
      });
      const base64 = stdout.trim();
      if (!base64) return null;
      const buffer = Buffer.from(base64, 'base64');
      if (buffer.length === 0) return null;
      return {
        buffer,
        base64,
        mimeType: 'image/png',
        name: `clipboard-${Date.now()}.png`,
        hash: computeSha256(buffer),
      };
    }

    if (process.platform === 'win32') {
      const ps = `
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        if ([System.Windows.Forms.Clipboard]::ContainsImage()) {
          $img = [System.Windows.Forms.Clipboard]::GetImage()
          $ms = New-Object System.IO.MemoryStream
          $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
          [Convert]::ToBase64String($ms.ToArray())
          $ms.Dispose()
          $img.Dispose()
        }
      `;
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-STA', '-Command', ps], {
        maxBuffer: 50 * 1024 * 1024,
        timeout: 6000,
      });
      const base64 = stdout.trim();
      if (!base64) return null;
      const buffer = Buffer.from(base64, 'base64');
      if (buffer.length === 0) return null;
      return {
        buffer,
        base64,
        mimeType: 'image/png',
        name: `clipboard-${Date.now()}.png`,
        hash: computeSha256(buffer),
      };
    }

    // Linux: try wl-paste then xclip
    for (const [cmd, args] of [
      ['wl-paste', ['--no-newline', '--type', 'image/png']],
      ['xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o']],
    ]) {
      try {
        const { stdout } = await execFileAsync(cmd, args, {
          encoding: 'buffer',
          maxBuffer: 50 * 1024 * 1024,
          timeout: 4000,
        });
        if (stdout && stdout.length > 0) {
          return {
            buffer: stdout,
            base64: stdout.toString('base64'),
            mimeType: 'image/png',
            name: `clipboard-${Date.now()}.png`,
            hash: computeSha256(stdout),
          };
        }
      } catch {
        // try next clipboard utility
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Performs a single stateless, on-demand read of the OS clipboard image.
 * Zero disk I/O (never reads or writes clipboard_hash.txt) and zero timers.
 */
export async function readClipboardSnapshot(reader = readClipboardImage) {
  const raw = await reader();
  if (!raw || !raw.buffer || raw.buffer.length === 0) {
    return {
      hasImage: false,
      hash: '',
      dataUrl: '',
      mimeType: '',
      size: 0,
      image: null,
    };
  }
  const hash = raw.hash || computeSha256(raw.buffer);
  const base64 = raw.base64 || raw.buffer.toString('base64');
  const mimeType = raw.mimeType || 'image/png';
  const dataUrl = `data:${mimeType};base64,${base64}`;
  const size = raw.buffer.length;
  const name = raw.name || `clipboard-${Date.now()}.png`;
  return {
    hasImage: true,
    hash,
    dataUrl,
    mimeType,
    size,
    image: {
      base64,
      dataUrl,
      mimeType,
      name,
      size,
      hash,
    },
  };
}

/**
 * Checks system clipboard for a NEW image compared against clipboard_hash.txt.
 * Updates the hash file ONLY when a new image is found.
 */
export async function checkNewClipboardImage(hashFilePath, reader = readClipboardImage) {
  const image = await reader();
  if (!image || !image.buffer || image.buffer.length === 0) {
    return { hasImage: false, isNew: false, image: null };
  }
  const hash = image.hash || computeSha256(image.buffer);
  const lastHash = readHashFile(hashFilePath);
  if (lastHash && lastHash === hash) {
    return { hasImage: true, isNew: false, hash, image: null };
  }
  writeHashFile(hashFilePath, hash);
  return {
    hasImage: true,
    isNew: true,
    hash,
    image: {
      base64: image.base64 || image.buffer.toString('base64'),
      mimeType: image.mimeType || 'image/png',
      name: image.name || `clipboard-${Date.now()}.png`,
      hash,
    },
  };
}

/**
 * Reads the current clipboard image unconditionally (manual paste button).
 * Updates clipboard_hash.txt when hashFilePath is provided.
 */
export async function forceReadClipboardImage(hashFilePath, reader = readClipboardImage) {
  const image = await reader();
  if (!image || !image.buffer || image.buffer.length === 0) {
    return { hasImage: false, image: null };
  }
  const hash = image.hash || computeSha256(image.buffer);
  if (hashFilePath) {
    writeHashFile(hashFilePath, hash);
  }
  return {
    hasImage: true,
    hash,
    image: {
      base64: image.base64 || image.buffer.toString('base64'),
      mimeType: image.mimeType || 'image/png',
      name: image.name || `clipboard-${Date.now()}.png`,
      hash,
    },
  };
}

/**
 * Writes UTF-8 text into the OS clipboard.
 */
export function writeClipboardText(text) {
  return new Promise((resolve) => {
    let cmd = '';
    let args = [];
    if (process.platform === 'darwin') {
      cmd = 'pbcopy';
    } else if (process.platform === 'win32') {
      cmd = 'powershell';
      args = ['-NoProfile', '-Command', '$input | Set-Clipboard'];
    } else {
      cmd = 'xclip';
      args = ['-selection', 'clipboard'];
    }

    const child = spawn(cmd, args, {
      stdio: ['pipe', 'ignore', 'ignore'],
      env: process.platform === 'darwin'
        ? { ...process.env, LANG: process.env.LANG || 'en_US.UTF-8', LC_CTYPE: 'UTF-8' }
        : process.env,
    });
    let finished = false;
    const done = (ok) => {
      if (finished) return;
      finished = true;
      resolve(ok);
    };

    child.on('error', () => {
      if (process.platform === 'linux' && cmd === 'xclip') {
        const wl = spawn('wl-copy', [], { stdio: ['pipe', 'ignore', 'ignore'] });
        wl.on('error', () => done(false));
        wl.on('close', (code) => done(code === 0));
        wl.stdin.end(String(text || ''), 'utf8');
        return;
      }
      done(false);
    });
    child.on('close', (code) => done(code === 0));
    child.stdin.end(String(text || ''), 'utf8');
  });
}

/**
 * Sends a best-effort native desktop notification (non-blocking, never throws).
 */
export async function sendDesktopNotification(title, message) {
  const safeTitle = String(title || 'Gemini Bridge').replace(/["\\]/g, ' ');
  const safeMsg = String(message || '').replace(/["\\]/g, ' ');
  try {
    if (process.platform === 'darwin') {
      await execFileAsync(
        'osascript',
        ['-e', `display notification "${safeMsg}" with title "${safeTitle}"`],
        { timeout: 3000 }
      );
      return true;
    }
    if (process.platform === 'linux') {
      await execFileAsync('notify-send', [safeTitle, safeMsg], { timeout: 3000 });
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isMacAccessibilityDeniedError(msg) {
  const text = String(msg || '');
  return (
    text.includes('-1002')
    || text.includes('(1002)')
    || text.includes('-1719')
    || text.includes('-25211')
    || /assistive|accessibility|not allowed|不允许发送按键|辅助功能/i.test(text)
  );
}

/**
 * Triggers a genuine macOS OS-level mouse move + left-click at Quartz screen coordinates
 * via JXA CoreGraphics CGEvent, strictly guarded by Accessibility status, frontmost app,
 * and active window bounds so it can never click into another app or off-window area.
 */
export async function triggerOsClickAt(options = {}) {
  const {
    x,
    y,
    allowedApps = ['Antigravity'],
    platform = process.platform,
    execFile = execFileAsync,
    timeoutMs = 3000,
  } = options;

  if (platform !== 'darwin') {
    return {
      ok: false,
      reason: 'unsupported_platform',
      frontmostApp: '',
      needsAccessibilityPermission: false,
    };
  }

  const numX = Number(x);
  const numY = Number(y);
  if (!Number.isFinite(numX) || !Number.isFinite(numY)) {
    return {
      ok: false,
      reason: 'invalid_coordinates',
      frontmostApp: '',
      needsAccessibilityPermission: false,
    };
  }

  const sanitized = Array.isArray(allowedApps)
    ? allowedApps.map((name) => String(name || '').trim()).filter(Boolean)
    : [];
  const apps = sanitized.length > 0 ? sanitized : ['Antigravity'];
  const targetX = Math.round(numX);
  const targetY = Math.round(numY);

  const jxa = [
    'function run(argv) {',
    '  ObjC.import("CoreGraphics");',
    '  const tx = Number(argv[0]);',
    '  const ty = Number(argv[1]);',
    '  const allowed = argv.slice(2).map(s => String(s || "").toLowerCase()).filter(Boolean);',
    '  const se = Application("System Events");',
    '  if (!se.uiElementsEnabled()) return "ACCESSIBILITY_DENIED";',
    '  const frontProcs = se.applicationProcesses.whose({ frontmost: true })();',
    '  if (!frontProcs || frontProcs.length === 0) return "NOT_FRONTMOST:";',
    '  const proc = frontProcs[0];',
    '  const frontApp = String(proc.name() || "");',
    '  const lowerFront = frontApp.toLowerCase();',
    '  const matched = allowed.some(name => lowerFront.includes(name));',
    '  if (!matched) return "NOT_FRONTMOST:" + frontApp;',
    '  let wins = [];',
    '  try { wins = proc.windows(); } catch (e) { wins = []; }',
    '  if (wins && wins.length > 0) {',
    '    let inside = false;',
    '    for (let i = 0; i < wins.length; i += 1) {',
    '      try {',
    '        const p = wins[i].position();',
    '        const s = wins[i].size();',
    '        if (tx >= p[0] && tx <= p[0] + s[0] && ty >= p[1] && ty <= p[1] + s[1]) {',
    '          inside = true;',
    '          break;',
    '        }',
    '      } catch (e) {}',
    '    }',
    '    if (!inside) return "OUT_OF_BOUNDS:" + frontApp;',
    '  }',
    '  const curEv = $.CGEventCreate(null);',
    '  const cur = $.CGEventGetLocation(curEv);',
    '  const cx = Number(cur.x);',
    '  const cy = Number(cur.y);',
    '  if (Math.hypot(tx - cx, ty - cy) > 4) {',
    '    const steps = 4;',
    '    for (let i = 1; i <= steps; i += 1) {',
    '      const pt = { x: cx + (tx - cx) * (i / steps), y: cy + (ty - cy) * (i / steps) };',
    '      const moveEv = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft);',
    '      $.CGEventPost($.kCGHIDEventTap, moveEv);',
    '      delay(0.012);',
    '    }',
    '  }',
    '  const targetPt = { x: tx, y: ty };',
    '  const downEv = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDown, targetPt, $.kCGMouseButtonLeft);',
    '  $.CGEventPost($.kCGHIDEventTap, downEv);',
    '  delay(0.03);',
    '  const upEv = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseUp, targetPt, $.kCGMouseButtonLeft);',
    '  $.CGEventPost($.kCGHIDEventTap, upEv);',
    '  return "OK:" + frontApp;',
    '}',
  ].join('\n');

  try {
    const { stdout } = await execFile('osascript', ['-l', 'JavaScript', '-e', jxa, String(targetX), String(targetY), ...apps], {
      timeout: timeoutMs,
    });
    const out = String(stdout || '').trim();
    if (out.startsWith('OK:')) {
      return {
        ok: true,
        reason: 'clicked',
        frontmostApp: out.slice(3),
        method: 'os_cgevent_click',
        needsAccessibilityPermission: false,
      };
    }
    if (out.startsWith('NOT_FRONTMOST:')) {
      return {
        ok: false,
        reason: 'not_frontmost',
        frontmostApp: out.slice(14),
        needsAccessibilityPermission: false,
      };
    }
    if (out.startsWith('OUT_OF_BOUNDS:')) {
      return {
        ok: false,
        reason: 'out_of_bounds',
        frontmostApp: out.slice(14),
        needsAccessibilityPermission: false,
      };
    }
    if (out === 'ACCESSIBILITY_DENIED') {
      return {
        ok: false,
        reason: 'accessibility_denied',
        frontmostApp: '',
        needsAccessibilityPermission: true,
      };
    }
    return {
      ok: false,
      reason: 'osascript_unexpected',
      frontmostApp: '',
      output: out,
      needsAccessibilityPermission: false,
    };
  } catch (err) {
    const msg = String(err?.stderr || err?.message || err);
    if (isMacAccessibilityDeniedError(msg)) {
      return {
        ok: false,
        reason: 'accessibility_denied',
        frontmostApp: '',
        needsAccessibilityPermission: true,
        error: msg.trim(),
      };
    }
    return {
      ok: false,
      reason: 'osascript_failed',
      frontmostApp: '',
      needsAccessibilityPermission: false,
      error: msg.trim(),
    };
  }
}

/**
 * Moves the macOS cursor smoothly to Quartz screen coordinates via JXA CoreGraphics
 * CGEvent (mouse moved only — NO down/up click), guarded by Accessibility status,
 * frontmost app allowlist, and active window bounds.
 */
export async function triggerOsMoveTo(options = {}) {
  const {
    x,
    y,
    allowedApps = ['Antigravity'],
    platform = process.platform,
    execFile = execFileAsync,
    timeoutMs = 3000,
  } = options;

  if (platform !== 'darwin') {
    return {
      ok: false,
      reason: 'unsupported_platform',
      frontmostApp: '',
      needsAccessibilityPermission: false,
    };
  }

  const numX = Number(x);
  const numY = Number(y);
  if (!Number.isFinite(numX) || !Number.isFinite(numY)) {
    return {
      ok: false,
      reason: 'invalid_coordinates',
      frontmostApp: '',
      needsAccessibilityPermission: false,
    };
  }

  const sanitized = Array.isArray(allowedApps)
    ? allowedApps.map((name) => String(name || '').trim()).filter(Boolean)
    : [];
  const apps = sanitized.length > 0 ? sanitized : ['Antigravity'];
  const targetX = Math.round(numX);
  const targetY = Math.round(numY);

  const jxa = [
    'function run(argv) {',
    '  ObjC.import("CoreGraphics");',
    '  const tx = Number(argv[0]);',
    '  const ty = Number(argv[1]);',
    '  const allowed = argv.slice(2).map(s => String(s || "").toLowerCase()).filter(Boolean);',
    '  const se = Application("System Events");',
    '  if (!se.uiElementsEnabled()) return "ACCESSIBILITY_DENIED";',
    '  const frontProcs = se.applicationProcesses.whose({ frontmost: true })();',
    '  if (!frontProcs || frontProcs.length === 0) return "NOT_FRONTMOST:";',
    '  const proc = frontProcs[0];',
    '  const frontApp = String(proc.name() || "");',
    '  const lowerFront = frontApp.toLowerCase();',
    '  const matched = allowed.some(name => lowerFront.includes(name));',
    '  if (!matched) return "NOT_FRONTMOST:" + frontApp;',
    '  let wins = [];',
    '  try { wins = proc.windows(); } catch (e) { wins = []; }',
    '  if (wins && wins.length > 0) {',
    '    let inside = false;',
    '    for (let i = 0; i < wins.length; i += 1) {',
    '      try {',
    '        const p = wins[i].position();',
    '        const s = wins[i].size();',
    '        if (tx >= p[0] && tx <= p[0] + s[0] && ty >= p[1] && ty <= p[1] + s[1]) {',
    '          inside = true;',
    '          break;',
    '        }',
    '      } catch (e) {}',
    '    }',
    '    if (!inside) return "OUT_OF_BOUNDS:" + frontApp;',
    '  }',
    '  const curEv = $.CGEventCreate(null);',
    '  const cur = $.CGEventGetLocation(curEv);',
    '  const cx = Number(cur.x);',
    '  const cy = Number(cur.y);',
    '  if (Math.hypot(tx - cx, ty - cy) > 4) {',
    '    const steps = 4;',
    '    for (let i = 1; i <= steps; i += 1) {',
    '      const pt = { x: cx + (tx - cx) * (i / steps), y: cy + (ty - cy) * (i / steps) };',
    '      const moveEv = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft);',
    '      $.CGEventPost($.kCGHIDEventTap, moveEv);',
    '      delay(0.012);',
    '    }',
    '  }',
    '  const finalEv = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, { x: tx, y: ty }, $.kCGMouseButtonLeft);',
    '  $.CGEventPost($.kCGHIDEventTap, finalEv);',
    '  return "OK:" + frontApp;',
    '}',
  ].join('\n');

  try {
    const { stdout } = await execFile('osascript', ['-l', 'JavaScript', '-e', jxa, String(targetX), String(targetY), ...apps], {
      timeout: timeoutMs,
    });
    const out = String(stdout || '').trim();
    if (out.startsWith('OK:')) {
      return {
        ok: true,
        reason: 'moved',
        frontmostApp: out.slice(3),
        method: 'os_cgevent_move',
        needsAccessibilityPermission: false,
      };
    }
    if (out.startsWith('NOT_FRONTMOST:')) {
      return {
        ok: false,
        reason: 'not_frontmost',
        frontmostApp: out.slice(14),
        needsAccessibilityPermission: false,
      };
    }
    if (out.startsWith('OUT_OF_BOUNDS:')) {
      return {
        ok: false,
        reason: 'out_of_bounds',
        frontmostApp: out.slice(14),
        needsAccessibilityPermission: false,
      };
    }
    if (out === 'ACCESSIBILITY_DENIED') {
      return {
        ok: false,
        reason: 'accessibility_denied',
        frontmostApp: '',
        needsAccessibilityPermission: true,
      };
    }
    return {
      ok: false,
      reason: 'osascript_unexpected',
      frontmostApp: '',
      output: out,
      needsAccessibilityPermission: false,
    };
  } catch (err) {
    const msg = String(err?.stderr || err?.message || err);
    if (isMacAccessibilityDeniedError(msg)) {
      return {
        ok: false,
        reason: 'accessibility_denied',
        frontmostApp: '',
        needsAccessibilityPermission: true,
        error: msg.trim(),
      };
    }
    return {
      ok: false,
      reason: 'osascript_failed',
      frontmostApp: '',
      needsAccessibilityPermission: false,
      error: msg.trim(),
    };
  }
}

const MAC_KEY_MODIFIER_MAP = {
  command: 'command down',
  shift: 'shift down',
  option: 'option down',
  control: 'control down',
};

/**
 * Triggers a genuine OS-level macOS key code event via System Events,
 * strictly guarded so keystrokes only fire when an allowed app is frontmost.
 */
export async function triggerOsKeyCode(options = {}) {
  const {
    keyCode,
    modifiers = [],
    allowedApps = ['Antigravity'],
    platform = process.platform,
    execFile = execFileAsync,
    timeoutMs = 3000,
  } = options;

  if (platform !== 'darwin') {
    return {
      ok: false,
      reason: 'unsupported_platform',
      frontmostApp: '',
      needsAccessibilityPermission: false,
    };
  }

  const codeNum = Number(keyCode);
  if (!Number.isInteger(codeNum) || codeNum < 0 || codeNum > 127) {
    return {
      ok: false,
      reason: 'invalid_key_code',
      frontmostApp: '',
      needsAccessibilityPermission: false,
    };
  }

  const modTokens = [];
  if (Array.isArray(modifiers)) {
    for (const raw of modifiers) {
      const token = MAC_KEY_MODIFIER_MAP[String(raw || '').trim().toLowerCase()];
      if (token && !modTokens.includes(token)) {
        modTokens.push(token);
      }
    }
  }

  const sanitized = Array.isArray(allowedApps)
    ? allowedApps.map((name) => String(name || '').trim()).filter(Boolean)
    : [];
  const apps = sanitized.length > 0 ? sanitized : ['Antigravity'];

  const keyStmt = modTokens.length > 0
    ? `    key code ${codeNum} using {${modTokens.join(', ')}}`
    : `    key code ${codeNum}`;

  const appleScript = [
    'on run argv',
    '  tell application "System Events"',
    '    set frontApp to name of first application process whose frontmost is true',
    '    set matched to false',
    '    repeat with allowedName in argv',
    '      if frontApp contains (contents of allowedName) then',
    '        set matched to true',
    '        exit repeat',
    '      end if',
    '    end repeat',
    '    if not matched then',
    '      return "NOT_FRONTMOST:" & frontApp',
    '    end if',
    keyStmt,
    '    return "OK:" & frontApp',
    '  end tell',
    'end run',
  ].join('\n');

  try {
    const { stdout } = await execFile('osascript', ['-e', appleScript, ...apps], {
      timeout: timeoutMs,
    });
    const out = String(stdout || '').trim();
    if (out.startsWith('OK:')) {
      return {
        ok: true,
        reason: 'key_sent',
        frontmostApp: out.slice(3),
        method: 'os_key_code',
        keyCode: codeNum,
        needsAccessibilityPermission: false,
      };
    }
    if (out.startsWith('NOT_FRONTMOST:')) {
      return {
        ok: false,
        reason: 'not_frontmost',
        frontmostApp: out.slice(14),
        needsAccessibilityPermission: false,
      };
    }
    return {
      ok: false,
      reason: 'osascript_unexpected',
      frontmostApp: '',
      output: out,
      needsAccessibilityPermission: false,
    };
  } catch (err) {
    const msg = String(err?.stderr || err?.message || err);
    if (isMacAccessibilityDeniedError(msg)) {
      return {
        ok: false,
        reason: 'accessibility_denied',
        frontmostApp: '',
        needsAccessibilityPermission: true,
        error: msg.trim(),
      };
    }
    return {
      ok: false,
      reason: 'osascript_failed',
      frontmostApp: '',
      needsAccessibilityPermission: false,
      error: msg.trim(),
    };
  }
}

/**
 * Triggers a genuine OS-level macOS Cmd+V paste shortcut via System Events,
 * strictly guarded so keystrokes only fire when an allowed app is frontmost.
 * When `clickPoint` is provided, performs a guarded OS CGEvent click first.
 */
export async function triggerOsPasteShortcut(options = {}) {
  const {
    allowedApps = ['Antigravity'],
    platform = process.platform,
    execFile = execFileAsync,
    timeoutMs = 3000,
    clickPoint = null,
    selectAllBeforePaste = false,
    focusAfterClickMs = 80,
    triggerOsClickAtFn = triggerOsClickAt,
  } = options;

  if (platform !== 'darwin') {
    return {
      ok: false,
      reason: 'unsupported_platform',
      frontmostApp: '',
      needsAccessibilityPermission: false,
    };
  }

  const sanitized = Array.isArray(allowedApps)
    ? allowedApps.map((name) => String(name || '').trim()).filter(Boolean)
    : [];
  const apps = sanitized.length > 0 ? sanitized : ['Antigravity'];

  let clicked = false;
  if (clickPoint && Number.isFinite(Number(clickPoint.x)) && Number.isFinite(Number(clickPoint.y))) {
    const clickRes = await triggerOsClickAtFn({
      x: Number(clickPoint.x),
      y: Number(clickPoint.y),
      allowedApps: apps,
      platform,
      execFile,
      timeoutMs,
    });
    if (!clickRes?.ok) {
      return clickRes;
    }
    clicked = true;
    if (focusAfterClickMs > 0) {
      await new Promise((r) => setTimeout(r, focusAfterClickMs));
    }
  }

  const appleScript = [
    'on run argv',
    '  tell application "System Events"',
    '    set frontApp to name of first application process whose frontmost is true',
    '    set matched to false',
    '    repeat with allowedName in argv',
    '      if frontApp contains (contents of allowedName) then',
    '        set matched to true',
    '        exit repeat',
    '      end if',
    '    end repeat',
    '    if not matched then',
    '      return "NOT_FRONTMOST:" & frontApp',
    '    end if',
    ...(selectAllBeforePaste
      ? ['    key code 0 using command down', '    delay 0.04']
      : []),
    '    key code 9 using command down',
    '    return "OK:" & frontApp',
    '  end tell',
    'end run',
  ].join('\n');

  try {
    const { stdout } = await execFile('osascript', ['-e', appleScript, ...apps], {
      timeout: timeoutMs,
    });
    const out = String(stdout || '').trim();
    if (out.startsWith('OK:')) {
      return {
        ok: true,
        reason: 'pasted',
        frontmostApp: out.slice(3),
        method: clicked ? 'os_click_and_cmd_v' : 'os_key_code_cmd_v',
        clicked,
        needsAccessibilityPermission: false,
      };
    }
    if (out.startsWith('NOT_FRONTMOST:')) {
      return {
        ok: false,
        reason: 'not_frontmost',
        frontmostApp: out.slice(14),
        needsAccessibilityPermission: false,
      };
    }
    return {
      ok: false,
      reason: 'osascript_unexpected',
      frontmostApp: '',
      output: out,
      needsAccessibilityPermission: false,
    };
  } catch (err) {
    const msg = String(err?.stderr || err?.message || err);
    if (isMacAccessibilityDeniedError(msg)) {
      return {
        ok: false,
        reason: 'accessibility_denied',
        frontmostApp: '',
        needsAccessibilityPermission: true,
        error: msg.trim(),
      };
    }
    return {
      ok: false,
      reason: 'osascript_failed',
      frontmostApp: '',
      needsAccessibilityPermission: false,
      error: msg.trim(),
    };
  }
}

/**
 * Writes local file paths as macOS Finder NSURL file objects onto NSPasteboard.
 * Passes all paths strictly via osascript argv (zero string interpolation).
 */
export async function writeClipboardFilePaths(filePaths = [], options = {}) {
  const {
    platform = process.platform,
    execFile = execFileAsync,
    timeoutMs = 4000,
  } = options;

  if (platform !== 'darwin') return false;
  const paths = Array.isArray(filePaths)
    ? filePaths.map((p) => String(p || '').trim()).filter(Boolean)
    : [];
  if (paths.length === 0) return false;

  const jxa = `
    function run(argv) {
      ObjC.import('AppKit');
      ObjC.import('Foundation');
      const pb = $.NSPasteboard.generalPasteboard;
      const arr = $.NSMutableArray.alloc.init;
      for (let i = 0; i < argv.length; i += 1) {
        const url = $.NSURL.fileURLWithPath($(argv[i]));
        if (!url || url.isNil()) return 'ERR:invalid_url';
        arr.addObject(url);
      }
      pb.clearContents;
      return pb.writeObjects(arr) ? 'OK' : 'ERR:write_objects_failed';
    }
  `;

  try {
    const { stdout } = await execFile('osascript', ['-l', 'JavaScript', '-e', jxa, ...paths], {
      timeout: timeoutMs,
    });
    return String(stdout || '').trim() === 'OK';
  } catch {
    return false;
  }
}

/**
 * Writes a local image file onto macOS NSPasteboard as NSPasteboardTypePNG.
 * Passes the file path strictly via osascript argv (zero string interpolation).
 */
export async function writeClipboardImageFile(filePath, options = {}) {
  const {
    platform = process.platform,
    execFile = execFileAsync,
    timeoutMs = 4000,
  } = options;

  if (platform !== 'darwin') return false;
  const targetPath = String(filePath || '').trim();
  if (!targetPath) return false;

  const jxa = `
    function run(argv) {
      ObjC.import('AppKit');
      ObjC.import('Foundation');
      const path = argv[0];
      const data = $.NSData.dataWithContentsOfFile($(path));
      if (!data || data.isNil()) return 'ERR:read_failed';
      let pngData = null;
      if (String(path).toLowerCase().endsWith('.png')) {
        pngData = data;
      } else {
        const img = $.NSImage.alloc.initWithData(data);
        if (!img || img.isNil()) return 'ERR:image_decode_failed';
        const tiff = img.TIFFRepresentation;
        if (!tiff || tiff.isNil()) return 'ERR:tiff_failed';
        const rep = $.NSBitmapImageRep.imageRepWithData(tiff);
        if (!rep || rep.isNil()) return 'ERR:bitmap_rep_failed';
        pngData = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
      }
      if (!pngData || pngData.isNil()) return 'ERR:png_encode_failed';
      const pb = $.NSPasteboard.generalPasteboard;
      pb.clearContents;
      return pb.setDataForType(pngData, $.NSPasteboardTypePNG) ? 'OK' : 'ERR:set_data_failed';
    }
  `;

  try {
    const { stdout } = await execFile('osascript', ['-l', 'JavaScript', '-e', jxa, targetPath], {
      timeout: timeoutMs,
    });
    return String(stdout || '').trim() === 'OK';
  } catch {
    return false;
  }
}

const ACCESSIBILITY_CACHE_DEFAULT_TTL_MS = 1500;
let cachedAccessibilitySnapshot = null;
let cachedAccessibilityAt = 0;

/**
 * Stateless read-only probe for macOS TCC Accessibility trust.
 * Uses a short in-memory micro-cache (1500ms) only for the default execFile
 * to avoid concurrent osascript bursts; never starts background timers.
 */
export async function checkAccessibilityPermission(options = {}) {
  const {
    platform = process.platform,
    execFile = execFileAsync,
    forceRefresh = false,
    cacheTtlMs = ACCESSIBILITY_CACHE_DEFAULT_TTL_MS,
    timeoutMs = 2500,
  } = options;

  if (platform !== 'darwin') {
    return { supported: false, trusted: false };
  }

  const useCache = execFile === execFileAsync && !forceRefresh;
  if (useCache && cachedAccessibilitySnapshot && (Date.now() - cachedAccessibilityAt) < cacheTtlMs) {
    return { ...cachedAccessibilitySnapshot };
  }

  const jxa = 'ObjC.import("ApplicationServices"); String(Boolean($.AXIsProcessTrusted()));';
  let trusted = false;
  try {
    const { stdout } = await execFile('osascript', ['-l', 'JavaScript', '-e', jxa], {
      timeout: timeoutMs,
    });
    trusted = String(stdout || '').trim() === 'true';
  } catch {
    trusted = false;
  }

  const snapshot = { supported: true, trusted };
  if (execFile === execFileAsync) {
    cachedAccessibilitySnapshot = snapshot;
    cachedAccessibilityAt = Date.now();
  }
  return snapshot;
}

/**
 * Prompts macOS TCC Accessibility registration (kAXTrustedCheckOptionPrompt: true)
 * and opens System Settings -> Privacy & Security -> Accessibility.
 */
export async function requestAccessibilityPermission(options = {}) {
  const {
    platform = process.platform,
    execFile = execFileAsync,
    timeoutMs = 4000,
  } = options;

  if (platform !== 'darwin') {
    return { supported: false, trusted: false, openedSettings: false };
  }

  const jxa = [
    'ObjC.import("ApplicationServices");',
    'ObjC.import("Foundation");',
    'const opts = $.NSDictionary.dictionaryWithObjectForKey($(true), $.kAXTrustedCheckOptionPrompt);',
    'String(Boolean($.AXIsProcessTrustedWithOptions(opts)));',
  ].join(' ');

  let trusted = false;
  try {
    const { stdout } = await execFile('osascript', ['-l', 'JavaScript', '-e', jxa], {
      timeout: timeoutMs,
    });
    trusted = String(stdout || '').trim() === 'true';
  } catch {
    trusted = false;
  }

  let openedSettings = false;
  try {
    await execFile('open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'], {
      timeout: timeoutMs,
    });
    openedSettings = true;
  } catch {
    openedSettings = false;
  }

  if (execFile === execFileAsync) {
    cachedAccessibilitySnapshot = { supported: true, trusted };
    cachedAccessibilityAt = Date.now();
  }

  return { supported: true, trusted, openedSettings };
}
