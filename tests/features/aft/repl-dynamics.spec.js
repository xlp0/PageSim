import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { TKN_EVIDENCE_DIR: evidence, AFT_STUDIO_ORIGIN: origin, AFT_SESSION: token,
  AFT_SLOW_REF: slow, AFT_PROOF_REF: proof } = process.env;

function check(trace, id) {
  const { start, terminal } = trace;
  if (!id || !start || !terminal || start.request_id !== id || terminal.request_id !== id
    || start.sequence !== 0 || start.outcome !== 'started' || start.live_children !== 1 || start.live_streams !== 2
    || terminal.sequence !== 1 || terminal.outcome !== 'cancelled' || terminal.live_children !== 0
    || terminal.live_streams !== 0 || !trace.start_ref || terminal.start_ref !== trace.start_ref
    || !trace.terminal_ref || trace.terminal_ref === trace.start_ref
    || ['session_ref', 'source_ref', 'run_id', 'step_ref'].some(k => !start[k] || start[k] !== terminal[k]))
    throw new Error('Unverified examiner cleanup');
}

function traceFor(id) {
  const folder = join(evidence, 'owner');
  return readdirSync(folder).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(folder, f))))
    .find(t => t.start.request_id === id);
}

if (evidence && origin) test('AFT-03 owner reaps both explicit cancellation and page unload', async ({ browser }) => {
  test.setTimeout(90000);
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addCookies([{ name: 'studio_kernel', value: token, url: origin, httpOnly: true, sameSite: 'Strict' }]);
  const probe = await context.request.post(origin + '/api/kernel/dispatch', {
    headers: { Origin: origin, 'X-Requested-With': 'MCardStudio-BFF' },
    data: { intent: { id: 'check', kind: 'GatewayCardGet', params: { hash: proof } } },
  });
  if (!probe.ok()) console.log('Preflight', probe.status(), (await probe.text()).slice(0,120));
  expect(probe.ok()).toBe(true);
  const observed = {};
  try {
    for (const action of ['accept', 'cancel', 'unload']) {
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.on('pageerror', err => console.error('Studio:', err.message.slice(0, 180)));
      let submissions = 0;
      page.on('request', req => {
        if (req.url().endsWith('/api/kernel/dispatch') && req.postDataJSON()?.stream) submissions++;
      });
      await page.goto(origin);
      const restore = page.getByTestId('restore-dockview-btn');
      const ready = page.locator('#kenotic-shell[data-workbench-state="ready"]');
      await restore.or(ready).first().waitFor({ state: 'attached' });
      if (await restore.isVisible()) await restore.click();
      await ready.waitFor({ state: 'attached' });
      if (!await page.locator('.dockview-bottom-header').count()) await page.keyboard.press('Control+Backquote');
      const panel = page.getByRole('region', { name: 'Lean console' });
      await panel.getByLabel('Source card').fill(action === 'accept' ? proof : slow);
      const reply = page.waitForResponse(r => r.url().endsWith('/api/kernel/dispatch') && r.request().postDataJSON()?.stream);
      await panel.getByRole('button', { name: /Check/ }).click();
      const response = await reply;

      expect(response.status()).toBe(200);
      const id = await response.headerValue('x-kernel-request');
      expect(id).toBeTruthy();
      if (action === 'accept') {
        await expect(panel).toHaveAttribute('data-state', 'accepted', { timeout: 15000 });
        observed.accept = id;
        await page.close();
        continue;
      }
      await expect(panel).toHaveAttribute('data-state', 'streaming', { timeout: 15000 });
      if (action === 'cancel') await panel.getByRole('button', { name: /Cancel/ }).click();
      else await page.goto('about:blank');
      await expect.poll(() => !!traceFor(id), { timeout: 22000 }).toBe(true);
      const trace = traceFor(id);
      check(trace, id);
      expect(submissions).toBe(1);
      expect(() => check({ ...trace, terminal: { ...trace.terminal, live_children: 1 } }, id)).toThrow();
      expect(() => check({ ...trace, terminal: null }, id)).toThrow();
      expect(() => check(trace, id + '-stale')).toThrow();
      observed[action] = id;
      await page.close();
    }
    expect(readdirSync(join(evidence, 'owner')).filter(f => f.endsWith('.json'))).toHaveLength(2);
    writeFileSync(join(evidence, 'browser.json'), JSON.stringify(observed), { flag: 'wx' });
  } finally { await context.close(); }
});
