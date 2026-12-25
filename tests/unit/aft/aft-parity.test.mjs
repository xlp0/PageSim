import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ABSORBED, CHECKS_PER_WIDTH, censusSummary, compareComputedTokens, CONSOLE_PRESENTERS, expectedCheckCount,
  platformKey, referenceKey, referenceRows, shellSignature, SHELL_SIGNATURE, THEMES, verdict, WIDTHS, windowChecks,
  WORKBENCH_GROUPS,
} from '../../../tools/node-lab/lib/aft-parity.mjs';
import { censusViews, reference, shell, windowObservation } from './aft-parity-fixtures.mjs';

test('compareComputedTokens matches theme_tokens.compare_computed_tokens', () => {
  const web = { '--mcard-a': '1', '--mcard-b': '2', '--other': 'x', '--mcard-only-web': 'w' };
  const desktop = { '--mcard-a': '1', '--mcard-b': '3', '--other': 'y', '--mcard-only-desktop': 'd' };
  assert.deepEqual(compareComputedTokens(web, desktop), ['--mcard-b', '--mcard-only-desktop', '--mcard-only-web']);
  assert.deepEqual(compareComputedTokens(web, web), []);
  assert.deepEqual(compareComputedTokens({ '--mcard-e': '' }, {}), ['--mcard-e']);
});

test('the absorbed set is the AFT-04B fourteen Console presenters and six Workbench groups', () => {
  assert.equal(CONSOLE_PRESENTERS.length, 14);
  assert.equal(WORKBENCH_GROUPS.length, 6);
  const ids = [...CONSOLE_PRESENTERS, ...WORKBENCH_GROUPS].map((u) => u.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes('BinaryConsentConsoleShell') && ids.includes('workbenchShell:inline'));
});

test('referenceRows needs both window keys for every theme and keys the index route bare', () => {
  assert.equal(referenceKey('light-clean', 'index'), 'light-clean/');
  assert.equal(Object.keys(referenceRows(reference())).length, 12);
  const partial = reference();
  delete partial['matrix-cyber/console'];
  assert.throws(() => referenceRows(partial), /lacks matrix-cyber\/console/);
  assert.throws(() => referenceRows({ ...reference(), 'dark-default/workbench': {} }), /lacks dark-default\/workbench/);
});

test('shellSignature reads the shell-owned landmarks and nothing the slots add', () => {
  assert.deepEqual(shellSignature(shell('topology')), SHELL_SIGNATURE);
  const webSlots = shell('abstract', { parts: ['activity-bar', 'workbench-primary-sidebar', 'sash', 'studio-editor-column', 'chat'] });
  assert.deepEqual(shellSignature(webSlots), SHELL_SIGNATURE);
  const collapsed = shellSignature(shell('abstract', { panel: null, parts: ['activity-bar', 'studio-editor-column'] }));
  assert.equal(collapsed[3], 'tabpanel:absent');
  assert.equal(collapsed[4], 'order:activity-bar<studio-editor-column');
  assert.equal(shellSignature(shell('abstract', { main_count: 0, shell_in_main: false }))[0], 'main:0:outside');
  const stale = shell('abstract');
  stale.panel = { ...stale.panel, labelledby: 'activity-bar-tab-concrete' };
  assert.match(shellSignature(stale)[3], /labelledby-other/);
  assert.deepEqual(shellSignature({ present: false }), ['shell:absent']);
});

test('censusSummary unions views and needs every alternative group of a unit', () => {
  const views = censusViews('console');
  const all = censusSummary(views, CONSOLE_PRESENTERS);
  assert.ok(all.every((c) => c.present));
  assert.deepEqual(all.find((c) => c.id === 'SeedCatalogPresenter').views, ['abstract']);
  const noLens = censusViews('console');
  const examiner = noLens.concrete.rows.find((r) => r.id === 'ClmExaminerPresenter');
  examiner.hits = examiner.hits.slice(0, 1);
  assert.equal(censusSummary(noLens, CONSOLE_PRESENTERS).find((c) => c.id === 'ClmExaminerPresenter').present, false);
  const missing = censusSummary(censusViews('console', ['BinaryConsentConsoleShell']), CONSOLE_PRESENTERS);
  assert.deepEqual(missing.filter((c) => !c.present).map((c) => c.id), ['BinaryConsentConsoleShell']);
});

test('a matching window passes every per-width check', () => {
  const rows = reference();
  const checks = windowChecks('workbench', windowObservation('workbench', rows), { units: ABSORBED.workbench, rows });
  assert.equal(checks.length, WIDTHS.length * CHECKS_PER_WIDTH);
  assert.deepEqual(checks.filter((c) => !c.ok), []);
});

