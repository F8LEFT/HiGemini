import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Converts a macOS AppKit Cocoa NSScreen visibleFrame (origin at bottom-left of primary screen)
 * into Quartz / System Events coordinates (origin at top-left of primary screen).
 */
export function cocoaToQuartzRect(visibleFrame, primaryScreenHeight) {
  const x = Math.round(visibleFrame.x);
  const w = Math.round(visibleFrame.w);
  const h = Math.round(visibleFrame.h);
  const y = Math.round(primaryScreenHeight - (visibleFrame.y + visibleFrame.h));
  return { x, y, w, h };
}

/**
 * Splits a screen workArea rectangle into left/right side-by-side rectangles.
 */
export function computeSplitRects(workArea, leftRatio = 0.55, rightRatio = 0.45) {
  const totalRatio = leftRatio + rightRatio;
  const normalizedLeft = totalRatio > 0 ? leftRatio / totalRatio : 0.55;
  const leftW = Math.round(workArea.w * normalizedLeft);
  const rightW = Math.max(200, workArea.w - leftW);
  return {
    left: {
      x: Math.round(workArea.x),
      y: Math.round(workArea.y),
      w: leftW,
      h: Math.round(workArea.h),
    },
    right: {
      x: Math.round(workArea.x + leftW),
      y: Math.round(workArea.y),
      w: rightW,
      h: Math.round(workArea.h),
    },
  };
}

/**
 * Reads the primary display visible work area (in top-left coordinates).
 */
export async function getScreenWorkArea() {
  if (process.platform === 'darwin') {
    const jxa = `
      ObjC.import('AppKit');
      const screens = $.NSScreen.screens;
      const primary = screens.objectAtIndex(0);
      const primaryH = Number(primary.frame.size.height);
      const main = $.NSScreen.mainScreen || primary;
      const vf = main.visibleFrame;
      JSON.stringify({
        primaryHeight: primaryH,
        visibleFrame: {
          x: Number(vf.origin.x),
          y: Number(vf.origin.y),
          w: Number(vf.size.width),
          h: Number(vf.size.height)
        }
      });
    `;
    try {
      const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', jxa], {
        timeout: 4000,
      });
      const parsed = JSON.parse(stdout.trim());
      return cocoaToQuartzRect(parsed.visibleFrame, parsed.primaryHeight);
    } catch {
      return { x: 0, y: 25, w: 1440, h: 875 };
    }
  }

  if (process.platform === 'win32') {
    const ps = `
      Add-Type -AssemblyName System.Windows.Forms
      $wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
      Write-Output (@{ x=$wa.X; y=$wa.Y; w=$wa.Width; h=$wa.Height } | ConvertTo-Json -Compress)
    `;
    try {
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', ps], {
        timeout: 5000,
      });
      return JSON.parse(stdout.trim());
    } catch {
      return { x: 0, y: 0, w: 1920, h: 1040 };
    }
  }

  return { x: 0, y: 0, w: 1440, h: 900 };
}

