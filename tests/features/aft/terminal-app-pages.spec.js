// The page simulator drives the detached production app pages (the Studio workbench at /, /console/ and
// /workbench/) under every terminal condition of the default matrix, in whichever engine the run uses.
// These pages carry no test probe, so PageSim installs its own before the page's scripts run. On each it
// holds the terminal lens's PutGet law and the pointer reading, requires no page error, and requires the
// page not to scroll sideways. Elements a clipping container cuts off at the right edge are recorded,
// not failed, in TKN_EVIDENCE_DIR as aft-terminal-app-pages-<engine>.json: they are layout findings to
// review. The 2026-12-25 run found the home page's two service-node cards cut off by 20 px on a phone,
// which Studio then fixed.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fixtureBuild, fixtureIdentity } from '../../fixtures/drag-build.js';
import { applySensors, contextOptions, terminalMatrix } from '../../fixtures/terminal-conditions.js';
import { get, PROBE } from '../../fixtures/terminal-lens.js';
import { putGetViolations } from '../../fixtures/terminal-laws.js';
import { fit, installInjectedProbe } from '../../fixtures/terminal-probe.js';
import { startComposedStaticServer } from '../../../tools/node-lab/lib/static-server.mjs';

/** The production pages of the detached PWA. */
export const APP_PAGES = Object.freeze(['/', '/console/', '/workbench/']);
const POSITION = { latitude: 1.3521, longitude: 103.8198, accuracy: 5 };
const MOTION = { x: 0.5, y: -1.25, z: 9.6 };
const TILT = { alpha: 30, beta: 15, gamma: -10 };
const HYDRATE_MS = 1000;

test('every production app page observes each simulated terminal condition and fits it', async ({ browser, browserName }, info) => {
  test.setTimeout(300_000);
  const build = fixtureBuild();
  const { manifest, ...identity } = fixtureIdentity(build);
  const dir = process.env.TKN_EVIDENCE_DIR || info.outputPath('evidence');
  const server = await startComposedStaticServer({
    distDir: build.dir, fixtureHash: identity.fixture_ref, bridgeUrl: 'http://127.0.0.1:1', bridgeToken: '',
  });
  const conditions = terminalMatrix({ engines: [browserName], position: POSITION, motion: MOTION, tilt: TILT });
  const runs = [];
  try {
    for (const route of APP_PAGES) {
      for (const condition of conditions) {
        const context = await browser.newContext(contextOptions(condition));
        await context.addInitScript(installInjectedProbe);
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', (error) => errors.push(String(error.message ?? error)));
        try {
          await page.goto(server.baseUrl + route);
          await page.waitForTimeout(HYDRATE_MS);
          const probe = page.locator(PROBE).first();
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
      path.join(dir, `aft-terminal-app-pages-${browserName}.json`),
      JSON.stringify({ engine: browserName, routes: APP_PAGES, runs }, null, 2) + '\n',
    );
    expect(runs).toHaveLength(APP_PAGES.length * conditions.length);
  } finally {
    await server.close();
  }
});
