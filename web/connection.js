export function createConnectionUI({ invoke, navigate, state, refreshWorkspace }) {
  const $ = id => document.getElementById(id);
  let status = null;
  let busy = false;
  let polling = false;
  let previousView = 'chat';
  const call = (action, payload) => invoke('connection_command', { action, payload });
  const error = value => { $('connection-error').textContent = String(value?.message ?? value); };
  function render() {
    if (!status) return;
    $('connection-helper').textContent = status.bundled ? `Connection helper included · v${status.version}` : 'Connection helper missing — reinstall BetterChat';
    $('connection-state').textContent = ({ not_configured: 'Ready to set up', starting: 'Starting…', connecting: 'Connecting…', ready: 'Tunnel ready', disconnected: 'Disconnected', failed: 'Connection needs attention', client_missing: 'Connection helper missing' })[status.state] ?? 'Checking connection…';
    $('connection-state').className = `connection-state ${status.ready ? 'connection-ready' : ''}`;
    $('connection-message').textContent = status.message;
    $('connection-key').placeholder = status.hasSavedKey ? 'Key saved securely · leave blank to keep it' : 'Paste your runtime API key';
    $('connection-key').required = !status.hasSavedKey;
    $('connection-chatgpt').disabled = busy || !status.ready;
    $('connection-save').disabled = busy || !status.bundled;
    $('database-save').disabled = busy;
    $('connection-retry').hidden = !status.configured;
    $('connection-retry').disabled = busy;
    $('connection-disconnect').hidden = !status.configured || !status.enabled;
    $('connection-disconnect').disabled = busy;
    $('connection-forget').hidden = !status.hasSavedKey;
    $('connection-forget').disabled = busy;
    $('connection-copy').disabled = !status.tunnelId;
    $('mcp-connection').classList.toggle('connection-active', status.ready);
  }
  async function refresh() {
    if (polling || busy) return;
    polling = true;
    try {
      const [connection, local] = await Promise.all([call('status'), invoke('mcp_status')]);
      status = connection;
      $('connection-local').textContent = local.running ? 'Local server running' : 'Starting the local server…';
      render();
    } catch (value) { if ($('mcp-info').open) error(value); }
    finally { polling = false; }
  }
  async function open() {
    previousView = state.view;
    await navigate('projects');
    $('connection-error').textContent = ''; $('connection-copy-message').textContent = '';
    $('connection-key').value = '';
    $('database-token').value = '';
    $('database-message').textContent = '';
    $('database-error').textContent = '';
    try {
      const database = await call('database_status');
      $('database-url').value = database.url;
      $('database-token').required = !database.hasSavedToken;
      $('database-token').placeholder = database.hasSavedToken ? 'Token saved securely · leave blank to keep it' : 'Paste your read/write auth token';
    } catch (value) { $('database-error').textContent = String(value?.message ?? value); }
    await refresh();
    $('connection-tunnel').value = status?.tunnelId ?? '';
    if (!$('mcp-info').open) $('mcp-info').showModal();
  }
  async function action(name) {
    if (busy) return;
    busy = true; $('connection-error').textContent = ''; render();
    try { status = await call(name); if (name === 'forget') { $('connection-tunnel').value = ''; $('connection-key').value = ''; } }
    catch (value) { error(value); }
    finally { busy = false; render(); }
  }
  $('mcp-connection').onclick = open;
  $('mcp-info-close').onclick = () => { if (!busy) $('mcp-info').close(); };
  $('connection-later').onclick = () => { if (!busy) $('mcp-info').close(); };
  $('mcp-info').addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $('mcp-info').addEventListener('close', () => {
    $('connection-key').value = '';
    $('database-token').value = '';
    try { localStorage.setItem('betterchat.connectionSetupSeen', '1'); } catch { /* Optional local preference. */ }
    navigate(previousView);
  });
  $('database-form').addEventListener('submit', async event => {
    event.preventDefault(); if (busy) return;
    busy = true; render();
    $('database-error').textContent = ''; $('database-message').textContent = '';
    try {
      const database = await call('save_database', { url: $('database-url').value.trim(), token: $('database-token').value });
      $('database-token').value = '';
      $('database-token').required = !database.hasSavedToken;
      $('database-token').placeholder = 'Token saved securely · leave blank to keep it';
      await refreshWorkspace();
      $('database-message').textContent = state.stale ? 'Credentials saved. Connection needs attention.' : 'Turso connected. Workspace refreshed.';
      if (state.stale) $('database-error').textContent = state.error;
    } catch (value) { $('database-error').textContent = String(value?.message ?? value); }
    finally { busy = false; render(); }
  });
  $('connection-form').addEventListener('submit', async event => {
    event.preventDefault(); if (busy) return;
    busy = true; $('connection-error').textContent = ''; render();
    try {
      status = await call('save', { tunnel_id: $('connection-tunnel').value.trim(), api_key: $('connection-key').value });
      $('connection-key').value = '';
    } catch (value) { error(value); }
    finally { busy = false; render(); }
  });
  for (const [id, name] of [['connection-retry', 'reconnect'], ['connection-disconnect', 'disconnect'], ['connection-forget', 'forget']]) $(id).onclick = () => action(name);
  for (const node of document.querySelectorAll('[data-connection-page]')) node.onclick = async () => { try { await call('open', { page: node.dataset.connectionPage }); } catch (value) { error(value); } };
  $('connection-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(status.tunnelId); $('connection-copy-message').textContent = 'Tunnel ID copied.'; }
    catch { $('connection-tunnel').focus(); $('connection-tunnel').select(); $('connection-copy-message').textContent = 'Press Ctrl+C to copy your tunnel ID.'; }
  };
  $('connection-notices').addEventListener('toggle', async () => {
    if (!$('connection-notices').open || $('connection-notice-text').textContent) return;
    try { $('connection-notice-text').textContent = (await call('licenses')).text; } catch (value) { error(value); }
  });
  setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 2000);
  return { open, initialize: async () => {
    await refresh();
    let seen = false; try { seen = localStorage.getItem('betterchat.connectionSetupSeen') === '1'; } catch { /* Optional preference. */ }
    if (status && !status.configured && !seen && !document.querySelector('dialog[open]')) await open();
  } };
}
