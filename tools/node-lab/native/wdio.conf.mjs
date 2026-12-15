import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { startWdioSession, createTauriCapabilities, cleanupWdioSession } from '@wdio/tauri-service';
import { appEnvironment } from '../lib/environment.mjs';
import { startCensus } from '../lib/socket-census.mjs';

function normalizeAppArgs(args) {
  if (process.platform !== 'win32' || !Array.isArray(args)) return args;
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const next = args[i + 1];
    if (
      typeof flag === 'string' &&
      flag.startsWith('--') &&
      !flag.includes('=') &&
      next !== undefined &&
      !String(next).startsWith('-')
    ) {
      out.push(`${flag}=${next}`);
      i++;
    } else {
      out.push(flag);
    }
  }
  return out;
}

export async function launch(binary, profile, output, pickPath, extraEnv = {}, args = []) {
  const driverProvider = process.platform === 'darwin' ? 'embedded' : 'external';
  const normalizedArgs = normalizeAppArgs(args);
  const capabilities = createTauriCapabilities(binary, {
    driverProvider,
    logLevel: 'error',
    startTimeout: 90000,
    autoInstallTauriDriver: false,
    ...(normalizedArgs.length > 0 ? { appArgs: normalizedArgs } : {}),
  });
  const logDir = join(output, 'webdriver');
  await mkdir(logDir, { recursive: true });
  const env = {
    ...appEnvironment(profile, extraEnv),
    ...(pickPath ? { TKN_TEST_PICK_PATH: pickPath } : {}),
  };
  // Embedded and external providers both inherit this isolated worker's process environment.
  for (const name of Object.keys(process.env)) if (name.startsWith('TKN_')) delete process.env[name];
  process.env.TKN_PROFILE_DIR = profile;
  if (env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS) {
    process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS;
  }
  if (pickPath) process.env.TKN_TEST_PICK_PATH = pickPath;
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v !== undefined && v !== null) process.env[k] = String(v);
  }
  const browser = await startWdioSession(capabilities, {
    driverProvider,
    logDir,
    logLevel: 'error',
    env,
    autoInstallTauriDriver: false,
  });
  return { browser, close: () => cleanupWdioSession(browser) };
}

export async function withApp({ binary, profile, output, pickPath, extraEnv = {}, args = [] }, fn) {
  const app = await launch(binary, profile, output, pickPath, extraEnv, args);
  const census = startCensus(binary, join(output, 'sockets.jsonl'));
  try {
    const res = await fn({ browser: app.browser, census });
    census.sample();
    const sockets = census.finish();
    return { ...res, sockets };
  } finally {
    census.stop();
    await app.close();
  }
}

export async function selectWindow(browser, label) {
  await browser.waitUntil(
    async () => {
      for (const id of await browser.getWindowHandles()) {
        await browser.switchToWindow(id);
        if ((await browser.execute(() => window.__TAURI_INTERNALS__?.metadata.currentWindow.label)) === label)
          return true;
      }
      return false;
    },
    { timeout: 20000, timeoutMsg: 'missing ' + label + ' window' },
  );
}

export async function gateway(browser, method, params = {}) {
  const reply = await browser.executeAsync(
    (method, params, done) => {
      const id = crypto.randomUUID();
      window.__TAURI_INTERNALS__.invoke('plugin:clm|' + method.replaceAll('.', '_'), { id, params }).then(
        (frame) => done(frame.id === id ? { frame } : { failed: 'uncorrelated reply' }),
        (error) => done({ failed: String(error) }),
      );
    },
    method,
    params,
  );
  if (reply.failed) throw new Error(reply.failed);
  if (reply.frame.error) throw new Error(reply.frame.error.message);
  return reply.frame.result.value;
}

export async function gatewayStream(browser, method, params = {}, options = {}) {
  const cancelAfterNeedle = options.cancelAfterNeedle ?? null;
  const reply = await browser.executeAsync(
    (method, params, cancelAfterNeedle, done) => {
      const id = crypto.randomUUID();
      const events = [];
      let cancelled = false;
      const cbId = window.__TAURI_INTERNALS__.transformCallback((raw) => {
        if (raw && typeof raw === 'object' && 'end' in raw) return;
        const msg = raw && typeof raw === 'object' && 'message' in raw ? raw.message : raw;
        events.push(msg);
        if (cancelAfterNeedle && !cancelled) {
          const b64 = msg?.params?.payload?.data;
          if (typeof b64 === 'string') {
            try {
              const txt = atob(b64);
              if (txt.includes(cancelAfterNeedle)) {
                cancelled = true;
                window.__TAURI_INTERNALS__.invoke('plugin:clm|stream_cancel', {
                  id: crypto.randomUUID(),
                  params: { id },
                });
              }
            } catch {}
          }
        }
      });
      const command = 'plugin:clm|' + method.replaceAll('.', '_');
      window.__TAURI_INTERNALS__
        .invoke(command, { id, params, events: '__CHANNEL__:' + cbId })
        .then(
          (frame) => {
            try { window.__TAURI_INTERNALS__.unregisterCallback(cbId); } catch {}
            done(frame.id === id ? { frame, events, id } : { failed: 'uncorrelated reply', events });
          },
          (error) => {
            try { window.__TAURI_INTERNALS__.unregisterCallback(cbId); } catch {}
            done({ failed: String(error), events });
          },
        );
    },
    method,
    params,
    cancelAfterNeedle,
  );
  if (reply.failed) throw new Error(reply.failed);
  return { frame: reply.frame, events: reply.events ?? [], id: reply.id };
}
