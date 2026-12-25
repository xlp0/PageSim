// Drives the in-page probes over one window. The packaged suite passes a WebDriver adapter and
// the web-twin validation passes a Playwright adapter, so both run this exact sequence.
// adapter: { evaluate(fn, arg), evaluateAsync(fn, arg), resize(width, height), sleep(ms) }
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  probeUnits, REFERENCE_DENSITY, referenceNames, referenceRows, responsiveOverlay, TAB_PREFIX, THEMES, VIEWS, WIDTHS,
  WINDOW_HEIGHT,
} from './aft-parity.mjs';
import {
  applyTheme, censusView, readFrontend, readShell, readTokens, selectView, themeState, viewState,
} from './aft-parity-probe.mjs';

// The root evidence this suite compares against; AFT_WEB_TOKEN_REFERENCE overrides it.
export const DEFAULT_REFERENCE = new URL(
  '../../../../docs/sprints/_active/aft/evidence/aft-04d/web-token-reference.json',
  import.meta.url,
);

const STUDIO_THEME = new URL('../../../../mcard-studio/src/packages/mcard-studio/theme/', import.meta.url);

/** Studio's responsive token overlay per observed width (see aft-parity.mjs responsiveOverlay). */
export async function loadResponsiveOverlay(theme = STUDIO_THEME) {
  const [presets, profile] = await Promise.all([
    readFile(new URL('themePresets.ts', theme), 'utf8'), readFile(new URL('responsiveProfile.ts', theme), 'utf8'),
  ]);
  return responsiveOverlay(presets, profile);
}

/** Read and validate the AFT-04D computed-token reference for the given routes. */
export async function loadReference(path = DEFAULT_REFERENCE, routes = undefined) {
  const bytes = await readFile(path);
  const rows = referenceRows(JSON.parse(bytes), routes);
  return {
    path: path instanceof URL ? path.pathname : String(path),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    rows,
    names: referenceNames(rows),
  };
}

const POLL_MS = 150;
const SHELL_TIMEOUT_MS = 60000;
const RESIZE_TIMEOUT_MS = 5000;
const VIEW_TIMEOUT_MS = 5000;
const PANEL_TIMEOUT_MS = 6000;
// Lets ResizeObserver-driven layout tiers settle after the viewport reaches its width.
const SETTLE_MS = 400;

export async function poll(adapter, fn, arg, accept, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let value = await adapter.evaluate(fn, arg);
  while (!accept(value) && Date.now() < deadline) {
    await adapter.sleep(POLL_MS);
    value = await adapter.evaluate(fn, arg);
  }
  return { ok: accept(value), value };
}

/** Wait for the shell rail; `host` pins the PkcNodeWorkbenchShell host mode when given. */
export async function waitForShell(adapter, host = null, timeoutMs = SHELL_TIMEOUT_MS) {
  const ready = (t) => t.present && t.tabs.length > 0 && (host === null || t.host === host);
  const { ok, value } = await poll(adapter, readShell, {}, ready, timeoutMs);
  if (!ok) throw new Error(`workbench shell ${host ?? ''} did not render: ${JSON.stringify(value).slice(0, 600)}`);
  return value;
}

// A driver that cannot resize leaves the viewport off target; the width check reports it.
async function setWidth(adapter, width) {
  let resizeError = null;
  try {
    await adapter.resize(width, WINDOW_HEIGHT);
  } catch (error) {
    resizeError = String(error?.message ?? error).slice(0, 300);
  }
  await poll(adapter, readShell, {}, (t) => t.viewport.width === width, RESIZE_TIMEOUT_MS);
  await adapter.sleep(SETTLE_MS);
  return { ...(await adapter.evaluate(readShell, {})), resize_error: resizeError };
}

const unitSeen = (rows, u) => {
  const hits = new Set((rows.find((r) => r.id === u.id)?.hits ?? []).map((h) => h.selector));
  return u.requires.every((group) => group.some((s) => hits.has(s)));
};

async function showView(adapter, view) {
  const found = await adapter.evaluate(selectView, { view });
  const tab = TAB_PREFIX + view;
  const state = await poll(adapter, viewState, {}, (s) => s.selected === tab && s.labelledby === tab, VIEW_TIMEOUT_MS);
  return found.found && state.ok;
}

/**
 * Walk every rail view, waiting for the units the AFT-04B table places there. The shell is read
 * again with each view selected: narrow Web tiers collapse the sidebar until a view is chosen.
 */
export async function census(adapter, units) {
  const initial = (await adapter.evaluate(viewState, {})).selected;
  const spec = { units: probeUnits(units) };
  const views = {};
  for (const view of VIEWS) {
    const selected = await showView(adapter, view);
    const due = units.filter((u) => u.view === view);
    const { value } = await poll(adapter, censusView, spec, (c) => due.every((u) => unitSeen(c.rows, u)), PANEL_TIMEOUT_MS);
    const { landmarks: _landmarks, ...shell } = await adapter.evaluate(readShell, {});
    views[view] = { selected, shell, rows: value.rows };
  }
  if (initial?.startsWith(TAB_PREFIX)) await showView(adapter, initial.slice(TAB_PREFIX.length));
  return views;
}

/** Switch through every reference theme in place and read the computed tokens after each. */
export async function themeTokens(adapter, names, themes = THEMES) {
  const out = {};
  for (const theme of themes) {
    const applied = await adapter.evaluate(applyTheme, { theme, density: REFERENCE_DENSITY });
    const read = await adapter.evaluate(readTokens, { names });
    out[theme] = {
      applied: applied.theme === theme && read.attrs.theme === theme && read.attrs.density === REFERENCE_DENSITY,
      persisted: applied.persisted,
      ...read,
    };
  }
  return out;
}

/** One window at every width: landmark topology, absorbed-unit census and themed tokens. */
export async function observeWindow(adapter, { units, names, widths = WIDTHS, themes = THEMES }) {
  const initial = await adapter.evaluate(themeState, {});
  const observed = { initial_theme: initial, widths: {} };
  try {
    for (const width of widths) {
      const topology = await setWidth(adapter, width);
      const views = await census(adapter, units);
      const tokens = await themeTokens(adapter, names, themes);
      observed.widths[width] = { viewport: topology.viewport, topology, census: views, themes: tokens };
    }
  } finally {
    const restore = { theme: initial.theme, density: initial.density };
    await adapter.evaluate(applyTheme, { ...restore, stored_theme: initial.stored_theme, stored_density: initial.stored_density });
  }
  return observed;
}

/** The assembled frontend's window manifest as served inside the page, digested in Node. */
export async function frontendReference(adapter) {
  const reply = await adapter.evaluateAsync(readFrontend, {});
  if (reply.status !== 200 || typeof reply.text !== 'string') return { ok: false, status: reply.status, error: reply.error ?? null };
  let manifest = null;
  try { manifest = JSON.parse(reply.text); } catch { /* recorded as unparsed below */ }
  return {
    ok: manifest?.schema === 'studio.window-build.v1',
    url: reply.url,
    window_build_sha256: createHash('sha256').update(reply.text).digest('hex'),
    target: manifest?.target ?? null,
    resolved: manifest?.resolved ?? null,
    chunks: manifest?.chunks ? Object.keys(manifest.chunks).length : 0,
  };
}
