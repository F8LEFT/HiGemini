import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_PATH = path.resolve(__dirname, '../src/mcp-app-server.mjs');
const INSTALL_SCRIPT = path.resolve(__dirname, '../scripts/install-plugin.mjs');
const WORKSPACE_ROOT = path.resolve(__dirname, '../../..');

test('mcp-app-server exposes open_hi_gemini entrypoints, app-only tools, and ui:// resource', async () => {
  const tmpGlobalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hi-gemini-mcp-global-'));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH, '--workspace', WORKSPACE_ROOT],
    env: { ...process.env, HI_GEMINI_GLOBAL_DIR: tmpGlobalDir },
  });
  const client = new Client({ name: 'test-client', version: '1.0.0' }, {});

  await client.connect(transport);
  try {
    const caps = client.getServerCapabilities();
    assert.ok(caps?.tools, 'Server must advertise tools capability');
    assert.ok(caps?.resources, 'Server must advertise resources capability');

    const resourcesList = await client.listResources();
    assert.ok(
      resourcesList.resources.some((r) => r.uri === 'ui://hi-gemini/console.html'),
      'resources/list must include ui://hi-gemini/console.html'
    );
    assert.ok(
      resourcesList.resources.some((r) => r.uri === 'ui://hi-gemini/launcher.html'),
      'resources/list must include ui://hi-gemini/launcher.html'
    );

    const toolsResp = await client.listTools();
    const openTool = toolsResp.tools.find((t) => t.name === 'open_hi_gemini');
    assert.ok(openTool, 'Missing open_hi_gemini entrypoint tool');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://hi-gemini/launcher.html');
    const openEntrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.equal(openEntrypoints.length, 1);
    assert.equal(openEntrypoints[0].type, 'aux_pane');
    assert.equal(openEntrypoints[0].title, 'Hi Gemini');

    const settingsTool = toolsResp.tools.find((t) => t.name === 'open_hi_gemini_settings');
    assert.ok(settingsTool, 'Missing open_hi_gemini_settings global entrypoint tool');
    assert.equal(settingsTool._meta?.ui?.resourceUri, 'ui://hi-gemini/console.html');
    const settingsEntrypoints = settingsTool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.equal(settingsEntrypoints.length, 1);
    assert.equal(settingsEntrypoints[0].type, 'global');
    assert.equal(settingsEntrypoints[0].title, 'Hi Gemini');

    for (const appOnlyName of [
      'bridge_get_state',
      'bridge_request_accessibility',
      'bridge_start_or_focus',
      'bridge_restart_daemon',
      'bridge_stop_daemon',
      'bridge_import_launcher',
      'bridge_generate_launcher',
      'bridge_remove_or_restore_launcher',
      'bridge_pick_launcher_file',
      'bridge_set_binding',
      'bridge_clear_binding',
      'bridge_save_config',
      'bridge_read_logs',
    ]) {
      const tool = toolsResp.tools.find((t) => t.name === appOnlyName);
      assert.ok(tool, `Missing app-only tool ${appOnlyName}`);
      assert.deepEqual(tool._meta?.ui?.visibility, ['app']);
    }

    const resource = await client.readResource({ uri: 'ui://hi-gemini/console.html' });
    assert.equal(resource.contents.length, 1);
    assert.equal(resource.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(resource.contents[0].text.includes('Hi Gemini'));
    assert.ok(!resource.contents[0].text.includes('bindings-list'), 'Global console must not render bindings-list');
    assert.ok(!resource.contents[0].text.includes('btn-start-focus'), 'Global console must not render btn-start-focus');
    assert.ok(resource.contents[0].text.includes('allowAutoFallbackModeB'), 'Global console must expose allowAutoFallbackModeB toggle');
    assert.ok(resource.contents[0].text.includes('badge-a11y'), 'Global console must expose accessibility status badge');
    assert.ok(resource.contents[0].text.includes('onboarding-card'), 'Global console must expose dual-step onboarding card');
    assert.ok(resource.contents[0].text.includes('launcher-card-details'), 'Global console must wrap launcher card in collapsible details');
    assert.ok(resource.contents[0].text.includes('btn-request-a11y'), 'Global console must include one-click accessibility request button');
    assert.match(resource.contents[0].text, /⌘Q|\\u2318Q/, 'Global console must explain full ⌘Q quit for pending_restart');
    assert.ok(resource.contents[0].text.length < 1024 * 1024, 'App HTML must stay under 1 MiB');

    const launcherRes = await client.readResource({ uri: 'ui://hi-gemini/launcher.html' });
    assert.equal(launcherRes.contents.length, 1);
    assert.equal(launcherRes.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(launcherRes.contents[0].text.includes('btn-open-gemini'));
    assert.ok(launcherRes.contents[0].text.includes('bind-url-input'));
    assert.ok(launcherRes.contents[0].text.includes('btn-rebind'));
    assert.ok(launcherRes.contents[0].text.includes('btn-new-session'));
    assert.ok(launcherRes.contents[0].text.includes('btn-unbind'));
    assert.ok(launcherRes.contents[0].text.includes('btn-open-mode-b'), 'Launcher HTML must include emergency Mode B button');
    assert.ok(launcherRes.contents[0].text.includes('badge-conv'), 'Launcher HTML must show owning conversation badge');
    assert.ok(launcherRes.contents[0].text.includes('a11y-alert-bar'), 'Launcher HTML must include accessibility alert strip');
    assert.ok(launcherRes.contents[0].text.includes('btn-launcher-a11y'), 'Launcher HTML must include quick accessibility authorize button');
    assert.ok(launcherRes.contents[0].text.length < 1024 * 1024, 'Launcher HTML must stay under 1 MiB');

    const badBind = await client.callTool({
      name: 'bridge_set_binding',
      arguments: { conversationId: 'conv-test-bind', url: 'https://gemini.google.com/app' },
    });
    assert.equal(badBind.isError, true, 'Bare /app URL must be rejected by bridge_set_binding');

    const okBind = await client.callTool({
      name: 'bridge_set_binding',
      arguments: { conversationId: 'conv-test-bind', url: 'https://gemini.google.com/app/testchat123' },
    });
    assert.equal(okBind.structuredContent?.ok, true);
    assert.equal(okBind.structuredContent?.chatId, 'testchat123');

    const clearBind = await client.callTool({
      name: 'bridge_clear_binding',
      arguments: { conversationId: 'conv-test-bind' },
    });
    assert.equal(clearBind.structuredContent?.ok, true);
    assert.equal(clearBind.structuredContent?.removed, true);

    // Verify strict per-conversation isolation in session scope:
    // clearing conv-other-app must NEVER leak or disturb conv-higemini's binding.
    const bindHg = await client.callTool({
      name: 'bridge_set_binding',
      arguments: { conversationId: 'conv-higemini', url: 'https://gemini.google.com/app/hgchat111' },
    });
    assert.equal(bindHg.structuredContent?.ok, true);

    const otherAppState = await client.callTool({
      name: 'bridge_get_state',
      arguments: { scope: 'session', conversationId: 'conv-other-app' },
    });
    assert.equal(otherAppState.structuredContent?.activeSession?.conversationId, 'conv-other-app');
    assert.equal(otherAppState.structuredContent?.binding, null);
    assert.equal(otherAppState.structuredContent?.bindings, undefined, 'Session-scoped state must NOT leak global bindings array');

    const clearOtherApp = await client.callTool({
      name: 'bridge_clear_binding',
      arguments: { conversationId: 'conv-other-app' },
    });
    assert.equal(clearOtherApp.structuredContent?.removed, false);

    const hgState = await client.callTool({
      name: 'bridge_get_state',
      arguments: { scope: 'session', conversationId: 'conv-higemini' },
    });
    assert.equal(hgState.structuredContent?.binding?.chatId, 'hgchat111', 'HiGemini binding must remain untouched');

    await client.callTool({ name: 'bridge_clear_binding', arguments: { conversationId: 'conv-higemini' } });

    const callRes = await client.callTool({ name: 'open_hi_gemini', arguments: { autoLaunch: false } });
    assert.ok(callRes.structuredContent, 'open_hi_gemini must return structuredContent');
    assert.ok('status' in callRes.structuredContent);
    assert.ok(callRes.structuredContent.accessibility && typeof callRes.structuredContent.accessibility.supported === 'boolean');
    assert.ok(callRes.structuredContent.launcherHint && typeof callRes.structuredContent.launcherHint.injected === 'boolean');
    assert.ok('config' in callRes.structuredContent);
    assert.equal(callRes.structuredContent.bindings, undefined, 'open_hi_gemini must NOT leak other conversations bindings');

    const settingsCall = await client.callTool({ name: 'open_hi_gemini_settings', arguments: {} });
    assert.ok(settingsCall.structuredContent, 'open_hi_gemini_settings must return structuredContent');
    assert.equal(settingsCall.structuredContent.autoLaunchResult, undefined);
    assert.ok(settingsCall.structuredContent.accessibility && typeof settingsCall.structuredContent.accessibility.supported === 'boolean');
    assert.ok('hostAppPath' in settingsCall.structuredContent);
    assert.ok('launcherScan' in settingsCall.structuredContent);
    assert.ok(Array.isArray(settingsCall.structuredContent.launcherScan.sources));
    assert.ok('config' in settingsCall.structuredContent);
  } finally {
    await client.close();
    fs.rmSync(tmpGlobalDir, { recursive: true, force: true });
  }
});

