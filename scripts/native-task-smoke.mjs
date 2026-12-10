// Opt-in live Turso check. Starts its own isolated app and removes only its test project.
// ChatGPT is intercepted with a local fixture: no real conversation messages are sent.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { root } from './environment.mjs';

if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
const stamp = Date.now();
const profile = join(root, 'test-results', `native-tasks-${stamp}`);
await mkdir(profile, { recursive: true });
const port = Number(process.env.BETTERCHAT_TEST_CDP_PORT ?? 9223);
const mode = process.argv.includes('--release') ? 'release' : 'debug';
const child = spawn(join(root, 'src-tauri', 'target', mode, 'betterchat.exe'), [], {
  cwd: root, stdio: 'ignore', windowsHide: true,
  env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`, BETTERCHAT_MCP_PORT: '0', BETTERCHAT_CONFIG_DIR: join(profile, 'config'), BETTERCHAT_TUNNEL_ID: '', CONTROL_PLANE_API_KEY: '', BETTERCHAT_TUNNEL_CLIENT: '' },
});
child.on('error', () => {});
let browser, workspace, projectId, client, previousProjectId;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function eventually(check, label) {
  for (let i = 0; i < 60; i++) { const value = await check(); if (value) return value; await pause(500); }
  throw new Error(`Timed out: ${label}`);
}
const invoke = (command, args = {}) => workspace.evaluate(({ command, args }) => window.__TAURI__.core.invoke(command, args), { command, args });
async function call(name, args = {}, error = false) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(!!result.isError, error, `${name}: ${result.isError ? result.content?.[0]?.text : 'unexpected success'}`);
  return error ? result : result.structuredContent ?? JSON.parse(result.content[0].text);
}
try {
  await eventually(async () => { try { return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok; } catch { return false; } }, 'isolated app CDP');
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0];
  workspace = await eventually(() => context.pages().find(page => /tauri\.localhost|tauri:\/\/localhost/.test(page.url())), 'local workspace');
  await workspace.waitForSelector('#project-browser');
  const chat = await eventually(() => context.pages().find(page => page.url().startsWith('https://chatgpt.com/')), 'original chat');
  const originalUrl = chat.url();
  const status = await eventually(async () => { const value = await invoke('mcp_status'); return value.running && value; }, 'embedded MCP listener');
  const key = (await readFile(status.keyFile, 'utf8')).trim();
  assert.equal((await fetch(status.endpoint)).status, 401);
  assert.equal((await fetch(status.endpoint, { headers: { 'X-BetterChat-Key': key, Origin: 'https://example.com' } })).status, 403);
  client = new Client({ name: 'betterchat-native-smoke', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(status.endpoint), { requestInit: { headers: { 'X-BetterChat-Key': key } } }));
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), ['create_tasks', 'get_task', 'list_folders', 'list_projects', 'list_tasks', 'update_task']);
  console.log('Embedded MCP authentication, protocol negotiation, and tool discovery passed.');
  previousProjectId = (await call('list_projects')).activeProjectId;
  const marker = `BetterChat task verification ${stamp}`;
  let data = await invoke('change_workspace', { change: { type: 'create_project', name: marker } });
  projectId = data.projects.find(project => project.name === marker).id;
  data = await invoke('change_workspace', { change: { type: 'create_folder', project_id: projectId, parent_id: null, name: 'Tasks' } });
  const folderId = data.folders.find(folder => folder.projectId === projectId).id;
  await invoke('task_command', { action: 'set_project', payload: { project_id: projectId } });
  assert.equal((await call('list_projects')).activeProjectId, projectId);
  assert.equal((await call('list_folders', { project_id: projectId })).folders[0].id, folderId);
  const draft = { key: 'first', title: 'Native handoff verification', description: 'Verify a contextual task handoff.', context_summary: 'We decided to preserve the planning conversation.\nUse a separate working chat.', decisions: ['Use the existing signed-in browser profile.'], constraints: ['No real AI messages in this test.'], acceptance_criteria: ['The full context is retained.'], references: [], depends_on: [] };
  const batch = { project_id: projectId, folder_id: folderId, request_id: `native-${stamp}`, tasks: [draft, { ...draft, key: 'second', title: 'Dependent task', depends_on: ['first'] }] };
  const created = await call('create_tasks', batch);
  assert.equal(created.tasks.length, 2);
  const taskId = created.tasks[0].id;
  assert.equal(created.tasks[1].dependencies[0].id, taskId);
  const replay = await call('create_tasks', batch);
  assert.equal(replay.replayed, true);
  assert.equal(replay.tasks[0].id, taskId);
  await call('create_tasks', { ...batch, tasks: [{ ...draft, title: 'Changed payload' }] }, true);
  await call('create_tasks', { ...batch, folder_id: -1, request_id: `invalid-folder-${stamp}` }, true);
  await call('create_tasks', { ...batch, request_id: `cycle-${stamp}`, tasks: [{ ...draft, depends_on: ['second'] }, { ...draft, key: 'second', depends_on: ['first'] }] }, true);
  assert.equal((await call('list_tasks', { project_id: projectId })).tasks.length, 2, 'Failed batches roll back completely');
  const progress = { task_id: taskId, status: 'todo', progress_summary: 'Planning is complete; implementation has not started.' };
  const updated = await call('update_task', progress);
  assert.equal((await call('update_task', progress)).contextVersion, updated.contextVersion, 'Identical progress retries do not advance context');
  assert.equal((await call('get_task', { task_id: taskId })).brief.context_summary, draft.context_summary);
  assert.equal(await chat.evaluate(async () => { try { await window.__TAURI__.core.invoke('task_handoff'); return false; } catch { return true; } }), true, 'Planning view cannot claim another task handoff');
  await context.route('https://chatgpt.com/**', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body><div id="betterchat-test-fixture">Isolated task test</div><div contenteditable="true" id="prompt-textarea"></div><button data-testid="send-button">Send</button><script>window.sends=0;document.querySelector('button').onclick=()=>{window.sends++;window.sentBrief=document.querySelector('#prompt-textarea').innerText;history.pushState({},'', '/c/betterchat-task-verification-${stamp}');};</script></body></html>` }));
  const prior = new Set(context.pages());
  console.log('Turso task batches, dependencies, retries, validation, rollback, and progress passed.');
  await invoke('start_task_chat', { taskId, send: true });
  const taskPage = await eventually(() => context.pages().find(page => !prior.has(page)), 'separate task window');
  await taskPage.waitForSelector('#betterchat-test-fixture');
  await eventually(async () => await taskPage.evaluate(() => window.sends === 1), 'single handoff submission').catch(async error => {
    console.log('Isolated handoff diagnostics:', await taskPage.evaluate(async () => {
      let claim;
      try { const value = await window.__TAURI__.core.invoke('task_handoff'); claim = { alreadyIssued: value.alreadyIssued, issued: value.issued, drafted: value.drafted, send: value.send }; } catch (error) { claim = String(error); }
      return { bridge: !!window.__TAURI__?.core, injected: !!window.__betterchatTaskHandoff, sends: window.sends, notice: document.querySelector('[data-betterchat-handoff]')?.shadowRoot?.querySelector('[role=status]')?.textContent, claim };
    }));
    throw error;
  });
  const sent = await taskPage.evaluate(() => window.sentBrief);
  assert.ok(sent.includes(draft.context_summary));
  assert.ok(sent.includes(progress.progress_summary));
  assert.ok(sent.includes(draft.acceptance_criteria[0]));
  const linked = await eventually(async () => { const task = await call('get_task', { task_id: taskId }); return task.chats[0]?.state === 'linked' && task; }, 'persisted task chat link');
  assert.equal(linked.status, 'in_progress');
  assert.equal(linked.chats[0].chatUrl, `https://chatgpt.com/c/betterchat-task-verification-${stamp}`);
  assert.equal(chat.url(), originalUrl, 'Planning chat stays open');
  await taskPage.reload();
  await taskPage.waitForSelector('#betterchat-test-fixture');
  await pause(1000);
  assert.equal(await taskPage.evaluate(() => window.sends), 0, 'Reload never resends the brief');
  console.log('Native tasks passed: auto-started authenticated MCP → Turso batch/dependencies/retry/rollback → full-context new window → one submission → saved chat link; reload did not resend. ChatGPT was simulated.');
} finally {
  try {
    if (workspace && projectId) {
      const cleaned = await invoke('change_workspace', { change: { type: 'delete_project', id: projectId } });
      assert.ok(!cleaned.tasks.some(task => task.projectId === projectId));
      if (previousProjectId && cleaned.projects.some(project => project.id === previousProjectId)) await invoke('task_command', { action: 'set_project', payload: { project_id: previousProjectId } });
      console.log('Removed only the temporary task verification project.');
    }
  } finally {
    await client?.close().catch(() => {});
    await browser?.close();
    // This PID belongs exclusively to the isolated fixture app created above.
    child.kill();
  }
}
