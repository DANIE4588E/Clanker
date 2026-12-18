/* Tauri injects this before the web bundle loads. Keep Stop available through a cold start. */
(() => {
  if (window !== window.top || location.pathname !== '/overlay') return;
  const mount = () => {
    if (!document.body) return;
    observer.disconnect();
    const bar = document.createElement('div');
    bar.id = 'clanker-orb-startup';
    bar.innerHTML = `
      <style>
        html, body, #root { background: transparent !important; overflow: hidden }
        #clanker-orb-startup {
          position: fixed; z-index: 1000; top: 9px; left: 9px; display: flex; align-items: center;
          gap: 14px; padding-right: 12px; background: #18181b; color: #fafafa;
          border-radius: 30px; font: 600 13px system-ui; user-select: none;
        }
        #clanker-orb-startup button {
          font: inherit; color: white; background: #3f3f46; border: none;
          padding: 7px 14px; border-radius: 18px; cursor: pointer;
        }
        #clanker-orb-startup button:hover { background: #b91c1c }
      </style>
      <svg width="58" height="58" viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="48" fill="#141418" stroke="#60a5fa" stroke-width="3"/>
        <path d="M50 38V28Q50 18 62 24" fill="none" stroke="white" stroke-width="4"/>
        <circle cx="63" cy="25" r="5" fill="#60a5fa"/>
        <rect x="25" y="35" width="50" height="42" rx="14" fill="white"/>
        <path d="M40 52v6m20 -6v6" stroke="#141418" stroke-width="8" stroke-linecap="round"/>
      </svg>
      Starting computer use…
      <button type="button">Stop</button>`;
    const stop = bar.querySelector('button');
    stop.onclick = async () => {
      const { port, token } = window.__CLANKER_DESKTOP__;
      try {
        const res = await fetch(`http://127.0.0.1:${port}/local/computer/stop`, {
          method: 'POST', headers: { 'X-Clanker-Local': token }, body: '{}',
        });
        if (res.ok) return;
      } catch {
        // Keep the main controls accessible if the local host is unavailable.
      }
      await window.__TAURI_INTERNALS__.invoke('computer_show_main');
    };
    document.body.appendChild(bar);
    requestAnimationFrame(() => window.__TAURI_INTERNALS__.invoke('orb_ready'));
  };
  const observer = new MutationObserver(mount);
  observer.observe(document, { childList: true, subtree: true });
  mount();
})();
