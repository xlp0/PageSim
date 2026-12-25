import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { ABSORBED, referenceKey, windowChecks } from '../../../tools/node-lab/lib/aft-parity.mjs';
import { frontendReference, observeWindow, waitForShell } from '../../../tools/node-lab/lib/aft-parity-observe.mjs';
import { reference, shell } from './aft-parity-fixtures.mjs';

const unitView = new Map(Object.values(ABSORBED).flat().map((u) => [u.id, u]));

/** A page that answers each probe by name, so the driver sequence runs without a browser. */
function fakePage(label, rows) {
  const state = { width: 1000, view: 'topology', theme: 'light-clean', density: 'comfortable', stored: { mcard_theme: 'system' } };
  const answers = {
    readShell: () => ({ ...shell(state.view), host: 'desktop_' + label, viewport: { width: state.width, height: 900, dpr: 1 }, landmarks: [] }),
    selectView: ({ view }) => { state.view = view; return { found: true }; },
    viewState: () => ({ selected: 'activity-bar-tab-' + state.view, labelledby: 'activity-bar-tab-' + state.view }),
    censusView: ({ units }) => ({
      rows: units.map((u) => ({
        id: u.id,
        hits: unitView.get(u.id).view === state.view
          ? unitView.get(u.id).requires.map((group) => ({ selector: group[0], count: 1, visible: 1 }))
          : [],
      })),
    }),
    themeState: () => ({ theme: state.theme, density: state.density, stored_theme: state.stored.mcard_theme ?? null, stored_density: state.stored.mcard_density ?? null }),
    applyTheme: (spec) => {
      state.theme = spec.theme;
      if (spec.density) state.density = spec.density;
      state.stored.mcard_theme = 'stored_theme' in spec ? spec.stored_theme : 'mcard:ui/theme/' + spec.theme;
      state.stored.mcard_density = 'stored_density' in spec ? spec.stored_density : 'mcard:ui/density/' + spec.density;
      return { theme: state.theme, density: state.density, persisted: true };
    },
    readTokens: () => ({ enumerated: 2, scheme: 'dark', attrs: { theme: state.theme, density: state.density }, values: { ...rows[referenceKey(state.theme, label)] } }),
  };
  const adapter = {
    evaluate: async (fn, arg) => answers[fn.name](arg),
    evaluateAsync: async () => ({ status: 200, url: 'tauri://localhost/window-build.json', text: '{"schema":"studio.window-build.v1","target":"native","resolved":["a"],"chunks":{"x":"y"}}' }),
    resize: async (width) => { state.width = width; },
    sleep: async () => {},
  };
  return { state, adapter };
}

test('observeWindow drives every width through census and themes, then restores the stored choice', async () => {
  const rows = reference();
  const { state, adapter } = fakePage('console', rows);
  assert.equal((await waitForShell(adapter, 'desktop_console')).host, 'desktop_console');
  const observed = await observeWindow(adapter, { units: ABSORBED.console, names: ['--mcard-accent-primary'] });
  assert.deepEqual(Object.keys(observed.widths).map(Number).sort((a, b) => a - b), [358, 768, 1440]);
  assert.equal(observed.widths[358].topology.resize_error, null);
  assert.ok(!('landmarks' in observed.widths[768].census.abstract.shell));
  const failed = windowChecks('console', observed, { units: ABSORBED.console, rows }).filter((c) => !c.ok);
  assert.deepEqual(failed, []);
  assert.equal(state.view, 'topology');
  assert.deepEqual({ theme: state.theme, stored: state.stored }, { theme: 'light-clean', stored: { mcard_theme: 'system', mcard_density: null } });
});

test('frontendReference digests the served window manifest and refuses a failed read', async () => {
  const { adapter } = fakePage('workbench', reference());
  const ok = await frontendReference(adapter);
  const text = '{"schema":"studio.window-build.v1","target":"native","resolved":["a"],"chunks":{"x":"y"}}';
  assert.deepEqual(ok, {
    ok: true,
    url: 'tauri://localhost/window-build.json',
    window_build_sha256: createHash('sha256').update(text).digest('hex'),
    target: 'native',
    resolved: ['a'],
    chunks: 1,
  });
  const missing = await frontendReference({ ...adapter, evaluateAsync: async () => ({ status: 0, error: 'TypeError: Load failed' }) });
  assert.deepEqual(missing, { ok: false, status: 0, error: 'TypeError: Load failed' });
});
