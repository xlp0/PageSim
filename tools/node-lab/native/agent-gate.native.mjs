import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { checkMethodTable } from '../lib/preflight.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-agent-gate',
  requires: ['TKN_APP_BINARY'],
  min_tests: 6,
};

export async function run({ paths, profile, output, baseline }) {
  const { TKN_APP_BINARY: binary } = paths;

  return await withApp({ binary, profile, output }, async ({ browser }) => {
    let tests = 0;

    // 1. Preflight live method table against gateway-method-table.json baseline.
    await selectWindow(browser, 'console');
    checkMethodTable(await gateway(browser, 'node.methods'), baseline);
    tests++;

    // 2. Complete first-run custody flow so Console governance panels mount.
    await restoreOrCreate(browser, undefined, randomBytes(24).toString('base64url'));
    await selectWindow(browser, 'console');

    await browser.waitUntil(
      async () => {
        const text = await browser.execute(
          () => document.querySelector('[data-testid="agent-laya-badge"]')?.textContent ?? '',
        );
        return /Laya write gate active/i.test(text);
      },
      { timeout: 20000, timeoutMsg: 'Expected AgentGatePresenter to mount in Console' },
    );
    tests++;

    // 3. Commit an allowed initial note to establish a known target head H0.
    const targetHandle = 'urn:mcard:mcard:knowledge:note:native-gate-target';
    const initial = await gateway(browser, 'agent.propose_write', {
      target_handle: targetHandle,
      card_kind: 'knowledge:note',
      content: { title: 'Native Gate Target', body: 'Clean initial note content.', created_at: '2026-12-12T00:00:00Z' },
      decided_at: '2026-12-12T00:00:00Z',
    });
    assert.equal(initial.verdict, 'allow');
    const headBefore = (await gateway(browser, 'handle.resolve', { handle: targetHandle })).hash;
    assert.equal(headBefore, initial.committed_hash);
    tests++;

    // 4. Propose a denied write targeting the SAME handle (secret leak -> SecretPatternMatch).
    const denied = await gateway(browser, 'agent.propose_write', {
      target_handle: targetHandle,
      card_kind: 'knowledge:note',
      content: {
        title: 'Secret Leak Proposal',
        body: 'Leaked token ghp_0123456789abcdefghijklmnopqrstuvwxyz',
        created_at: '2026-12-12T00:01:00Z',
      },
      expected_previous: headBefore,
      decided_at: '2026-12-12T00:01:00Z',
    });
    assert.equal(denied.verdict, 'deny');
    assert.equal(denied.deny_reason, 'SecretPatternMatch');
    const headAfter = (await gateway(browser, 'handle.resolve', { handle: targetHandle })).hash;
    assert.equal(headAfter, headBefore, 'Denied agent write must leave target handle head unchanged');
    tests++;

    // 5. Refresh AgentGatePresenter in the packaged app and read the denied write & deny reason from the DOM.
    const refreshBtn = await browser.$('[data-testid="agent-refresh-verdicts-btn"]');
    await refreshBtn.click();
    await browser.waitUntil(
      async () => {
        const snapshot = await browser.execute(() => {
          const list = document.querySelector('[data-testid="agent-verdicts-list"]');
          return list ? list.textContent ?? '' : '';
        });
        return snapshot.includes('SecretPatternMatch') && snapshot.includes(targetHandle);
      },
      { timeout: 15000, timeoutMsg: 'Expected denied verdict and SecretPatternMatch reason in AgentGatePresenter' },
    );
    const renderedVerdicts = await browser.execute(
      () => document.querySelector('[data-testid="agent-verdicts-list"]')?.textContent ?? '',
    );
    assert.match(renderedVerdicts, /Deny/);
    assert.match(renderedVerdicts, /SecretPatternMatch/);
    assert.ok(renderedVerdicts.includes(targetHandle));
    tests++;

    // 6. Unload Jev module (`agent-continuation`): status shows paused copy while Laya still denies writes.
    await gateway(browser, 'module.unload', { module: 'agent-continuation' });
    const status = await gateway(browser, 'agent.continuation.status', {});
    assert.equal(status.status, 'SkippedUnavailable');
    assert.equal(status.laya_mandatory, true);

    const refreshStatusBtn = await browser.$('[data-testid="agent-refresh-status-btn"]');
    await refreshStatusBtn.click();
    await browser.waitUntil(
      async () => {
        const badge = await browser.execute(
          () => document.querySelector('[data-testid="agent-continuation-badge"]')?.textContent ?? '',
        );
        return badge.includes('Continuation paused; Laya write gate active');
      },
      { timeout: 15000, timeoutMsg: 'Expected Continuation paused; Laya write gate active after module.unload' },
    );

    const stillDenied = await gateway(browser, 'agent.propose_write', {
      target_handle: 'urn:mcard:key:after-unload',
      card_kind: 'knowledge:note',
      content: { title: 'After unload', body: 'Still gated by Laya', created_at: '2026-12-12T00:02:00Z' },
      delegated_handle_families: ['agent:all'],
    });
    assert.equal(stillDenied.verdict, 'deny');
    assert.equal(stillDenied.deny_reason, 'HandlePrefixDenied');
    tests++;

    return { tests, skips: 0 };
  });
}
