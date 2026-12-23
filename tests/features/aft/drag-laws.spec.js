import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { address, fixtureBuild, fixtureIdentity } from '../../fixtures/drag-build.js';
import { startComposedStaticServer } from '../../../tools/node-lab/lib/static-server.mjs';

test.use({ hasTouch: true, viewport: { width: 1280, height: 900 } });

async function measure(page) {
  // law:DRG-D4 compares the declared SVG anchor with the actual CSS-pixel box.
  const rows = await page.locator('[data-testid="zx-svg-stage"] [data-anchor-x]').evaluateAll(nodes =>
    nodes.map(node => {
      const at = [Number(node.dataset.anchorX), Number(node.dataset.anchorY)];
      const point = new DOMPoint(...at).matrixTransform(node.ownerSVGElement.getScreenCTM());
      const box = node.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return { id: node.dataset.svgTargetId ?? 'handle', at, x, y,
        errorMilliPx: Math.ceil(1000 * Math.hypot(x - point.x, y - point.y)) };
    }));
  expect(rows.map(r => r.id)).toEqual(['t-alpha', 't-beta', 't-gamma', 'handle']);
  for (const row of rows) expect(row.errorMilliPx).toBeLessThanOrEqual(2500);
  return rows;
}

// These were driven through the packaged fixture before it moved to L4.
// Observe actual bridge requests in addition to the fixture's counters.
async function exercisePanels(page) {
  const calls = [];
  const track = request => {
    if (new URL(request.url()).pathname.startsWith('/__tkn_bridge__/')) calls.push(request.method());
  };
  page.on('request', track);
  const widget = name => page.getByTestId('parity-' + name);
  const center = async name => {
    const box = await widget(name).boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  async function drag(from, to) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
  }
  try {
    await page.getByTestId('parity-micro-surfaces').scrollIntoViewIfNeeded();
    await drag(await center('petri-token'), await center('petri-place-out'));
    await expect(widget('petri-status')).toHaveAttribute('data-tokens-out', '1');
    await expect(widget('petri-status')).toHaveAttribute('data-gateway-calls', '0');
    const box = await widget('timemachine-scrub').boundingBox();
    const y = box.y + box.height / 2;
    await drag({ x: box.x + 8, y }, { x: box.x + box.width - 8, y });
    const scrub = Number(await widget('timemachine-value').getAttribute('data-scrub-seq'));
    expect(scrub).toBeGreaterThan(0);
    const node = await center('mesh-node');
    await drag(node, { x: node.x + 80, y: node.y });
    const mesh = Number(await widget('mesh-status').getAttribute('data-mesh-x'));
    expect(mesh).toBeGreaterThan(20);
    await expect(widget('mesh-status')).toHaveAttribute('data-gateway-calls', '0');
    await drag(await center('dock-tab'), await center('dock-zone-right'));
    await expect(widget('dock-status')).toHaveAttribute('data-docked-zone', 'right');
    expect(calls).toEqual([]);
    return { scrub, mesh, gateway_calls: calls.length };
  } finally {
    page.off('request', track);
  }
}

