// Each group is ordered like a design-tool layer tree: child folders, then chats.
export function renderProjectTree({ root, folders, chats, tasks = [], projectId, selectedFolderId, selectedChatId, selectedTaskId, expanded, onFolder, onChat, onTask }) {
  const previous = root.contains(document.activeElement) ? document.activeElement.closest('[data-tree-key]')?.dataset.treeKey : null;
  const previousTab = root.querySelector('[tabindex="0"]')?.dataset.treeKey;
  root.replaceChildren();
  const byParent = new Map();
  const byFolder = new Map();
  const tasksByFolder = new Map();
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  for (const folder of folders.filter(f => f.projectId === projectId)) {
    if (!byParent.has(folder.parentId)) byParent.set(folder.parentId, []);
    byParent.get(folder.parentId).push(folder);
  }
  for (const children of byParent.values()) children.sort((a, b) => collator.compare(a.name, b.name) || a.id - b.id);
  for (const chat of chats.filter(c => c.projectId === projectId)) {
    if (!byFolder.has(chat.folderId)) byFolder.set(chat.folderId, []);
    byFolder.get(chat.folderId).push(chat);
  }
  for (const task of tasks.filter(t => t.projectId === projectId)) {
    if (!tasksByFolder.has(task.folderId)) tasksByFolder.set(task.folderId, []);
    tasksByFolder.get(task.folderId).push(task);
  }
  const nodes = [];
  const actions = new Map();
  const icon = kind => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.2');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', kind === 'folder' ? 'M2 4.5h4l1.5 1.5H14v7H2z M2 4.5V3h4l1.5 1.5H13V6' : kind === 'task' ? 'M3 2.5h10v11H3z M5 7.5l2 2 4-4' : 'M3 2.5h10v8H7l-3.5 3v-3H3z');
    svg.append(path);
    return svg;
  };
  const focusNode = node => {
    for (const item of nodes) item.tabIndex = item === node ? 0 : -1;
    node?.focus();
  };
  const toggle = (node, id, value) => {
    if (value) expanded.add(id); else expanded.delete(id);
    node.setAttribute('aria-expanded', String(value));
    node.querySelector(':scope > [role="group"]').hidden = !value;
  };
  const append = (parentId, container, depth, ancestors = new Set()) => {
    const entries = [
      ...(byParent.get(parentId) ?? []).filter(f => !ancestors.has(f.id)).map(value => ({ kind: 'folder', value })),
      ...(tasksByFolder.get(parentId) ?? []).map(value => ({ kind: 'task', value })),
      ...(byFolder.get(parentId) ?? []).map(value => ({ kind: 'chat', value })),
    ];
    entries.forEach(({ kind, value }, index) => {
      const folder = kind === 'folder';
      const key = `${kind}:${value.id}`;
      const node = document.createElement('div');
      node.className = 'tree-node';
      node.dataset.treeKey = key;
      node.setAttribute('role', 'treeitem');
      node.setAttribute('aria-label', folder ? value.name : value.title);
      node.setAttribute('aria-level', String(depth));
      node.setAttribute('aria-posinset', String(index + 1));
      node.setAttribute('aria-setsize', String(entries.length));
      node.setAttribute('aria-selected', String(folder ? selectedFolderId === value.id : kind === 'task' ? selectedTaskId === value.id : selectedChatId === value.id));
      node.tabIndex = -1;
      const row = document.createElement('div');
      row.className = 'tree-node-row';
      row.title = folder ? value.name : value.title;
      const caret = document.createElement('span');
      caret.className = 'tree-caret';
      caret.setAttribute('aria-hidden', 'true');
      caret.textContent = '›';
      const hasChildren = folder && ((byParent.get(value.id)?.length ?? 0) + (byFolder.get(value.id)?.length ?? 0) + (tasksByFolder.get(value.id)?.length ?? 0) > 0);
      if (!hasChildren) caret.classList.add('invisible');
      const label = document.createElement('span');
      label.className = 'truncate tree-node-label';
      label.textContent = folder ? value.name : value.title;
      row.append(caret, icon(kind), label);
      if (kind === 'task') { const status = document.createElement('span'); status.className = `tree-task-status status-${value.status}`; status.textContent = value.status === 'done' ? '✓' : value.status === 'in_progress' ? '◐' : value.status === 'blocked' ? '!' : '○'; status.setAttribute('aria-hidden', 'true'); row.append(status); }
      node.append(row);
      nodes.push(node);
      const activate = () => {
        if (folder) { if (hasChildren) toggle(node, value.id, true); onFolder(value.id); }
        else if (kind === 'task') onTask?.(value.id);
        else onChat(value.id);
      };
      actions.set(key, activate);
      row.addEventListener('click', event => {
        focusNode(node);
        if (event.target === caret && hasChildren) toggle(node, value.id, !expanded.has(value.id));
        else activate();
      });
      node.addEventListener('focus', event => { if (event.target === node) for (const item of nodes) item.tabIndex = item === node ? 0 : -1; });
      if (hasChildren) {
        node.setAttribute('aria-expanded', String(expanded.has(value.id)));
        const group = document.createElement('div');
        group.className = 'tree-children';
        group.setAttribute('role', 'group');
        group.hidden = !expanded.has(value.id);
        append(value.id, group, depth + 1, new Set([...ancestors, value.id]));
        node.append(group);
      }
      container.append(node);
    });
  };
  if (projectId != null) append(null, root, 1);
  const visible = () => nodes.filter(node => !node.closest('[hidden]'));
  const initial = visible().find(node => node.dataset.treeKey === (previous ?? previousTab)) ?? visible().find(node => node.getAttribute('aria-selected') === 'true') ?? visible()[0];
  if (initial) initial.tabIndex = 0;
  if (previous && initial) initial.focus();
  root.onkeydown = event => {
    const node = event.target.closest('[role="treeitem"]');
    if (!node) return;
    const items = visible();
    const index = items.indexOf(node);
    const id = Number(node.dataset.treeKey.split(':')[1]);
    switch (event.key) {
      case 'ArrowDown': focusNode(items[Math.min(index + 1, items.length - 1)]); break;
      case 'ArrowUp': focusNode(items[Math.max(index - 1, 0)]); break;
      case 'Home': focusNode(items[0]); break;
      case 'End': focusNode(items.at(-1)); break;
      case 'ArrowRight':
        if (node.hasAttribute('aria-expanded')) {
          if (node.getAttribute('aria-expanded') === 'false') toggle(node, id, true);
          else focusNode(node.querySelector('[role="group"] > [role="treeitem"]'));
        }
        break;
      case 'ArrowLeft':
        if (node.getAttribute('aria-expanded') === 'true') toggle(node, id, false);
        else { const parent = node.parentElement.closest('[role="treeitem"]'); if (parent) focusNode(parent); }
        break;
      case 'Enter': case ' ': actions.get(node.dataset.treeKey)?.(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  };
}
