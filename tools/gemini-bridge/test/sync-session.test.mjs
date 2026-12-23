import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_DIR = path.resolve(__dirname, '../../../plugin/hi-gemini');
const HOOK_SCRIPT = path.join(PLUGIN_DIR, 'hooks', 'sync_session.mjs');
const HOOK_WRAPPER = path.join(PLUGIN_DIR, 'bin', 'run-hook.sh');

test('sync_session.mjs handles SessionStart and Stop and outputs strict {} without creating workspace .antigravity/', () => {
  const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-hook-ws-'));
  const globalDir = path.join(os.tmpdir(), `ag-hook-global-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    for (const eventName of ['SessionStart', 'Stop']) {
      const payload = {
        conversationId: `conv-${eventName}`,
        workspacePaths: [tmpWorkspace],
        transcriptPath: path.join(tmpWorkspace, 'transcript.jsonl'),
        hookEventName: eventName,
        cwd: tmpWorkspace,
      };
      const stdout = execFileSync(process.execPath, [HOOK_SCRIPT], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
        env: {
          ...process.env,
          GEMINI_BRIDGE_NO_AUTOSTART: '1',
          HI_GEMINI_GLOBAL_DIR: globalDir,
        },
      });
      assert.deepEqual(JSON.parse(stdout.trim()), {});
      assert.equal(fs.existsSync(path.join(tmpWorkspace, '.antigravity')), false, 'Hook must NEVER create workspace .antigravity/');

      const globalSessions = JSON.parse(fs.readFileSync(path.join(globalDir, 'sessions.json'), 'utf8'));
      const saved = globalSessions.sessions[`conv-${eventName}`];
      assert.ok(saved);
      assert.equal(saved.conversationId, `conv-${eventName}`);
      assert.equal(saved.transcriptPath, payload.transcriptPath);
      assert.equal(saved.hookEventName, eventName);
      assert.equal(saved.workspaceRoot, path.resolve(tmpWorkspace));
      assert.equal(typeof saved.updatedAt, 'number');
    }
  } finally {
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
    fs.rmSync(globalDir, { recursive: true, force: true });
  }
});

test('run-hook.sh succeeds under bare macOS GUI PATH', () => {
  const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-hook-gui-'));
  const globalDir = path.join(os.tmpdir(), `ag-hook-gui-global-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    const payload = {
      conversationId: 'conv-gui-path',
      workspacePaths: [tmpWorkspace],
      transcriptPath: path.join(tmpWorkspace, 'transcript.jsonl'),
      hookEventName: 'Stop',
      cwd: tmpWorkspace,
    };
    const stdout = execFileSync('bash', [HOOK_WRAPPER], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
      env: {
        HOME: process.env.HOME || os.homedir(),
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        PLUGIN_ROOT: PLUGIN_DIR,
        GEMINI_BRIDGE_NO_AUTOSTART: '1',
        HI_GEMINI_GLOBAL_DIR: globalDir,
      },
    });
    assert.deepEqual(JSON.parse(stdout.trim()), {});
    assert.equal(fs.existsSync(path.join(tmpWorkspace, '.antigravity')), false, 'run-hook.sh must not pollute workspace');
    const globalSessions = JSON.parse(fs.readFileSync(path.join(globalDir, 'sessions.json'), 'utf8'));
    assert.ok(globalSessions.sessions['conv-gui-path']);
  } finally {
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
    fs.rmSync(globalDir, { recursive: true, force: true });
  }
});

