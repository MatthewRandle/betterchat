(() => {
  if (window.top !== window || location.origin !== 'https://chatgpt.com' || window.__betterchatContextInstalled) return;
  window.__betterchatContextInstalled = true;
  let menu = null;
  const close = () => { menu?.remove(); menu = null; };

  function chatLink(anchor) {
    try {
      const url = new URL(anchor.getAttribute('href'), location.href);
      if (url.origin !== 'https://chatgpt.com' || !/^\/(?:g\/[^/]+\/)?c\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)) return null;
      return { url: `${url.origin}${url.pathname}`, title: (anchor.getAttribute('title') || anchor.innerText || anchor.textContent || 'Untitled chat').trim().slice(0, 300) };
    } catch { return null; }
  }

  document.addEventListener('contextmenu', event => {
    close();
    if (event.shiftKey || !(event.target instanceof Element)) return;
    const scope = event.target.closest('aside, nav, #history, #stage-slideover-sidebar, [data-testid="history-sidebar"], [data-testid="sidebar"], [data-testid="history"]');
    if (!scope) return;
    let anchor = event.target.closest('a[href]');
    // Cover padding and action buttons within a history row, without choosing a
    // random conversation when the user clicks an entire section's background.
    if (!anchor) {
      let row = event.target;
      for (let depth = 0; row && row !== scope && depth < 4; depth++, row = row.parentElement) {
        const links = [...row.querySelectorAll('a[href]')].filter(a => chatLink(a));
        if (links.length === 1) { anchor = links[0]; break; }
        if (links.length > 1) break;
      }
    }
    const chat = anchor && scope.contains(anchor) ? chatLink(anchor) : null;
    if (!chat) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    menu = document.createElement('div');
    menu.dataset.betterchatContext = '';
    const shadow = menu.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = ':host{position:fixed;z-index:2147483647;display:block;width:264px;font:13px system-ui,sans-serif;color:#e9eeeb} .panel{padding:6px;border:1px solid #4b6052;border-radius:10px;background:#202b23;box-shadow:0 12px 45px #0006}button{font:inherit;color:inherit;background:none;border:0;padding:12px;width:100%;text-align:left;border-radius:6px;cursor:pointer}button:hover,button:focus-visible{background:#354b3c;outline:0}button:disabled{opacity:.6;cursor:wait}p{margin:5px 10px 8px;color:#f1b9ad;font-size:12px;line-height:1.5}';
    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('role', 'menu');
    const item = document.createElement('button');
    item.type = 'button';
    item.setAttribute('role', 'menuitem');
    item.textContent = 'Move to BetterChat project…';
    const error = document.createElement('p');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    panel.append(item, error);
    shadow.append(style, panel);
    // Inline style properties are used for positioning, never interpolated HTML.
    menu.style.left = `${Math.max(8, Math.min(event.clientX, innerWidth - 280))}px`;
    menu.style.top = `${Math.max(8, Math.min(event.clientY, innerHeight - 100))}px`;
    document.documentElement.append(menu);
    item.focus();
    item.addEventListener('click', async () => {
      item.disabled = true;
      error.hidden = true;
      try {
        if (!window.__TAURI__?.core) throw new Error('Open ChatGPT in BetterChat to move this conversation.');
        await window.__TAURI__.core.invoke('request_chat_move', chat);
        close();
      } catch (reason) {
        error.textContent = String(reason?.message ?? reason);
        error.hidden = false;
        item.disabled = false;
      }
    });
  }, true);
  document.addEventListener('pointerdown', event => { if (menu && !event.composedPath().includes(menu)) close(); }, true);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') close(); }, true);
  document.addEventListener('scroll', close, true);
  window.addEventListener('blur', close);
  window.addEventListener('popstate', close);
})();
