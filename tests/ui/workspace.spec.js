import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

const schema = await readFile(new URL('../../src-tauri/migrations/001_projects.sql', import.meta.url), 'utf8');

async function workspace(page, { failFirstLoad = false } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(schema);
  let failing = failFirstLoad;
  const visibility = [];
  await page.exposeFunction('nativeInvoke', (command, args) => {
    if (command === 'show_chat') { visibility.push(args.visible); return; }
    if (command === 'load_workspace' && failing) { failing = false; throw new Error('Turso is unavailable. Retry connection.'); }
    if (command === 'change_workspace') {
      const c = args.change;
      switch (c.type) {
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
    };
  });
  await page.addInitScript(() => { window.__TAURI__ = { core: { invoke: (command, args) => window.nativeInvoke(command, args) } }; });
  await page.route('http://betterchat.test/**', async route => {
    const filename = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    const contents = await readFile(new URL(`../../web/${filename}`, import.meta.url));
    const contentType = filename.endsWith('.js') ? 'application/javascript' : filename.endsWith('.css') ? 'text/css' : 'text/html';
    await route.fulfill({ body: contents, contentType });
  });
  await page.goto('http://betterchat.test/');
  await page.locator('#projects-nav').click();
  return { db, visibility };
}

async function create(page, kind, name) {
  await page.getByRole('button', { name: `+ New ${kind}`, exact: true }).first().click();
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
  expect(visibility.at(-1)).toBe(true);
  db.close();
});

test('connection errors can be retried and unsafe names render as text', async ({ page }) => {
  const { db } = await workspace(page, { failFirstLoad: true });
  await expect(page.locator('#notice')).toContainText('Turso is unavailable');
  await expect(page.getByRole('button', { name: '+ New project', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('#notice')).toBeHidden();
  await create(page, 'project', '<img src=x onerror=alert(1)>');
  await expect(page.getByRole('heading', { name: '<img src=x onerror=alert(1)>', exact: true })).toBeVisible();
  await expect(page.locator('#content img')).toHaveCount(0);
  await page.locator('#projects-nav').click();
  await create(page, 'project', 'Other project');
  await page.locator('#projects-nav').click();
  await page.getByRole('button', { name: '+ New project', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Other project');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#dialog-error')).toContainText('UNIQUE');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await create(page, 'project', 'After recovery');
  db.close();
});