test('sync_session.mjs respects global autostart.disabled opt-out file', () => {
  const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-hook-optout-'));
  const globalDir = path.join(os.tmpdir(), `ag-hook-optout-g-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    fs.mkdirSync(globalDir, { recursive: true });
    fs.writeFileSync(path.join(globalDir, 'autostart.disabled'), 'disabled\n', 'utf8');

    const markerPath = path.join(tmpWorkspace, 'spawned.marker');
    const fakeStartDir = path.join(tmpWorkspace, 'tools', 'gemini-bridge', 'scripts');
    fs.mkdirSync(fakeStartDir, { recursive: true });
    fs.writeFileSync(
      path.join(fakeStartDir, 'start-bridge.mjs'),
      `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(markerPath)}, 'yes');\n`,
      'utf8'
    );

    const payload = {
      conversationId: 'conv-optout',
      workspacePaths: [tmpWorkspace],
      transcriptPath: path.join(tmpWorkspace, 'transcript.jsonl'),
      hookEventName: 'SessionStart',
      cwd: tmpWorkspace,
    };
    const stdout = execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
      env: {
        ...process.env,
        HI_GEMINI_GLOBAL_DIR: globalDir,
      },
    });
    assert.deepEqual(JSON.parse(stdout.trim()), {});
    assert.equal(fs.existsSync(markerPath), false, 'Should not spawn daemon when global autostart.disabled exists');
    assert.equal(fs.existsSync(path.join(tmpWorkspace, '.antigravity')), false);
  } finally {
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
    fs.rmSync(globalDir, { recursive: true, force: true });
  }
});

test('sync_session.mjs refreshes global sessions on PreInvocation invocationNum=0 and skips invocationNum>0', () => {
  const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-hook-preinv-'));
  const globalDir = path.join(os.tmpdir(), `ag-hook-preinv-g-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    const globalSessionsPath = path.join(globalDir, 'sessions.json');
    execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({
        conversationId: 'conv-turn-0',
        workspacePaths: [tmpWorkspace],
        transcriptPath: path.join(tmpWorkspace, 't0.jsonl'),
        hookEventName: 'PreInvocation',
        invocationNum: 0,
      }),
      encoding: 'utf8',
      env: {
        ...process.env,
        GEMINI_BRIDGE_NO_AUTOSTART: '1',
        HI_GEMINI_GLOBAL_DIR: globalDir,
      },
    });
    const first = JSON.parse(fs.readFileSync(globalSessionsPath, 'utf8'));
    assert.equal(first.lastActiveConversationId, 'conv-turn-0');

    execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({
        conversationId: 'conv-turn-1-skipped',
        workspacePaths: [tmpWorkspace],
        transcriptPath: path.join(tmpWorkspace, 't1.jsonl'),
        hookEventName: 'PreInvocation',
        invocationNum: 1,
      }),
      encoding: 'utf8',
      env: {
        ...process.env,
        GEMINI_BRIDGE_NO_AUTOSTART: '1',
        HI_GEMINI_GLOBAL_DIR: globalDir,
      },
    });
    const second = JSON.parse(fs.readFileSync(globalSessionsPath, 'utf8'));
    assert.equal(second.lastActiveConversationId, 'conv-turn-0', 'invocationNum > 0 must skip writing sessions.json');
    assert.equal(fs.existsSync(path.join(tmpWorkspace, '.antigravity')), false);
  } finally {
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
    fs.rmSync(globalDir, { recursive: true, force: true });
  }
});

test('sync_session.mjs PreInvocation invocationNum=0 respects autostart.disabled', () => {
  const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-hook-preinv-optout-'));
  try {
    const bridgeDir = path.join(tmpWorkspace, '.antigravity', 'bridge');
    fs.mkdirSync(bridgeDir, { recursive: true });
    fs.writeFileSync(path.join(bridgeDir, 'autostart.disabled'), 'disabled\n', 'utf8');

    const markerPath = path.join(tmpWorkspace, 'spawned.marker');
    const fakeStartDir = path.join(tmpWorkspace, 'tools', 'gemini-bridge', 'scripts');
    fs.mkdirSync(fakeStartDir, { recursive: true });
    fs.writeFileSync(
      path.join(fakeStartDir, 'start-bridge.mjs'),
      `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(markerPath)}, 'yes');\n`,
      'utf8'
    );

    const stdout = execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: JSON.stringify({
        conversationId: 'conv-preinv-optout',
        workspacePaths: [tmpWorkspace],
        transcriptPath: path.join(tmpWorkspace, 't.jsonl'),
        hookEventName: 'PreInvocation',
        invocationNum: 0,
      }),
      encoding: 'utf8',
      env: {
        ...process.env,
        HI_GEMINI_GLOBAL_DIR: path.join(tmpWorkspace, '.global-test'),
      },
    });
    assert.deepEqual(JSON.parse(stdout.trim()), {});
    assert.equal(fs.existsSync(markerPath), false, 'PreInvocation should respect autostart.disabled');
  } finally {
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
  }
});

