import { buildSync } from 'esbuild';
import { expect } from '@playwright/test';
import { loadNetEnvelope, replayNetTrace } from '../../scripts/check-net.mjs';
import { lifecycleTrace } from '../../js/harness/mpa-history.js';
import { layout } from './studio-windows.js';
import { address } from './drag-build.js';

const net = loadNetEnvelope('src/net/aft-spa-mpa-dynamics-net.yaml');

// Observe each navigation before hydration. Record whether the first visible
// DockView frame already has a styled header, rather than sampling it at rest.
export async function observeDocuments(page, server) {
  // A same-origin observer outlives both documents. A log or promise in the
  // departing JS realm can disappear before Playwright receives it.
  const receiver = await page.context().newPage();
  await receiver.goto(server.baseUrl + '/window-build.json');
  const channel = await receiver.evaluate(() => {
    const key = crypto.randomUUID();
    window.departures = [];
    window.source = new BroadcastChannel(key);
    window.source.onmessage = event => window.departures.push(event.data);
    return key;
  });
  await page.bringToFront();
  await page.addInitScript(key => {
    if (location.pathname !== '/workbench/' || self !== top) return;
    const observation = { epoch: performance.timeOrigin, shown: [], styled: null };
    window.aftLifecycle = observation;
    addEventListener('pageshow', e => { if (e.isTrusted) observation.shown.push(e.persisted); });
    addEventListener('pagehide', e => {
      if (!e.isTrusted) return;
      const port = new BroadcastChannel(key);
      port.postMessage([observation.epoch, e.persisted]);
      port.close();
    });
    function sample() {
      const header = document.querySelector('.dv-tabs-and-actions-container');
      if (!header?.getClientRects().length || getComputedStyle(header).visibility === 'hidden') {
        requestAnimationFrame(sample);
        return;
      }
      observation.styled = getComputedStyle(header).display === 'flex' &&
        header.getBoundingClientRect().height > 0 && document.styleSheets.length > 0;
    }
    requestAnimationFrame(sample);
  }, channel);
  return receiver;
}

export async function readDocument(page) {
  const current = await layout(page);
  await expect.poll(() => page.evaluate(() => window.aftLifecycle?.styled)).toBe(true);
  await expect(page.locator('.dv-active-group .dv-content-container')).toBeFocused();
  const state = await page.evaluate(() => ({
    ...window.aftLifecycle,
    hydrated: !!document.querySelector('#kenotic-shell[data-workbench-state="ready"]'),
    focused: document.activeElement?.matches('.dv-active-group .dv-content-container'),
    navigation: performance.getEntriesByType('navigation')[0].type,
  }));
  return { ...state, layout: current.ref, active: JSON.parse(current.body).active };
}

// Bundle only the observer. Its own Shadow DOM and styling never alter the Studio build.
export async function reviewHistory(context, documents, save) {
  const script = buildSync({
    stdin: {
      contents: `
        import {h,render} from 'preact';
        import View from './src/islands/MpaDynamicsWorkflow.jsx';
        const root = document.querySelector('main').attachShadow({mode:'open'});
        window.observeHistory = documents => render(h(View, {documents}), root);
        window.observeHistory(null);`,
      resolveDir: process.cwd(),
    },
    bundle: true, write: false, jsx: 'automatic', jsxImportSource: 'preact',
  }).outputFiles[0].contents;
  const viewer = await context.newPage();
  try {
    await viewer.setViewportSize({ width: 358, height: 800 });
    await viewer.setContent('<!doctype html><html lang="en"><title>PageSim</title><main></main></html>');
    await viewer.addScriptTag({ content: Buffer.from(script).toString() });
    await expect(viewer.getByRole('status')).toHaveText(/Waiting/);
    await viewer.evaluate(value => window.observeHistory(value), documents);
    await expect(viewer.getByRole('status')).toHaveText('Focus and layout restored');
    await expect(viewer.getByRole('region')).toHaveAttribute('data-layout-ref', documents.committed.layout);
    await viewer.getByText('Saved layout').click();
    await expect(viewer.locator('samp')).toHaveText(documents.committed.layout);
    expect(await viewer.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
    await viewer.evaluate(value => window.observeHistory(value),
      { ...documents, restored: { ...documents.restored, shown: [false] } });
    await expect(viewer.getByRole('alert')).toBeVisible();
    await expect(viewer.getByRole('region')).toHaveCount(0);
    save('workflow.js', script);
    return address(script);
  } finally {
    await viewer.close();
  }
}

export async function reconcileWindows(page, sender, scope, documents) {
  try {
    await sender.bringToFront();
    await page.evaluate(() => {
      window.aftDelivery = [];
      addEventListener('storage', e => {
        if (e.key === 'clm:workbench:v2' && new URL(e.url).pathname === '/console/') {
          window.aftDelivery.push(JSON.parse(e.newValue).layout_ref);
        }
      });
    });
    const before = await layout(sender);
    await sender.getByTestId('activity-bar-terminal-btn').click();
    await expect.poll(async () => (await layout(sender)).ref).not.toBe(before.ref);
    const after = await layout(sender);
    await expect.poll(() => page.evaluate(() => window.aftDelivery)).toEqual([after.ref]);
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
    expect(await layout(page)).toEqual(after);
    const trace = lifecycleTrace(net, documents, Number(scope.split('/')[1]), after.ref);
    const replay = await replayNetTrace(net, trace);
    expect(replay.ok, replay.message).toBe(true);
    expect(replay.finalMarking.w_focused).toBe(1);
    const stale = structuredClone(trace);
    stale.events[5].epoch = 1;
    const denied = await replayNetTrace(net, stale);
    expect(denied).toMatchObject({ ok: false, failedEventIndex: 5 });
    return { scope, trace, delivery: after };
  } finally {
    await sender.close();
  }
}
