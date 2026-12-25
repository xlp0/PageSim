// The page simulator drives the detached production app pages (the Studio workbench at /, /console/ and
// /workbench/) under every terminal condition of the default matrix, in whichever engine the run uses.
// These pages carry no test probe, so PageSim injects its own before the page's scripts run; the checks
// are tests/fixtures/terminal-routes.js's (PutGet, pointer, no page error, no sideways scroll), and
// elements cut off at the right edge are recorded for review in aft-terminal-app-pages-<engine>.json.
// The 2026-12-25 run found the home page's two service-node cards cut off by 20 px on a phone, and a
// 1.05:1 light-mode title, both since fixed in Studio.
import { test } from '@playwright/test';
import { fixtureBuild, fixtureIdentity } from '../../fixtures/drag-build.js';
import { simulateRoutes } from '../../fixtures/terminal-routes.js';
import { startComposedStaticServer } from '../../../tools/node-lab/lib/static-server.mjs';

/** The production pages of the detached PWA. */
export const APP_PAGES = Object.freeze(['/', '/console/', '/workbench/']);

test('every production app page observes each simulated terminal condition and fits it', async ({ browser, browserName }, info) => {
  test.setTimeout(300_000);
  const build = fixtureBuild();
  const { manifest, ...identity } = fixtureIdentity(build);
  const server = await startComposedStaticServer({
    distDir: build.dir, fixtureHash: identity.fixture_ref, bridgeUrl: 'http://127.0.0.1:1', bridgeToken: '',
  });
  try {
    await simulateRoutes({
      browser, browserName, origin: server.baseUrl, routes: APP_PAGES, inject: true, name: 'app-pages',
      dir: process.env.TKN_EVIDENCE_DIR || info.outputPath('evidence'),
    });
  } finally {
    await server.close();
  }
});