test('drag preview, coincident targets, reload and independent keyboard and tap commits', async ({ page }, info) => {
  const build = fixtureBuild();
  const { manifest, ...identity } = fixtureIdentity(build);
  const dir = process.env.TKN_EVIDENCE_DIR || info.outputPath('evidence');
  const server = await startComposedStaticServer({
    distDir: build.dir, fixtureHash: identity.fixture_ref, bridgeUrl: 'http://127.0.0.1:1', bridgeToken: '',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const handle = page.getByTestId('zx-svg-handle');
    const status = page.getByTestId('zx-svg-status');
    const ref = () => status.getAttribute('data-after-ref');
    const scope_ids = [];
    const samples = [];
    async function observe() {
      const rows = await measure(page);
      samples.push(rows.map(({ id, errorMilliPx }) => ({ id, errorMilliPx })));
      return rows;
    }
    async function ready() {
      await expect(page.getByTestId('zx-drag-surface')).toHaveAttribute('data-fixture-hash', identity.fixture_ref);
      await expect(handle).toBeVisible();
      await expect(status).toHaveAttribute('data-after-ref', /^sha256:[a-f0-9]{64}$/);
      scope_ids.push(info.testId + '/' + await page.evaluate(() => performance.timeOrigin));
      return observe();
    }
    const target = '/dp-drag-surface/';
    const response = await page.goto(server.baseUrl + target);
    const served = await response.body();
    const shim = await (await page.request.get(server.baseUrl + '/__tkn_bridge__/invoke-shim.js')).body();
    const overlay = Buffer.from(JSON.stringify({
      html_ref: address(served), shim_ref: address(shim), fixture_ref: identity.fixture_ref,
    }));
    const assertNoWrite = (first, second) => {
      if (first !== second) throw new Error('Store changed during preview');
    };
    const initial = await ready();
    const [alpha, beta, gamma, origin] = initial;
    const before = await ref();
    const reachable = [alpha, beta, gamma].map(({ id, at }) => ({ id, at }));
    expect(alpha.at).toEqual(beta.at);
    expect(gamma.at).not.toEqual(alpha.at);
    await page.mouse.move(origin.x, origin.y);
    await page.mouse.down();
    await page.mouse.move(alpha.x, alpha.y, { steps: 6 });
    await expect(handle).toHaveAttribute('data-dragging', 'true');
    // law:DRG-D1b and law:DRG-D5
    await expect(status).toHaveAttribute('data-before-ref', before);
    const after_preview = await ref();
    assertNoWrite(before, after_preview);
    await expect(status).toHaveAttribute('data-coincident-ambiguity', 'true');
    const tied_target_ids = (await status.getAttribute('data-ambiguous-targets')).split(',').sort();
    expect(tied_target_ids).toEqual([alpha.id, beta.id]);
    const preview = (await observe()).at(-1);
    expect(Math.hypot(preview.x - alpha.x, preview.y - alpha.y)).toBeLessThanOrEqual(2.5);
    await page.mouse.up();
    await expect(status).toHaveAttribute('data-settled-target', 'ambiguous');
    expect(await ref()).toBe(before);

    // law:DRG-D6
    await page.reload();
    const afterReload = await ready();
    expect(afterReload.slice(0, -1).map(({ id, at }) => ({ id, at }))).toEqual(reachable);
    expect(await ref()).toBe(before);
    expect(new Set(scope_ids).size).toBe(2);

    // law:DRG-D7. Start each input method in a fresh document.
    const commits = {};
    for (const input of ['keyboard', 'tap']) {
      if (input === 'tap') {
        await page.reload();
        await ready();
        expect(await ref()).toBe(before);
      }
      commits[input] = [];
      for (const { id } of reachable) {
        const prior = await ref();
        if (input === 'keyboard') {
          await handle.press('ArrowRight');
          expect(await ref()).toBe(prior);
          await handle.press('Enter');
        } else {
          await page.getByRole('button', { name: 'Move to ' + id[2].toUpperCase() + id.slice(3) }).tap();
        }
        await expect(status).toHaveAttribute('data-settled-target', id);
        const after = await ref();
        expect(after).not.toBe(prior);
        commits[input].push({ id, before: prior, after });
        await observe();
      }
    }
    expect(commits.keyboard).toEqual(commits.tap);
    await handle.press('ArrowRight');
    await handle.press('Escape');
    await expect(handle).toHaveAttribute('data-dragging', 'false');
    expect(await ref()).toBe(commits.tap.at(-1).after);
    const panels = await exercisePanels(page);
    await page.goto(server.baseUrl + target + '?fault=early-write');
    await ready();
    const clean = await ref();
    await handle.press('ArrowRight');
    const planted = await ref();
    await expect(handle).toHaveAttribute('data-dragging', 'true');
    expect(() => assertNoWrite(clean, planted)).toThrow('Store changed during preview');
    expect(planted).toBe(commits.keyboard[0].after);
    expect(errors).toEqual([]);
    const trace = {
      schema: 'aft.drag-observation.v1', target, ...identity, scope_ids, reachable, tied_target_ids,
      overlay_ref: address(overlay), planted, panels, browser: page.context().browser().version(),
      before, after_preview, commits, samples, anchor: alpha.at, observed_at: new Date().toISOString(),
    };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'build.json'), manifest);
    fs.writeFileSync(path.join(dir, 'overlay.json'), overlay);
    fs.writeFileSync(path.join(dir, 'served.html'), served);
    fs.writeFileSync(path.join(dir, 'shim.js'), shim);
    fs.writeFileSync(path.join(dir, 'drag.json'), JSON.stringify(trace) + '\n');
  } finally {
    await server.close();
  }
});
