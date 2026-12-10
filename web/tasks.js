export function createTaskUI({ state, invoke, el, button, render, refresh, navigate, select, setCurrentProject }) {
  const $ = id => document.getElementById(id);
  const labels = { todo: 'To do', in_progress: 'In progress', blocked: 'Blocked', done: 'Done', cancelled: 'Cancelled' };
  let destination;
  let taskDetail = null;
  let loading = false;
  let generation = 0;
  const command = (action, payload) => invoke('task_command', { action, payload });
  function updateSummary(task) {
    const summary = { id: task.id, projectId: task.projectId, folderId: task.folderId, title: task.title, status: task.status };
    const index = state.tasks.findIndex(t => t.id === task.id);
    if (index >= 0) state.tasks[index] = summary; else state.tasks.push(summary);
  }
  async function openTask(id) {
    const request = ++generation;
    loading = true; taskDetail = null; state.activeTaskId = id;
    await navigate('task');
    try {
      const detail = await command('get', { task_id: id });
      if (request !== generation) return;
      taskDetail = detail;
      setCurrentProject(detail.projectId);
      state.projectId = detail.projectId; state.folderId = detail.folderId;
    } catch (error) { state.error = String(error?.message ?? error); }
    finally { if (request === generation) { loading = false; render(); } }
  }
  function newTask(projectId, folderId) {
    destination = { projectId, folderId, requestId: crypto.randomUUID() };
    $('task-editor-form').reset(); $('task-editor-error').textContent = '';
    $('task-editor-save').disabled = false; $('task-editor').showModal(); $('task-title').focus();
  }
  function list(root, projectId, folderId) {
    const tasks = state.tasks.filter(t => t.projectId === projectId && t.folderId === folderId);
    const heading = el('div', 'list-heading');
    const name = el('div', 'task-section-name'); name.append(el('h2', '', 'Tasks'), el('span', 'muted', String(tasks.length)));
    heading.append(name, button('+ New task', 'button subtle small', () => newTask(projectId, folderId), true)); root.append(heading);
    if (!tasks.length) { root.append(el('p', 'muted chat-hint', 'Ask your AI to create tasks with BetterChat MCP, or add a task with its planning context here.')); return; }
    const list = el('div', 'folder-list');
    for (const task of tasks) {
      const row = button('', 'task-list-row', () => openTask(task.id));
      row.append(el('span', `task-state state-${task.status}`, task.status === 'done' ? '✓' : '○'), el('span', 'truncate', task.title), el('span', `task-status status-${task.status}`, labels[task.status] ?? task.status)); list.append(row);
    }
    root.append(list);
  }
  async function start(send) {
    if (!taskDetail || state.busy) return;
    state.busy = true; state.error = ''; render();
    try {
      await invoke('start_task_chat', { taskId: taskDetail.id, send });
      taskDetail = await command('get', { task_id: taskDetail.id });
      state.message = send ? 'A separate task chat has opened. Its saved brief will be sent when ChatGPT is ready.' : 'A separate task chat has opened with the saved brief as a draft.';
    } catch (error) { state.error = String(error?.message ?? error); }
    finally { state.busy = false; render(); }
  }
  async function resume(chat) {
    try { await invoke('resume_task_chat', { taskId: taskDetail.id, url: chat.chatUrl }); state.view = 'chat'; render(); }
    catch (error) { state.error = String(error?.message ?? error); render(); }
  }
  async function preview() {
    try { const value = await command('preview', { task_id: taskDetail.id }); $('task-handoff-text').value = value.prompt; $('task-copy-message').textContent = ''; $('task-handoff-preview').showModal(); }
    catch (error) { state.error = String(error?.message ?? error); render(); }
  }
  function detail(root) {
    if (loading) { root.append(el('p', 'muted', 'Loading task context…')); return; }
    if (!taskDetail) { root.append(el('h1', '', 'Task unavailable'), button('Back to project', 'button subtle', () => select(state.currentProjectId))); return; }
    const task = taskDetail;
    const back = button('← Back to folder', 'button subtle small', () => select(task.projectId, task.folderId));
    root.append(back, el('p', 'eyebrow task-eyebrow', `TASK · ${labels[task.status] ?? task.status}`), el('h1', '', task.title), el('p', 'intro task-text', task.brief.description));
    const actions = el('div', 'task-actions');
    const latest = task.chats.find(chat => chat.chatUrl);
    if (latest) actions.append(button('Resume chat', 'button primary', () => resume(latest), true));
    actions.append(button(latest ? 'Start another chat' : 'Start task', `button ${latest ? 'subtle' : 'primary'}`, () => start(true), true), button('Open as draft', 'button subtle', () => start(false), true), button('View / copy handoff', 'button subtle', preview));
    const update = button('Update progress', 'button subtle', () => { $('task-status').value = task.status; $('task-progress-summary').value = task.progressSummary; $('task-progress-error').textContent = ''; $('task-progress').showModal(); });
    update.disabled = state.busy; actions.append(update); root.append(actions, el('p', 'muted chat-hint', 'Start task opens a separate ChatGPT window and sends the saved brief. Open as draft lets you review it first. Your planning conversation stays open.'));
    for (const [heading, value] of [['Planning context', task.brief.context_summary], ['Decisions', task.brief.decisions], ['Constraints', task.brief.constraints], ['Acceptance criteria', task.brief.acceptance_criteria], ['References', task.brief.references], ['Progress handoff', task.progressSummary]]) {
      if (!value?.length) continue;
      const section = el('section', 'task-section'); section.append(el('h2', '', heading));
      if (Array.isArray(value)) { const items = el('ul', 'task-text'); for (const text of value) items.append(el('li', '', text)); section.append(items); }
      else section.append(el('p', 'task-text muted', value));
      root.append(section);
    }
    if (task.dependencies.length) {
      const section = el('section', 'task-section'); section.append(el('h2', '', 'Dependencies'));
      for (const dependency of task.dependencies) section.append(button(`${dependency.title} · ${labels[dependency.status] ?? dependency.status}`, 'button subtle dependency-link', () => openTask(dependency.id)));
      root.append(section);
    }
    const history = el('section', 'task-section'); history.append(el('h2', '', 'Working chats'));
    if (!task.chats.length) history.append(el('p', 'muted chat-hint', 'Your task chats will appear here after you start working.'));
    for (const chat of task.chats) {
      const row = el('div', 'task-chat-history');
      row.append(el('span', 'muted', `${new Date(chat.createdAt).toLocaleString()} · ${chat.state} · context v${chat.contextVersion}`));
      if (chat.chatUrl) row.append(button('Open chat', 'button subtle small', () => resume(chat)));
      if (chat.errorMessage) row.append(el('p', 'form-error', chat.errorMessage));
      history.append(row);
    }
    root.append(history, button('Refresh task', 'button subtle small', () => openTask(task.id)));
  }
  const lines = id => $(id).value.split('\n').map(s => s.trim()).filter(Boolean);
  $('task-editor-form').addEventListener('submit', async event => {
    event.preventDefault(); if (state.busy || !destination) return;
    state.busy = true; $('task-editor-save').disabled = true;
    try {
      const result = await command('create', { project_id: destination.projectId, folder_id: destination.folderId, request_id: destination.requestId, tasks: [{ key: 'task', title: $('task-title').value.trim(), description: $('task-description').value.trim(), context_summary: $('task-context').value.trim(), decisions: lines('task-decisions'), constraints: lines('task-constraints'), acceptance_criteria: lines('task-criteria'), references: lines('task-references'), depends_on: [], source_chat_url: $('task-source').value.trim() || null }] });
      $('task-editor').close(); state.busy = false; await refresh(); await openTask(result.tasks[0].id);
    } catch (error) { $('task-editor-error').textContent = `${String(error?.message ?? error)} If the request timed out, retry this same form to reuse its request ID.`; }
    finally { state.busy = false; $('task-editor-save').disabled = false; render(); }
  });
  document.querySelectorAll('[data-close-task-editor]').forEach(node => node.addEventListener('click', () => { if (!state.busy) $('task-editor').close(); }));
  for (const id of ['task-editor', 'task-progress']) $(id).addEventListener('cancel', event => { if (state.busy) event.preventDefault(); });
  $('task-progress-cancel').onclick = () => { if (!state.busy) $('task-progress').close(); };
  $('task-progress-form').addEventListener('submit', async event => {
    event.preventDefault(); if (!taskDetail || state.busy) return;
    state.busy = true; $('task-progress-save').disabled = true;
    try { taskDetail = await command('update', { task_id: taskDetail.id, status: $('task-status').value, progress_summary: $('task-progress-summary').value }); updateSummary(taskDetail); $('task-progress').close(); }
    catch (error) { $('task-progress-error').textContent = String(error?.message ?? error); }
    finally { state.busy = false; $('task-progress-save').disabled = false; render(); }
  });
  $('task-handoff-close').onclick = () => $('task-handoff-preview').close();
  $('task-handoff-copy').onclick = async () => { try { await navigator.clipboard.writeText($('task-handoff-text').value); $('task-copy-message').textContent = 'Handoff copied.'; } catch { $('task-handoff-text').focus(); $('task-handoff-text').select(); $('task-copy-message').textContent = 'Press Ctrl+C to copy the selected handoff.'; } };
  return { list, detail, openTask, newTask };
}
