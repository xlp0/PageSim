/**
 * Test-only Tauri v2 `window.__TAURI_INTERNALS__` invoke shim for Bombadil lane L4 (`TKN-15`).
 * Injected solely by `static-server.mjs`; never bundled into `app/frontend/dist/` or `TKN_APP_BINARY`.
 */
(function installTknInvokeShim() {
  if (typeof window === 'undefined' || window.__TAURI_INTERNALS__) return;

  const callbacks = new Map();
  let nextCbId = 1;

  function detectWindowLabel() {
    const p = window.location.pathname || '';
    if (p.includes('/workbench')) return 'workbench';
    return 'console';
  }

  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: detectWindowLabel() },
      currentWebview: { label: detectWindowLabel(), windowLabel: detectWindowLabel() },
    },
    transformCallback(callback, once) {
      const id = nextCbId++;
      callbacks.set(id, { callback, once: Boolean(once) });
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    convertFileSrc(filePath) {
      return String(filePath);
    },
    async invoke(command, args) {
      const bodyArgs = args && typeof args === 'object' ? { ...args } : {};
      let channelCbId = null;
      if (typeof bodyArgs.events === 'string' && bodyArgs.events.startsWith('__CHANNEL__:')) {
        channelCbId = Number(bodyArgs.events.slice('__CHANNEL__:'.length));
      } else if (bodyArgs.events && typeof bodyArgs.events === 'object' && typeof bodyArgs.events.id === 'number') {
        channelCbId = bodyArgs.events.id;
      }

      const resp = await fetch('/__tkn_bridge__/invoke', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-tkn-bridge-token': String(window.__TKN_BRIDGE_TOKEN__ || ''),
        },
        body: JSON.stringify({ command, args: bodyArgs }),
      });
      if (!resp.ok) {
        const text = await resp.text();
        throw new Error(`Bridge HTTP ${resp.status}: ${text}`);
      }
      const data = await resp.json();
      if (channelCbId !== null && Array.isArray(data.events)) {
        const entry = callbacks.get(channelCbId);
        if (entry) {
          for (const ev of data.events) {
            entry.callback({ message: ev });
          }
          entry.callback({ end: true });
          if (entry.once) callbacks.delete(channelCbId);
        }
      }
      return data.frame;
    },
  };
})();
