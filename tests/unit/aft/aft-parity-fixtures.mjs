// Synthetic AFT-11 parity observations shaped like the in-page probes' replies.
import {
  ABSORBED, referenceKey, THEMES, VIEWS, WIDTHS, WINDOWS,
} from '../../../tools/node-lab/lib/aft-parity.mjs';

export const ACCENTS = ['#007acc', '#0369a1', '#ff0', '#000', '#0f6', '#9a3412'];

export function reference(routes = WINDOWS) {
  const rows = {};
  THEMES.forEach((theme, i) => {
    for (const route of routes) {
      rows[referenceKey(theme, route)] = { '--mcard-accent-primary': ACCENTS[i], '--mcard-radius-sm': '2px' };
    }
  });
  return rows;
}

export function shell(view, overrides = {}) {
  const tabs = VIEWS.map((v) => ({
    id: 'activity-bar-tab-' + v,
    selected: v === view,
    controls: 'workbench-primary-sidebar',
  }));
  return {
    present: true,
    viewport: { width: 1440, height: 900, dpr: 2 },
    host: 'desktop_console',
    main_count: 1,
    shell_in_main: true,
    rail: { label: 'Activity bar', visible: true },
    tablist: { label: 'Workbench views', orientation: 'vertical' },
    tabs,
    panel: { id: 'workbench-primary-sidebar', labelledby: 'activity-bar-tab-' + view, heading: 'h2', visible: true },
    parts: ['activity-bar', 'workbench-primary-sidebar', 'studio-editor-column'],
    ...overrides,
  };
}

/** Every unit's first selector is hit in the view the AFT-04B table names. */
export function censusViews(label, drop = []) {
  const views = {};
  for (const view of VIEWS) {
    const rows = ABSORBED[label]
      .filter((u) => u.view === view && !drop.includes(u.id))
      .map((u) => ({ id: u.id, hits: u.requires.map((group) => ({ selector: group[0], count: 1, visible: 1 })) }));
    views[view] = { selected: true, shell: shell(view), rows };
  }
  return views;
}

export function themes(label, rows, patch = {}) {
  return Object.fromEntries(THEMES.map((theme) => [theme, {
    applied: true,
    persisted: true,
    enumerated: 2,
    scheme: 'dark',
    attrs: { theme, density: 'comfortable' },
    values: { ...rows[referenceKey(theme, label)], ...(patch[theme] ?? {}) },
  }]));
}

export function windowObservation(label, rows, { drop = [], patch = {} } = {}) {
  const widths = {};
  for (const width of WIDTHS) {
    widths[width] = {
      viewport: { width, height: 900, dpr: 2 },
      topology: { ...shell('topology'), host: 'desktop_' + label, viewport: { width, height: 900, dpr: 2 } },
      census: censusViews(label, drop),
      themes: themes(label, rows, patch),
    };
  }
  return { initial_theme: { theme: 'dark-default', density: 'comfortable' }, widths };
}

export function result(rows, overrides = {}) {
  return {
    suite: 'native-aft-web-desktop-parity',
    tests: 63,
    skips: 0,
    survivors: [],
    log_sha256: 'a'.repeat(64),
    local_verdict: { checks: 63, passed: 63, failures: [] },
    aft_parity: {
      schema: 'aft.web-desktop-parity.observation.v1',
      lane: 'L5',
      run_id: '3f2b6c1e-9d4a-4f6b-8e2a-1c0d9e8f7a6b',
      platform: 'desktop-macos-arm64',
      host_platform: { platform: 'darwin', arch: 'arm64', release: '25.6.0' },
      flavour: 'test',
      binary_sha256: 'b'.repeat(64),
      observed_at: '2026-12-25T10:00:00.000Z',
      reference: { path: 'web-token-reference.json', sha256: 'c'.repeat(64) },
      frontend: { ok: true, target: 'native', window_build_sha256: 'd'.repeat(64) },
      isolation: { ok: true, windows: [], workbench_denials: [] },
      windows: Object.fromEntries(WINDOWS.map((label) => [label, windowObservation(label, rows)])),
      ...overrides,
    },
  };
}
