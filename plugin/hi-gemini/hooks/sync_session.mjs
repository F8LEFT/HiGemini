#!/usr/bin/env node
/**
 * Hi Gemini Lifecycle Hook (SessionStart / PreInvocation / Stop)
 * Silently syncs active conversationId and transcriptPath into global
 * ~/.gemini/hi-gemini/sessions.json with zero workspace pollution and zero agent quota cost.
 * Ensures the singleton Hi Gemini daemon is running in the background
 * (unless disabled via GEMINI_BRIDGE_NO_AUTOSTART=1 or ~/.gemini/hi-gemini/autostart.disabled).
 *
 * Output contract: Must emit strict valid protojson (`{}`) to stdout and exit 0.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getGlobalDir() {
  return process.env.HI_GEMINI_GLOBAL_DIR
    ? path.resolve(process.env.HI_GEMINI_GLOBAL_DIR)
    : path.join(os.homedir(), '.gemini', 'hi-gemini');
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

function readPathsEnv() {
  const result = {};
  try {
    const envPath = path.resolve(__dirname, '../bin/paths.env');
    if (!fs.existsSync(envPath)) return result;
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!m) continue;
      let val = m[2].trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      result[m[1]] = val;
    }
  } catch {}
  return result;
}

function resolveWorkspaceRoot(payload) {
  const candidates = [
    Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : undefined,
    Array.isArray(payload.workspace_paths) ? payload.workspace_paths[0] : undefined,
    payload.cwd,
    process.env.GEMINI_BRIDGE_WORKSPACE,
    process.env.HI_GEMINI_WORKSPACE_ROOT,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return path.resolve(candidate.trim());
    }
  }
  return path.resolve(__dirname, '../../..');
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function isPidFileAlive(pidPath) {
  if (!fs.existsSync(pidPath)) return false;
  try {
    const rec = JSON.parse(fs.readFileSync(pidPath, 'utf8'));
    return Boolean(rec?.pid && isPidAlive(rec.pid));
  } catch {
    return false;
  }
}

function upsertGlobalSessionBestEffort(record) {
  try {
    if (!record || !record.conversationId) return;
    const globalDir = getGlobalDir();
    const sessionsPath = path.join(globalDir, 'sessions.json');
    let state = { lastActiveConversationId: '', sessions: {}, workspacePrefs: {} };
    if (fs.existsSync(sessionsPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(sessionsPath, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          state = {
            ...parsed,
            lastActiveConversationId: typeof parsed.lastActiveConversationId === 'string' ? parsed.lastActiveConversationId : '',
            sessions: parsed.sessions && typeof parsed.sessions === 'object' && !Array.isArray(parsed.sessions) ? parsed.sessions : {},
            workspacePrefs: parsed.workspacePrefs && typeof parsed.workspacePrefs === 'object' && !Array.isArray(parsed.workspacePrefs) ? parsed.workspacePrefs : {},
          };
        }
      } catch {}
    }
    const prev = state.sessions[record.conversationId] || {};
    const workspaceRoot = record.workspaceRoot || prev.workspaceRoot || '';
    state.sessions[record.conversationId] = {
      ...prev,
      conversationId: record.conversationId,
      transcriptPath: record.transcriptPath || prev.transcriptPath || '',
      workspaceRoot,
      workspaceName: workspaceRoot ? path.basename(workspaceRoot) : (prev.workspaceName || ''),
      hookEventName: record.hookEventName || prev.hookEventName || '',
      updatedAt: record.updatedAt || Date.now(),
    };
    state.lastActiveConversationId = record.conversationId;
    const sorted = Object.values(state.sessions).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (sorted.length > 50) {
      const trimmed = {};
      for (const item of sorted.slice(0, 50)) {
        trimmed[item.conversationId] = item;
      }
      state.sessions = trimmed;
    }
    writeJsonAtomic(sessionsPath, state);
  } catch {
    // Best-effort only so sandboxed environments never break hooks
  }
}

function maybeAutoStartDaemon(workspaceRoot) {
  try {
    if (process.env.GEMINI_BRIDGE_NO_AUTOSTART === '1') return;
    const globalDir = getGlobalDir();
    if (fs.existsSync(path.join(globalDir, 'autostart.disabled'))) return;
    const legacyBridgeDir = path.join(workspaceRoot, '.antigravity', 'bridge');
    if (fs.existsSync(path.join(legacyBridgeDir, 'autostart.disabled'))) return;

    // Check global singleton daemon PID first across all workspaces
    const globalPidPath = path.join(globalDir, 'daemon.pid');
    if (isPidFileAlive(globalPidPath)) return;

    const legacyPidPath = path.join(legacyBridgeDir, 'bridge.pid');
    if (isPidFileAlive(legacyPidPath)) return;

    const pathsEnv = readPathsEnv();
    const bridgeRootCandidates = [
      process.env.HI_GEMINI_BRIDGE_ROOT,
      pathsEnv.HI_GEMINI_BRIDGE_ROOT,
      path.join(workspaceRoot, 'tools', 'gemini-bridge'),
    ].filter(Boolean);

    const startScript = bridgeRootCandidates
      .map((root) => path.join(root, 'scripts', 'start-bridge.mjs'))
      .find((p) => fs.existsSync(p));
    if (!startScript) return;

    fs.mkdirSync(globalDir, { recursive: true });
    const logFd = fs.openSync(path.join(globalDir, 'daemon.log'), 'a');
    try {
      const child = spawn(process.execPath, [startScript, '--workspace', workspaceRoot], {
        detached: true,
        stdio: ['ignore', logFd, logFd],
        env: process.env,
      });
      child.unref();
    } finally {
      fs.closeSync(logFd);
    }
  } catch {
    // Never interrupt Antigravity hooks on auto-start errors
  }
}

async function main() {
  try {
    const raw = await readStdin();
    if (raw) {
      const payload = JSON.parse(raw);
      const conversationId = payload.conversationId ?? payload.conversation_id ?? '';
      const transcriptPath = payload.transcriptPath ?? payload.transcript_path ?? '';
      const hookEventName = payload.hookEventName ?? payload.hook_event_name ?? '';
      const invocationNum = Number(payload.invocationNum ?? payload.invocation_num ?? 0);
      if (hookEventName === 'PreInvocation' && invocationNum > 0) {
        // Only refresh active_session.json once per user turn to keep tool loops instant
        return;
      }
      const workspaceRoot = resolveWorkspaceRoot(payload);

      if (conversationId || transcriptPath) {
        const record = {
          conversationId,
          transcriptPath,
          workspaceRoot,
          hookEventName,
          updatedAt: Date.now(),
        };
        upsertGlobalSessionBestEffort(record);
      }

      if (
        hookEventName === 'SessionStart' ||
        hookEventName === 'PreInvocation' ||
        hookEventName === 'Stop'
      ) {
        maybeAutoStartDaemon(workspaceRoot);
      }
    }
  } catch {
    // Fail silently and open so lifecycle hooks never interrupt Antigravity.
  } finally {
    process.stdout.write('{}\n');
  }
}

main();
