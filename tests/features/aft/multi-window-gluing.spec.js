import { expect, test } from '@playwright/test';
import { layout, serveWindows } from '../../fixtures/studio-windows.js';

test('console writes one layout, the receiving workbench observes its address and accepts focus', async ({ context, page }, info) => {
  const { open, server, save, identity } = await serveWindows(info);
  const other = await context.newPage();
  const rows = [];
  const scopes = {};
  const errors = [];
  for (const tab of [page, other]) tab.on('pageerror', error => errors.push(error.message));
  const fire = (region, transitionId, fromPlaceId, toPlaceId, operationId) => {
    const netId = 'aft-spa-mpa-dynamics';
    const nonce = scopes[region];
    const seq = 1 + rows.filter(row => row.snapshots[0].value.nonce === nonce).length;
    const record = { netId, seq, region, transitionId, fromPlaceId, toPlaceId, operationId,
      epoch: 1, globalSeq: rows.length + 1 };
    rows.push({ timestamp: Date.now(), snapshots: [{ name: 'netReport', value: {
      netId, nonce, path: '/' + region + '/', records: [record],
    }}] });
  };
  try {
    scopes.console = await open(page, 'console');
    await expect(page.getByRole('button', { name: 'Open card inspector' })).toBeVisible();
    fire('console', 'hydrate_console', 'c_boot', 'c_ready', scopes.console);
    scopes.workbench = await open(other, 'workbench');
    const tab = other.getByRole('tab', { name: 'Visual View' });
    await expect(tab).toBeVisible();
    await expect.poll(async () => (await layout(other)).ref).toMatch(/^blake3:[a-f0-9]{64}$/);
    const before = await layout(other);
    fire('workbench', 'hydrate_workbench', 'w_boot', 'w_ready', scopes.workbench);

    // Only observe committed workbench heads written by the other document.
    const notices = [];
    await other.exposeFunction('reportLayoutDelivery', ref => notices.push(ref));
    await other.evaluate(() => {
      window.addEventListener('storage', event => {
        if (event.key === 'clm:workbench:v2' && new URL(event.url).pathname === '/console/') {
          window.reportLayoutDelivery(JSON.parse(event.newValue).layout_ref);
        }
      });
    });
    await page.bringToFront();
    const terminal = page.getByTestId('activity-bar-terminal-btn');
    await expect(terminal).toHaveAttribute('aria-pressed', 'false');
    await terminal.click();
    await expect(terminal).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await layout(page)).ref).not.toBe(before.ref);
    const after = await layout(page);
    expect(after.ref).toMatch(/^blake3:[a-f0-9]{64}$/);
    fire('console', 'request_focus', 'c_ready', 'c_wait', after.ref);

    const next = JSON.parse(after.body);
    const prior = JSON.parse(before.body);
    expect(next.assets).toEqual(prior.assets);
    expect(next.active).toBe(prior.active);
    expect(next.dock.grid.height).toBeLessThan(prior.dock.grid.height);
    await expect.poll(() => notices).toEqual([after.ref]);
    await other.bringToFront();
    await other.keyboard.press('Tab');
    await expect(tab).toBeFocused();
    expect(await layout(other)).toEqual(after);
    expect(notices).toEqual([after.ref]);
    fire('workbench', 'accept_focus', 'w_ready', 'w_focused', after.ref);
    expect(errors).toEqual([]);
    save('before.json', before.body);
    save('after.json', after.body);
    save('glue/trace.jsonl', rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    save('glue.json', JSON.stringify({ schema: 'aft.window-observation.v1', ...identity, scopes,
      before: before.ref, after: after.ref, notices, observed_at: new Date().toISOString(), browser: context.browser().version() }));
  } finally {
    await other.close();
    await server.close();
  }
});