async function tileWindowsMacOS(config, rects) {
  const payload = JSON.stringify({
    left: rects.left,
    right: rects.right,
    antigravityProcessNames: config.antigravityProcessNames || ['Antigravity'],
    geminiTitleKeywords: config.geminiTitleKeywords || ['Gemini'],
  });

  const jxa = `
    const cfg = ${payload};
    const se = Application('System Events');
    const result = {
      ok: false,
      platform: 'darwin',
      tiledAntigravity: false,
      tiledGemini: false,
      needsAccessibilityPermission: false,
      message: ''
    };

    function matchesAny(text, keywords) {
      const lower = String(text || '').toLowerCase();
      return keywords.some(k => lower.includes(String(k).toLowerCase()));
    }

    function applyBounds(win, rect) {
      win.position = [rect.x, rect.y];
      win.size = [rect.w, rect.h];
    }

    try {
      const procs = se.applicationProcesses();

      // 1. Tile Antigravity main window to the left
      for (const proc of procs) {
        const pname = String(proc.name() || '');
        if (!matchesAny(pname, cfg.antigravityProcessNames)) continue;
        const wins = proc.windows();
        if (wins && wins.length > 0) {
          applyBounds(wins[0], cfg.left);
          result.tiledAntigravity = true;
          break;
        }
      }

      // 2. Tile Chrome/Edge Gemini App window to the right
      const browserProcs = procs.filter(p => {
        const n = String(p.name() || '').toLowerCase();
        return n.includes('chrome') || n.includes('edge');
      });

      let geminiWin = null;
      let fallbackWin = null;
      for (const proc of browserProcs) {
        let wins = [];
        try { wins = proc.windows(); } catch (e) { continue; }
        for (const win of wins) {
          let title = '';
          try { title = String(win.name() || ''); } catch (e) {}
          if (matchesAny(title, cfg.geminiTitleKeywords)) {
            geminiWin = win;
            break;
          }
          if (!fallbackWin) fallbackWin = win;
        }
        if (geminiWin) break;
      }

      const targetWin = geminiWin || fallbackWin;
      if (targetWin) {
        applyBounds(targetWin, cfg.right);
        result.tiledGemini = true;
      }

      result.ok = result.tiledAntigravity || result.tiledGemini;
      if (result.tiledAntigravity && result.tiledGemini) {
        result.message = '已按左右分屏对齐 Antigravity 与 Gemini 窗口';
      } else if (result.tiledGemini) {
        result.message = '已将 Gemini 窗口对齐至右侧（未找到 Antigravity 主窗口）';
      } else if (result.tiledAntigravity) {
        result.message = '已将 Antigravity 窗口对齐至左侧（未找到 Gemini 独立窗口）';
      } else {
        result.message = '未找到可对齐的 Antigravity 或 Gemini 窗口';
      }
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      const isPerm = msg.includes('-1719') || msg.includes('-25211') || /assistive|accessibility|not allowed/i.test(msg);
      result.needsAccessibilityPermission = isPerm;
      result.message = isPerm
        ? '缺少 macOS 辅助功能权限：请前往「系统设置 → 隐私与安全性 → 辅助功能」勾选终端或 Node 后重试'
        : ('窗口平铺失败: ' + msg);
    }

    JSON.stringify(result);
  `;

  try {
    const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', jxa], {
      timeout: 8000,
    });
    return { ...JSON.parse(stdout.trim()), rects };
  } catch (err) {
    const msg = String(err?.stderr || err?.message || err);
    const isPerm = msg.includes('-1719') || msg.includes('-25211') || /assistive|accessibility|not allowed/i.test(msg);
    return {
      ok: false,
      platform: 'darwin',
      tiledAntigravity: false,
      tiledGemini: false,
      needsAccessibilityPermission: isPerm,
      message: isPerm
        ? '缺少 macOS 辅助功能权限：请前往「系统设置 → 隐私与安全性 → 辅助功能」勾选终端或 Node 后重试'
        : `窗口平铺执行失败: ${msg.trim()}`,
      rects,
    };
  }
}

