import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getBridgePaths, getGlobalBridgePaths, readJsonSafe } from './session-store.mjs';
import { probeCdp } from './mode-resolver.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_START_SCRIPT = path.resolve(__dirname, '../scripts/start-bridge.mjs');

export function isProcessAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function httpJsonRequest({ host = '127.0.0.1', port = 19224, method = 'GET', reqPath = '/health', timeoutMs = 800, body = null }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const req = http.request(
      {
        host,
        port,
        path: reqPath,
        method,
        timeout: timeoutMs,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try {
              finish({ ok: true, statusCode: res.statusCode, data: data ? JSON.parse(data) : {} });
            } catch {
              finish({ ok: true, statusCode: res.statusCode, data: { raw: data } });
            }
          } else {
            finish({ ok: false, statusCode: res.statusCode, error: data || `HTTP ${res.statusCode}` });
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      finish({ ok: false, error: 'Timeout' });
    });
    req.on('error', (err) => {
      finish({ ok: false, error: err.message });
    });
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

export function probeDaemonHealth(port = 19224, timeoutMs = 800) {
  return httpJsonRequest({ port, method: 'GET', reqPath: '/health', timeoutMs });
}

export function readPidFile(workspaceRoot) {
  const globalPid = readJsonSafe(getGlobalBridgePaths().pidPath, null);
  if (globalPid?.pid) return globalPid;
  const { pidPath } = getBridgePaths(workspaceRoot);
  return readJsonSafe(pidPath, null);
}

export function removePidFile(workspaceRoot) {
  for (const pidPath of [getGlobalBridgePaths().pidPath, getBridgePaths(workspaceRoot).pidPath]) {
    try {
      if (fs.existsSync(pidPath)) fs.unlinkSync(pidPath);
    } catch {}
  }
}

/**
 * Combines live PID check, control-port /health, and Mode A CDP probe.
 */
export async function getDaemonStatus(workspaceRoot, config = {}) {
  const controlPort = config.controlPort || 19224;
  const modeAPort = config.modeA?.port || 19222;
  const modeAHost = config.modeA?.host || '127.0.0.1';

  const [health, probeA] = await Promise.all([
    probeDaemonHealth(controlPort, 600),
    probeCdp(modeAHost, modeAPort, 600),
  ]);
  const pidRecord = readPidFile(workspaceRoot);
  const pidAlive = Boolean(pidRecord?.pid && isProcessAlive(pidRecord.pid));

  return {
    running: Boolean(health.ok),
    pid: health.ok ? (health.data?.pid || pidRecord?.pid || null) : (pidAlive ? pidRecord.pid : null),
    mode: health.ok ? (health.data?.mode || '') : '',
    modeLabel: health.ok ? (health.data?.modeLabel || '') : '',
    waitingModeA: Boolean(health.ok && (health.data?.mode === 'waiting_mode_a' || health.data?.waitingModeA)),
    cdpConnected: Boolean(health.ok && health.data?.cdpConnected),
    controlPort,
    modeAPort,
    modeAReachable: Boolean(probeA.ok),
    accessibility: health.ok && health.data?.accessibility ? health.data.accessibility : null,
    activeSession: health.ok ? (health.data?.activeSession || null) : null,
    startedAt: health.ok ? (health.data?.startedAt || null) : null,
  };
}

/**
 * Ensures a single background bridge daemon instance is running (PID + /health singleton lock).
 */
export async function ensureDaemonRunning(workspaceRoot, config = {}, options = {}) {
  const controlPort = config.controlPort || 19224;
  const existing = await probeDaemonHealth(controlPort, 600);
  if (existing.ok) {
    return {
      ok: true,
      alreadyRunning: true,
      health: existing.data,
    };
  }

  const pidRecord = readPidFile(workspaceRoot);
  if (pidRecord?.pid && !isProcessAlive(pidRecord.pid)) {
    removePidFile(workspaceRoot);
  }

  const { globalDir, logPath } = getGlobalBridgePaths();
  fs.mkdirSync(globalDir, { recursive: true });
  const logFd = fs.openSync(logPath, 'a');

  const startScript = options.startScript || DEFAULT_START_SCRIPT;
  const nodeBin = options.nodeBinary || process.execPath;
  const args = [startScript, '--workspace', workspaceRoot];
  if (options.mode) args.push('--mode', options.mode);

  try {
    const child = spawn(nodeBin, args, {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: process.env,
    });
    child.unref();
  } finally {
    fs.closeSync(logFd);
  }

  const timeoutMs = options.startupTimeoutMs ?? 15000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const health = await probeDaemonHealth(controlPort, 600);
    if (health.ok) {
      return {
        ok: true,
        alreadyRunning: false,
        health: health.data,
      };
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  return {
    ok: false,
    alreadyRunning: false,
    error: `桥接守护进程启动超时（控制端口 ${controlPort} 未响应），请查看 ~/.gemini/hi-gemini/daemon.log`,
  };
}

/**
 * Stops the running daemon gracefully via POST /shutdown, falling back to SIGTERM.
 */
export async function stopDaemon(workspaceRoot, config = {}) {
  const controlPort = config.controlPort || 19224;
  const shutdownRes = await httpJsonRequest({
    port: controlPort,
    method: 'POST',
    reqPath: '/shutdown',
    timeoutMs: 1200,
  });

  if (shutdownRes.ok) {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const h = await probeDaemonHealth(controlPort, 300);
      if (!h.ok) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    removePidFile(workspaceRoot);
    return { ok: true, stoppedVia: 'http' };
  }

  const pidRecord = readPidFile(workspaceRoot);
  if (pidRecord?.pid && isProcessAlive(pidRecord.pid)) {
    try {
      process.kill(pidRecord.pid, 'SIGTERM');
    } catch {}
    removePidFile(workspaceRoot);
    return { ok: true, stoppedVia: 'sigterm' };
  }

  removePidFile(workspaceRoot);
  return { ok: true, stoppedVia: 'not_running' };
}

export async function restartDaemon(workspaceRoot, config = {}, options = {}) {
  await stopDaemon(workspaceRoot, config);
  await new Promise((r) => setTimeout(r, 350));
  return ensureDaemonRunning(workspaceRoot, config, options);
}

/**
 * Ensures daemon is running and calls POST /focus to bring Gemini up on the bound session URL with HUD.
 */
export async function triggerDaemonFocus(workspaceRoot, config = {}, options = {}) {
  const ensured = await ensureDaemonRunning(workspaceRoot, config, options);
  if (!ensured.ok) return ensured;

  const controlPort = config.controlPort || 19224;
  const focusRes = await httpJsonRequest({
    port: controlPort,
    method: 'POST',
    reqPath: '/focus',
    timeoutMs: 8000,
    body: {
      workspaceRoot,
      conversationId: options.conversationId || '',
      forceModeB: Boolean(options.forceModeB),
    },
  });
  if (!focusRes.ok) {
    return { ok: false, error: focusRes.error || '无法唤醒 Gemini 页面' };
  }
  return {
    ok: true,
    alreadyRunning: ensured.alreadyRunning,
    ...focusRes.data,
  };
}
