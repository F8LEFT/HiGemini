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
