// The page simulator drives every probed test page under every terminal condition of the default
// matrix, in whichever engine the run uses (tests/fixtures/terminal-routes.js holds the checks: PutGet,
// the pointer reading, no page error, no sideways scroll). Evidence goes to TKN_EVIDENCE_DIR as
// aft-terminal-pages-<engine>.json. The epoch harness has its own spec (terminal-conditions.spec.js),
// which also checks its decode stops at the unload.
import { test } from '@playwright/test';
import { fixtureBuild, fixtureIdentity } from '../../fixtures/drag-build.js';
import { simulateRoutes } from '../../fixtures/terminal-routes.js';
import { startComposedStaticServer } from '../../../tools/node-lab/lib/static-server.mjs';

/** The test pages that carry the terminal probe, besides the epoch harness. */
export const TEST_PAGES = Object.freeze(['/cp03-harness/', '/dp-drag-surface/']);

test('every probed test page observes each simulated terminal condition', async ({ browser, browserName }, info) => {
  test.setTimeout(240_000);
  const build = fixtureBuild();
  const { manifest, ...identity } = fixtureIdentity(build);
  const server = await startComposedStaticServer({
    distDir: build.dir, fixtureHash: identity.fixture_ref, bridgeUrl: 'http://127.0.0.1:1', bridgeToken: '',
  });
  try {
    await simulateRoutes({
      browser, browserName, origin: server.baseUrl, routes: TEST_PAGES, inject: false, name: 'pages',
      dir: process.env.TKN_EVIDENCE_DIR || info.outputPath('evidence'),
    });
  } finally {
    await server.close();
  }
});
