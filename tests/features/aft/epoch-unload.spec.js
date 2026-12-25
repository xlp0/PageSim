// DoD-AFT-10A-06 (lane L4): an MPA document unload cancels the decode running in the page's renderer
// epoch. The witness sits outside the page: every tick request is recorded on the browser context, the
// last tick seen once the harness document has unloaded is written to TKN_EVIDENCE_DIR as the terminal tick
// record and read back afterwards, and no tick of that epoch may follow it, including after the page is
// restored. The spec imports no kernel symbol.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fixtureBuild, fixtureIdentity } from '../../fixtures/drag-build.js';
import { startComposedStaticServer } from '../../../tools/node-lab/lib/static-server.mjs';

const HARNESS = '/aft-epoch-harness/';
const WITNESS = /\/__aft\/epoch\/tick\/(\d+)\/(\d+)$/;
const RECORD = 'aft-10a-epoch-unload.json';
const SETTLE_MS = 600;

test('an MPA unload cancels the epoch decode, and no tick follows its terminal record', async ({ page, context }, info) => {
  const build = fixtureBuild();
  expect(fs.existsSync(path.join(build.dir, 'aft-epoch-harness', 'index.html'))).toBe(true);
  const { manifest, ...identity } = fixtureIdentity(build);
  const dir = process.env.TKN_EVIDENCE_DIR || info.outputPath('evidence');
  const server = await startComposedStaticServer({
    distDir: build.dir, fixtureHash: identity.fixture_ref, bridgeUrl: 'http://127.0.0.1:1', bridgeToken: '',
  });
  const witness = [];
  context.on('request', (request) => {
    const match = new URL(request.url()).pathname.match(WITNESS);
    if (match) witness.push({ epoch: match[1], step: Number(match[2]) });
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(server.baseUrl + HARNESS);
    const epoch = await page.getByTestId('aft-epoch-harness').getAttribute('data-epoch', { timeout: 10000 });
    expect(epoch).toMatch(/^\d+$/);
    const ticksOf = (id) => witness.filter((w) => w.epoch === id);
    await expect.poll(() => ticksOf(epoch).length).toBeGreaterThan(3);

    // Navigate to another document: the harness document unloads, and its last tick is the terminal one.
    await page.goto(server.baseUrl + '/');
    await page.waitForTimeout(SETTLE_MS / 4);
    const terminal = { epoch, step: Math.max(...ticksOf(epoch).map((w) => w.step)) };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, RECORD), JSON.stringify({ route: HARNESS, terminal }, null, 2) + '\n');

    await page.waitForTimeout(SETTLE_MS);
    await page.goBack();
    await page.waitForTimeout(SETTLE_MS);

    // Read the record back after the unload, so the assertion survives the document the decode ran in.
    const record = JSON.parse(fs.readFileSync(path.join(dir, RECORD), 'utf8'));
    expect(ticksOf(record.terminal.epoch).filter((w) => w.step > record.terminal.step)).toEqual([]);
    // The restored page runs a fresh epoch rather than resuming the one that unloaded.
    await expect.poll(() => witness.some((w) => w.epoch !== record.terminal.epoch)).toBe(true);
    expect(ticksOf(record.terminal.epoch).filter((w) => w.step > record.terminal.step)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await server.close();
  }
});
