(() => {
  if (window.top !== window || location.origin !== 'https://chatgpt.com' || window.__betterchatTaskHandoff) return;
  window.__betterchatTaskHandoff = true;
  let info;
  let delivered = false;
  let linked = false;
  let submitted = false;
  const invoke = (command, args = {}) => window.__TAURI__.core.invoke(command, args);
  const report = outcome => invoke('task_handoff_result', { outcome }).catch(() => {});
  // Browser paragraph nodes can add blank lines to innerText. Preserve every
  // character within a line while tolerating that rendering-only spacing.
  const normalized = text => String(text ?? '').replace(/\r\n/g, '\n').replace(/\n{2,}/g, '\n\n').trim();
  function banner(message, retry) {
    let host = document.querySelector('[data-betterchat-handoff]');
    if (!host) { host = document.createElement('div'); host.dataset.betterchatHandoff = ''; document.documentElement.append(host); }
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    shadow.replaceChildren();
    const style = document.createElement('style');
    style.textContent = ':host{position:fixed;left:50%;top:12px;transform:translateX(-50%);max-width:min(90vw,720px);z-index:2147483647;font:12px system-ui;color:#e3efe6}.box{background:#233c2c;border:1px solid #668b72;padding:12px 16px;border-radius:9px;box-shadow:0 8px 30px #0004;display:flex;gap:12px;align-items:center}button{border:1px solid #729780;background:#bde5cb;color:#173524;border-radius:5px;padding:6px 10px;cursor:pointer;white-space:nowrap;font:inherit}span{line-height:1.6}';
    const box = document.createElement('div'); box.className = 'box'; box.setAttribute('role', 'status');
    const text = document.createElement('span'); text.textContent = message; box.append(text);
    if (retry) { const button = document.createElement('button'); button.textContent = 'Use task brief'; button.onclick = () => fill(true); box.append(button); }
    const dismiss = document.createElement('button'); dismiss.textContent = '×'; dismiss.setAttribute('aria-label', 'Dismiss task notice'); dismiss.onclick = () => host.remove(); box.append(dismiss);
    shadow.append(style, box);
  }
  function composer() {
    return [...document.querySelectorAll('#prompt-textarea,textarea[data-id="root"],textarea[placeholder], [contenteditable="true"][data-testid="composer-input"]')].find(node => node.getClientRects().length && !node.disabled && node.getAttribute('aria-disabled') !== 'true');
  }
  async function fill(replace = false) {
    if (delivered || !info) return;
    const editor = composer();
    if (!editor) return;
    const existing = (editor.value ?? editor.innerText ?? editor.textContent ?? '').trim();
    if (existing && normalized(existing) !== normalized(info.prompt) && !replace) { banner('This new chat already contains a draft. Replace it with the saved task brief?', true); return; }
    editor.focus();
    if (editor instanceof HTMLTextAreaElement) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, info.prompt);
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      const selection = window.getSelection(); const range = document.createRange(); range.selectNodeContents(editor); selection.removeAllRanges(); selection.addRange(range);
      const inserted = document.execCommand('insertText', false, info.prompt);
      if (!inserted) { banner('Could not fill the ChatGPT composer. Copy the handoff from the task in BetterChat.'); await report('failed'); return; }
    }
    const actual = (editor.value ?? editor.innerText ?? editor.textContent ?? '').trim();
    if (normalized(actual) !== normalized(info.prompt)) { banner('The website did not retain the full task brief. Copy the handoff from BetterChat to continue.'); await report('failed'); return; }
    delivered = true;
    await report('drafted');
    if (!info.send) { banner('Task brief prepared. Review it and press Send when ready.'); return; }
    // Wait briefly for ChatGPT's editor state to enable Send. Never press it twice.
    for (let attempt = 0; attempt < 40; attempt++) {
      const send = document.querySelector('button[data-testid="send-button"],button[aria-label="Send prompt"],button[aria-label="Send message"]');
      if (send && !send.disabled && send.getAttribute('aria-disabled') !== 'true' && send.getClientRects().length) {
        send.click();
        if (!submitted) { submitted = true; await report('submitted'); }
        banner('Task context sent. You can work on this task in this chat.'); return;
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    banner('Task brief is ready. ChatGPT’s Send button was unavailable; review the draft and send it yourself.');
  }
  async function observeChat() {
    if (linked || !info || !delivered || !submitted || !/^\/(?:g\/[^/]+\/)?c\/[A-Za-z0-9_-]+\/?$/.test(location.pathname)) return;
    try { await invoke('task_handoff_result', { outcome: 'linked' }); linked = true; } catch { /* Retry a transient DB failure without sending another message. */ }
  }
  async function init() {
    for (let attempt = 0; attempt < 80 && !window.__TAURI__?.core; attempt++) await new Promise(resolve => setTimeout(resolve, 100));
    if (!window.__TAURI__?.core) return;
    try {
      info = await invoke('task_handoff');
      const recordSend = () => {
        if (!info || !delivered || submitted) return;
        const editor = composer();
        if (normalized(editor?.value ?? editor?.innerText) !== normalized(info.prompt)) return;
        submitted = true; report('submitted');
      };
      document.addEventListener('click', event => { if (event.target instanceof Element && event.target.closest('button[data-testid="send-button"],button[aria-label="Send prompt"],button[aria-label="Send message"]')) recordSend(); }, true);
      document.addEventListener('submit', recordSend, true);
      document.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.target.closest?.('#prompt-textarea,textarea')) recordSend(); }, true);
      if (info.alreadyIssued) {
        delivered = true; submitted = !!info.submitted;
        observeChat();
        const interval = setInterval(observeChat, 700);
        window.addEventListener('pagehide', () => clearInterval(interval), { once: true });
        banner('This task handoff has already been prepared in this window. BetterChat keeps its saved brief and linked chats.'); return;
      }
      banner('Preparing the saved task context. Sign in to ChatGPT if required.');
      const interval = setInterval(() => { if (!delivered) fill(); observeChat(); }, 700);
      window.addEventListener('pagehide', () => clearInterval(interval), { once: true });
      fill();
    } catch { /* Ordinary ChatGPT windows do not have a task handoff. */ }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
})();
