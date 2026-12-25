// AFT-11 DoD-AFT-11-08: packaged Web <-> Desktop parity at L5. Inside the packaged `workbench` and
// `console` WebViews, over the WebDriver session, it reads the PkcNodeWorkbenchShell landmarks,
// the absorbed AFT-04B units, theme switching and computed `--mcard-*` tokens at 1440, 768 and
// 358 px, DEC-32 Q3 window isolation and the DoD-AFT-11-09 console handoff. Every check is counted;
// `tests` is the passed count, so one failed check drops the run below `min_tests` after result.json
// holds the observation.
//
//   TKN_APP_BINARY=<test-flavour PKC Node binary> \
//   [AFT_WEB_TOKEN_REFERENCE=<web-token-reference.json>] \
//   node PageSim/tools/node-lab/run.mjs --suite native-aft-web-desktop-parity
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { arch, platform, release } from 'node:os';
import { join } from 'node:path';
import {
  ABSORBED, expectedCheckCount, platformKey, SUITE_NAME, verdict, windowChecks, WINDOWS,
} from '../lib/aft-parity.mjs';
import {
  DEFAULT_REFERENCE, frontendReference, loadReference, loadResponsiveOverlay, observeWindow, waitForShell,
} from '../lib/aft-parity-observe.mjs';
import { observeHandoff } from '../lib/aft-handoff.mjs';
import { checkMethodTable } from '../lib/preflight.mjs';
import { digestFile } from '../lib/receipt.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: SUITE_NAME,
  requires: ['TKN_APP_BINARY'],
  min_tests: expectedCheckCount(),
};

export const OBSERVATION_SCHEMA = 'aft.web-desktop-parity.observation.v1';
// Read-only Console methods the workbench must be refused (identity-console.native.mjs:72-79).
const CONSOLE_ONLY = Object.freeze(['identity.chain', 'petname.list']);
const DENIED = /not allowed|CapabilityDenied|denied/i;
// DEC-32 Q3: no embedded OS shell PTY in a desktop WebView.
const TERMINAL = '.xterm, [data-testid="activity-bar-terminal-btn"], [data-testid="terminal-view"]';

// A background window may receive its resize event late; wait this long for the width's responsive tokens.
const RESPONSIVE_SETTLE_MS = 3000;

function settled(tokens) {
  const style = getComputedStyle(document.documentElement);
  return Object.entries(tokens).every(([name, value]) => style.getPropertyValue(name).trim() === value);
}

function webdriverAdapter(browser, overlay = {}) {
  return {
    evaluate: (fn, arg) => browser.execute(fn, arg),
    evaluateAsync: (fn, arg) => browser.executeAsync(fn, arg),
    async resize(width, height) {
      await browser.setWindowSize(width, height);
      // The window rect includes native chrome; correct once so the viewport lands on the target.
      const inner = await browser.execute(() => ({ width: window.innerWidth, height: window.innerHeight }));
      if (inner.width !== width || inner.height !== height) {
        await browser.setWindowSize(2 * width - inner.width, 2 * height - inner.height);
      }
      // Bounded: a window that never applies them still fails its token check.
      const tokens = overlay[width] ?? {};
      const deadline = Date.now() + RESPONSIVE_SETTLE_MS;
      while (!(await browser.execute(settled, tokens)) && Date.now() < deadline) await browser.pause(100);
    },
    sleep: (ms) => browser.pause(ms),
  };
}

async function observeIsolation(browser) {
  const windows = [];
  for (const label of WINDOWS) {
    await selectWindow(browser, label);
    const facts = await browser.execute((selector) => ({
      label: window.__TAURI_INTERNALS__?.metadata.currentWindow.label ?? null,
      host: document.getElementById('kenotic-shell')?.dataset.host ?? null,
      terminal_nodes: document.querySelectorAll(selector).length,
    }), TERMINAL);
    windows.push({ window: label, ...facts });
  }
  await selectWindow(browser, 'workbench');
  const denials = [];
  for (const method of CONSOLE_ONLY) {
    try {
      await gateway(browser, method, {});
      denials.push({ method, denied: false });
    } catch (error) {
      const message = String(error?.message ?? error);
      denials.push({ method, denied: DENIED.test(message), message: message.slice(0, 200) });
    }
  }
  const ok = denials.every((d) => d.denied) && windows.every(
    (w) => w.label === w.window && w.host === `desktop_${w.window}` && w.terminal_nodes === 0,
  );
  return { ok, windows, workbench_denials: denials };
}

const globalCheck = (id, ok, detail) => ({ id, ok: Boolean(ok), ...(ok ? {} : { detail }) });

export async function run({ paths, profile, baseline, output }) {
  const binary = paths.TKN_APP_BINARY;
  const reference = await loadReference(process.env.AFT_WEB_TOKEN_REFERENCE || DEFAULT_REFERENCE);
  const overlay = await loadResponsiveOverlay();
  const host = { platform: platform(), arch: arch(), release: release() };
  const key = platformKey(host.platform, host.arch);
  const runId = randomUUID();
  const observedAt = new Date().toISOString();
  const binarySha256 = await digestFile(binary);
  const passphrase = randomBytes(24).toString('base64url');

  return withApp({ binary, profile, output }, async ({ browser }) => {
    const adapter = webdriverAdapter(browser, overlay);
    await selectWindow(browser, 'console');
    checkMethodTable(await gateway(browser, 'node.methods'), baseline);
    await restoreOrCreate(browser, undefined, passphrase);
    const ready = JSON.parse(await readFile(join(profile, 'ready.json'), 'utf8'));

    const windows = {};
    // The console completes first run, which is what shows the workbench window.
    for (const label of ['console', 'workbench']) {
      await selectWindow(browser, label);
      await waitForShell(adapter, `desktop_${label}`);
      windows[label] = await observeWindow(adapter, { units: ABSORBED[label], names: reference.names });
    }
    const frontend = await frontendReference(adapter);
    const isolation = await observeIsolation(browser);
    const handoff = await observeHandoff(browser, { selectWindow, gateway, resize: adapter.resize })
      .then((evidence) => ({ ok: true, evidence }), (error) => ({ ok: false, error: String(error?.message ?? error) }));

    const local = verdict([
      ...WINDOWS.flatMap((label) => windowChecks(label, windows[label], { units: ABSORBED[label], rows: reference.rows, overlay })),
      globalCheck('flavour', ready.flavour === 'test', { flavour: ready.flavour ?? null }),
      globalCheck('frontend', frontend.ok && frontend.target === 'native', frontend),
      globalCheck('isolation', isolation.ok, isolation),
      globalCheck('handoff', handoff.ok, handoff),
    ]);
    const aftParity = {
      schema: OBSERVATION_SCHEMA,
      lane: 'L5',
      run_id: runId,
      platform: key,
      host_platform: host,
      flavour: ready.flavour ?? null,
      binary_sha256: binarySha256,
      observed_at: observedAt,
      finished_at: new Date().toISOString(),
      reference: { path: reference.path, sha256: reference.sha256 },
      ready: { flavour: ready.flavour ?? null, method_table_digest: ready.method_table_digest ?? null },
      frontend,
      windows,
      isolation,
      handoff: handoff.ok ? handoff.evidence : null,
    };
    console.log(JSON.stringify({
      suite: meta.name, run_id: runId, platform: key, passed: local.passed, checks: local.checks,
      failures: local.failures.map((f) => f.id),
    }));
    return { tests: local.passed, skips: 0, aft_parity: aftParity, local_verdict: local };
  });
}
