import { exerciseHandle } from '../../fixtures/panel-handle.js';
import { expect, test } from '@playwright/test';
import { layout, serveWindows } from '../../fixtures/studio-windows.js';

import { exerciseNavigation } from '../../fixtures/hosted-navigation.js';
import { observeDocuments, readDocument, reconcileWindows, reviewHistory } from '../../fixtures/mpa-observer.js';

const stamp = page => ({ browser: page.context().browser().version(), observed_at: new Date().toISOString() });
const note = 'assets:clm:smr:note_lifecycle.petri.mcard.json';
const svg = 'assets:mcard:image:sample.svg';
const keys = {
  [note]: 'blake3:0fca7bcf6bdb1aec831f22f694c3fc55c9e1cd4758a1c2f2722d1eeba57333ae',
  [svg]: 'blake3:16c19dacd1f6c4c6df4d51c89bb1880faba6412b40ccb02ae9df56463453f5cd',
};
const ready = '#kenotic-shell[data-workbench-state="ready"]';
const group = '.dv-groupview';
const area = '.dv-content-container';
const tab = (page, id) => page.locator('.dv-tab').filter({ hasText: id.split(':').at(-1) });
const scope = page => page.evaluate(() => performance.timeOrigin);

function groups(node) {
  return node.type === 'leaf' ? [node.data.views] : node.data.flatMap(groups);
}

async function snapshot(page, expected, active = note) {
  await expect.poll(async () => {
    const { body } = await layout(page);
    if (!body) return null;
    const record = JSON.parse(body);
    return { active: record.active, assets: record.assets, views: groups(record.dock.grid.root) };
  }).toEqual({ active, assets: keys, views: expected });
  await expect(page.locator(group)).toHaveCount(expected.length);
  await expect(page.locator('.dv-tab')).toHaveText(expected.flat().map(id => id.split(':').at(-1)));
  await expect(tab(page, active)).toHaveClass(/dv-active-tab/);
  await expect(page.locator('.dv-active-group').filter({ has: tab(page, active) })).toHaveCount(1);
  return layout(page);
}

async function openPair(page, open) {
  await open(page, 'workbench');
  await expect(tab(page, svg)).toBeVisible();
  const tree = page.getByTestId('section-assets-content');
  if (!await tree.isVisible()) await page.getByTestId('section-assets-header').click();
  const filter = page.locator('input[placeholder*="ilter"],input[placeholder*="earch"]').first();
  const name = note.split(':').at(-1);
  await filter.fill(name);
  await tree.locator('.tree-file-row').filter({ hasText: name }).first().click();
  await filter.fill('');
  return snapshot(page, [[svg, note]]);
}

async function moveByMenu(page, placement) {
  await tab(page, note).click({ button: 'right' });
  await page.getByText('Move Panel', { exact: true }).click();
  await expect(page.getByLabel('Destination panel')).toHaveValue(svg);
  await page.getByLabel('Placement').selectOption(placement);
  await page.getByRole('button', { name: 'Apply move' }).press('Enter');
  await expect(page.locator('.dv-active-group ' + area)).toBeFocused();
}

test.use({ viewport: { width: 1440, height: 900 } });

test('Studio reorders tabs, splits the edge and moves the resulting group', async ({ page }, info) => {
  const { server, open, save, identity } = await serveWindows(info);
  try {
    const before = await openPair(page, open);
    const epoch = await scope(page);
    const source = tab(page, note);
    const destination = tab(page, svg);
    await source.dragTo(destination, { targetPosition: { x: 36, y: 12 } });
    const reordered = await snapshot(page, [[note, svg]]);
    const content = page.locator(area).first();
    const box = await content.boundingBox();
    await source.dragTo(content, { targetPosition: { x: box.width - 15, y: box.height / 2 } });
    const split = await snapshot(page, [[svg], [note]]);
    const left = page.locator(group).filter({ has: destination });
    const right = page.locator(group).filter({ has: source });
    expect((await right.boundingBox()).x).toBeGreaterThan((await left.boundingBox()).x);
    const handle = right.locator('.dv-void-container.dv-draggable');
    await expect(handle).toBeVisible();
    await handle.dragTo(left.locator(area), { targetPosition: { x: 220, y: 155 } });
    const moved = await snapshot(page, [[note], [svg]]);
    expect((await right.boundingBox()).y).toBeLessThan((await left.boundingBox()).y);
    expect(await scope(page)).toBe(epoch);
    const states = [before, reordered, split, moved];
    expect(new Set(states.map(s => s.ref)).size).toBe(4);
    await moveByMenu(page, 'after');
    expect(await snapshot(page, [[svg, note]])).toEqual(before);
    save('panels.json', JSON.stringify({ ...identity, ...stamp(page), epoch, states }));
  } finally {
    await server.close();
  }
});

test('Studio restores the focused panel through history and a new document', async ({ page }, info) => {
  const { server, open, save, identity } = await serveWindows(info);
  try {
    const receiver = await observeDocuments(page, server);
    const first = await openPair(page, open);
    const epoch = await scope(page);
    await moveByMenu(page, 'before');
    const moved = await snapshot(page, [[note, svg]]);
    expect(moved.ref).not.toBe(first.ref);
    const committed = await readDocument(page);
    await page.goto(server.baseUrl + '/window-build.json');
    await page.goBack({ waitUntil: 'commit' });
    await expect(page.locator(ready)).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.aftLifecycle?.shown)).toEqual([false, true]);
    expect(await scope(page)).toBe(epoch);
    expect(await snapshot(page, [[note, svg]])).toEqual(moved);
    const restored = await readDocument(page);
    // Queue the console for the writer lease before the workbench unloads.
    const sender = await page.context().newPage();
    const consoleScope = await open(sender, 'console');
    await page.bringToFront();
    await page.reload();
    await expect(page.locator(ready)).toBeVisible();
    await expect(page.locator('.dv-active-group ' + area)).toBeFocused();
    expect(await snapshot(page, [[note, svg]])).toEqual(moved);
    const restart = await scope(page);
    expect(restart).toBeGreaterThan(epoch);
    expect(await page.evaluate(() => performance.getEntriesByType('navigation')[0].type)).toBe('reload');
    const restarted = await readDocument(page);
    await expect.poll(() => receiver.evaluate(() => window.departures)).toEqual([[epoch, true], [epoch, false]]);
    const hides = await receiver.evaluate(() => window.departures);
    await receiver.close();
    const documents = { committed, restored, restarted, hidden: [hides[0][1]], reloaded: [hides[1][1]] };
    const handoff = await reconcileWindows(page, sender, consoleScope, documents);
    const workflow_ref = await reviewHistory(page.context(), documents, save);
    save('history.json', JSON.stringify({ ...identity, ...stamp(page), epoch, restart, first, moved,
      documents, workflow_ref, handoff, scope_ids: ['workbench/' + epoch, 'workbench/' + restart, handoff.scope] }));
  } finally {
    await server.close();
  }
});

test('Studio follows a live client route and rejects a replay after reload', async ({ page }, info) => {
  await exerciseNavigation(page, info);
});

test('Studio moves a workspace handle inside a moved group, cancels and rejects a stale drop', async ({ page }, info) => {
  const { server, open, save, identity } = await serveWindows(info);
  try {
    const result = await exerciseHandle(page, open);
    save('handle.json', JSON.stringify({ ...identity, ...stamp(page), ...result }));
  } finally {
    await server.close();
  }
});