async function tileWindowsWindows(config, rects) {
  const antiKey = (config.antigravityProcessNames?.[0] || 'Antigravity').replace(/'/g, "''");
  const geminiKey = (config.geminiTitleKeywords?.[0] || 'Gemini').replace(/'/g, "''");
  const ps = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class AgWinTiler {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  public static IntPtr FindByTitle(string keyword) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      var sb = new StringBuilder(512);
      GetWindowText(hWnd, sb, sb.Capacity);
      var t = sb.ToString();
      if (!string.IsNullOrEmpty(t) && t.IndexOf(keyword, StringComparison.OrdinalIgnoreCase) >= 0) {
        found = hWnd;
        return false;
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
$anti = [AgWinTiler]::FindByTitle('${antiKey}')
$gem = [AgWinTiler]::FindByTitle('${geminiKey}')
$ta = $false
$tg = $false
if ($anti -ne [IntPtr]::Zero) {
  [void][AgWinTiler]::ShowWindow($anti, 9)
  [void][AgWinTiler]::MoveWindow($anti, ${rects.left.x}, ${rects.left.y}, ${rects.left.w}, ${rects.left.h}, $true)
  $ta = $true
}
if ($gem -ne [IntPtr]::Zero) {
  [void][AgWinTiler]::ShowWindow($gem, 9)
  [void][AgWinTiler]::MoveWindow($gem, ${rects.right.x}, ${rects.right.y}, ${rects.right.w}, ${rects.right.h}, $true)
  [void][AgWinTiler]::SetForegroundWindow($gem)
  $tg = $true
}
Write-Output (@{ ok=($ta -or $tg); platform='win32'; tiledAntigravity=$ta; tiledGemini=$tg } | ConvertTo-Json -Compress)
`;
  try {
    const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', ps], {
      timeout: 8000,
    });
    const parsed = JSON.parse(stdout.trim());
    return {
      ...parsed,
      message: parsed.ok ? '已按左右分屏对齐窗口' : '未找到可对齐的 Antigravity 或 Gemini 窗口',
      rects,
    };
  } catch (err) {
    return {
      ok: false,
      platform: 'win32',
      message: `Windows 窗口平铺失败: ${err?.message || err}`,
      rects,
    };
  }
}

async function tileWindowsLinux(config, rects) {
  const antiKey = config.antigravityProcessNames?.[0] || 'Antigravity';
  const geminiKey = config.geminiTitleKeywords?.[0] || 'Gemini';
  try {
    await execFileAsync('which', ['wmctrl']);
    let tiledAntigravity = false;
    let tiledGemini = false;
    try {
      await execFileAsync('wmctrl', ['-r', antiKey, '-b', 'remove,maximized_vert,maximized_horz']);
      await execFileAsync('wmctrl', ['-r', antiKey, '-e', `0,${rects.left.x},${rects.left.y},${rects.left.w},${rects.left.h}`]);
      tiledAntigravity = true;
    } catch {}
    try {
      await execFileAsync('wmctrl', ['-r', geminiKey, '-b', 'remove,maximized_vert,maximized_horz']);
      await execFileAsync('wmctrl', ['-r', geminiKey, '-e', `0,${rects.right.x},${rects.right.y},${rects.right.w},${rects.right.h}`]);
      tiledGemini = true;
    } catch {}
    return {
      ok: tiledAntigravity || tiledGemini,
      platform: 'linux',
      tiledAntigravity,
      tiledGemini,
      message: tiledAntigravity || tiledGemini ? '已通过 wmctrl 对齐窗口' : '未匹配到 Antigravity 或 Gemini 窗口',
      rects,
    };
  } catch {
    return {
      ok: false,
      platform: 'linux',
      fallbackUsed: true,
      message: '未检测到 wmctrl，已依赖 Chrome 启动参数将 Gemini 固定在右侧区域',
      rects,
    };
  }
}

/**
 * Arranges Antigravity on the left (default 55%) and Gemini App on the right (default 45%).
 * Never throws: returns a structured result object.
 */
export async function tileWindows(tilingConfig = {}) {
  const leftRatio = tilingConfig.leftRatio ?? 0.55;
  const rightRatio = tilingConfig.rightRatio ?? 0.45;
  const workArea = await getScreenWorkArea();
  const rects = computeSplitRects(workArea, leftRatio, rightRatio);

  if (process.platform === 'darwin') {
    return tileWindowsMacOS(tilingConfig, rects);
  }
  if (process.platform === 'win32') {
    return tileWindowsWindows(tilingConfig, rects);
  }
  return tileWindowsLinux(tilingConfig, rects);
}
