import { expect } from '@playwright/test';
import { layout } from './studio-windows.js';
import { address } from './drag-build.js';

const original = 'workspace/mcard/image/sample.svg';
const moved = 'workspace/mcard/sample.svg';
const cancelled = 'workspace/sample.svg';
const key = path => path.replaceAll('/', ':');
const svg = 'assets:mcard:image:sample.svg';
const panel = '.panel-handle-move';
const group = '.dv-groupview';
const content = '.dv-content-container';
const testId = (page, suffix) => page.getByTestId('workbench-relocate-' + suffix);

// Read the actual detached kernel database. No injected VFS, renderer or test writer.
async function collection(page) {
  const state = await page.evaluate(async () => {
    const request = q => new Promise((resolve, reject) => {
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
    const name = 'mcard-studio-workspace-gset';
    if (!(await indexedDB.databases()).some(db => db.name === name)) return null;
    const db = await request(indexedDB.open(name));
    try {
      const tx = db.transaction(['handle_registry', 'transitions', 'card'], 'readonly');
      const [heads, events] = await Promise.all(['handle_registry', 'transitions'].map(
        store => request(tx.objectStore(store).getAll())));
      const bindings = heads.filter(row => row.handle.startsWith('workspace:'));
      if (bindings.length !== 1) return null;
      const [{ handle, currentHash, qualifiedHead }] = bindings;
      const card = await request(tx.objectStore('card').get(currentHash));
      const steps = events.filter(e => [e.handle, e.toHandle].some(h => h?.includes('workspace/')))
        .map(e => ({ kind: e.kind, source: e.handle, target: e.toHandle, from: e.from, to: e.to,
          seq: e.__clmEventSeq, transition: 'blake3:' + e.__clmHashHex })).sort((a, b) => a.seq - b.seq);
      const blobs = await Promise.all(steps.map(step => request(tx.objectStore('card').get(step.transition.slice(7)))));
      const state = JSON.parse(localStorage.getItem('clm:workbench:v2'));
      if (!state) return null;
      return { handle, qualifiedHead: qualifiedHead ?? 'blake3:' + currentHash, steps,
        blobs: [card, ...blobs].map(item => Array.from(item.content)),
        panels: state.panels.map(({ id, target }) => ({ id, target })), active: state.active };
    } finally { db.close(); }
  });
  if (!state) return null;
  const { blobs, ...record } = state;
  const [content, ...receipts] = blobs.map(bytes => address(Buffer.from(bytes)));
  expect(receipts).toEqual(record.steps.map(step => step.transition));
  return { ...record, content, blobs: blobs.map(bytes => Buffer.from(bytes).toString('base64')) };
}

async function check(page, path, count) {
  const active = page.locator('.dv-active-group');
  await expect(active.locator(panel)).toHaveCount(1);
  await expect(page.locator('.dv-tab')).toHaveCount(2);
  await expect.poll(async () => {
    const row = await collection(page);
    return [row?.handle, row?.steps.length, row?.panels.find(p => p.id === row.active)?.target];
  }).toEqual([key(path), count, key(path)]);
  const record = await collection(page);
  expect(record.content).toEqual(record.qualifiedHead);
  expect(record.active).toEqual(key(original));
  expect(record.panels.map(p => p.id).sort()).toEqual([svg, key(original)]);
  return { layout: await layout(page), record };
}

async function prepare(page, path, target) {
  const toggle = page.locator(panel + ' > button');
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  await expect(testId(page, 'from')).toHaveValue(path);
  await testId(page, 'to').selectOption(target);
}

async function startDrag(page) {
  const source = testId(page, 'drag-item');
  const target = testId(page, 'button');
  await source.hover();
  const box = await target.boundingBox();
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
  await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2);
}

async function watch(page) {
  await page.evaluate(() => {
    window.observedDrags = [];
    for (const type of ['dragstart', 'drop', 'dragend']) document.addEventListener(type, event => {
      if (!event.target.closest('.panel-handle-move') || !event.isTrusted) return;
      const token = event.dataTransfer.getData('application/x-pkc-workbench-move');
      window.observedDrags.push({ type, token, effect: event.dataTransfer.dropEffect });
    });
  });
}

export async function exerciseHandle(page, open) {
  const api = [];
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) api.push(request.url()); });
  const epoch = await open(page, 'workbench');
  await page.getByTestId('card-action-fork').click();
  const initial = await check(page, original, 1);
  const area = page.locator(content).first();
  const bounds = await area.boundingBox();
  await page.locator('.dv-active-tab').dragTo(area, { targetPosition: { x: bounds.width - 15, y: bounds.height / 2 } });
  const card = page.locator(group).filter({ has: page.locator(panel) });
  const asset = page.locator(group).filter({ has: page.getByTestId('card-action-fork') });
  await expect.poll(async () => (await card.boundingBox()).x - (await asset.boundingBox()).x).toBeGreaterThan(0);
  await expect.poll(async () => (await layout(page)).ref).not.toEqual(initial.layout.ref);
  const split = await check(page, original, 1);
  expect(split.record).toEqual(initial.record);
  await card.locator('.dv-void-container.dv-draggable').dragTo(asset.locator(content), { targetPosition: { x: 220, y: 155 } });
  await expect.poll(async () => (await asset.boundingBox()).y - (await card.boundingBox()).y).toBeGreaterThan(0);
  await expect.poll(async () => (await layout(page)).ref).not.toEqual(split.layout.ref);
  const positioned = await check(page, original, 1);
  expect(positioned.record).toEqual(split.record);
  await watch(page);
  await prepare(page, original, moved);
  await startDrag(page);
  const preview = await check(page, original, 1);
  expect(preview).toEqual(positioned);
  await page.mouse.up();
  const committed = await check(page, moved, 2);
  expect(committed.layout).toEqual(positioned.layout);
  await prepare(page, moved, cancelled);
  await startDrag(page);
  const second = await check(page, moved, 2);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  const aborted = await check(page, moved, 2);
  await expect.poll(() => page.evaluate(() => window.observedDrags.length)).toBe(5);
  const events = await page.evaluate(() => window.observedDrags);
  expect(events.map(e => e.type)).toEqual(['dragstart', 'drop', 'dragend', 'dragstart', 'dragend']);
  expect(events[0].token).toBeTruthy();
  expect(events[1].token).toBe(events[0].token);
  expect(events[3].token).toBeTruthy();
  expect(events[3].token).not.toEqual(events[0].token);
  const response = await page.reload();
  expect(response.ok()).toBe(true);
  await expect(page.locator('#kenotic-shell[data-workbench-state="ready"]')).toBeVisible();
  const restart = 'workbench/' + await page.evaluate(() => performance.timeOrigin);
  expect(restart).not.toBe(epoch);
  const restored = await check(page, moved, 2);
  await prepare(page, moved, cancelled);
  const rejected = await testId(page, 'drop-target').evaluate((el, token) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('application/x-pkc-workbench-move', token);
    return !el.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
  }, events[3].token);
  expect(rejected).toBe(true);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const stale = await check(page, moved, 2);
  for (const state of [second, aborted, restored, stale]) expect(state).toEqual(committed);
  expect(api).toEqual([]);
  const states = { initial, split, positioned, preview, committed, second, aborted, restored, stale };
  const blobs = committed.record.blobs;
  for (const state of Object.values(states)) delete state.record.blobs;
  return { epoch, restart, api, rejected, gestures: events.map(e => e.type), states, blobs };
}
