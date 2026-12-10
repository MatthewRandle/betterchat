import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

const schema = (await Promise.all(['001_projects.sql', '002_chats.sql', '003_tasks.sql'].map(file => readFile(new URL(`../../src-tauri/migrations/${file}`, import.meta.url), 'utf8')))).join('\n');
const chatScript = await readFile(new URL('../../web/chatgpt.js', import.meta.url), 'utf8');

async function workspace(page, { failFirstLoad = false, firstConnection = false } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(schema);
  let failing = failFirstLoad;
  const visibility = [];
  const taskDetails = new Map();
  let connection = { bundled: true, version: '0.0.22', configured: !firstConnection, tunnelId: firstConnection ? '' : 'tunnel_0123456789abcdef0123456789abcdef', hasSavedKey: !firstConnection, enabled: !firstConnection, state: firstConnection ? 'not_configured' : 'ready', ready: !firstConnection, message: firstConnection ? 'The connection helper is included.' : 'Tunnel ready.' };
  const connectionCalls = [];
  let database = { url: '', hasSavedToken: false };
  const updates = { failure: false, checks: 0, installs: 0, polls: 0, status: { currentVersion: '0.1.1', availableVersion: null, state: 'idle', downloadedBytes: 0, totalBytes: null, releaseNotes: '', message: 'Updates install when you choose to restart.', error: null } };
  await page.exposeFunction('nativeInvoke', (command, args) => {
    if (command === 'update_command') {
      if (args.action === 'check') { updates.checks++; updates.polls = 0; updates.status = { ...updates.status, state: updates.failure ? 'error' : 'downloading', availableVersion: '0.1.2', downloadedBytes: 50, totalBytes: 100, error: updates.failure ? 'Could not check for updates. Try again later.' : null }; }
      if (args.action === 'status' && updates.status.state === 'downloading' && ++updates.polls > 1) updates.status = { ...updates.status, state: 'ready', downloadedBytes: 100, releaseNotes: '<img src=x onerror=alert(1)>\nImproved task context handoffs.', message: 'Update downloaded and verified.' };
      if (args.action === 'install') { updates.installs++; updates.status = { ...updates.status, state: 'installing' }; }
      return updates.status;
    }
    if (command === 'connection_command') {
      if (args.action === 'database_status') return database;
      if (args.action === 'save_database') {
        if (!args.payload.url.startsWith('libsql://')) throw new Error('Enter a valid Turso database URL.');
        database = { url: args.payload.url, hasSavedToken: database.hasSavedToken || !!args.payload.token };
        return database;
      }
      connectionCalls.push(args.action === 'save' ? { action: 'save', tunnelId: args.payload.tunnel_id, hadKey: !!args.payload.api_key } : args);
      if (args.action === 'save') {
        if (!args.payload.tunnel_id.startsWith('tunnel_')) throw new Error('Paste the complete tunnel ID from OpenAI Tunnels settings.');
        connection = { ...connection, configured: true, hasSavedKey: true, tunnelId: args.payload.tunnel_id, enabled: true, state: 'ready', ready: true, message: 'Tunnel ready.' };
      }
      if (args.action === 'disconnect') connection = { ...connection, enabled: false, ready: false, state: 'disconnected', message: 'Disconnected.' };
      if (args.action === 'reconnect') connection = { ...connection, enabled: true, ready: true, state: 'ready', message: 'Tunnel ready.' };
      if (args.action === 'forget') connection = { ...connection, configured: false, hasSavedKey: false, tunnelId: '', enabled: false, ready: false, state: 'not_configured', message: 'Connection removed.' };
      return connection;
    }
    if (command === 'task_command') {
      if (args.action === 'set_project') return { saved: true };
      if (args.action === 'get') return taskDetails.get(args.payload.task_id);
      if (args.action === 'preview') return { prompt: `Work with me on ${taskDetails.get(args.payload.task_id).title}\n${taskDetails.get(args.payload.task_id).brief.context_summary}` };
      if (args.action === 'update') {
        const task = taskDetails.get(args.payload.task_id); task.status = args.payload.status; task.progressSummary = args.payload.progress_summary;
        db.prepare('UPDATE betterchat_tasks SET status=?,progress_summary=? WHERE id=?').run(task.status,task.progressSummary,task.id); return task;
      }
      if (args.action === 'create') {
        const input = args.payload; const brief = input.tasks[0]; const id = `task-${taskDetails.size + 1}`;
        const task = { id, projectId: input.project_id, folderId: input.folder_id, title: brief.title, status: 'todo', brief, progressSummary: '', contextVersion: 1, dependencies: [], chats: [] };
        db.prepare('INSERT INTO betterchat_tasks(id,project_id,folder_id,title,brief,request_id,client_key) VALUES (?,?,?,?,?,?,?)').run(id,task.projectId,task.folderId,task.title,JSON.stringify(brief),input.request_id,brief.key);
        taskDetails.set(id, task); return { tasks: [task], replayed: false };
      }
    }
    if (command === 'start_task_chat') { visibility.push({ taskId: args.taskId, send: args.send }); return { id: 'launch-1' }; }
    if (command === 'resume_task_chat') { visibility.push(args.url); return; }
    if (command === 'mcp_status') return { running: true, endpoint: 'http://127.0.0.1:1435/mcp', tunnelState: 'not_configured', message: 'Local server starts with BetterChat.' };
    if (command === 'show_chat') { visibility.push(args.visible); return; }
    if (command === 'open_chat') { visibility.push(args.id); return; }
    if (command === 'load_workspace' && failing) { failing = false; throw new Error('Turso is unavailable. Retry connection.'); }
    if (command === 'change_workspace') {
      const c = args.change;
      switch (c.type) {
        case 'move_chat': {
          const id = new URL(c.url).pathname.split('/').at(-1);
          db.prepare('INSERT INTO betterchat_chats(id,url,title,project_id,folder_id) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id,folder_id=excluded.folder_id,title=excluded.title').run(id,c.url,c.title,c.project_id,c.folder_id);
          break;
        }
        case 'create_project': db.prepare('INSERT INTO betterchat_projects(name) VALUES (?)').run(c.name); break;
        case 'rename_project': db.prepare('UPDATE betterchat_projects SET name=? WHERE id=?').run(c.name, c.id); break;
        case 'delete_project': db.prepare('DELETE FROM betterchat_projects WHERE id=?').run(c.id); break;
        case 'create_folder': db.prepare('INSERT INTO betterchat_folders(project_id,parent_id,name) VALUES (?,?,?)').run(c.project_id, c.parent_id, c.name); break;
        case 'rename_folder': db.prepare('UPDATE betterchat_folders SET name=? WHERE id=?').run(c.name, c.id); break;
        case 'move_folder': db.prepare('UPDATE betterchat_folders SET parent_id=? WHERE id=?').run(c.parent_id, c.id); break;
        case 'delete_folder': db.prepare('DELETE FROM betterchat_folders WHERE id=?').run(c.id); break;
        default: throw new Error('Unknown operation');
      }
    }
    return {
      projects: db.prepare('SELECT id,name FROM betterchat_projects ORDER BY name COLLATE NOCASE').all(),
      folders: db.prepare('SELECT id,project_id AS projectId,parent_id AS parentId,name FROM betterchat_folders ORDER BY name COLLATE NOCASE').all(),
      chats: db.prepare('SELECT id,url,title,project_id AS projectId,folder_id AS folderId FROM betterchat_chats').all(),
      tasks: db.prepare('SELECT id,project_id AS projectId,folder_id AS folderId,title,status FROM betterchat_tasks').all(),
    };
  });
  await page.addInitScript(() => { window.__TAURI__ = { core: { invoke: (command, args) => window.nativeInvoke(command, args) } }; });
  await page.route('http://localhost:14399/**', async route => {
    const filename = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    const contents = await readFile(new URL(`../../web/${filename}`, import.meta.url));
    const contentType = filename.endsWith('.js') ? 'application/javascript' : filename.endsWith('.css') ? 'text/css' : 'text/html';
    await route.fulfill({ body: contents, contentType });
  });
  await page.goto('http://localhost:14399/');
  if (!firstConnection) await page.locator('#project-browser').click();
  return { db, visibility, connectionCalls, updates };
}

