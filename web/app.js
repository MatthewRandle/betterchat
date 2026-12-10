import { descendants, folderPath } from './tree.js';
import { renderProjectTree } from './sidebar.js';
import { createTaskUI } from './tasks.js';
import { createConnectionUI } from './connection.js';
import { createUpdateUI } from './updates.js';

const $ = id => document.getElementById(id);
const state = { projects: [], folders: [], chats: [], projectId: null, folderId: null, view: 'chat', loaded: false, busy: false, stale: false, expanded: new Set(), error: '', message: '' };
let dialogAction = null;
let moveRequest = null;
try { state.currentProjectId = Number(localStorage.getItem('betterchat.currentProject')) || null; } catch { state.currentProjectId = null; }
state.activeChatId = null;
state.treeInitialized = false;
state.tasks = [];
state.activeTaskId = null;
const taskUI = createTaskUI({ state, invoke, el, button, render, refresh, navigate, select, setCurrentProject });
const connectionUI = createConnectionUI({ state, invoke, navigate, refreshWorkspace: refresh });
const updateUI = createUpdateUI({ state, invoke, navigate });

function setCurrentProject(id) {
  const changed = state.currentProjectId !== id || !state.treeInitialized;
  if (state.currentProjectId !== id || !state.treeInitialized) {
    for (const folder of state.folders.filter(f => f.projectId === id && f.parentId == null)) state.expanded.add(folder.id);
    state.treeInitialized = true;
  }
  state.currentProjectId = id;
  try { if (id == null) localStorage.removeItem('betterchat.currentProject'); else localStorage.setItem('betterchat.currentProject', String(id)); } catch { /* Browser storage can be unavailable. */ }
  if (changed && id != null && state.loaded) invoke('task_command', { action: 'set_project', payload: { project_id: id } }).catch(() => {});
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(text, className, action, write = false) {
  const node = el('button', className, text);
  node.type = 'button';
  node.addEventListener('click', action);
  if (write) node.disabled = state.busy || state.stale || !state.loaded;
  return node;
}

async function invoke(command, args = {}) {
  if (!window.__TAURI__?.core) throw new Error('Open this workspace in the BetterChat desktop app.');
  return window.__TAURI__.core.invoke(command, args);
}

function accept(data) {
  state.projects = data.projects;
  state.folders = data.folders;
  state.chats = data.chats ?? [];
  state.tasks = data.tasks ?? [];
  state.loaded = true;
  state.stale = false;
  state.error = '';
  state.message = '';
  if (!state.projects.some(p => p.id === state.projectId)) state.projectId = null;
  if (!state.folders.some(f => f.id === state.folderId && f.projectId === state.projectId)) state.folderId = null;
  setCurrentProject(state.projects.some(p => p.id === state.currentProjectId) ? state.currentProjectId : data.activeProjectId ?? state.projects[0]?.id ?? null);
  if (!state.chats.some(chat => chat.id === state.activeChatId)) state.activeChatId = null;
}

function fail(error) {
  state.error = String(error?.message ?? error);
  state.stale = true;
}

async function refresh() {
  if (state.busy) return;
  state.busy = true;
  state.error = '';
  render();
  try { accept(await invoke('load_workspace')); } catch (error) { fail(error); }
  finally { state.busy = false; render(); }
}

async function navigate(view) {
  try {
    await invoke('show_chat', { visible: view === 'chat' });
    state.view = view;
    render();
    if (view === 'projects' && !state.loaded && !state.error) await refresh();
  } catch (error) {
    // Keep navigation aligned with the actual native webview visibility.
    fail(error);
    $('connection-label').textContent = state.error;
  }
}

async function select(projectId, folderId = null) {
  if (projectId != null) setCurrentProject(projectId);
  state.projectId = projectId;
  state.folderId = folderId;
  if (folderId != null) for (const folder of folderPath(state.folders, folderId)) state.expanded.add(folder.id);
  await navigate('projects');
}

function renderTree() {
  const root = $('project-tree');
  const project = state.projects.find(p => p.id === state.currentProjectId);
  $('current-project-name').textContent = project?.name ?? (state.loaded ? 'Choose a project' : state.busy ? 'Loading projects…' : 'Projects');
  $('current-project-icon').textContent = project?.name.slice(0, 1).toUpperCase() ?? '·';
  $('project-switcher').title = project?.name ?? 'Change project';
  $('project-browser').disabled = state.busy;
  $('sidebar-add-folder').disabled = !project || state.busy || state.stale;
  $('sidebar-add').disabled = !state.loaded || state.busy || state.stale;
  const options = $('project-options');
  const signature = JSON.stringify([state.currentProjectId, state.projects]);
  if ($('project-menu').hidden || options.dataset.signature !== signature) {
    const focusedProject = document.activeElement?.dataset.projectId;
    options.dataset.signature = signature;
    options.replaceChildren();
    for (const p of state.projects) {
      const option = button('', 'project-option', () => { closeProjectMenu(); select(p.id); });
      option.setAttribute('role', 'menuitemradio');
      option.setAttribute('aria-checked', String(p.id === state.currentProjectId));
      option.dataset.projectId = String(p.id);
      const symbol = el('span', 'project-symbol', p.name.slice(0, 1).toUpperCase());
      symbol.setAttribute('aria-hidden', 'true');
      const check = el('span', 'project-check', p.id === state.currentProjectId ? '✓' : '');
      check.setAttribute('aria-hidden', 'true');
      option.append(symbol, el('span', 'truncate', p.name), check);
      options.append(option);
    }
    if (!state.projects.length) options.append(el('p', 'sidebar-hint', state.busy ? 'Loading projects…' : 'No projects yet'));
    if (focusedProject) options.querySelector(`[data-project-id="${Number(focusedProject)}"]`)?.focus();
  }
  const notice = $('sidebar-notice');
  notice.hidden = !state.error;
  notice.replaceChildren();
  if (state.error) notice.append(el('span', '', state.error), button('Retry', 'button subtle small', refresh));
  const empty = $('tree-empty');
  empty.hidden = !!project && (state.folders.some(f => f.projectId === project.id) || state.chats.some(c => c.projectId === project.id) || state.tasks.some(t => t.projectId === project.id));
  empty.textContent = !state.loaded ? (state.busy ? 'Loading your workspace…' : 'Connect your workspace to load projects.') : !project ? 'Create a project from the dropdown above.' : 'No folders, tasks, or chats yet. Open Project files to add work.';
  root.setAttribute('aria-label', project ? `${project.name} files` : 'Project files');
  renderProjectTree({ root, folders: state.folders, chats: state.chats, tasks: state.tasks, projectId: state.currentProjectId,
    selectedFolderId: state.view === 'projects' && state.projectId === state.currentProjectId ? state.folderId : null,
    selectedChatId: state.view === 'chat' ? state.activeChatId : null, expanded: state.expanded,
    selectedTaskId: state.view === 'task' ? state.activeTaskId : null,
    onFolder: id => select(state.currentProjectId, id), onChat: openSavedChat, onTask: taskUI.openTask });
}

function renderContent() {
  const root = $('content');
  root.replaceChildren();
  if (state.view === 'task') { taskUI.detail(root); return; }
  const project = state.projects.find(p => p.id === state.projectId);
  const folder = state.folders.find(f => f.id === state.folderId);
  if (!project) {
    root.append(el('p', 'eyebrow', 'MAKE ROOM FOR YOUR IDEAS'));
    const heading = el('div', 'heading-row');
    heading.append(el('h1', '', 'Projects'), button('+ New project', 'button primary', () => edit('create_project'), true));
    root.append(heading, el('p', 'intro', 'Keep your work together. Organise each project into folders, as deep as you need.'));
    if (state.busy && !state.loaded) root.append(el('p', 'empty-state', 'Loading your workspace from Turso…'));
    else if (!state.loaded) {
      const empty = el('div', 'empty-state');
      empty.append(el('div', 'empty-icon', '▦'), el('h2', '', 'Connect your workspace'), el('p', '', 'Add your Turso connection details to start organising projects.'), button('Open setup', 'button primary', () => connectionUI.open()), button('Retry connection', 'button subtle', refresh));
      root.append(empty);
    } else if (!state.projects.length) {
      const empty = el('div', 'empty-state');
      empty.append(el('div', 'empty-icon', '▦'), el('h2', '', 'Your next idea starts here'), el('p', '', 'Create a project, then give it a little structure.'), button('Create a project', 'button primary', () => edit('create_project'), true));
      root.append(empty);
    } else {
      const grid = el('div', 'card-grid');
      for (const p of state.projects) {
        const card = button('', 'project-card', () => select(p.id));
        const count = state.folders.filter(f => f.projectId === p.id).length;
        card.append(el('span', 'card-icon', '▦'), el('h2', 'truncate', p.name), el('p', 'muted', `${count} ${count === 1 ? 'folder' : 'folders'}`), el('span', 'card-arrow', '↗'));
        grid.append(card);
      }
      root.append(grid);
    }
    return;
  }
  const crumbs = el('nav', 'breadcrumbs');
  crumbs.setAttribute('aria-label', 'Breadcrumb');
  crumbs.append(button('Projects', '', () => select(null)));
  crumbs.append(el('span', '', '/'), button(project.name, '', () => select(project.id)));
  for (const part of folderPath(state.folders, state.folderId)) crumbs.append(el('span', '', '/'), button(part.name, '', () => select(project.id, part.id)));
  const heading = el('div', 'heading-row');
  heading.append(el('h1', '', folder?.name ?? project.name), button('+ New folder', 'button primary', () => edit('create_folder'), true));
  const actions = el('div', 'entity-actions');
  actions.append(button('Rename', 'button subtle small', () => edit(folder ? 'rename_folder' : 'rename_project'), true));
  if (folder) actions.append(button('Move folder', 'button subtle small', () => edit('move_folder'), true));
  actions.append(button(folder ? 'Delete folder' : 'Delete project', 'button subtle small danger-text', () => edit(folder ? 'delete_folder' : 'delete_project'), true));
  root.append(crumbs, heading, el('p', 'intro', folder ? 'A little structure for the things that matter.' : 'One project. Everything in its place.'), actions);
  const children = state.folders.filter(f => f.projectId === project.id && f.parentId === state.folderId);
  const chats = state.chats.filter(c => c.projectId === project.id && c.folderId === state.folderId);
  const listHeading = el('div', 'list-heading');
  listHeading.append(el('h2', '', 'Folders'), el('span', 'muted', String(children.length)));
  root.append(listHeading);
  if (!children.length && !chats.length) {
    const empty = el('div', 'empty-state compact');
    empty.append(el('div', 'empty-icon', '▱'), el('h2', '', 'Space for something new'), el('p', '', 'Add a folder to start organising this space.'), button('+ New folder', 'button subtle', () => edit('create_folder'), true));
    root.append(empty);
  } else if (children.length) {
    const list = el('div', 'folder-list');
    for (const child of children) {
      const row = button('', 'folder-row', () => select(project.id, child.id));
      const details = el('div', 'folder-details');
      const count = state.folders.filter(f => f.parentId === child.id).length;
      details.append(el('span', 'truncate', child.name), el('small', 'muted', `${count} ${count === 1 ? 'subfolder' : 'subfolders'}`));
      row.append(el('span', 'folder-icon', '▱'), details, el('span', 'muted', '›'));
      list.append(row);
    }
    root.append(list);
  }
  taskUI.list(root, project.id, state.folderId);
  const chatHeading = el('div', 'list-heading');
  chatHeading.append(el('h2', '', 'Chats'), el('span', 'muted', String(chats.length)));
  root.append(chatHeading);
  if (!chats.length) root.append(el('p', 'muted chat-hint', 'Right-click a chat in ChatGPT’s recent chats and choose “Move to BetterChat project…” to add it here.'));
  else {
    const list = el('div', 'folder-list');
    for (const chat of chats) {
      const row = el('div', 'saved-chat-row');
      const open = button('', 'saved-chat-open', () => openSavedChat(chat.id));
      open.title = chat.title;
      open.append(el('span', 'chat-symbol', '◌'), el('span', 'truncate', chat.title));
      const move = button('Move', 'button subtle small', () => beginChatMove(chat), true);
      move.setAttribute('aria-label', `Move ${chat.title}`);
      row.append(open, move);
      list.append(row);
    }
    root.append(list);
  }
}

function render() {
  $('workspace').hidden = state.view === 'chat';
  $('chat-nav').classList.toggle('active', state.view === 'chat');
  $('chat-nav').setAttribute('aria-pressed', String(state.view === 'chat'));
  $('refresh').disabled = $('sidebar-refresh').disabled = state.busy;
  $('connection-label').textContent = state.busy ? 'Loading from Turso…' : state.stale ? 'Connection needs attention' : state.loaded ? 'Connected to Turso' : 'Turso workspace';
  const notice = $('notice');
  notice.hidden = !(state.error || state.message);
  notice.classList.toggle('success', !state.error);
  notice.replaceChildren();
  if (state.error) notice.append(el('span', '', state.error), button('Retry', 'button subtle small', refresh));
  else if (state.message) notice.append(el('span', '', state.message));
  $('workspace').setAttribute('aria-busy', String(state.busy));
  renderTree();
  renderContent();
}

function edit(type) {
  if (state.busy || state.stale || !state.loaded) return;
  const project = state.projects.find(p => p.id === state.projectId);
  const folder = state.folders.find(f => f.id === state.folderId);
  const removing = type.startsWith('delete');
  const moving = type === 'move_folder';
  const target = type.endsWith('project') ? project : folder;
  const titles = { create_project: 'New project', rename_project: 'Rename project', delete_project: 'Delete project?', create_folder: 'New folder', rename_folder: 'Rename folder', move_folder: 'Move folder', delete_folder: 'Delete folder?' };
  $('dialog-title').textContent = titles[type];
  $('dialog-error').textContent = '';
  $('dialog-submit').disabled = $('dialog-cancel').disabled = $('dialog-close').disabled = false;
  $('name-label').hidden = $('item-name').hidden = removing || moving;
  $('item-name').required = !removing && !moving;
  $('item-name').value = type.startsWith('rename') ? target.name : '';
  $('parent-label').hidden = $('parent-folder').hidden = !moving;
  $('dialog-submit').textContent = removing ? 'Delete permanently' : moving ? 'Move folder' : 'Save';
  $('dialog-submit').className = `button ${removing ? 'danger' : 'primary'}`;
  const descendantCount = type === 'delete_project' ? state.folders.filter(f => f.projectId === project.id).length : folder ? descendants(state.folders, folder.id).size - 1 : 0;
  $('dialog-description').textContent = removing
    ? `“${target.name}” and ${descendantCount} ${type === 'delete_project' ? 'folders' : 'nested folders'} will be permanently deleted. This cannot be undone. ${type === 'delete_project' ? 'Saved chat placements will be removed; original ChatGPT conversations are kept.' : 'Saved chats in these folders will return to the project root.'}`
    : moving ? 'Choose a destination in this project. Nested folders move with their parent.'
      : type === 'create_project' ? 'Give your next piece of work a home.' : `In ${folder?.name ?? project?.name ?? 'your workspace'}`;
  if (moving) {
    const excluded = descendants(state.folders, folder.id);
    const select = $('parent-folder');
    select.replaceChildren();
    const option = el('option', '', `${project.name} / (project root)`);
    option.value = '';
    select.append(option);
    for (const candidate of state.folders.filter(f => f.projectId === project.id && !excluded.has(f.id))) {
      const option = el('option', '', folderPath(state.folders, candidate.id).map(f => f.name).join(' / '));
      option.value = String(candidate.id);
      select.append(option);
    }
    select.value = folder.parentId == null ? '' : String(folder.parentId);
  }
  dialogAction = { type, projectId: project?.id, folderId: folder?.id, parentId: state.folderId };
  $('editor').showModal();
  if (!removing && !moving) $('item-name').focus();
}

function closeEditor() { if (!state.busy) $('editor').close(); }
$('dialog-close').addEventListener('click', closeEditor);
$('dialog-cancel').addEventListener('click', closeEditor);
$('editor').addEventListener('cancel', event => { if (state.busy) event.preventDefault(); });
$('editor-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (state.busy || !dialogAction) return;
  const { type, projectId, folderId, parentId } = dialogAction;
  const value = $('item-name').value.trim();
  const change = { type };
  if (type.includes('rename') || type.startsWith('create')) {
    if (!value) { $('dialog-error').textContent = 'Please enter a name.'; return; }
    change.name = value;
  }
  if (type.startsWith('rename') || type.startsWith('delete') || type.startsWith('move')) change.id = type.endsWith('project') ? projectId : folderId;
  if (type === 'create_folder') { change.project_id = projectId; change.parent_id = parentId; }
  if (type === 'move_folder') change.parent_id = $('parent-folder').value ? Number($('parent-folder').value) : null;
  state.busy = true;
  $('dialog-submit').disabled = $('dialog-cancel').disabled = $('dialog-close').disabled = true;
  $('dialog-error').textContent = '';
  render();
  try {
    accept(await invoke('change_workspace', { change }));
    if (type === 'create_project') {
      state.projectId = state.projects.find(p => p.name === value)?.id ?? null;
      state.folderId = null;
      setCurrentProject(state.projectId);
    }
    if (type === 'create_folder' && parentId != null) state.expanded.add(parentId);
    if (type === 'move_folder') for (const part of folderPath(state.folders, folderId)) state.expanded.add(part.id);
    $('editor').close();
  } catch (error) {
    // A timed-out write may have committed. Require refresh before another write.
    fail(error);
    $('dialog-error').textContent = `${state.error} Close this dialog and refresh before trying again.`;
  } finally {
    state.busy = false;
    $('dialog-submit').disabled = state.stale;
    $('dialog-cancel').disabled = $('dialog-close').disabled = false;
    render();
  }
});
$('chat-nav').addEventListener('click', () => navigate('chat'));
$('project-browser').addEventListener('click', () => select(state.currentProjectId));
$('refresh').addEventListener('click', refresh);
$('sidebar-refresh').addEventListener('click', refresh);
$('sidebar-add').addEventListener('click', async () => { closeProjectMenu(); await navigate('projects'); edit('create_project'); });
$('sidebar-add-folder').addEventListener('click', async () => { await select(state.currentProjectId); edit('create_folder'); });

