import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const script = await readFile(new URL('../../web/task-handoff.js', import.meta.url), 'utf8');
const prompt = 'Work on task abc.\nPlanning context: keep the existing login flow.\nAcceptance criteria: tests pass.';

test('multiline task context is retained in the contenteditable composer', async ({ page }) => {
  const brief = `${prompt.replaceAll('\n', '\n\n')}\n`;
  const reports = [];
  await page.exposeFunction('nativeTask', (command, args) => { if (command === 'task_handoff') return { id: 'launch', prompt: brief, send: true }; reports.push(args.outcome); return { saved: true }; });
  await page.addInitScript(() => { window.__TAURI__ = { core: { invoke: (command, args) => window.nativeTask(command, args) } }; });
  await page.addInitScript({ content: script });
  await page.route('https://chatgpt.com/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><div contenteditable="true" id="prompt-textarea"></div><button data-testid="send-button">Send</button></body></html>' }));
  await page.goto('https://chatgpt.com/');
  await expect.poll(() => reports.includes('submitted')).toBe(true);
  expect((await page.locator('#prompt-textarea').innerText()).replace(/\n{2,}/g, '\n\n').trim()).toBe(brief.trim());
});

test('task handoff fills and sends once, then records the resulting chat', async ({ page }) => {
  const reports = [];
  await page.exposeFunction('nativeTask', (command, args) => { if (command === 'task_handoff') return { id: 'launch', prompt, send: true }; reports.push(args.outcome); return { saved: true }; });
  await page.addInitScript(() => { window.__TAURI__ = { core: { invoke: (command, args) => window.nativeTask(command, args) } }; });
  await page.addInitScript({ content: script });
  await page.route('https://chatgpt.com/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><textarea id="prompt-textarea"></textarea><button data-testid="send-button">Send</button><script>window.sends=0;document.querySelector("button").onclick=()=>{window.sends++;history.pushState({},"","/c/task-chat-123");};</script></body></html>' }));
  await page.goto('https://chatgpt.com/');
  await expect(page.locator('#prompt-textarea')).toHaveValue(prompt);
  await expect.poll(() => page.evaluate(() => window.sends)).toBe(1);
  await expect.poll(() => reports.includes('linked')).toBe(true);
  await expect.poll(() => reports.filter(value => value === 'submitted').length).toBe(1);
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => window.sends)).toBe(1);
});

test('existing drafts are preserved until the user chooses the task brief', async ({ page }) => {
  await page.exposeFunction('nativeTask', command => command === 'task_handoff' ? { id: 'launch', prompt, send: false } : { saved: true });
  await page.addInitScript(() => { window.__TAURI__ = { core: { invoke: (command, args) => window.nativeTask(command, args) } }; });
  await page.addInitScript({ content: script });
  await page.route('https://chatgpt.com/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><textarea id="prompt-textarea">An existing draft</textarea><button data-testid="send-button">Send</button></body></html>' }));
  await page.goto('https://chatgpt.com/');
  await expect(page.locator('#prompt-textarea')).toHaveValue('An existing draft');
  await page.getByRole('button', { name: 'Use task brief' }).click();
  await expect(page.locator('#prompt-textarea')).toHaveValue(prompt);
  await expect(page.getByRole('status')).toContainText('Review it and press Send');
});

test('a prepared draft links only after the user sends it', async ({ page }) => {
  const reports = [];
  await page.exposeFunction('nativeTask', (command, args) => { if (command === 'task_handoff') return { id: 'launch', prompt, send: false }; reports.push(args.outcome); return { saved: true }; });
  await page.addInitScript(() => { window.__TAURI__ = { core: { invoke: (command, args) => window.nativeTask(command, args) } }; });
  await page.addInitScript({ content: script });
  await page.route('https://chatgpt.com/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><textarea id="prompt-textarea"></textarea><button data-testid="send-button">Send</button><script>document.querySelector("button").onclick=()=>history.pushState({},"","/c/manually-sent-task");</script></body></html>' }));
  await page.goto('https://chatgpt.com/');
  await expect(page.locator('#prompt-textarea')).toHaveValue(prompt);
  await page.evaluate(() => history.pushState({}, '', '/c/unrelated-existing-chat'));
  await page.waitForTimeout(900);
  expect(reports).toEqual(['drafted']);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => reports.includes('linked')).toBe(true);
  expect(reports.filter(value => value === 'submitted')).toHaveLength(1);
});
