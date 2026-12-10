// Native updater verification against signed local fixtures. Never runs an installer.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { root } from './environment.mjs';

const directory = join(root, 'test-results', `native-updates-${Date.now()}`);
const config = join(directory, 'config'); await mkdir(directory, { recursive: true });
const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');
const signer = args => { const result = spawnSync(process.execPath, [cli, 'signer', ...args], { cwd: root, encoding: 'utf8', windowsHide: true }); assert.equal(result.status, 0, 'Fixture signing failed; signer output suppressed to protect test keys'); };
const key = join(directory, 'fixture.key');
signer(['generate', '--ci', '--password', '', '--write-keys', key]);
const payload = Buffer.from('BetterChat synthetic signed update payload; never an installer.\n');
const file = join(directory, 'payload.bin'); await writeFile(file, payload);
signer(['sign', '--private-key-path', key, '--password', '', '--app-version', '0.1.2', file]);
const signature = (await readFile(`${file}.sig`, 'utf8')).trim();
const publicKey = (await readFile(`${key}.pub`, 'utf8')).trim();
let phase = 'good', downloads = 0;
const server = createServer((request, response) => {
  if (request.url === '/payload') { downloads++; response.writeHead(200, { 'content-type': 'application/octet-stream' }); response.end(phase === 'tampered' ? Buffer.from('tampered update') : payload); return; }
  if (phase === 'offline') { response.writeHead(503); response.end(); return; }
  const platform = { url: `http://127.0.0.1:${server.address().port}/payload`, signature };
  response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ version: phase === 'version-mismatch' ? '0.1.3' : phase === 'current' ? '0.1.0' : '0.1.2', notes: 'Synthetic update fixture', platforms: { 'windows-x86_64': platform, 'windows-x86_64-nsis': platform } }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label) { for (let i = 0; i < 120; i++) { const value = await check(); if (value) return value; await pause(500); } throw Error(`Timed out: ${label}`); }
let browser, workspace, child;
const command = action => workspace.evaluate(action => window.__TAURI__.core.invoke('update_command', { action }), action);
async function start() {
  const env = { ...process.env, TURSO_DATABASE_URL: '', TURSO_AUTH_TOKEN: '', BETTERCHAT_CONFIG_DIR: config, BETTERCHAT_MCP_PORT: '0', BETTERCHAT_TUNNEL_ID: '', CONTROL_PLANE_API_KEY: '', WEBVIEW2_USER_DATA_FOLDER: join(directory, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9225', BETTERCHAT_DISABLE_UPDATE_CHECKS: '1', BETTERCHAT_TEST_UPDATE_ENDPOINT: `http://127.0.0.1:${server.address().port}/latest.json`, BETTERCHAT_TEST_UPDATE_PUBLIC_KEY: publicKey };
  child = spawn(join(root, 'src-tauri/target/debug/betterchat.exe'), [], { cwd: root, env, windowsHide: true, stdio: 'ignore' }); child.on('error', () => {});
  await until(async () => { try { return (await fetch('http://127.0.0.1:9225/json/version')).ok; } catch { return false; } }, 'isolated app');
  browser = await chromium.connectOverCDP('http://127.0.0.1:9225');
  workspace = await until(() => browser.contexts()[0].pages().find(page => /tauri\.localhost|tauri:\/\/localhost/.test(page.url())), 'workspace');
  await workspace.waitForSelector('#updates-open');
}
async function stop() { await browser?.close(); browser = null; if (child) { child.kill(); child = null; await pause(700); } }
async function check(expected) { await command('check'); return until(async () => { const status = await command('status'); if (['ready', 'error', 'current'].includes(status.state)) { assert.equal(status.state, expected, status.message); return status; } }, `update ${expected}`); }
try {
  await start();
  const ready = await check('ready');
  assert.equal(ready.availableVersion, '0.1.2'); assert.equal(ready.downloadedBytes, payload.length);
  await assert.rejects(command('install'), /disabled for test update feeds/);
  const chat = await until(() => browser.contexts()[0].pages().find(page => page.url().startsWith('https://chatgpt.com/')), 'ChatGPT webview');
  assert.equal(await chat.evaluate(async () => { try { await window.__TAURI__.core.invoke('update_command', { action: 'install' }); return false; } catch { return true; } }), true);
  const count = downloads; await stop(); await start(); await check('ready');
  assert.equal(downloads, count, 'A cached verified update is reused after reopening');
  await stop(); await unlink(join(config, 'updates/update.bin'));
  for (phase of ['tampered', 'version-mismatch', 'offline', 'current']) {
    await start(); await check(phase === 'current' ? 'current' : 'error'); await stop();
  }
  console.log('Native updater passed: signed download → publisher/version verification → deferred install → remote IPC denied → reverified cache reuse → tampering/version mismatch/network failure rejected → no downgrade. Only ephemeral test keys were used; no installer ran.');
} finally { await stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
