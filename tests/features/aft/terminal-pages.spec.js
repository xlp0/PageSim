// The page simulator drives every probed test page under every terminal condition of the default
// matrix, in whichever engine the run uses, and holds the terminal lens's PutGet law on each: the page
// must observe the viewport, orientation, position, motion and tilt the simulator set, report a coarse
// pointer exactly on touch terminals, throw nothing, and not scroll sideways. What each page reported is written to
// TKN_EVIDENCE_DIR as aft-terminal-pages-<engine>.json. The epoch harness has its own spec
// (terminal-conditions.spec.js), which also checks its decode stops at the unload.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fixtureBuild, fixtureIdentity } from '../../fixtures/drag-build.js';
import { applySensors, contextOptions, terminalMatrix } from '../../fixtures/terminal-conditions.js';
import { get, PROBE } from '../../fixtures/terminal-lens.js';
import { putGetViolations } from '../../fixtures/terminal-laws.js';
import { fit } from '../../fixtures/terminal-probe.js';
import { startComposedStaticServer } from '../../../tools/node-lab/lib/static-server.mjs';

/** The test pages that carry the terminal probe, besides the epoch harness. */
export const TEST_PAGES = Object.freeze(['/cp03-harness/', '/dp-drag-surface/']);
const POSITION = { latitude: 1.3521, longitude: 103.8198, accuracy: 5 };
const MOTION = { x: 0.5, y: -1.25, z: 9.6 };
const TILT = { alpha: 30, beta: 15, gamma: -10 };

test('every probed test page observes each simulated terminal condition', async ({ browser, browserName }, info) => {
  test.setTimeout(240_000);
  const build = fixtureBuild();
  const { manifest, ...identity } = fixtureIdentity(build);
  const dir = process.env.TKN_EVIDENCE_DIR || info.outputPath('evidence');
  const server = await startComposedStaticServer({
    distDir: build.dir, fixtureHash: identity.fixture_ref, bridgeUrl: 'http://127.0.0.1:1', bridgeToken: '',
  });
  const conditions = terminalMatrix({ engines: [browserName], position: POSITION, motion: MOTION, tilt: TILT });
  const runs = [];
  try {
    for (const route of TEST_PAGES) {
      for (const condition of conditions) {
        const context = await browser.newContext(contextOptions(condition));
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', (error) => errors.push(String(error.message ?? error)));
        try {
          await page.goto(server.baseUrl + route);
          const probe = page.locator(PROBE);
          const { width, height } = condition.context.viewport;
          await expect(probe).toHaveAttribute('data-viewport', `${width}x${height}`);
          await expect(probe).toHaveAttribute('data-position', `${POSITION.latitude},${POSITION.longitude}`);
          await applySensors(page, condition);
          await expect(probe).toHaveAttribute('data-motion', `${MOTION.x},${MOTION.y},${MOTION.z}`);
          await expect(probe).toHaveAttribute('data-tilt', `${TILT.alpha},${TILT.beta},${TILT.gamma}`);
          await expect(probe).toHaveAttribute('data-pointer', condition.context.hasTouch ? 'coarse' : 'fine');
          const observed = { ...(await get(page)) };
          const set = { viewport: condition.context.viewport, position: POSITION, motion: MOTION, tilt: TILT };
          expect(putGetViolations(set, observed)).toEqual([]);
          expect(errors).toEqual([]);
          const fitted = await fit(page);
          expect(fitted.scrollWidth, `${route} scrolls sideways on ${condition.device} ${condition.orientation}`).toBeLessThanOrEqual(fitted.width);
          runs.push({ route, device: condition.device, orientation: condition.orientation, fidelity: condition.fidelity, observed, clipped: fitted.clipped });
        } finally {
          await context.close();
        }
      }
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `aft-terminal-pages-${browserName}.json`),
      JSON.stringify({ engine: browserName, routes: TEST_PAGES, runs }, null, 2) + '\n',
    );
    expect(runs).toHaveLength(TEST_PAGES.length * conditions.length);
  } finally {
    await server.close();
  }
});