test('start-mcp-app.sh locates node and boots MCP server under bare macOS GUI PATH', async () => {
  const tmpPluginDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hi-gemini-plugin-'));
  try {
    execFileSync(process.execPath, [INSTALL_SCRIPT, '--dest', tmpPluginDir], { encoding: 'utf8' });
    const launcher = path.join(tmpPluginDir, 'bin', 'start-mcp-app.sh');
    assert.ok(fs.existsSync(launcher));

    const transport = new StdioClientTransport({
      command: 'bash',
      args: [launcher],
      env: {
        HOME: process.env.HOME || os.homedir(),
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        PLUGIN_ROOT: tmpPluginDir,
        PLUGIN_DATA: tmpPluginDir,
        HI_GEMINI_GLOBAL_DIR: path.join(tmpPluginDir, '.global-test'),
      },
    });
    const client = new Client({ name: 'gui-path-test', version: '1.0.0' }, {});
    await client.connect(transport);
    try {
      const toolsResp = await client.listTools();
      assert.ok(toolsResp.tools.some((t) => t.name === 'open_hi_gemini'));
    } finally {
      await client.close();
    }
  } finally {
    fs.rmSync(tmpPluginDir, { recursive: true, force: true });
  }
});

test('install-plugin.mjs --standalone bundles bridge runtime and clears HI_GEMINI_WORKSPACE_ROOT', () => {
  const tmpPluginDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hi-gemini-standalone-'));
  try {
    execFileSync(process.execPath, [INSTALL_SCRIPT, '--standalone', '--dest', tmpPluginDir], { encoding: 'utf8' });
    const bridgeDir = path.join(tmpPluginDir, 'bridge');
    assert.ok(fs.existsSync(path.join(bridgeDir, 'src', 'mcp-app-server.mjs')));
    assert.ok(fs.existsSync(path.join(bridgeDir, 'config', 'bridge.config.json')));
    assert.ok(fs.existsSync(path.join(bridgeDir, 'hud', 'hud.js')));
    assert.ok(fs.existsSync(path.join(bridgeDir, 'mcp-app', 'dist', 'app.html')));
    assert.ok(fs.existsSync(path.join(bridgeDir, 'node_modules')));

    const pathsEnv = fs.readFileSync(path.join(tmpPluginDir, 'bin', 'paths.env'), 'utf8');
    assert.ok(pathsEnv.includes(`HI_GEMINI_BRIDGE_ROOT="${bridgeDir}"`));
    assert.ok(pathsEnv.includes('HI_GEMINI_WORKSPACE_ROOT=""'));
  } finally {
    fs.rmSync(tmpPluginDir, { recursive: true, force: true });
  }
});

test('mcp-app client tracks manual launcher card toggles on summary click and updates summary suffix on toggle', () => {
  const clientSrc = fs.readFileSync(path.resolve(__dirname, '../mcp-app/client.mjs'), 'utf8');
  assert.equal(clientSrc.includes('launcherCardProgrammatic'), false, 'must not rely on fragile setTimeout toggle suppression flag');
  assert.match(clientSrc, /launcherSummary\.addEventListener\('click',\s*\(\)\s*=>\s*\{[\s\S]*?launcherCardUserToggled = true;[\s\S]*?launcherCardUserOpen = !launcherDetails\.open;/);
  assert.match(clientSrc, /launcherDetails\.addEventListener\('toggle',\s*\(\)\s*=>\s*\{[\s\S]*?updateLauncherSummaryMeta\(\);/);
  assert.ok(clientSrc.includes("const actionSuffix = isOpen ? '点击收起' : '点击展开修改或还原';"));
});
