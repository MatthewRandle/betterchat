export function createUpdateUI({ invoke, navigate, state }) {
  const $ = id => document.getElementById(id);
  let status = null, polling = false, busy = false, previousView = 'chat';
  const command = action => invoke('update_command', { action });
  const active = () => ['checking', 'downloading', 'installing'].includes(status?.state);
  function render() {
    if (!status) return;
    $('update-version').textContent = `v${status.currentVersion}`;
    $('update-current').textContent = status.currentVersion;
    $('update-caption').textContent = ({ checking: 'Checking…', downloading: 'Downloading update…', ready: `Update ready · v${status.availableVersion}`, installing: 'Installing…', error: 'Updates', current: 'Up to date' })[status.state] ?? 'Updates';
    $('updates-open').classList.toggle('update-ready', status.state === 'ready');
    $('update-state').textContent = ({ idle: 'Automatic updates', checking: 'Checking for updates', downloading: `Downloading ${status.availableVersion}`, ready: `Version ${status.availableVersion} is ready`, installing: 'Installing update', current: 'You’re up to date', error: 'Couldn’t update yet' })[status.state] ?? 'Updates';
    $('update-message').textContent = status.message;
    $('update-error').textContent = status.error ?? '';
    $('update-notes').textContent = status.releaseNotes ?? '';
    $('update-notes').hidden = !status.releaseNotes;
    $('update-restart-note').hidden = !['ready', 'installing'].includes(status.state);
    $('update-install').hidden = !['ready', 'installing'].includes(status.state);
    $('update-install').disabled = busy || status.state !== 'ready';
    $('update-check').hidden = status.state === 'ready' || status.state === 'installing';
    $('update-check').disabled = busy || active();
    for (const id of ['update-close', 'update-later']) $(id).disabled = status.state === 'installing';
    const progress = $('update-progress'); progress.hidden = status.state !== 'downloading';
    if (status.totalBytes) { progress.max = status.totalBytes; progress.value = status.downloadedBytes; }
    else progress.removeAttribute('value');
  }
  async function poll() {
    if (polling || busy) return;
    polling = true;
    try { const value = await command('status'); if (typeof value?.state === 'string') { status = value; render(); } }
    catch { /* A failed status read must not interrupt a conversation. */ }
    finally { polling = false; }
  }
  async function check() {
    if (busy || active()) return;
    busy = true;
    try { status = await command('check'); }
    catch (error) { if (status) status.error = String(error?.message ?? error); }
    finally { busy = false; render(); }
  }
  $('updates-open').onclick = async () => {
    previousView = state.view;
    await navigate('projects'); await poll();
    if (!$('app-updates').open) $('app-updates').showModal();
    if (status && !['ready', 'checking', 'downloading', 'installing'].includes(status.state)) await check();
  };
  $('update-check').onclick = check;
  $('update-install').onclick = async () => {
    if (busy || status?.state !== 'ready') return;
    busy = true; render();
    try { status = await command('install'); }
    catch (error) { busy = false; await poll(); if (status) status.error = String(error?.message ?? error); }
    finally { busy = false; render(); }
  };
  for (const id of ['update-close', 'update-later']) $(id).onclick = () => { if (status?.state !== 'installing') $('app-updates').close(); };
  $('app-updates').addEventListener('cancel', event => { if (status?.state === 'installing') event.preventDefault(); });
  $('app-updates').addEventListener('close', () => navigate(previousView));
  setInterval(() => { if (document.visibilityState === 'visible') poll(); }, 1000);
  return { initialize: poll };
}