test('sync_session.mjs tracks multiple workspaces in global sessions.json and respects alive global daemon.pid', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-hook-global-'));
  const globalDir = path.join(tmpRoot, 'global');
  const wsA = path.join(tmpRoot, 'workspace-a');
  const wsB = path.join(tmpRoot, 'workspace-b');
  try {
    fs.mkdirSync(globalDir, { recursive: true });
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });

    // Place a live PID (our own test process) into global daemon.pid
    fs.writeFileSync(
      path.join(globalDir, 'daemon.pid'),
      JSON.stringify({ pid: process.pid, controlPort: 19224 }),
      'utf8'
    );

    const markerPath = path.join(tmpRoot, 'spawned.marker');
    const fakeStartDir = path.join(wsB, 'tools', 'gemini-bridge', 'scripts');
    fs.mkdirSync(fakeStartDir, { recursive: true });
    fs.writeFileSync(
      path.join(fakeStartDir, 'start-bridge.mjs'),
      `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(markerPath)}, 'yes');\n`,
      'utf8'
    );

    for (const [ws, cid] of [[wsA, 'conv-ws-a'], [wsB, 'conv-ws-b']]) {
      const stdout = execFileSync(process.execPath, [HOOK_SCRIPT], {
        input: JSON.stringify({
          conversationId: cid,
          workspacePaths: [ws],
          transcriptPath: path.join(ws, 'transcript.jsonl'),
          hookEventName: 'SessionStart',
        }),
        encoding: 'utf8',
        env: { ...process.env, HI_GEMINI_GLOBAL_DIR: globalDir },
      });
      assert.deepEqual(JSON.parse(stdout.trim()), {});
    }

    const sessions = JSON.parse(fs.readFileSync(path.join(globalDir, 'sessions.json'), 'utf8'));
    assert.equal(sessions.lastActiveConversationId, 'conv-ws-b');
    assert.equal(sessions.sessions['conv-ws-a'].workspaceName, 'workspace-a');
    assert.equal(sessions.sessions['conv-ws-b'].workspaceName, 'workspace-b');
    assert.equal(fs.existsSync(markerPath), false, 'Alive global daemon.pid must prevent spawning duplicate daemon');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('sync_session.mjs preserves workspacePrefs and per-session coldStartDismissed across hooks', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-hook-preserve-'));
  const globalDir = path.join(tmpRoot, 'global');
  const ws = path.join(tmpRoot, 'FquantMobile');
  try {
    fs.mkdirSync(globalDir, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });
    const sessionsPath = path.join(globalDir, 'sessions.json');
    const resolvedWs = path.resolve(ws);
    fs.writeFileSync(
      sessionsPath,
      JSON.stringify({
        lastActiveConversationId: 'conv-preserve',
        sessions: {
          'conv-preserve': {
            conversationId: 'conv-preserve',
            transcriptPath: path.join(ws, 't.jsonl'),
            workspaceRoot: resolvedWs,
            workspaceName: 'FquantMobile',
            hookEventName: 'Stop',
            coldStartDismissed: true,
            updatedAt: 1000,
          },
        },
        workspacePrefs: {
          [resolvedWs]: {
            partnerSkill: 'fquantmobile-partner',
            updatedAt: 1000,
          },
        },
      }, null, 2) + '\n',
      'utf8'
    );

    for (const [hookEventName, extra] of [
      ['SessionStart', {}],
      ['PreInvocation', { invocationNum: 0 }],
      ['Stop', {}],
    ]) {
      const stdout = execFileSync(process.execPath, [HOOK_SCRIPT], {
        input: JSON.stringify({
          conversationId: 'conv-preserve',
          workspacePaths: [ws],
          transcriptPath: path.join(ws, 't.jsonl'),
          hookEventName,
          ...extra,
        }),
        encoding: 'utf8',
        env: {
          ...process.env,
          GEMINI_BRIDGE_NO_AUTOSTART: '1',
          HI_GEMINI_GLOBAL_DIR: globalDir,
        },
      });
      assert.deepEqual(JSON.parse(stdout.trim()), {});
      const after = JSON.parse(fs.readFileSync(sessionsPath, 'utf8'));
      assert.deepEqual(
        after.workspacePrefs?.[resolvedWs],
        { partnerSkill: 'fquantmobile-partner', updatedAt: 1000 },
        `Hook ${hookEventName} must preserve workspacePrefs`
      );
      assert.equal(
        after.sessions?.['conv-preserve']?.coldStartDismissed,
        true,
        `Hook ${hookEventName} must preserve coldStartDismissed`
      );
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
