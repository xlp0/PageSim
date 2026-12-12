import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import fc from 'fast-check';
import { startFakeProvider } from '../lib/fake-provider.mjs';
import { checkCases } from '../lib/properties.mjs';
import { withNode } from '../lib/stdio-node.mjs';

export const meta = {
  name: 'llm-stream',
  requires: ['TKN_NODE_BIN'],
  min_tests: 200,
};

const CANARY_SECRET = 'sk-canary-tkn13-never-leak-' + randomBytes(8).toString('hex');

function assertNoCanary(label, payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  assert.equal(text.includes(CANARY_SECRET), false, `Canary leaked in ${label}`);
}

export async function run({ paths, output }) {
  const { TKN_NODE_BIN: bin } = paths;
  const profile = await mkdtemp(join(output, 'llm-stream-'));
  const primary = await startFakeProvider();
  const backup = await startFakeProvider();
  const suiteLogs = [];
  let stderrObserved = '';
  let caseRes = null;

  try {
    // 1. Bootstrap node identity, plant canary secret, and register consented/unconsented profiles.
    await withNode(bin, profile, 'console', async (node) => {
      await node.call('identity.create', { node_name: 'llm-lab' });
      const exp = await node.call('identity.export_recovery', { passphrase: 'lab-passphrase-strong' });
      await node.call('identity.verify_recovery', { bundle: exp.bundle, passphrase: 'lab-passphrase-strong' });
      await node.open();

      const secReply = await node.call('llm.secret.set', { secret_ref: 'lab:canary', secret: CANARY_SECRET });
      assertNoCanary('llm.secret.set reply', secReply);
      assert.match(secReply.fingerprint, /^sha256:[0-9a-f]{16}$/);

      for (const [name, url, consented] of [
        ['primary', primary.url, true],
        ['backup', backup.url, true],
        ['unconsented', backup.url, false],
      ]) {
        const up = await node.call('llm.providers.upsert', {
          name,
          class: 'local',
          base_url: url,
          model: 'llama3.2',
          secret_ref: 'lab:canary',
          no_training: true,
        });
        assertNoCanary('llm.providers.upsert', up);
        if (consented) {
          const gr = await node.call('llm.consent.grant', { name });
          assertNoCanary('llm.consent.grant', gr);
          assert.equal(gr.consented, true);
        }
      }
      stderrObserved += node.stderr;
    });

    const schedules = fc.record({
      mode: fc.constantFrom('ok', 'fail_before_delta', 'drop_after_first_delta', 'unconsented', 'cancel'),
      chunks: fc.array(fc.stringMatching(/^[a-zA-Z0-9 ]{1,12}$/), { minLength: 1, maxLength: 4 }),
      prompt: fc.stringMatching(/^[a-zA-Z0-9 ?]{1,24}$/),
    });

    // 2. Run 200 generated fault schedules against the live stdio node + loopback fake providers.
    let lastFeedbackRef = null;
    await withNode(bin, profile, 'workbench', async (wb) => {
      await wb.open();

      caseRes = await checkCases(meta, schedules, async (sched) => {
          primary.resetRequests();
          backup.resetRequests();
          const events = [];

          if (sched.mode === 'ok') {
            primary.setConfig({ mode: 'ok', deltas: sched.chunks, delayMs: 0 });
            const { reply } = wb.start(
              'llm.chat',
              { provider: 'primary', messages: [{ role: 'user', content: sched.prompt }] },
              (ev) => {
                assertNoCanary('stream event', ev);
                events.push(ev);
              },
            );
            const val = await reply;
            assertNoCanary('terminal reply', val);
            assert.equal(val.provider, 'primary');
            assert.equal(val.event_count, events.length);
            for (let i = 0; i < events.length; i += 1) assert.equal(events[i].seq, i);
            assert.ok(typeof val.feedback_ref === 'string' && val.feedback_ref.startsWith('sha256:'));
            lastFeedbackRef = val.feedback_ref;
          } else if (sched.mode === 'fail_before_delta') {
            primary.setConfig({ mode: 'fail_before_delta', deltas: sched.chunks, delayMs: 0 });
            backup.setConfig({ mode: 'ok', deltas: sched.chunks, delayMs: 0 });
            const { reply } = wb.start(
              'llm.chat',
              { providers: ['primary', 'backup'], messages: [{ role: 'user', content: sched.prompt }] },
              (ev) => {
                assertNoCanary('failover event', ev);
                events.push(ev);
              },
            );
            const val = await reply;
            assertNoCanary('failover reply', val);
            assert.equal(val.provider, 'backup');
            assert.equal(val.event_count, events.length);
            const prog = events.filter((e) => e.kind === 'progress').map((e) => e.payload.provider);
            assert.deepEqual(prog, ['primary', 'backup']);
          } else if (sched.mode === 'drop_after_first_delta') {
            primary.setConfig({ mode: 'drop_after_first_delta', deltas: sched.chunks, delayMs: 0 });
            backup.setConfig({ mode: 'ok', deltas: ['never'], delayMs: 0 });
            const { reply } = wb.start(
              'llm.chat',
              { providers: ['primary', 'backup'], messages: [{ role: 'user', content: sched.prompt }] },
              (ev) => {
                assertNoCanary('drop event', ev);
                events.push(ev);
              },
            );
            await assert.rejects(reply, (err) => {
              assertNoCanary('drop error', err.message);
              return true;
            });
            assert.equal(backup.getRequests().length, 0, 'backup must receive zero requests after first delta');
          } else if (sched.mode === 'unconsented') {
            backup.setConfig({ mode: 'ok', deltas: sched.chunks, delayMs: 0 });
            const { reply } = wb.start(
              'llm.chat',
              { provider: 'unconsented', messages: [{ role: 'user', content: sched.prompt }] },
              (ev) => events.push(ev),
            );
            await assert.rejects(reply, /CapabilityDenied|denied/i);
            assert.equal(backup.getRequests().length, 0);
          } else if (sched.mode === 'cancel') {
            primary.setConfig({ mode: 'ok', deltas: ['c1', 'c2', 'c3', 'c4'], delayMs: 120 });
            let cancelSent = false;
            const call = wb.start(
              'llm.chat',
              { provider: 'primary', messages: [{ role: 'user', content: sched.prompt }] },
              (ev) => {
                assertNoCanary('cancel event', ev);
                events.push(ev);
                if (!cancelSent && ev.kind === 'data') {
                  cancelSent = true;
                  wb.call('stream.cancel', { id: call.id }).catch(() => {});
                }
              },
            );
            await assert.rejects(call.reply, (err) => {
              assertNoCanary('cancel error', err.message);
              return err.kind === 'Cancelled';
            });
          }
        },
      );
      suiteLogs.push(`fast-check seed=${caseRes.seed}`);

      stderrObserved += wb.stderr;
    });

    // 3. Fresh-session readback of committed feedback leaves fake provider request count unchanged.
    assert.ok(lastFeedbackRef, 'expected at least one committed feedback_ref');
    primary.resetRequests();
    backup.resetRequests();
    await withNode(bin, profile, 'workbench', async (fresh) => {
      await fresh.open();
      const card = await fresh.call('card.get', { hash: lastFeedbackRef });
      assertNoCanary('fresh card.get', card);
      assert.equal(card.hash, lastFeedbackRef);
      stderrObserved += fresh.stderr;
    });
    assert.equal(primary.getRequests().length, 0);
    assert.equal(backup.getRequests().length, 0);

    // Final canary assertion over all captured stderr and suite logs.
    assertNoCanary('node stderr', stderrObserved);
    assertNoCanary('suite logs', suiteLogs.join('\n'));
    return { tests: caseRes.tests + 1, skips: 0, seed: caseRes.seed };
  } finally {
    await primary.close();
    await backup.close();
    await rm(profile, { recursive: true, force: true });
  }
}
