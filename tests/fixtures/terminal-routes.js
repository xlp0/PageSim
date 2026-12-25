/**
 * One interpreter for "simulate these pages under the terminal matrix": a spec names its pages as data
 * (routes, where they are served, whether PageSim injects the probe) and this runs every page under
 * every condition, holding the terminal lens's PutGet law, the pointer reading, no page error, and fit
 * (no sideways scroll). Elements cut off at the right edge are recorded for review, not failed.
 */
import { expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { applySensors, contextOptions, terminalMatrix } from './terminal-conditions.js';
import { get, PROBE } from './terminal-lens.js';
import { putGetViolations } from './terminal-laws.js';
import { fit, installInjectedProbe } from './terminal-probe.js';

export const POSITION = Object.freeze({ latitude: 1.3521, longitude: 103.8198, accuracy: 5 });
export const MOTION = Object.freeze({ x: 0.5, y: -1.25, z: 9.6 });
export const TILT = Object.freeze({ alpha: 30, beta: 15, gamma: -10 });
const HYDRATE_MS = 1000;

async function observe(page, origin, route, condition) {
  await page.goto(origin + route);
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
  const fitted = await fit(page);
  expect(fitted.scrollWidth, `${route} scrolls sideways on ${condition.device} ${condition.orientation}`).toBeLessThanOrEqual(fitted.width);
  return { observed, clipped: fitted.clipped };
}

/**
 * Simulates every route under every condition of the default matrix in the run's engine and writes
 * `aft-terminal-<name>-<engine>.json` to `dir`. Returns the runs.
 */
export async function simulateRoutes({ browser, browserName, origin, routes, inject, name, dir }) {
  const conditions = terminalMatrix({ engines: [browserName], position: POSITION, motion: MOTION, tilt: TILT });
  const runs = [];
  for (const route of routes) {
    for (const condition of conditions) {
      const context = await browser.newContext(contextOptions(condition));
      if (inject) await context.addInitScript(installInjectedProbe);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(String(error.message ?? error)));
      try {
        const { observed, clipped } = await observe(page, origin, route, condition);
        expect(errors, `${route} threw on ${condition.device} ${condition.orientation}`).toEqual([]);
        runs.push({ route, device: condition.device, orientation: condition.orientation, fidelity: condition.fidelity, observed, clipped });
      } finally {
        await context.close();
      }
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `aft-terminal-${name}-${browserName}.json`),
    JSON.stringify({ engine: browserName, routes, runs }, null, 2) + '\n',
  );
  expect(runs).toHaveLength(routes.length * conditions.length);
  return runs;
}
