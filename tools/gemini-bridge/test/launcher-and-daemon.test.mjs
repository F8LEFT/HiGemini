import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  buildWindowsShortcutScript,
  ensureLocalNoProxy,
  generateDebugLauncher,
  isLightweightMacWrapper,
  parseExistingLauncher,
  removeOrRestoreLauncher,
  scanLauncherSources,
} from '../src/launcher-generator.mjs';
import { probeDaemonHealth } from '../src/daemon-manager.mjs';

test('parseExistingLauncher imports host app path, env vars, and extra args from .app bundle', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-parse-app-'));
  try {
    const appDir = path.join(tmpDir, 'Antigravity (No-TUN).app');
    fs.mkdirSync(path.join(appDir, 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(
      path.join(appDir, 'Contents', 'Info.plist'),
      `<plist><dict><key>CFBundleExecutable</key><string>launcher</string></dict></plist>`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(appDir, 'Contents', 'MacOS', 'launcher'),
      `#!/bin/sh
exec /usr/bin/open -a "/Applications/Antigravity.app" \\
  --env HTTP_PROXY="http://127.0.0.1:2333" \\
  --env HTTPS_PROXY="http://127.0.0.1:2333" \\
  --env NO_PROXY="localhost,127.0.0.1" \\
  --args --remote-debugging-port=19222 --disable-features=Foo "$@"
`,
      'utf8'
    );

    const parsed = parseExistingLauncher(appDir);
    assert.equal(parsed.hostAppPath, '/Applications/Antigravity.app');
    assert.equal(parsed.debugPort, 19222);
    assert.equal(parsed.envVars.length, 3);
    assert.deepEqual(parsed.envVars[0], { key: 'HTTP_PROXY', value: 'http://127.0.0.1:2333' });
    assert.deepEqual(parsed.extraArgs, ['--disable-features=Foo']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ensureLocalNoProxy appends localhost, 127.0.0.1, ::1 when proxy vars exist', () => {
  const out = ensureLocalNoProxy([
    { key: 'HTTP_PROXY', value: 'http://127.0.0.1:2333' },
    { key: 'NO_PROXY', value: 'example.com' },
  ]);
  const noProxy = out.find((e) => e.key === 'NO_PROXY');
  assert.ok(noProxy.value.includes('localhost'));
  assert.ok(noProxy.value.includes('127.0.0.1'));
  assert.ok(noProxy.value.includes('::1'));
  assert.ok(out.some((e) => e.key === 'no_proxy'));
});

test('generateDebugLauncher builds a valid executable macOS .app bundle preserving env vars', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-gen-app-'));
  try {
    const fakeHost = path.join(tmpDir, 'Host.app');
    fs.mkdirSync(path.join(fakeHost, 'Contents', 'Resources'), { recursive: true });
    fs.writeFileSync(path.join(fakeHost, 'Contents', 'Resources', 'app.icns'), 'fake-icns');

    const destDir = path.join(tmpDir, 'out');
    const res = await generateDebugLauncher({
      platform: 'darwin',
      appName: 'Antigravity (Test Bridge)',
      hostAppPath: fakeHost,
      debugPort: 19222,
      destination: destDir,
      envVars: [{ key: 'HTTP_PROXY', value: 'http://127.0.0.1:2333' }],
      skipProbe: true,
    });

    assert.equal(res.ok, true);
    assert.equal(res.needsRestart, true);
    assert.ok(fs.existsSync(path.join(res.outputPath, 'Contents', 'Info.plist')));
    assert.ok(fs.existsSync(path.join(res.outputPath, 'Contents', 'Resources', 'app.icns')));

    const launcherPath = path.join(res.outputPath, 'Contents', 'MacOS', 'launcher');
    const script = fs.readFileSync(launcherPath, 'utf8');
    assert.ok(script.includes('--env HTTP_PROXY="http://127.0.0.1:2333"'));
    assert.ok(script.includes('NO_PROXY="localhost,127.0.0.1,::1"'));
    assert.ok(script.includes('--remote-debugging-port=19222'));
    assert.ok(script.includes('--remote-debugging-address=127.0.0.1'));
    const mode = fs.statSync(launcherPath).mode;
    assert.ok((mode & 0o111) !== 0, 'launcher script must be executable');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildWindowsShortcutScript generates WScript.Shell .lnk script with debug port', () => {
  const ps = buildWindowsShortcutScript({
    appName: 'Antigravity (Gemini Bridge)',
    hostAppPath: 'C:\\Antigravity\\Antigravity.exe',
    debugPort: 19222,
    destDir: 'C:\\Users\\Test\\Desktop',
  });
  assert.ok(ps.includes('WScript.Shell'));
  assert.ok(ps.includes('--remote-debugging-port=19222'));
  assert.ok(ps.includes('--remote-debugging-address=127.0.0.1'));
  assert.ok(ps.includes('Antigravity (Gemini Bridge).lnk'));
});

test('probeDaemonHealth detects healthy control server and fails cleanly when closed', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, mode: 'A', pid: 12345 }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const ok = await probeDaemonHealth(port, 800);
    assert.equal(ok.ok, true);
    assert.equal(ok.data.mode, 'A');
    assert.equal(ok.data.pid, 12345);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const down = await probeDaemonHealth(port, 300);
  assert.equal(down.ok, false);
});

test('isLightweightMacWrapper distinguishes lightweight shell wrappers from real apps', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-wrap-check-'));
  try {
    // 1. Lightweight wrapper
    const wrap = path.join(tmpDir, 'Antigravity (No-TUN).app');
    fs.mkdirSync(path.join(wrap, 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(
      path.join(wrap, 'Contents', 'Info.plist'),
      '<plist><dict><key>CFBundleExecutable</key><string>launcher</string></dict></plist>',
      'utf8'
    );
    const script = path.join(wrap, 'Contents', 'MacOS', 'launcher');
    fs.writeFileSync(script, '#!/bin/sh\nexec /usr/bin/open -a "/Applications/Antigravity.app" "$@"\n', 'utf8');
    fs.chmodSync(script, 0o755);
    assert.equal(isLightweightMacWrapper(wrap), true);

    // 2. Electron app bundle -> must be rejected
    const electronApp = path.join(tmpDir, 'FakeElectron.app');
    fs.mkdirSync(path.join(electronApp, 'Contents', 'Frameworks', 'Electron Framework.framework'), { recursive: true });
    fs.mkdirSync(path.join(electronApp, 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(path.join(electronApp, 'Contents', 'MacOS', 'launcher'), '#!/bin/sh\necho hi\n', 'utf8');
    assert.equal(isLightweightMacWrapper(electronApp), false);

    // 3. Binary Mach-O-like executable -> must be rejected
    const binApp = path.join(tmpDir, 'BinaryApp.app');
    fs.mkdirSync(path.join(binApp, 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(path.join(binApp, 'Contents', 'MacOS', 'launcher'), Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x00, 0x01]));
    assert.equal(isLightweightMacWrapper(binApp), false);

    // 4. Bundle > 2MB -> must be rejected
    const hugeApp = path.join(tmpDir, 'HugeApp.app');
    fs.mkdirSync(path.join(hugeApp, 'Contents', 'MacOS'), { recursive: true });
    fs.mkdirSync(path.join(hugeApp, 'Contents', 'Resources'), { recursive: true });
    fs.writeFileSync(path.join(hugeApp, 'Contents', 'MacOS', 'launcher'), '#!/bin/sh\necho hi\n', 'utf8');
    fs.writeFileSync(path.join(hugeApp, 'Contents', 'Resources', 'big.bin'), Buffer.alloc(2 * 1024 * 1024 + 64, 1));
    assert.equal(isLightweightMacWrapper(hugeApp), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scanLauncherSources, in-place patch, restore (backup & strip), and safe remove work end-to-end', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-scan-restore-'));
  const sysApps = path.join(tmpDir, 'SystemApps');
  const userApps = path.join(tmpDir, 'UserApps');
  const desktop = path.join(tmpDir, 'Desktop');
  try {
    fs.mkdirSync(sysApps, { recursive: true });
    fs.mkdirSync(userApps, { recursive: true });
    fs.mkdirSync(desktop, { recursive: true });

    // Missing host app case
    const missingScan = scanLauncherSources({
      platform: 'darwin',
      debugPort: 19222,
      systemAppsDir: sysApps,
      userAppsDir: userApps,
      desktopDir: desktop,
    });
    assert.equal(missingScan.hostMissing, true);

    // Create fake real host app
    const hostApp = path.join(sysApps, 'Antigravity.app');
    fs.mkdirSync(path.join(hostApp, 'Contents', 'Frameworks', 'Electron Framework.framework'), { recursive: true });
    fs.mkdirSync(path.join(hostApp, 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(path.join(hostApp, 'Contents', 'MacOS', 'Antigravity'), 'bin');

    // Create third-party Antigravity (No-TUN).app wrapper on desktop
    const noTun = path.join(desktop, 'Antigravity (No-TUN).app');
    fs.mkdirSync(path.join(noTun, 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(
      path.join(noTun, 'Contents', 'Info.plist'),
      '<plist><dict><key>CFBundleExecutable</key><string>launcher</string></dict></plist>',
      'utf8'
    );
    const noTunScript = path.join(noTun, 'Contents', 'MacOS', 'launcher');
    fs.writeFileSync(
      noTunScript,
      `#!/bin/sh\nexec /usr/bin/open -a "${hostApp}" --env HTTP_PROXY="http://127.0.0.1:2333" --args "$@"\n`,
      'utf8'
    );
    fs.chmodSync(noTunScript, 0o755);

    // Create Hi Gemini generated wrapper in Desktop
    const genRes = await generateDebugLauncher({
      platform: 'darwin',
      appName: 'Antigravity (Hi Gemini)',
      hostAppPath: hostApp,
      debugPort: 19222,
      destination: desktop,
      envVars: [],
      skipProbe: true,
    });
    assert.equal(genRes.ok, true);

    const scan = scanLauncherSources({
      platform: 'darwin',
      debugPort: 19222,
      systemAppsDir: sysApps,
      userAppsDir: userApps,
      desktopDir: desktop,
    });
    assert.equal(scan.hostMissing, false);
    assert.equal(scan.sources[0].name, 'Antigravity (No-TUN).app');
    assert.equal(scan.sources[0].isInjected, false);
    assert.equal(scan.sources[0].canInPlace, true);
    assert.equal(scan.sources[0].canRemove, false);
    assert.equal(scan.generatedTargets.desktop.canRemove, true);

    // In-place patch on real host app MUST be refused
    await assert.rejects(
      () => generateDebugLauncher({ platform: 'darwin', writeMode: 'in-place', targetPath: hostApp, skipProbe: true }),
      /禁止/
    );

    // In-place patch on No-TUN creates .bak, keeps proxy env, adds debug port, does NOT mark as HiGeminiGenerated
    const patchRes = await generateDebugLauncher({
      platform: 'darwin',
      writeMode: 'in-place',
      targetPath: noTun,
      hostAppPath: hostApp,
      debugPort: 19222,
      envVars: [{ key: 'HTTP_PROXY', value: 'http://127.0.0.1:2333' }],
      skipProbe: true,
    });
    assert.equal(patchRes.ok, true);
    assert.ok(fs.existsSync(`${noTunScript}.bak`));
    const patchedParsed = parseExistingLauncher(noTun);
    assert.equal(patchedParsed.debugPort, 19222);
    assert.ok(patchedParsed.envVars.some((e) => e.key === 'HTTP_PROXY'));

    // Removing third-party No-TUN wrapper MUST be refused
    await assert.rejects(
      () => removeOrRestoreLauncher({ mode: 'remove', targetPath: noTun, platform: 'darwin', skipTrash: true }),
      /仅允许删除/
    );

    // Restore from .bak
    const restoreRes = await removeOrRestoreLauncher({ mode: 'restore', targetPath: noTun, platform: 'darwin' });
    assert.equal(restoreRes.usedBackup, true);
    assert.equal(parseExistingLauncher(noTun).debugPort, null);
    assert.ok(parseExistingLauncher(noTun).envVars.some((e) => e.key === 'HTTP_PROXY'));

    // Restore WITHOUT .bak strips --remote-debugging-port and --remote-debugging-address cleanly while preserving --env
    fs.writeFileSync(
      noTunScript,
      `#!/bin/sh\nexec /usr/bin/open -a "${hostApp}" --env HTTP_PROXY="http://127.0.0.1:2333" --args --remote-debugging-port=19222 --remote-debugging-address=127.0.0.1 "$@"\n`,
      'utf8'
    );
    const stripRes = await removeOrRestoreLauncher({ mode: 'restore', targetPath: noTun, platform: 'darwin' });
    assert.equal(stripRes.usedBackup, false);
    assert.equal(parseExistingLauncher(noTun).debugPort, null);
    assert.ok(parseExistingLauncher(noTun).envVars.some((e) => e.key === 'HTTP_PROXY'));
    assert.ok(!fs.readFileSync(noTunScript, 'utf8').includes('--remote-debugging-address'));

    // Remove generated Hi Gemini wrapper succeeds
    const rmRes = await removeOrRestoreLauncher({
      mode: 'remove',
      targetPath: genRes.outputPath,
      platform: 'darwin',
      skipTrash: true,
    });
    assert.equal(rmRes.ok, true);
    assert.equal(fs.existsSync(genRes.outputPath), false);

    // Remove real host app MUST be refused
    await assert.rejects(
      () => removeOrRestoreLauncher({ mode: 'remove', targetPath: hostApp, platform: 'darwin', skipTrash: true }),
      /安全校验未通过/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
