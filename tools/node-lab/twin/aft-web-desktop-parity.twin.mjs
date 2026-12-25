// Web-twin validation of the AFT-11 parity suite's in-page logic (selectors, landmark reads,
// computed-token reads, theme switching and the panel census) over an HTTP-served Studio build.
// This is an L4 browser trace. It never stands in for the packaged L5 observation and never
// writes a receipt.
//
//   node tools/node-lab/twin/aft-web-desktop-parity.twin.mjs \
//     [--dist ../mcard-studio/dist-pwa] [--browser chromium --browser webkit] [--out file.json]
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  CONSOLE_PRESENTERS, censusSummary, compareComputedTokens, referenceKey, shellSignature, SHELL_SIGNATURE,
  THEMES, verdict, viewSignatures, WIDTHS, windowChecks, WORKBENCH_GROUPS,
} from '../lib/aft-parity.mjs';
import {
  frontendReference, loadReference, loadResponsiveOverlay, observeWindow, waitForShell,
} from '../lib/aft-parity-observe.mjs';
import { startComposedStaticServer } from '../lib/static-server.mjs';

const ROUTES = Object.freeze({ index: '/', workbench: '/workbench/', console: '/console/' });
// A Web window hosts both halves of the absorbed set, so the twin censuses all twenty units.
const UNITS = Object.freeze([...CONSOLE_PRESENTERS, ...WORKBENCH_GROUPS]);
const DEFAULT_DIST = fileURLToPath(new URL('../../../../mcard-studio/dist-pwa', import.meta.url));

function playwrightAdapter(page) {
  return {
    evaluate: (fn, arg) => page.evaluate(fn, arg),
    evaluateAsync: (fn, arg) => page.evaluate(
      ({ source, input }) => new Promise((done) => (0, eval)('(' + source + ')')(input, done)),
      { source: fn.toString(), input: arg },
    ),
    resize: (width, height) => page.setViewportSize({ width, height }),
    sleep: (ms) => page.waitForTimeout(ms),
  };
}

function summarizeWidth(route, observed, rows) {
  const census = censusSummary(observed.census, UNITS);
  const off = viewSignatures(observed.census).filter(([, s]) => JSON.stringify(s) !== JSON.stringify(SHELL_SIGNATURE));
  return {
    viewport: observed.viewport,
    tier: observed.topology.tier,
    host: observed.topology.host,
    signature_matches_every_view: off.length === 0,
    signature_off_views: Object.fromEntries(off),
    signature_at_rest: shellSignature(observed.topology),
    rail_visible: observed.topology.rail?.visible ?? false,
    panel_visible: observed.topology.panel?.visible ?? false,
    units_present: census.filter((c) => c.present).length,
    units_missing: census.filter((c) => !c.present).map((c) => c.id),
    placements: Object.fromEntries(census.filter((c) => c.present).map((c) => [c.id, c.views])),
    themes: Object.fromEntries(THEMES.map((theme) => {
      const read = observed.themes[theme];
      const divergent = compareComputedTokens(rows[referenceKey(theme, route)], read.values);
      return [theme, {
        applied: read.applied,
        persisted: read.persisted,
        enumerated: read.enumerated,
        read: Object.keys(read.values).length,
        divergent: divergent.length,
        sample: divergent.slice(0, 4).map((n) => [n, rows[referenceKey(theme, route)][n] ?? null, read.values[n] ?? null]),
      }];
    })),
  };
}

async function observeRoute(page, baseUrl, route, reference, overlay) {
  const adapter = playwrightAdapter(page);
  const errors = [];
  page.removeAllListeners('pageerror');
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 300)));
  const response = await page.goto(baseUrl + ROUTES[route]);
  if (!response?.ok()) throw new Error(`${route}: HTTP ${response?.status()}`);
  // index.astro opens on the presentation home; its own control mounts the workbench shell.
  if (route === 'index') await page.click('[data-testid="restore-dockview-btn"]', { timeout: 30000 });
  await waitForShell(adapter);
  const observed = await observeWindow(adapter, { units: UNITS, names: reference.names });
  const frontend = await frontendReference(adapter);
  const checks = windowChecks(route, observed, { units: UNITS, rows: reference.rows, route, overlay });
  return {
    frontend,
    page_errors: errors,
    verdict: verdict(checks),
    widths: Object.fromEntries(WIDTHS.map((w) => [w, summarizeWidth(route, observed.widths[w], reference.rows)])),
    raw: observed,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      dist: { type: 'string', default: DEFAULT_DIST },
      reference: { type: 'string' },
      browser: { type: 'string', multiple: true, default: ['chromium'] },
      route: { type: 'string', multiple: true, default: Object.keys(ROUTES) },
      out: { type: 'string' },
    },
  });
  const reference = await loadReference(values.reference ?? undefined, Object.keys(ROUTES));
  const overlay = await loadResponsiveOverlay();
  const require = createRequire(import.meta.url);
  const playwright = require('playwright');
  const server = await startComposedStaticServer({ distDir: resolve(values.dist), staticOnly: true });
  const report = { lane: 'L4-web-twin-validation', native: false, dist: resolve(values.dist), reference: reference.sha256, runs: {} };
  try {
    for (const name of values.browser) {
      const browser = await playwright[name].launch();
      try {
        const page = await browser.newPage({ viewport: { width: WIDTHS[0], height: 900 } });
        report.runs[name] = {};
        for (const route of values.route) report.runs[name][route] = await observeRoute(page, server.baseUrl, route, reference, overlay);
      } finally {
        await browser.close();
      }
    }
  } finally {
    await server.close();
  }
  if (values.out) await writeFile(values.out, JSON.stringify(report, null, 2) + '\n');
  const brief = Object.fromEntries(Object.entries(report.runs).map(([name, routes]) => [name, Object.fromEntries(
    Object.entries(routes).map(([route, r]) => [route, {
      frontend: { ok: r.frontend.ok, target: r.frontend.target, chunks: r.frontend.chunks },
      page_errors: r.page_errors.length,
      checks: r.verdict.checks,
      passed: r.verdict.passed,
      failures: r.verdict.failures.map((f) => f.id),
      widths: Object.fromEntries(Object.entries(r.widths).map(([w, s]) => [w, { ...s, placements: undefined }])),
    }]),
  )]));
  console.log(JSON.stringify({ ...report, runs: brief }, null, 1));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
