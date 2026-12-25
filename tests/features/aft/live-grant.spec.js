// AFT-11 attended recorder, Web L4 half of DoD-AFT-11-12. Started by scripts/ci/aft_checks/live_grant_host.py on
// the delegated linux-arm64 host, headed, with the operator at the desktop. The operator presses Activate and
// Use once and decides on the trusted review page the Studio server serves; this spec only observes. Without the
// /sys/fs/cgroup/clm-functions delegation it records toolchain_absent (memory_limit_unavailable) and seals nothing.
import { test, expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PLUGIN, delegation, grantRecord, readEvidence, replayMemoryChecks, selectEntry, settledPublication, settledUse, waitFor,
} from '../../../tools/node-lab/lib/aft-live-grant.mjs';
import { selectView } from '../../../tools/node-lab/lib/aft-parity-probe.mjs';

const { TKN_EVIDENCE_DIR: evidence, AFT_STUDIO_ORIGIN: origin, AFT_SESSION: token } = process.env;

async function card(page, hash) {
  return page.evaluate(async (h) => {
    const response = await fetch('/api/kernel/dispatch', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'MCardStudio-BFF' },
      body: JSON.stringify({ intent: { id: crypto.randomUUID(), kind: 'GatewayCardGet', params: { hash: h } } }),
    });
    const { events } = await response.json();
    const value = events?.[0]?.value;
    if (value?.hash !== h || typeof value.content !== 'string') throw new Error(`card ${h} unreadable`);
    return value.content;
  }, hash);
}

test('AFT-11 Web live grant activates codec.json.tape under operator consent', async ({ browser }) => {
  test.skip(!evidence || !origin || !token, 'needs AFT_STUDIO_ORIGIN, AFT_SESSION and TKN_EVIDENCE_DIR');
  const host = delegation();
  if (!host.ok) {
    mkdirSync(evidence, { recursive: true });
    writeFileSync(join(evidence, 'aft-11-live-grant-web.toolchain.json'),
      JSON.stringify({ status: 'toolchain_absent', detail: 'memory_limit_unavailable', host }, null, 2) + '\n');
    test.skip(true, 'toolchain_absent: memory_limit_unavailable');
  }
  test.setTimeout(45 * 60 * 1000);
  const memory = replayMemoryChecks();
  expect(memory.failed, memory.summary).toBe(0);
  expect(memory.passed).toBe(memory.cases.length);

  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.addCookies([{ name: 'studio_kernel', value: token, url: origin, httpOnly: true, sameSite: 'Strict' }]);
  const page = await context.newPage();
  await page.goto(origin);
  const restore = page.getByTestId('restore-dockview-btn');
  const ready = page.locator('#kenotic-shell[data-workbench-state="ready"]');
  await restore.or(ready).first().waitFor({ state: 'attached', timeout: 60000 });
  if (await restore.isVisible()) await restore.click();
  await ready.waitFor({ state: 'attached', timeout: 60000 });
  await waitFor(() => page.evaluate(selectView, { view: 'extensions' }), (r) => r?.found, 60000);
  await waitFor(() => page.evaluate(selectEntry, { id: PLUGIN }), Boolean, 60000);

  const read = () => page.evaluate(readEvidence);
  console.log(`OPERATOR: press Activate on ${PLUGIN}, then decide on the review page that opens (Decline is the default).`);
  const published = await waitFor(read, settledPublication);
  expect(published.outcome).toBe('installed');
  console.log('OPERATOR: press Use once next to the launcher evidence, then decide on the review page.');
  const used = await waitFor(read, settledUse(published.use_decisions.length));
  expect(used.use_decisions.length).toBeGreaterThan(published.use_decisions.length);

  const cards = {
    receipt: await card(page, published.receipt),
    decision: await card(page, published.decision_ref),
    request: await card(page, published.request_ref),
    uses: await Promise.all(used.use_decisions.map((hash) => card(page, hash))),
  };
  const record = { ...grantRecord({ host, surface: 'web', published, used, cards }), memory };
  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(evidence, 'aft-11-live-grant-web.json'), JSON.stringify(record, null, 2) + '\n');
  await context.close();
});
