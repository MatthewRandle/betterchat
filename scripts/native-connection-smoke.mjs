// Native onboarding/lifecycle check. Uses the real bundled client against a local
// control-plane fixture with synthetic credentials. Never contacts OpenAI APIs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, stat, copyFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { root } from './environment.mjs';

const profile = join(root, 'test-results', `native-connection-${Date.now()}`);
const config = join(profile, 'config');
await mkdir(profile, { recursive: true });
const application = join(profile, 'portable-app', 'betterchat.exe');
await mkdir(join(profile, 'portable-app'));
await copyFile(join(root, 'src-tauri/target', process.argv.includes('--release') ? 'release' : 'debug', 'betterchat.exe'), application);
const tunnelId = 'tunnel_0123456789abcdef0123456789abcdef';
const key = 'sk-test-synthetic-key-not-valid-outside-this-local-fixture';
const calls = [], responses = new Map(), commands = [];
let reject = false, polls = 0;
const control = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  calls.push(`${request.method} ${path}`);
  if (request.headers.authorization !== `Bearer ${key}` || reject) { response.writeHead(401, { 'content-type': 'application/json' }); response.end('{"error":{"message":"Synthetic authorization failure"}}'); return; }
  if (path.endsWith('/poll')) {
    polls++;
    setTimeout(() => { if (response.destroyed) return; if (commands.length) { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ commands: commands.splice(0) })); } else { response.writeHead(204); response.end(); } }, 200);
  } else if (path.endsWith('/response')) {
    let bytes = ''; for await (const chunk of request) bytes += chunk;
    const value = JSON.parse(bytes); responses.set(value.request_id, value);
    response.writeHead(200, { 'content-type': 'application/json' }); response.end('{}');
  } else { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ id: tunnelId, name: 'Synthetic BetterChat tunnel' })); }
});
await new Promise(resolve => control.listen(0, '127.0.0.1', resolve));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label) { for (let i = 0; i < 80; i++) { const result = await check(); if (result) return result; await pause(500); } throw new Error(`Timed out: ${label}. Local fixture calls: ${[...new Set(calls)].join(', ')}`); }
let child, browser, workspace;
let startupError = '';
const invoke = (action, payload) => workspace.evaluate(({ action, payload }) => window.__TAURI__.core.invoke('connection_command', { action, payload }), { action, payload });
async function start() {
  const env = { ...process.env, TURSO_DATABASE_URL: '', TURSO_AUTH_TOKEN: '', BETTERCHAT_TUNNEL_CLIENT: '', BETTERCHAT_TUNNEL_ID: '', CONTROL_PLANE_API_KEY: '', BETTERCHAT_CONFIG_DIR: config, BETTERCHAT_MCP_PORT: '0', WEBVIEW2_USER_DATA_FOLDER: join(profile, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9224', CONTROL_PLANE_BASE_URL: `http://127.0.0.1:${control.address().port}`, CONTROL_PLANE_HTTP_PROXY: '', MCP_HTTP_PROXY: '', TUNNEL_CLIENT_HTTP_PROXY: '' };
  child = spawn(application, [], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  child.on('error', error => { startupError = error.message; });
  child.stderr.on('data', bytes => { startupError = (startupError + bytes).slice(-2048); });
  await until(async () => { if (child.exitCode !== null) throw new Error(`Test app exited (${child.exitCode}): ${startupError}`); try { return (await fetch('http://127.0.0.1:9224/json/version')).ok; } catch { return false; } }, 'isolated app');
  browser = await chromium.connectOverCDP('http://127.0.0.1:9224');
  workspace = await until(() => browser.contexts()[0].pages().find(page => /tauri\.localhost|tauri:\/\/localhost/.test(page.url())), 'workspace');
  await workspace.waitForSelector('#mcp-connection');
}
async function stop() { await browser?.close(); browser = null; if (child) { const process = child; child = null; process.kill(); await pause(800); } }
try {
  await start();
  await workspace.locator('#mcp-info').waitFor({ state: 'visible' });
  const initial = await invoke('status');
  assert.equal(initial.bundled, true); assert.equal(initial.configured, false);
  await workspace.locator('#connection-tunnel').fill(tunnelId);
  await workspace.locator('#connection-key').fill(key);
  await workspace.locator('#connection-save').click();
  await until(async () => (await invoke('status')).hasSavedKey, 'native credential persistence');
  const stored = await readFile(join(config, 'connection.json'), 'utf8');
  assert.ok(!stored.includes(key), 'Runtime key is encrypted on disk');
  assert.ok(JSON.parse(stored).credential.length > 0);
  assert.ok(!JSON.stringify(await invoke('status')).includes(key), 'Runtime key is never returned to the webview');
  const ready = await until(async () => { const status = await invoke('status'); if (status.state === 'failed') throw Error(status.message); return status.ready && status; }, 'authenticated tunnel readiness');
  assert.equal(ready.state, 'ready'); assert.ok(polls > 0, 'Real bundled client polls local control-plane fixture');
  commands.push({ request_id: 'req_betterchat_tools', shard_token: 'synthetic-shard', command_type: 'jsonrpc', channel: 'main', created_at: new Date().toISOString(), headers: { 'MCP-Protocol-Version': ['2025-11-25'], Accept: ['application/json, text/event-stream'] }, jsonrpc: { jsonrpc: '2.0', id: 'rpc_tools', method: 'tools/list', params: {} } });
  const forwarded = await until(() => responses.get('req_betterchat_tools'), 'real tunnel → embedded MCP → tool response');
  assert.equal(forwarded.resp_code, 200);
  assert.ok(forwarded.resp_json.result.tools.some(tool => tool.name === 'create_tasks'));
  await workspace.screenshot({ path: join(profile, 'setup-ready.png') });
  const chat = browser.contexts()[0].pages().find(page => page.url().startsWith('https://chatgpt.com/'));
  assert.equal(await chat.evaluate(async () => { try { await window.__TAURI__.core.invoke('connection_command', { action: 'status' }); return false; } catch { return true; } }), true);
  reject = true;
  await until(async () => { const status = await invoke('status'); return status.state === 'failed' && !status.ready; }, 'revoked authorization clears ready status');
  reject = false;
  await invoke('reconnect');
  await until(async () => (await invoke('status')).ready, 'retry without restarting BetterChat');
  const helperDirectories = await readdir(join(config, 'helpers'));
  const helper = join(config, 'helpers', helperDirectories[0], 'tunnel-client.exe');
  const before = (await stat(helper)).mtimeMs;
  await stop();
  const stoppedPolls = polls; await pause(1000); assert.equal(polls, stoppedPolls, 'Closing the app also terminates its helper');
  const previousMarkers = new Set((await readdir(config)).filter(name => name.startsWith('tunnel-health-')));
  await start();
  await until(async () => (await invoke('status')).ready, 'automatic reconnect after reopening app');
  assert.equal((await stat(helper)).mtimeMs, before, 'Existing verified helper is reused');
  await invoke('disconnect');
  await until(async () => !(await readdir(config)).some(name => name.startsWith('tunnel-health-') && !previousMarkers.has(name)), 'disconnect stops owned client and removes its health marker');
  const count = polls; await pause(800); assert.equal(polls, count);
  await invoke('forget');
  assert.equal((await invoke('status')).hasSavedKey, false);
  assert.deepEqual(JSON.parse(await readFile(join(config, 'connection.json'), 'utf8')).credential, []);
  console.log('Native setup passed: embedded client extraction → encrypted in-app credentials → authenticated readiness → real client MCP forwarding → authorization failure → retry → automatic restart/reuse → disconnect/forget. Control plane was simulated; no real account or Turso data changed.');
} finally { await stop(); control.closeAllConnections(); await new Promise(resolve => control.close(resolve)); }
