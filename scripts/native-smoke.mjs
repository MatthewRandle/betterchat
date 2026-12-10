// Opt-in smoke check against an agent/developer-launched WebView2 debug session.
// Never signs in, sends a chat, or modifies project records.
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const browser = await chromium.connectOverCDP(process.env.BETTERCHAT_CDP_URL ?? 'http://127.0.0.1:9223');
try {
  const pages = browser.contexts().flatMap(context => context.pages());
  const workspace = pages.find(page => /^https?:\/\/(tauri\.localhost|127\.0\.0\.1|localhost)(:\d+)?\//.test(page.url()) || page.url().startsWith('tauri://localhost/'));
  assert.ok(workspace, 'Bundled workspace webview is present');
  await workspace.waitForSelector('#project-browser');
  await workspace.locator('#project-browser').click();
  await workspace.waitForFunction(() => !document.querySelector('#workspace').hidden);
  // Missing Turso configuration is expected on an unconfigured installation.
  const response = await workspace.evaluate(async () => {
    try { await window.__TAURI__.core.invoke('load_workspace'); return 'connected'; }
    catch (error) { return String(error); }
  });
  assert.doesNotMatch(response, /not allowed|not found|cannot identify|only the betterchat/i);
  if (process.argv.includes('--require-turso')) assert.equal(response, 'connected', 'Turso live connection must succeed');
  const chat = pages.find(page => page.url().startsWith('https://chatgpt.com/'));
  assert.ok(chat, 'ChatGPT is hosted in its own webview');
  const denied = await chat.evaluate(async () => {
    if (!window.__TAURI__?.core) return true;
    try { await window.__TAURI__.core.invoke('show_chat', { visible: false }); return false; }
    catch { return true; }
  });
  assert.equal(denied, true, 'Remote website cannot invoke native workspace commands');
  await workspace.screenshot({ path: 'test-results/native-projects.png' });
  await workspace.locator('#chat-nav').click();
  await workspace.waitForFunction(() => document.querySelector('#workspace').hidden);
  await workspace.locator('#project-browser').click();
  await workspace.waitForFunction(() => !document.querySelector('#workspace').hidden);
  console.log('Native smoke passed: workspace bridge, ChatGPT child webview, navigation, and remote command isolation.');
  console.log(response === 'connected' ? 'Turso connection verified.' : 'Turso configuration/connection is pending; no remote records were changed.');
} finally {
  await browser.close();
}
