import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { address, treeIdentity } from './drag-build.js';
import { canonicalJson } from '../../js/harness/test-run-schema.js';

const scope = 'aft-spa';
const handle = 'mcard:docs/example.md';
const qualified = /^blake3:[a-f0-9]{64}$/;

async function readPlace(page, place, revision) {
  await expect(page.getByTestId('studio-navigation-surface')).toHaveAttribute('data-hydrated', 'true');
  await expect(page.getByTestId('nav-active-place')).toHaveText(place);
  await expect(page.getByTestId('nav-revision')).toHaveText(String(revision));
  const state = await page.evaluate(() => {
    const value = name => document.querySelector('[data-testid="nav-' + name + '"]').textContent;
    return {
      epoch: performance.timeOrigin, history: history.length, path: location.pathname + location.search,
      scope: document.querySelector('[data-testid="studio-navigation-surface"]').dataset.scopeId,
      place: value('active-place'), revision: Number(value('revision')),
      marking: JSON.parse(value('marking-json')), marking_ref: value('marking-hash'),
      receipt: value('receipt-ref'), handle: value('resolved-handle'), title: value('view-title'),
    };
  });
  expect(state.scope).toBe(scope);
  expect(state.marking_ref).toMatch(qualified);
  expect(state.marking[place]).toBe(1);
  expect(Object.values(state.marking).reduce((a, b) => a + b, 0)).toBe(1);
  if (revision) expect(state.receipt).toMatch(qualified);
  if (place === 'card') expect(state.handle).toBe(handle);
  return state;
}

// The test process starts a private loopback server. Persist only the public
// fixture bodies for this fixed navigation scope, never headers or cookies.
export async function exerciseNavigation(page, info) {
  const dir = process.env.TKN_SSR_BUILD_DIR;
  const origin = process.env.TKN_STUDIO_ORIGIN;
  if (!dir || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error('Local Studio SSR build required');
  const out = process.env.TKN_EVIDENCE_DIR || info.outputPath('evidence');
  fs.mkdirSync(out, { recursive: true });
  const save = (name, bytes) => {
    fs.writeFileSync(path.join(out, name), bytes);
    return address(bytes);
  };
  const { manifest } = treeIdentity(dir);
  const build_ref = save('hosted.json', manifest);
  const fixture = [];
  const log = async (url, method, body, response, status) => {
    const { pathname, search, origin: host } = new URL(url);
    expect(host).toBe(origin);
    expect(['/navigate', '/navigate/card', '/api/navigation']).toContain(pathname);
    expect(response.status()).toBe(status);
    const id = fixture.length;
    const payload = await response.body();
    fixture.push({
      path: pathname + search, method, status,
      request_ref: save('request-' + id, body),
      response_ref: save('response-' + id, payload),
    });
    return payload;
  };
  const record = response => {
    const req = response.request();
    return log(req.url(), req.method(), req.postDataBuffer() || Buffer.alloc(0), response, 200);
  };
  const api = () => page.waitForResponse(res => new URL(res.url()).pathname === '/api/navigation');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await record(await page.goto(origin + '/navigate?scope=' + scope));
  const start = await readPlace(page, 'library', 0);
  const states = [start];
  const fire = async (action, place, revision) => {
    const [res] = await Promise.all([api(), action()]);
    const reply = JSON.parse(await record(res));
    const state = await readPlace(page, place, revision);
    expect(reply.ok).toBe(true);
    expect(reply.projection.receiptHash).toBe(state.receipt);
    expect(reply.projection.markingHash).toBe(state.marking_ref);
    expect(state.epoch).toBe(start.epoch);
    states.push(state);
    return res.request().postDataBuffer();
  };
  const old = await fire(() => page.getByTestId('nav-link-help').press('Enter'), 'help', 1);
  await expect(page.getByTestId('nav-view-title')).toBeFocused();
  await fire(() => page.getByTestId('nav-link-card-intro').click(), 'card', 2);
  await fire(() => page.goBack(), 'help', 3);
  await fire(() => page.goForward(), 'card', 4);
  expect(states.map(row => row.history - start.history)).toEqual([0, 1, 2, 2, 2]);
  expect(states[3].path).toBe(states[1].path);
  expect(states[4].path).toBe(states[2].path);
  expect(new Set(states.map(row => row.receipt)).size).toBe(5);

  const [boot, document] = await Promise.all([api(), page.reload()]);
  await record(document);
  await record(boot);
  const cold = await readPlace(page, 'card', 4);
  expect(cold.epoch).toBeGreaterThan(start.epoch);
  expect(cold).toEqual({ ...states[4], epoch: cold.epoch });

  // Replay the original UI request after the old JS realm has been discarded.
  const endpoint = origin + '/api/navigation';
  const refused = await page.request.post(endpoint, { data: old, headers: { 'content-type': 'application/json' } });
  const denial = JSON.parse(await log(endpoint, 'POST', old, refused, 409));
  expect(denial).toMatchObject({ ok: false, reason: 'Stale navigation revision',
    projection: { revision: 4, markingHash: cold.marking_ref, receiptHash: cold.receipt } });
  expect(await readPlace(page, 'card', 4)).toEqual(cold);
  expect(errors).toEqual([]);
  const fixture_ref = save('responses.json', Buffer.from(canonicalJson({ schema: 'aft.ssr-navigation.v1', fixture })));
  save('navigation.json', Buffer.from(JSON.stringify({
    schema: 'aft.spa-navigation.v1', build_ref, fixture_ref, states, cold,
    scope_ids: [scope + '/' + start.epoch, scope + '/' + cold.epoch],
    observed_at: new Date().toISOString(), browser: page.context().browser().version(),
  })));
}
