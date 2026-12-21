import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { checkMethodTable } from '../lib/preflight.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, gatewayStream, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-examiner',
  requires: ['TKN_APP_BINARY', 'TKN_TEST_PICK_PATH'],
  min_tests: 12,
};

function decodeEventsText(events) {
  let out = '';
  for (const ev of events) {
    const b64 = ev?.params?.payload?.data;
    if (typeof b64 === 'string') out += Buffer.from(b64, 'base64').toString('utf8');
  }
  return out;
}

function assertSeqOrdered(events) {
  for (let i = 0; i < events.length; i++) {
    assert.equal(events[i]?.method, 'stream.event');
    assert.equal(events[i]?.params?.seq, i);
  }
}

async function waitPidDead(pid, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err?.code === 'ESRCH') return true;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return err?.code === 'ESRCH';
  }
}

export async function run({ paths, profile, output, baseline }) {
  const { TKN_APP_BINARY: binary, TKN_TEST_PICK_PATH: fixturesDir } = paths;
  const extraEnv = {};
  if (process.env.CLM_FORMAL_STRICT) extraEnv.CLM_FORMAL_STRICT = process.env.CLM_FORMAL_STRICT;

  return withApp({ binary, profile, output, pickPath: fixturesDir, extraEnv }, async ({ browser }) => {
    let tests = 0;
    await selectWindow(browser, 'console');
    checkMethodTable(await gateway(browser, 'node.methods'), baseline);
    tests++;

    await restoreOrCreate(browser, undefined, randomBytes(24).toString('base64url'));
    await selectWindow(browser, 'console');
    const initialWitnessCount = (await gateway(browser, 'exam.witnesses', { limit: 20 })).items.length;

    // Mount read-only fixtures directory via TKN-06 pick_folder test override.
    const token = await browser.executeAsync((done) => {
      window.__TAURI_INTERNALS__
        .invoke('plugin:clm|pick_folder', { purpose: 'mount.register' })
        .then(
          (t) => done({ ok: t }),
          (e) => done({ err: String(e) }),
        );
    });
    if (token.err || !token.ok) throw new Error('pick_folder failed: ' + JSON.stringify(token));
    const mounted = await gateway(browser, 'mount.register', { pick_token: token.ok });
    const mountHandle = mounted.mount_handle;
    assert.ok(typeof mountHandle === 'string' && mountHandle.length > 0, 'expected mount_handle: ' + JSON.stringify(mounted));
    tests++;

    // Probe all 5 runtimes under strict mode (must never report SkippedUnavailable).
    const probeRes = await gateway(browser, 'exam.probe', { strict: true });
    assert.equal(probeRes.probes.length, 5, JSON.stringify(probeRes));
    for (const p of probeRes.probes) {
      assert.equal(p.available, true, 'runtime unavailable: ' + JSON.stringify(p));
      assert.ok(p.version && p.version.length > 0, 'missing version: ' + JSON.stringify(p));
    }
    tests++;

    // Run all 5 examiner fixtures from the read-only mount and verify sealed witnesses + judgments.
    const expectedRuns = [
      { file: 'theorem_ok.lean', runtime: 'lean', cls: 'proof', verdict: 'unresolved' },
      { file: 'spec_ok.tla', runtime: 'tlaplus', cls: 'model_check', verdict: 'accept' },
      { file: 'script_ok.jl', runtime: 'julia', cls: 'numeric', verdict: 'accept' },
      { file: 'script_ok.py', runtime: 'python', cls: 'test', verdict: 'accept' },
      { file: 'module_ok.mjs', runtime: 'javascript', cls: 'test', verdict: 'accept' },
    ];
    const sealed = [];
    for (const item of expectedRuns) {
      const { frame, events } = await gatewayStream(browser, 'exam.run', {
        ref: { mount_handle: mountHandle, relative_path: item.file },
        strict: true,
      });
      assert.ok(!frame.error, item.file + ' failed: ' + JSON.stringify(frame));
      const val = frame.result.value;
      assertSeqOrdered(events);
      assert.equal(val.status, 'completed', JSON.stringify(val));
      assert.equal(val.runtime, item.runtime);
      assert.equal(val.judgment.evidence_class, item.cls, JSON.stringify(val.judgment));
      assert.equal(val.judgment.verdict, item.verdict, JSON.stringify(val.judgment));
      assert.ok(val.witness_card_hash && val.judgment_card_hash && val.judgment_handle);
      sealed.push(val);
      tests++;
    }

    // Console lists all 5 newly sealed judgments via exam.witnesses.
    const witnesses = await gateway(browser, 'exam.witnesses', { limit: 20 });
    assert.equal(witnesses.items.length, initialWitnessCount + sealed.length, JSON.stringify(witnesses));
    const witnessHandles = new Set(witnesses.items.map((item) => item.handle));
    for (const s of sealed) {
      assert.ok(witnessHandles.has(s.judgment_handle), `missing sealed witness ${s.judgment_handle}: ${JSON.stringify(witnesses)}`);
    }
    tests++;

    // Workbench holding card.read reads sealed judgment cards via handle.resolve + card.get,
    // is denied exam.witnesses, and cannot forge urn:vcard:judgment:* writes.
    await selectWindow(browser, 'workbench');
    try {
      await gateway(browser, 'session.open', { window: 'workbench' });
    } catch (err) {
      if (!/InvalidParams/i.test(String(err))) throw err;
    }
    const resolved = await gateway(browser, 'handle.resolve', { handle: sealed[0].judgment_handle });
    assert.equal(resolved.hash, sealed[0].judgment_card_hash);
    const jCard = await gateway(browser, 'card.get', { hash: sealed[0].judgment_card_hash });
    assert.ok(typeof jCard.content === 'string' && jCard.content.length > 0);
    await assert.rejects(gateway(browser, 'exam.witnesses', {}), /not allowed|CapabilityDenied|denied/i);
    await assert.rejects(
      gateway(browser, 'card.put', {
        content: Buffer.from('{}').toString('base64'),
        handle: 'urn:vcard:judgment:' + 'a'.repeat(64),
      }),
      /CapabilityDenied|denied/i,
    );
    tests++;

    // Back to console: unmounted raw filesystem path is refused before execution.
    await selectWindow(browser, 'console');
    const badPath = await gatewayStream(browser, 'exam.run', { ref: '/etc/hosts' });
    assert.ok(badPath.frame.error, 'raw host path must fail');
    assert.match(badPath.frame.error.message, /ScopeEscapeDenied|scope/i);
    tests++;

    // Cancel long-running process tree via stream.cancel; zero survivors and zero extra witness rows.
    const cancelRun = await gatewayStream(
      browser,
      'exam.run',
      { ref: { mount_handle: mountHandle, relative_path: 'wait_for_cancel.py' } },
      { cancelAfterNeedle: 'READY:' },
    );
    assert.ok(cancelRun.frame.error, 'cancelled run must return error frame');
    assert.match(cancelRun.frame.error.message, /Cancelled/i);
    const readyText = decodeEventsText(cancelRun.events);
    const match = readyText.match(/READY:(\d+)/);
    assert.ok(match, 'expected READY:<pid> in stream output: ' + JSON.stringify(readyText));
    const childPid = Number(match[1]);
    assert.equal(await waitPidDead(childPid, 3000), true, 'grandchild pid survived cancel: ' + childPid);
    const afterCancel = await gateway(browser, 'exam.witnesses', { limit: 20 });
    assert.equal(afterCancel.items.length, initialWitnessCount + sealed.length, 'cancelled run must not seal a witness row');
    tests++;

    // Unknown runtime probe fails closed.
    await assert.rejects(gateway(browser, 'exam.probe', { runtime: 'nonexistent_rt' }), /Invalid/i);
    tests++;

    return { tests, skips: 0 };
  });
}