test('a divergent token fails only its theme and flags responsive-only divergence', () => {
  const rows = reference();
  const patch = { 'high-contrast': { '--mcard-rail-collapsed': '1' } };
  const checks = windowChecks('console', windowObservation('console', rows, { patch }), { units: ABSORBED.console, rows });
  const failed = checks.filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => c.id), WIDTHS.map((w) => `console/${w}/tokens/high-contrast`));
  assert.deepEqual(failed[0].detail, { divergent: ['--mcard-rail-collapsed'], responsive_only: true });
});

test('a theme switch that leaves the tokens unchanged fails', () => {
  const rows = reference();
  const same = Object.fromEntries(Object.keys(rows).map((key) => [key, rows['dark-default/console']]));
  const checks = windowChecks('console', windowObservation('console', same), { units: ABSORBED.console, rows: same });
  const switched = checks.filter((c) => c.id.endsWith('/theme-switch'));
  assert.ok(switched.every((c) => !c.ok && c.detail.distinct === 1));
});

test('a missing unit, a wrong width or a collapsed panel each fail their own check', () => {
  const rows = reference();
  const observed = windowObservation('console', rows, { drop: ['PeerPanePresenter'] });
  observed.widths[768].viewport = { width: 760, height: 900, dpr: 2 };
  observed.widths[358].census.abstract.shell = shell('abstract', { panel: null });
  const failed = windowChecks('console', observed, { units: ABSORBED.console, rows }).filter((c) => !c.ok);
  const ids = failed.map((c) => c.id);
  assert.ok(ids.includes('console/1440/census') && ids.includes('console/768/width') && ids.includes('console/358/topology'));
  assert.deepEqual(failed.find((c) => c.id === 'console/1440/census').detail, { missing: ['PeerPanePresenter'] });
  assert.equal(failed.find((c) => c.id === 'console/358/topology').detail.views.abstract[3], 'tabpanel:absent');
});

test('the harness minimum is every per-window check plus flavour, frontend and isolation', () => {
  assert.equal(expectedCheckCount(), 2 * 3 * 10 + 4);
  const v = verdict([{ id: 'a', ok: true }, { id: 'b', ok: false, detail: 1 }]);
  assert.deepEqual(v, { checks: 2, passed: 1, failures: [{ id: 'b', ok: false, detail: 1 }] });
});

test('platformKey names the two required L5 rows and nothing else', () => {
  assert.equal(platformKey('darwin', 'arm64'), 'desktop-macos-arm64');
  assert.equal(platformKey('linux', 'arm64'), 'desktop-linux-arm64');
  assert.throws(() => platformKey('win32', 'x64'), /no AFT-11 L5 row/);
  assert.throws(() => platformKey('darwin', 'x64'), /no AFT-11 L5 row/);
});

test('the responsive overlay follows Studio source and clears responsive-only divergence', async () => {
  const { responsiveOverlay } = await import('../../../tools/node-lab/lib/aft-parity.mjs');
  const presets = [
    "  { id: 'desktop-wide', handle: H('responsive', 'desktop-wide'), breakpoints: { base: { tokens: { '--mcard-rail-collapsed': '0' } } } },",
    "  { id: 'tablet-narrow', handle: H('responsive', 'tablet-narrow'), breakpoints: { base: { tokens: { '--mcard-rail-collapsed': '1' } } } },",
  ].join('\n');
  const profile = "export function computeResponsiveProfile(width: number): ResponsiveId {\n  if (width >= 1440) return 'desktop-wide';\n  return 'tablet-narrow';\n}\n";
  const overlay = responsiveOverlay(presets, profile);
  assert.deepEqual(overlay, { 1440: { '--mcard-rail-collapsed': '0' }, 768: { '--mcard-rail-collapsed': '1' }, 358: { '--mcard-rail-collapsed': '1' } });
  assert.throws(() => responsiveOverlay('', profile), /responsive axis/);
  const rows = reference();
  const patch = Object.fromEntries(THEMES.map((t) => [t, { '--mcard-rail-collapsed': '1' }]));
  const observed = windowObservation('console', rows, { patch });
  const narrow = Object.fromEntries(WIDTHS.map((w) => [w, { '--mcard-rail-collapsed': '1' }]));
  const checks = windowChecks('console', observed, { units: ABSORBED.console, rows, overlay: narrow });
  assert.deepEqual(checks.filter((c) => !c.ok), []);
});