function closeProjectMenu(restoreFocus = false) {
  $('project-menu').hidden = true;
  $('project-switcher').setAttribute('aria-expanded', 'false');
  if (restoreFocus) $('project-switcher').focus();
}

function openProjectMenu(focus = false) {
  renderTree();
  $('project-menu').hidden = false;
  $('project-switcher').setAttribute('aria-expanded', 'true');
  if (focus) ($('project-options').querySelector('[aria-checked="true"]') ?? $('project-menu').querySelector('button:not(:disabled)'))?.focus();
}
$('project-switcher').addEventListener('click', () => { if ($('project-menu').hidden) openProjectMenu(); else closeProjectMenu(); });
$('project-switcher').addEventListener('keydown', event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); openProjectMenu(true); } });
$('project-menu').addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); closeProjectMenu(true); return; }
  if (event.key === 'Tab') { closeProjectMenu(); return; }
  const choices = [...$('project-menu').querySelectorAll('button:not(:disabled)')];
  const index = choices.indexOf(document.activeElement);
  if (event.key === 'ArrowDown') { event.preventDefault(); choices[(index + 1) % choices.length]?.focus(); }
  if (event.key === 'ArrowUp') { event.preventDefault(); choices[(index - 1 + choices.length) % choices.length]?.focus(); }
});
document.addEventListener('pointerdown', event => { if (!event.target.closest('.project-switcher')) closeProjectMenu(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !$('project-menu').hidden) closeProjectMenu(true); });
window.addEventListener('blur', () => closeProjectMenu());

