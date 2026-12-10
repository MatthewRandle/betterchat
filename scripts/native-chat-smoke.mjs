// Explicit opt-in integration check: creates and removes its own temporary project.
// Uses a synthetic sidebar link; never reads or sends conversation messages.
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const browser = await chromium.connectOverCDP(process.env.BETTERCHAT_CDP_URL ?? 'http://127.0.0.1:9223');
let workspace;
let projectId;
async function invoke(command, args = {}) {
  return workspace.evaluate(({ command, args }) => window.__TAURI__.core.invoke(command, args), { command, args });
}
try {
  const pages = browser.contexts().flatMap(context => context.pages());
  workspace = pages.find(page => /^https?:\/\/(tauri\.localhost|127\.0\.0\.1|localhost)(:\d+)?\//.test(page.url()) || page.url().startsWith('tauri://localhost/'));
  const chat = pages.find(page => page.url().startsWith('https://chatgpt.com/'));
  assert.ok(workspace && chat, 'Both native webviews are present');
  await workspace.waitForSelector('#project-browser');
  const marker = `BetterChat picker verification ${Date.now()}`;
  const created = await invoke('change_workspace', { change: { type: 'create_project', name: marker } });
  projectId = created.projects.find(project => project.name === marker).id;
  let data = await invoke('change_workspace', { change: { type: 'create_folder', project_id: projectId, parent_id: null, name: 'Parent' } });
  const parent = data.folders.find(folder => folder.projectId === projectId).id;
  data = await invoke('change_workspace', { change: { type: 'create_folder', project_id: projectId, parent_id: parent, name: 'Nested' } });
  const nested = data.folders.find(folder => folder.projectId === projectId && folder.parentId === parent).id;
  // Add a single synthetic link to an isolated, agent-owned webview DOM.
  const id = `betterchat-picker-verification-${projectId}`;
  await chat.evaluate(id => {
    const nav = document.createElement('nav');
    nav.dataset.betterchatTest = '';
    nav.style.cssText = 'position:fixed;top:50px;left:30px;z-index:2147483000;background:white;color:black;padding:20px';
    const link = document.createElement('a');
    link.href = `/c/${id}`;
    link.textContent = 'BetterChat synthetic verification chat';
    nav.append(link);
    document.body.append(nav);
  }, id);
  await chat.locator('[data-betterchat-test] a').click({ button: 'right' });
  await chat.getByRole('menuitem', { name: 'Move to BetterChat project…' }).click();
  await workspace.locator('#chat-picker').waitFor({ state: 'visible' });
  await workspace.locator('#chat-project').selectOption(String(projectId));
  assert.ok((await workspace.locator('#chat-folder option').allTextContents()).includes('Parent / Nested'));
  await workspace.locator('#chat-folder').selectOption(String(nested));
  await workspace.locator('#chat-picker-submit').click();
  await workspace.locator('#chat-picker').waitFor({ state: 'hidden' });
  data = await invoke('load_workspace');
  assert.equal(data.chats.find(saved => saved.id === id)?.folderId, nested);
  assert.ok(await workspace.locator('.saved-chat-open').filter({ hasText: 'BetterChat synthetic verification chat' }).count());
  for (const command of ['load_workspace', 'change_workspace', 'open_chat', 'show_chat']) {
    const denied = await chat.evaluate(async command => {
      try { await window.__TAURI__.core.invoke(command, {}); return false; } catch { return true; }
    }, command);
    assert.equal(denied, true, `Remote view cannot call ${command}`);
  }
  await workspace.screenshot({ path: 'test-results/native-chat-picker.png' });
  await chat.evaluate(() => document.querySelector('[data-betterchat-test]')?.remove());
  console.log('Native chat move passed: injected menu → trusted picker → nested-folder selection → Turso persistence.');
} finally {
  if (workspace && projectId) {
    const cleaned = await invoke('change_workspace', { change: { type: 'delete_project', id: projectId } });
    assert.ok(!cleaned.chats.some(chat => chat.projectId === projectId));
    console.log('Removed only the temporary verification project and its saved chat placement.');
  }
  await browser.close();
}