async function create(page, kind, name) {
  if (kind === 'project') {
    await page.getByRole('button', { name: 'Change project', exact: true }).click();
    await page.getByRole('menuitem', { name: 'New project', exact: true }).click();
  } else await page.getByRole('button', { name: `+ New ${kind}`, exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
}

test('projects and nested folders can be created, renamed, moved, and deleted', async ({ page }, testInfo) => {
  const { db, visibility } = await workspace(page);
  await expect(page.getByRole('heading', { name: 'Your next idea starts here' })).toBeVisible();
  await create(page, 'project', 'Website redesign');
  await create(page, 'folder', 'Research');
  await page.locator('.folder-row').filter({ hasText: 'Research' }).click();
  await create(page, 'folder', 'Sources');
  await page.locator('.folder-row').filter({ hasText: 'Sources' }).click();
  await create(page, 'folder', 'Papers');
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('References');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'References', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Move folder', exact: true }).click();
  const options = await page.locator('#parent-folder option').allTextContents();
  expect(options).toEqual(['Website redesign / (project root)', 'Research']);
  await page.getByLabel('Destination folder').selectOption('');
  await page.getByRole('dialog').getByRole('button', { name: 'Move folder', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.locator('.breadcrumbs')).not.toContainText('Research');
  expect(db.prepare('SELECT parent_id FROM betterchat_folders WHERE name=?').get('References').parent_id).toBeNull();
  await page.screenshot({ path: testInfo.outputPath('nested-folders.png'), fullPage: true });
  await page.getByRole('button', { name: 'Delete folder', exact: true }).click();
  await expect(page.locator('#dialog-description')).toContainText('1 nested folders');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(db.prepare('SELECT count(*) AS n FROM betterchat_folders').get().n).toBe(3);
  await page.getByRole('button', { name: 'Delete folder', exact: true }).click();
  await page.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  expect(db.prepare('SELECT name FROM betterchat_folders').all().map(f => f.name)).toEqual(['Research']);
  await page.getByRole('button', { name: 'Delete project', exact: true }).click();
  await page.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your next idea starts here' })).toBeVisible();
  expect(db.prepare('SELECT count(*) AS n FROM betterchat_folders').get().n).toBe(0);
  await page.getByRole('button', { name: 'ChatGPT', exact: true }).click();
  await expect(page.locator('#workspace')).toBeHidden();
  await expect.poll(() => visibility.at(-1)).toBe(true);
  db.close();
});

test('connection errors can be retried and unsafe names render as text', async ({ page }) => {
  const { db } = await workspace(page, { failFirstLoad: true });
  await expect(page.locator('#notice')).toContainText('Turso is unavailable');
  await expect(page.getByRole('button', { name: '+ New project', exact: true })).toBeDisabled();
  await page.locator('#notice').getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('#notice')).toBeHidden();
  await create(page, 'project', '<img src=x onerror=alert(1)>');
  await expect(page.getByRole('heading', { name: '<img src=x onerror=alert(1)>', exact: true })).toBeVisible();
  await expect(page.locator('#content img')).toHaveCount(0);
  await page.locator('#project-browser').click();
  await create(page, 'project', 'Other project');
  await page.getByRole('button', { name: 'Change project', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New project', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Other project');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#dialog-error')).toContainText('UNIQUE');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.locator('#notice').getByRole('button', { name: 'Retry', exact: true }).click();
  await create(page, 'project', 'After recovery');
  db.close();
});

test('first-run connection setup saves credentials, checks readiness, and supports reconnecting', async ({ page }, testInfo) => {
  const { db, connectionCalls, visibility } = await workspace(page, { firstConnection: true });
  await expect(page.getByRole('dialog', { name: 'Connection setup' })).toBeVisible();
  expect(visibility).toContain(false);
  await expect(page.locator('#connection-helper')).toContainText('included');
  await expect(page.getByRole('button', { name: 'Open ChatGPT settings', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Open OpenAI Tunnels ↗', exact: true }).click();
  expect(connectionCalls.some(call => call.action === 'open' && call.payload.page === 'tunnels')).toBe(true);
  await page.getByLabel('Tunnel ID', { exact: true }).fill('invalid');
  await page.getByLabel('Runtime API key', { exact: true }).fill('synthetic-key-used-only-in-ui-tests');
  await page.getByRole('button', { name: 'Save and connect' }).click();
  await expect(page.locator('#connection-error')).toContainText('complete tunnel ID');
  await page.getByLabel('Tunnel ID', { exact: true }).fill('tunnel_0123456789abcdef0123456789abcdef');
  await page.getByRole('button', { name: 'Save and connect' }).click();
  await expect(page.locator('#connection-state')).toHaveText('Tunnel ready');
  await expect(page.getByLabel('Runtime API key', { exact: true })).toHaveValue('');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('synthetic-key');
  await page.getByRole('button', { name: 'Open ChatGPT settings', exact: true }).click();
  expect(connectionCalls.some(call => call.action === 'open' && call.payload.page === 'chatgpt')).toBe(true);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(page.locator('#connection-state')).toHaveText('Disconnected');
  await page.getByRole('button', { name: 'Retry connection', exact: true }).click();
  await expect(page.locator('#connection-state')).toHaveText('Tunnel ready');
  await page.screenshot({ path: testInfo.outputPath('connection-setup.png'), fullPage: true });
  await page.getByRole('button', { name: 'Forget saved key', exact: true }).click();
  await expect(page.getByLabel('Tunnel ID', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Done / set up later', exact: true }).click();
  await expect(page.locator('#mcp-info')).not.toBeVisible();
  await expect.poll(() => visibility.at(-1)).toBe(true);
  db.close();
});

test('updates download without installing until the user explicitly chooses to restart', async ({ page }) => {
  const { db, updates } = await workspace(page);
  await page.getByRole('button', { name: 'Updates', exact: true }).click();
  await expect(page.getByRole('progressbar', { name: 'Update download progress' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Restart and update', exact: true })).toBeVisible();
  expect(updates.installs).toBe(0);
  await expect(page.locator('#update-notes')).toContainText('<img src=x onerror=alert(1)>');
  await expect(page.locator('#update-notes img')).toHaveCount(0);
  await page.getByRole('button', { name: 'Later', exact: true }).click();
  await expect(page.locator('#app-updates')).not.toBeVisible();
  expect(updates.installs).toBe(0);
  await page.getByRole('button', { name: 'Updates', exact: true }).click();
  await expect(page.locator('#update-restart-note')).toContainText('save any drafts');
  await page.getByRole('button', { name: 'Restart and update', exact: true }).click();
  expect(updates.installs).toBe(1);
  db.close();
});

test('failed update checks can be retried without affecting workspace data', async ({ page }) => {
  const { db, updates } = await workspace(page);
  updates.failure = true;
  await page.getByRole('button', { name: 'Updates', exact: true }).click();
  await expect(page.locator('#update-error')).toContainText('Try again later');
  await expect(page.getByRole('button', { name: 'Restart and update', exact: true })).toBeHidden();
  updates.failure = false;
  await page.getByRole('button', { name: 'Check again', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Restart and update', exact: true })).toBeVisible();
  expect(updates.installs).toBe(0);
  db.close();
});

test('tasks retain planning context and can start a separate working chat', async ({ page }, testInfo) => {
  const { db, visibility } = await workspace(page);
  await create(page,'project','Task project');
  await page.getByRole('button',{name:'+ New task',exact:true}).click();
  await page.getByLabel('Task title',{exact:true}).fill('Add project search');
  await page.getByLabel('Objective',{exact:true}).fill('Search projects by name.');
  await page.getByLabel('Planning context',{exact:true}).fill('The team chose local filtering. Preserve the existing project dropdown.');
  await page.getByLabel('Acceptance criteria (one per line)',{exact:true}).fill('Search ignores letter case\nEmpty search shows every project');
  await page.getByRole('button',{name:'Create task',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Add project search',exact:true})).toBeVisible();
  await expect(page.locator('#content')).toContainText('The team chose local filtering.');
  await expect(page.getByRole('treeitem',{name:'Add project search',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Open as draft',exact:true}).click();
  await expect.poll(()=>visibility.filter(item=>item?.taskId).length).toBe(1);
  expect(visibility.at(-1)).toEqual({taskId:'task-1',send:false});
  await page.getByRole('button',{name:'Start task',exact:true}).click();
  await expect.poll(()=>visibility.filter(item=>item?.taskId).length).toBe(2);
  expect(visibility.at(-1)).toEqual({taskId:'task-1',send:true});
  await page.getByRole('button',{name:'Update progress',exact:true}).click();
  await page.getByLabel('Status',{exact:true}).selectOption('in_progress');
  await page.getByLabel('Progress handoff',{exact:true}).fill('Filtering is implemented; keyboard testing remains.');
  await page.getByRole('button',{name:'Save progress',exact:true}).click();
  await expect(page.locator('#content')).toContainText('Filtering is implemented; keyboard testing remains.');
  await page.getByRole('button',{name:'View / copy handoff',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'Task handoff text',exact:true})).toHaveValue(/Preserve the existing project dropdown\./);
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.screenshot({path:testInfo.outputPath('task-detail.png'),fullPage:true});
  await page.getByRole('button',{name:'Setup',exact:true}).click();
  await expect(page.locator('#mcp-info')).toContainText('Local server running');
  expect(db.prepare('SELECT status FROM betterchat_tasks').get().status).toBe('in_progress');
  db.close();
});

test('project switcher and layer tree keep folders before chats at every level', async ({ page }, testInfo) => {
  const { db, visibility } = await workspace(page);
  db.exec("INSERT INTO betterchat_projects(id,name) VALUES (1,'Work'),(2,'Personal'); INSERT INTO betterchat_folders(id,project_id,parent_id,name) VALUES (1,1,NULL,'Research'),(2,1,1,'Sources'),(3,1,NULL,'Design'),(4,2,NULL,'Private'); INSERT INTO betterchat_chats(id,url,title,project_id,folder_id) VALUES ('root-work','https://chatgpt.com/c/root-work','Project overview',1,NULL),('parent-chat','https://chatgpt.com/c/parent-chat','Research discussion',1,1),('nested-chat','https://chatgpt.com/c/nested-chat','Paper notes',1,2),('personal-chat','https://chatgpt.com/c/personal-chat','Personal notes',2,4)");
  await page.getByRole('button', { name: 'Refresh projects', exact: true }).click();
  await page.getByRole('button', { name: 'Change project', exact: true }).click();
  await expect(page.getByRole('menu', { name: 'Switch project', exact: true })).toBeVisible();
  expect(await page.locator('#project-menu button').allTextContents()).toHaveLength(3);
  expect(await page.locator('#project-menu button').last().getAttribute('id')).toBe('sidebar-add');
  await page.getByRole('menuitemradio', { name: 'Work', exact: true }).click();
  await expect(page.locator('#current-project-name')).toHaveText('Work');
  const tree = page.getByRole('tree', { name: 'Work files', exact: true });
  expect(await tree.locator(':scope > [role="treeitem"]').evaluateAll(nodes => nodes.map(n => n.dataset.treeKey))).toEqual(['folder:3', 'folder:1', 'chat:root-work']);
  const research = tree.getByRole('treeitem', { name: 'Research', exact: true });
  await expect(research).toHaveAttribute('aria-expanded', 'true');
  expect(await research.locator(':scope > [role="group"] > [role="treeitem"]').evaluateAll(nodes => nodes.map(n => n.dataset.treeKey))).toEqual(['folder:2', 'chat:parent-chat']);
  const sources = tree.getByRole('treeitem', { name: 'Sources', exact: true });
  await research.focus();
  await research.press('ArrowRight');
  await expect(sources).toBeFocused();
  await sources.press('ArrowRight');
  await expect(sources).toHaveAttribute('aria-expanded', 'true');
  await page.screenshot({ path: testInfo.outputPath('project-tree.png'), fullPage: true });
  await sources.press('ArrowRight');
  const paper = tree.getByRole('treeitem', { name: 'Paper notes', exact: true });
  await expect(paper).toBeFocused();
  await paper.press('ArrowLeft');
  await expect(sources).toBeFocused();
  await sources.press('ArrowLeft');
  await expect(paper).toBeHidden();
  await sources.press('ArrowDown');
  const discussion = tree.getByRole('treeitem', { name: 'Research discussion', exact: true });
  await expect(discussion).toBeFocused();
  await discussion.press('Enter');
  await expect(discussion).toHaveAttribute('aria-selected', 'true');
  expect(visibility.at(-1)).toBe('parent-chat');
  await page.getByRole('button', { name: 'Change project', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Personal', exact: true }).click();
  await expect(page.getByRole('tree', { name: 'Personal files', exact: true }).getByRole('treeitem', { name: 'Personal notes', exact: true })).toBeVisible();
  await expect(page.locator('#project-tree').getByRole('treeitem', { name: 'Research', exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#current-project-name')).toHaveText('Personal');
  await page.getByRole('button', { name: 'Change project', exact: true }).press('ArrowDown');
  await expect(page.getByRole('menuitemradio', { name: 'Personal', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Change project', exact: true })).toBeFocused();
  await expect(page.locator('#project-menu')).toBeHidden();
  db.close();
});

test('right-clicking a recent chat opens project then nested-folder selection and persists reassignment', async ({ page, context }, testInfo) => {
  const { db, visibility } = await workspace(page);
  db.exec("INSERT INTO betterchat_projects(id,name) VALUES (1,'Work'),(2,'Personal'); INSERT INTO betterchat_folders(id,project_id,parent_id,name) VALUES (1,1,NULL,'Research'),(2,1,1,'Sources'),(3,2,NULL,'Private')");
  await page.locator('#chat-nav').click();
  const chat = await context.newPage();
  await chat.exposeFunction('requestMove', async args => {
    await page.evaluate(detail => window.dispatchEvent(new CustomEvent('betterchat-move-chat', { detail })), { ...args, id: 'conversation-123' });
  });
  await chat.addInitScript(() => { window.__TAURI__ = { core: { invoke: (command, args) => { if (command !== 'request_chat_move') throw new Error('Unexpected remote command'); return window.requestMove(args); } } }; });
  await chat.addInitScript({ content: chatScript });
  await chat.route('https://chatgpt.com/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><nav aria-label="Chat history"><div><a href="/c/conversation-123"><span>A research conversation</span></a><button aria-label="More">…</button></div><a href="/settings">Settings</a></nav><main><a href="/c/not-a-recent-chat">Link in chat body</a></main></body></html>' }));
  await chat.goto('https://chatgpt.com/');
  await chat.getByText('Link in chat body').click({ button: 'right' });
  await expect(chat.getByRole('menuitem')).toHaveCount(0);
  await chat.getByText('Settings').click({ button: 'right' });
  await expect(chat.getByRole('menuitem')).toHaveCount(0);
  await chat.getByText('A research conversation').click({ button: 'right' });
  await chat.getByRole('menuitem', { name: 'Move to BetterChat project…' }).click();
  await expect(page.locator('#chat-picker')).toBeVisible();
  await expect(page.locator('#chat-folder-field')).toBeHidden();
  await page.getByLabel('Project', { exact: true }).selectOption('1');
  await expect(page.getByLabel('Folder', { exact: true })).toBeVisible();
  expect(await page.locator('#chat-folder option').allTextContents()).toEqual(['Project root (no folder)', 'Research', 'Research / Sources']);
  await page.getByLabel('Folder', { exact: true }).selectOption('2');
  await page.getByRole('button', { name: 'Move chat', exact: true }).click();
  await expect(page.locator('#chat-picker')).toBeHidden();
  await expect(page.locator('.saved-chat-open')).toContainText('A research conversation');
  await expect(page.locator('.breadcrumbs')).toContainText('Sources');
  expect(db.prepare('SELECT project_id,folder_id FROM betterchat_chats').get()).toMatchObject({ project_id: 1, folder_id: 2 });
  await page.screenshot({ path: testInfo.outputPath('saved-chat.png'), fullPage: true });
  await page.getByRole('button', { name: 'Move A research conversation', exact: true }).click();
  await page.getByLabel('Project', { exact: true }).selectOption('2');
  expect(await page.locator('#chat-folder option').allTextContents()).toEqual(['Project root (no folder)', 'Private']);
  await page.getByRole('button', { name: 'Move chat', exact: true }).click();
  await expect(page.locator('#chat-picker')).toBeHidden();
  expect(db.prepare('SELECT count(*) AS n FROM betterchat_chats').get().n).toBe(1);
  expect(db.prepare('SELECT project_id,folder_id FROM betterchat_chats').get()).toMatchObject({ project_id: 2, folder_id: null });
  await page.locator('.saved-chat-open').click();
  await expect(page.locator('#workspace')).toBeHidden();
  expect(visibility.at(-1)).toBe('conversation-123');
  await chat.getByRole('button', { name: 'More', exact: true }).click({ button: 'right' });
  await chat.getByRole('menuitem', { name: 'Move to BetterChat project…' }).click();
  await expect(page.locator('#chat-picker')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('#workspace')).toBeHidden();
  await chat.close();
  db.close();
});

test('setup reopens with saved tunnel and Turso details and clears secrets', async ({ page }) => {
  const { db } = await workspace(page);
  await page.getByRole('button', { name: 'ChatGPT', exact: true }).click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await expect(page.getByLabel('Tunnel ID', { exact: true })).not.toHaveValue('');
  await page.getByLabel('Database URL', { exact: true }).fill('invalid');
  await page.getByLabel('Turso auth token', { exact: true }).fill('synthetic-turso-token');
  await page.getByRole('button', { name: 'Save Turso credentials' }).click();
  await expect(page.locator('#database-error')).toContainText('valid Turso');
  await page.getByLabel('Database URL', { exact: true }).fill('libsql://example.turso.io');
  await page.getByRole('button', { name: 'Save Turso credentials' }).click();
  await expect(page.locator('#database-message')).toContainText('Turso connected');
  await expect(page.getByLabel('Turso auth token', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Done / set up later' }).click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await expect(page.getByLabel('Database URL', { exact: true })).toHaveValue('libsql://example.turso.io');
  await expect(page.getByLabel('Turso auth token', { exact: true })).toHaveAttribute('placeholder', /saved securely/);
  await page.getByRole('button', { name: 'Save Turso credentials' }).click();
  await expect(page.locator('#database-message')).toContainText('Turso connected');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('synthetic-turso-token');
  db.close();
});