async function openSavedChat(id) {
  try {
    await invoke('open_chat', { id });
    const chat = state.chats.find(c => c.id === id);
    if (chat) {
      setCurrentProject(chat.projectId);
      for (const folder of folderPath(state.folders, chat.folderId)) state.expanded.add(folder.id);
    }
    state.activeChatId = id;
    state.view = 'chat';
    render();
  } catch (error) { fail(error); render(); }
}

function pickerFolders() {
  const projectId = Number($('chat-project').value);
  const selected = state.projects.some(p => p.id === projectId);
  $('chat-folder-field').hidden = !selected;
  $('chat-picker-submit').disabled = !selected || state.busy || state.stale;
  const root = el('option', '', 'Project root (no folder)');
  root.value = '';
  $('chat-folder').replaceChildren(root);
  const choices = state.folders.filter(f => f.projectId === projectId).map(folder => ({ folder, path: folderPath(state.folders, folder.id).map(f => f.name).join(' / ') })).sort((a, b) => a.path.localeCompare(b.path));
  for (const { folder, path } of choices) {
    const option = el('option', '', path);
    option.value = String(folder.id);
    $('chat-folder').append(option);
  }
}

async function beginChatMove(chat) {
  if (moveRequest || $('editor').open) return;
  const returnChat = state.view === 'chat';
  moveRequest = { chat, returnChat };
  // A background refresh can still be finishing when a user returns to ChatGPT.
  // Queue the requested picker instead of silently dropping the right-click action.
  while (state.busy) await new Promise(resolve => setTimeout(resolve, 50));
  await navigate('projects');
  // Always refresh so deleted destinations or changes from another device are reflected.
  await refresh();
  $('chat-picker-name').textContent = chat.title;
  $('chat-picker-close').disabled = $('chat-picker-cancel').disabled = false;
  const placeholder = el('option', '', 'Select a project…');
  placeholder.value = '';
  $('chat-project').replaceChildren(placeholder);
  for (const project of state.projects) {
    const option = el('option', '', project.name);
    option.value = String(project.id);
    $('chat-project').append(option);
  }
  const saved = state.chats.find(c => c.id === chat.id);
  $('chat-project').value = saved ? String(saved.projectId) : '';
  pickerFolders();
  if (saved?.folderId != null) $('chat-folder').value = String(saved.folderId);
  $('chat-picker-error').textContent = state.error || (!state.projects.length ? 'Create a BetterChat project first, then move this chat again.' : '');
  $('chat-picker').showModal();
  $('chat-project').focus();
}

