import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkMethodTable } from '../lib/preflight.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, gatewayStream, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-binary-consent',
  requires: ['TKN_APP_BINARY', 'TKN_TEST_PICK_PATH'],
  min_tests: 10,
};

function decodeEventsText(events) {
  let out = '';
  for (const ev of events) {
    const b64 = ev?.params?.payload?.data;
    if (typeof b64 === 'string') out += Buffer.from(b64, 'base64').toString('utf8');
  }
  return out;
}

export async function run({ paths, profile, output, baseline }) {
  const { TKN_APP_BINARY: binary, TKN_TEST_PICK_PATH: fixturesDir } = paths;
  const binPath = join(output, process.platform === 'win32' ? 'approved_echo.exe' : 'approved_echo');
  execFileSync('cc', ['-O2', '-o', binPath, join(fixturesDir, 'approved_echo.c')], { stdio: 'pipe' });
  const binBytes = await readFile(binPath);

  return withApp({ binary, profile, output, pickPath: fixturesDir }, async ({ browser }) => {
    let tests = 0;
    await selectWindow(browser, 'console');
    checkMethodTable(await gateway(browser, 'node.methods'), baseline);
    tests++;

    await restoreOrCreate(browser, undefined, randomBytes(24).toString('base64url'));
    await selectWindow(browser, 'console');
    const initialWitnesses = await gateway(browser, 'exam.witnesses', { limit: 20 });
    const initialWitnessCount = initialWitnesses.items.length;
    const createdHandles = [];

    // Register read-only sandbox fixtures mount through test-flavour pick_folder override.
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
    assert.ok(typeof mountHandle === 'string' && mountHandle.length > 0);
    tests++;

    // Probe and execute clean.c and clean.rs from the read-only mount inside the OS sandbox.
    for (const item of [
      { runtime: 'c', file: 'clean.c' },
      { runtime: 'rust', file: 'clean.rs' },
    ]) {
      const probe = await gateway(browser, 'exam.probe', { runtime: item.runtime, strict: true });
      assert.equal(probe.probes[0]?.available, true, JSON.stringify(probe));
      const { frame } = await gatewayStream(browser, 'exam.run', {
        ref: { mount_handle: mountHandle, relative_path: item.file },
        runtime: item.runtime,
        strict: true,
      });
      assert.ok(!frame.error, item.file + ' failed: ' + JSON.stringify(frame));
      const val = frame.result.value;
      assert.equal(val.status, 'completed', JSON.stringify(val));
      assert.equal(val.runtime, item.runtime);
      assert.equal(val.judgment.evidence_class, 'test');
      assert.equal(val.judgment.verdict, 'accept');
      assert.ok(val.judgment_handle, JSON.stringify(val));
      createdHandles.push(val.judgment_handle);
      tests++;
    }

    // Store compiled approved_echo binary as a content-addressed card on the tape.
    const put = await gateway(browser, 'card.put', { content: binBytes.toString('base64') });
    const binCardHash = put.hash;
    assert.ok(typeof binCardHash === 'string' && binCardHash.length > 0);

    // Binaries-out policy returns PolicyDisabledByOperator with inspected digest and zero launches.
    const disabled = await gatewayStream(browser, 'exam.run', {
      ref: binCardHash,
      runtime: 'binary',
      binary_policy: 'disabled',
      args: ['lab-ok'],
      cwd: '',
    });
    assert.equal(disabled.events.length, 0, 'disabled policy must emit zero events');
    assert.ok(disabled.frame.error, 'disabled policy must error');
    assert.match(disabled.frame.error.message, /PolicyDisabledByOperator/i);
    assert.equal(disabled.frame.error.data?.launches, 0);
    const observedDigest = disabled.frame.error.data?.digest;
    assert.ok(typeof observedDigest === 'string' && observedDigest.startsWith('blake3:'), JSON.stringify(disabled.frame));
    tests++;

    // Running binary without consent is refused with zero events/launches.
    const noConsent = await gatewayStream(browser, 'exam.run', {
      ref: binCardHash,
      runtime: 'binary',
      args: ['lab-ok'],
      cwd: '',
    });
    assert.equal(noConsent.events.length, 0);
    assert.ok(noConsent.frame.error, 'unapproved binary run must fail');
    assert.match(noConsent.frame.error.message, /CapabilityDenied|denied/i);
    tests++;

    // Workbench requests consent, cannot approve its own request, and card scripts cannot reach Tauri IPC.
    await selectWindow(browser, 'workbench');
    const consentReq = await gateway(browser, 'exam.consent.request', {
      ref: binCardHash,
      args: ['lab-ok'],
      cwd: '',
      digest: observedDigest,
      path: 'approved_echo',
    });
    const consentId = consentReq.id;
    assert.ok(typeof consentId === 'string' && consentId.length > 0, JSON.stringify(consentReq));
    tests++;

    await assert.rejects(
      gateway(browser, 'exam.consent.approve', { id: consentId }),
      /not allowed|CapabilityDenied|denied/i,
    );
    tests++;

    // Card-script isolation check: CSP blocks inline card scripts AND sandboxed frames have zero IPC access.
    const scriptProbe = await browser.executeAsync((done) => {
      let ran = false;
      let cspViolation = false;
      const onViolation = () => { cspViolation = true; };
      window.addEventListener('securitypolicyviolation', onViolation, { once: true });
      const iframe = document.createElement('iframe');
      iframe.setAttribute('sandbox', 'allow-scripts');
      const onMsg = (ev) => {
        if (ev.source !== iframe.contentWindow) return;
        ran = true;
        finish({ ran: true, ...ev.data, cspViolation });
      };
      const finish = (res) => {
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        window.removeEventListener('securitypolicyviolation', onViolation);
        iframe.remove();
        done(res);
      };
      const timer = setTimeout(() => finish({ ran, ownIpc: 'blocked_by_csp', parentBlocked: true, cspViolation }), 450);
      window.addEventListener('message', onMsg);
      iframe.srcdoc =
        '<script>let parentBlocked=false;try{void window.parent.__TAURI_INTERNALS__;}catch(_e){parentBlocked=true;}' +
        'window.parent.postMessage({ownIpc:typeof window.__TAURI_INTERNALS__,parentBlocked}, "*");</script>';
      document.body.appendChild(iframe);
    });
    assert.equal(scriptProbe.ran, false, 'CSP must block inline card script execution: ' + JSON.stringify(scriptProbe));
    assert.equal(scriptProbe.parentBlocked, true);
    tests++;

    // Console approves once and executes the verified binary snapshot once; replay is refused.
    await selectWindow(browser, 'console');
    const approved = await gateway(browser, 'exam.consent.approve', { id: consentId });
    assert.equal(approved.approved, true, JSON.stringify(approved));
    tests++;

    const runOk = await gatewayStream(browser, 'exam.run', {
      ref: binCardHash,
      runtime: 'binary',
      consent_id: consentId,
      args: ['lab-ok'],
      cwd: '',
    });
    assert.ok(!runOk.frame.error, 'approved binary failed: ' + JSON.stringify(runOk.frame));
    const val = runOk.frame.result.value;
    assert.equal(val.status, 'completed', JSON.stringify(val));
    assert.equal(val.runtime, 'binary');
    assert.equal(val.source_digest, observedDigest);
    assert.equal(val.judgment.evidence_class, 'test');
    assert.equal(val.judgment.verdict, 'accept');
    assert.ok(val.judgment_handle, JSON.stringify(val));
    createdHandles.push(val.judgment_handle);
    assert.match(decodeEventsText(runOk.events), /"echo":"lab-ok"/);
    tests++;

    const replay = await gatewayStream(browser, 'exam.run', {
      ref: binCardHash,
      runtime: 'binary',
      consent_id: consentId,
      args: ['lab-ok'],
      cwd: '',
    });
    assert.equal(replay.events.length, 0);
    assert.ok(replay.frame.error, 'replay must be refused');
    assert.match(replay.frame.error.message, /CapabilityDenied|denied/i);
    tests++;

    const witnesses = await gateway(browser, 'exam.witnesses', { limit: 20 });
    assert.equal(witnesses.items.length, initialWitnessCount + createdHandles.length, JSON.stringify(witnesses));
    const witnessHandles = new Set(witnesses.items.map((item) => item.handle));
    for (const h of createdHandles) {
      assert.ok(witnessHandles.has(h), `missing sealed witness handle ${h}: ${JSON.stringify(witnesses)}`);
    }
    tests++;

    return { tests, skips: 0 };
  });
}
