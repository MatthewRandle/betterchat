import { descendants, folderPath } from './tree.js';

const $ = id => document.getElementById(id);
const state = { projects: [], folders: [], projectId: null, folderId: null, view: 'chat', loaded: false, busy: false, stale: false, expanded: new Set(), error: '' };
let dialogAction = null;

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
  state.loaded = true;
  state.stale = false;
  state.error = '';
  if (!state.projects.some(p => p.id === state.projectId)) state.projectId = null;
  if (!state.folders.some(f => f.id === state.folderId && f.projectId === state.projectId)) state.folderId = null;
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
    if (view === 'projects' && (!state.loaded || state.stale)) await refresh();
  } catch (error) {
    // Keep navigation aligned with the actual native webview visibility.
    fail(error);
    $('connection-label').textContent = state.error;
  }
}

async function select(projectId, folderId = null) {
  state.projectId = projectId;
  state.folderId = folderId;
  if (folderId != null) for (const folder of folderPath(state.folders, folderId)) state.expanded.add(folder.id);
  await navigate('projects');
}

function renderTree() {
  const root = $('project-tree');
  root.replaceChildren();
  if (!state.loaded) {
    root.append(el('p', 'sidebar-hint', state.busy ? 'Loading projects…' : 'Open Projects to load your workspace.'));
    return;
  }
  if (!state.projects.length) root.append(el('p', 'sidebar-hint', 'A place for every idea. Create your first project to get started.'));
  const byParent = new Map();
  for (const folder of state.folders) {
    const key = `${folder.projectId}:${folder.parentId}`;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(folder);
  }
  for (const project of state.projects) {
    const selected = project.id === state.projectId;
    const group = el('div', 'project-group');
    const row = button('', `tree-project${selected ? ' selected' : ''}`, () => select(project.id));
    row.append(el('span', 'project-symbol', project.name.slice(0, 1).toUpperCase()), el('span', 'truncate', project.name));
    row.title = project.name;
    row.setAttribute('aria-current', selected && state.folderId == null ? 'page' : 'false');
    group.append(row);
    if (selected) {
      const appendFolders = (parentId, depth, container) => {
        for (const folder of byParent.get(`${project.id}:${parentId}`) ?? []) {
          const item = el('div', `tree-folder depth-${Math.min(depth, 5)}`);
          const hasChildren = (byParent.get(`${project.id}:${folder.id}`) ?? []).length > 0;
          const toggle = button(hasChildren ? (state.expanded.has(folder.id) ? '⌄' : '›') : '·', 'tree-toggle', () => {
            if (state.expanded.has(folder.id)) state.expanded.delete(folder.id); else state.expanded.add(folder.id);
            renderTree();
          });
          toggle.disabled = !hasChildren;
          toggle.setAttribute('aria-label', `${state.expanded.has(folder.id) ? 'Collapse' : 'Expand'} ${folder.name}`);
          if (hasChildren) toggle.setAttribute('aria-expanded', String(state.expanded.has(folder.id)));
          const link = button('', `tree-link${state.folderId === folder.id ? ' selected' : ''}`, () => select(project.id, folder.id));
          link.title = folder.name;
          link.append(el('span', 'folder-small', '▱'), el('span', 'truncate', folder.name));
          if (state.folderId === folder.id) link.setAttribute('aria-current', 'page');
          item.append(toggle, link);
          container.append(item);
          if (state.expanded.has(folder.id)) appendFolders(folder.id, depth + 1, container);
        }
      };
      appendFolders(null, 0, group);
    }
    root.append(group);
  }
}

function renderContent() {
  const root = $('content');
  root.replaceChildren();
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
      empty.append(el('div', 'empty-icon', '▦'), el('h2', '', 'Connect your workspace'), el('p', '', 'Add your Turso connection details to start organising projects.'), button('Retry connection', 'button subtle', refresh));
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
  const listHeading = el('div', 'list-heading');
  listHeading.append(el('h2', '', 'Folders'), el('span', 'muted', String(children.length)));
  root.append(listHeading);
  if (!children.length) {
    const empty = el('div', 'empty-state compact');
    empty.append(el('div', 'empty-icon', '▱'), el('h2', '', 'Space for something new'), el('p', '', 'Add a folder to start organising this space.'), button('+ New folder', 'button subtle', () => edit('create_folder'), true));
    root.append(empty);
  } else {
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
}

function render() {
  $('workspace').hidden = state.view !== 'projects';
  for (const view of ['chat', 'projects']) {
    $(`${view}-nav`).classList.toggle('active', state.view === view);
    $(`${view}-nav`).setAttribute('aria-pressed', String(state.view === view));
  }
  $('project-count').textContent = state.loaded ? state.projects.length : '';
  $('sidebar-add').disabled = state.busy || state.stale || !state.loaded;
  $('refresh').disabled = $('sidebar-refresh').disabled = state.busy;
  $('connection-label').textContent = state.busy ? 'Loading from Turso…' : state.stale ? 'Connection needs attention' : state.loaded ? 'Connected to Turso' : 'Turso workspace';
  const notice = $('notice');
  notice.hidden = !state.error;
  notice.replaceChildren();
  if (state.error) notice.append(el('span', '', state.error), button('Retry', 'button subtle small', refresh));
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
    ? `“${target.name}” and ${descendantCount} ${type === 'delete_project' ? 'folders' : 'nested folders'} will be permanently deleted. This cannot be undone.`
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
$('projects-nav').addEventListener('click', () => { state.projectId = null; state.folderId = null; navigate('projects'); });
$('refresh').addEventListener('click', refresh);
$('sidebar-refresh').addEventListener('click', async () => { await navigate('projects'); if (!state.busy) await refresh(); });
$('sidebar-add').addEventListener('click', async () => { await navigate('projects'); edit('create_project'); });
render();