async function cancelChatMove() {
  if (state.busy) return;
  const returnChat = moveRequest?.returnChat;
  moveRequest = null;
  $('chat-picker').close();
  if (returnChat) await navigate('chat');
}

$('chat-project').addEventListener('change', pickerFolders);
$('chat-picker-close').addEventListener('click', cancelChatMove);
$('chat-picker-cancel').addEventListener('click', cancelChatMove);
$('chat-picker').addEventListener('cancel', event => { event.preventDefault(); cancelChatMove(); });
$('chat-picker-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!moveRequest || state.busy || state.stale || !$('chat-project').value) return;
  const projectId = Number($('chat-project').value);
  const folderId = $('chat-folder').value ? Number($('chat-folder').value) : null;
  const { chat } = moveRequest;
  state.busy = true;
  for (const id of ['chat-picker-submit', 'chat-picker-cancel', 'chat-picker-close', 'chat-project', 'chat-folder']) $(id).disabled = true;
  $('chat-picker-error').textContent = '';
  render();
  try {
    accept(await invoke('change_workspace', { change: { type: 'move_chat', url: chat.url, title: chat.title, project_id: projectId, folder_id: folderId } }));
    state.projectId = projectId;
    state.folderId = folderId;
    setCurrentProject(projectId);
    for (const part of folderPath(state.folders, folderId)) state.expanded.add(part.id);
    state.message = `“${chat.title}” was moved to ${state.projects.find(p => p.id === projectId)?.name ?? 'your project'}${folderId == null ? '' : ` / ${folderPath(state.folders, folderId).map(f => f.name).join(' / ')}`}.`;
    moveRequest = null;
    $('chat-picker').close();
  } catch (error) {
    fail(error);
    $('chat-picker-error').textContent = `${state.error} Close this picker and retry after refreshing.`;
  } finally {
    state.busy = false;
    for (const id of ['chat-picker-cancel', 'chat-picker-close', 'chat-project', 'chat-folder']) $(id).disabled = false;
    $('chat-picker-submit').disabled = state.stale;
    render();
  }
});
window.addEventListener('betterchat-move-chat', event => {
  if (event.detail?.url && typeof event.detail.title === 'string') beginChatMove(event.detail);
});
render();
updateUI.initialize();
refresh().then(() => connectionUI.initialize());
// MCP writes can arrive while the user is in the website. Refresh without
// interrupting an open editor or picker; no transcript scraping is involved.
setInterval(() => {
  if (document.visibilityState === 'visible' && !state.busy && !document.querySelector('dialog[open]')) refresh();
}, 15000);
