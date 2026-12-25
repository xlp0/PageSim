// The page simulator drives the epoch-unload harness under terminal conditions: device, orientation,
// position and sensor readings, in whichever engine the run uses. For every condition the page must
// observe what the simulator set, and the epoch decode must still stop at the MPA unload. Each
// condition's fidelity (native, synthetic, absent) is written to TKN_EVIDENCE_DIR beside what the
// page observed. The spec imports no kernel symbol.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fixtureBuild, fixtureIdentity } from '../../fixtures/drag-build.js';
import { applySensors, contextOptions, terminalMatrix } from '../../fixtures/terminal-conditions.js';
import { get } from '../../fixtures/terminal-lens.js';
import { putGetViolations } from '../../fixtures/terminal-laws.js';
import { startComposedStaticServer } from '../../../tools/node-lab/lib/static-server.mjs';

const HARNESS = '/aft-epoch-harness/';
const TICK = /\/__aft\/epoch\/tick\/(\d+)\/(\d+)$/;
const SETTLE_MS = 300;
const POSITION = { latitude: 1.3521, longitude: 103.8198, accuracy: 5 };
const MOTION = { x: 0.5, y: -1.25, z: 9.6 };
const TILT = { alpha: 30, beta: 15, gamma: -10 };

test('the harness observes each simulated terminal condition and still stops its decode at the unload', async ({ browser, browserName }, info) => {
  const build = fixtureBuild();
  const { manifest, ...identity } = fixtureIdentity(build);
  const dir = process.env.TKN_EVIDENCE_DIR || info.outputPath('evidence');
  const server = await startComposedStaticServer({
    distDir: build.dir, fixtureHash: identity.fixture_ref, bridgeUrl: 'http://127.0.0.1:1', bridgeToken: '',
  });
  const conditions = terminalMatrix({ engines: [browserName], position: POSITION, motion: MOTION, tilt: TILT });
  const runs = [];
  try {
    for (const condition of conditions) {
      const context = await browser.newContext(contextOptions(condition));
      const ticks = [];
      context.on('request', (request) => {
        const match = new URL(request.url()).pathname.match(TICK);
        if (match) ticks.push({ epoch: match[1], step: Number(match[2]) });
      });
      const page = await context.newPage();
      try {
        await page.goto(server.baseUrl + HARNESS);
        const root = page.getByTestId('aft-epoch-harness');
        await expect(root).toHaveAttribute('data-epoch', /^\d+$/);
        const epoch = await root.getAttribute('data-epoch');
        const { width, height } = condition.context.viewport;
        await expect(root).toHaveAttribute('data-viewport', `${width}x${height}`);
        await expect(root).toHaveAttribute('data-orientation', width > height ? 'landscape' : 'portrait');
        await expect(root).toHaveAttribute('data-position', `${POSITION.latitude},${POSITION.longitude}`);
        await applySensors(page, condition);
        // Native sensor events keep arriving; the readings must still hold after they have had time to land.
        await page.waitForTimeout(SETTLE_MS);
        await expect(root).toHaveAttribute('data-motion', `${MOTION.x},${MOTION.y},${MOTION.z}`);
        await expect(root).toHaveAttribute('data-tilt', `${TILT.alpha},${TILT.beta},${TILT.gamma}`);
        // A touch terminal reports a coarse primary pointer; a desktop terminal a fine one.
        await expect(root).toHaveAttribute('data-pointer', condition.context.hasTouch ? 'coarse' : 'fine');
        // Record what the page itself reported (the terminal lens's get), not what the simulator set,
        // and hold the lens's PutGet law over every field the condition set.
        const observed = { ...(await get(page)) };
        const set = { viewport: condition.context.viewport, position: POSITION, motion: MOTION, tilt: TILT };
        expect(putGetViolations(set, observed)).toEqual([]);

        await expect.poll(() => ticks.filter((t) => t.epoch === epoch).length).toBeGreaterThan(2);
        await page.goto(server.baseUrl + '/');
        await page.waitForTimeout(SETTLE_MS);
        const terminal = Math.max(...ticks.filter((t) => t.epoch === epoch).map((t) => t.step));
        await page.waitForTimeout(SETTLE_MS);
        expect(ticks.filter((t) => t.epoch === epoch && t.step > terminal)).toEqual([]);

        runs.push({
          device: condition.device, orientation: condition.orientation, fidelity: condition.fidelity,
          condition: {
            viewport: `${width}x${height}`, touch: Boolean(condition.context.hasTouch),
            position: `${POSITION.latitude},${POSITION.longitude}`,
            motion: `${MOTION.x},${MOTION.y},${MOTION.z}`, tilt: `${TILT.alpha},${TILT.beta},${TILT.gamma}`,
          },
          observed,
          terminal: { epoch, step: terminal },
        });
      } finally {
        await context.close();
      }
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `aft-terminal-conditions-${browserName}.json`),
      JSON.stringify({ engine: browserName, route: HARNESS, runs }, null, 2) + '\n',
    );
    expect(runs).toHaveLength(conditions.length);
  } finally {
    await server.close();
  }
});
