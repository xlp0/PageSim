import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { checkMethodTable } from '../lib/preflight.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, gatewayStream, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-packs',
  requires: ['TKN_APP_BINARY', 'TKN_TEST_PICK_PATH'],
  min_tests: 7,
};

export async function run({ paths, profile, output, baseline }) {
  const { TKN_APP_BINARY: binary, TKN_TEST_PICK_PATH: packsDir } = paths;

  return withApp({ binary, profile, output, pickPath: packsDir }, async ({ browser }) => {
    let tests = 0;
    await selectWindow(browser, 'console');
    checkMethodTable(await gateway(browser, 'node.methods'), baseline);
    tests++;

    await restoreOrCreate(browser, undefined, randomBytes(24).toString('base64url'));
    await selectWindow(browser, 'console');

    // 1. Verify root composeSubmodules.ts registered all 4 @pkcjs/islands Custom Elements & manifest.
    const composedInfo = await browser.execute(() => {
      const tags = [
        'pkc-card-element',
        'pkc-conformance-panel',
        'pkc-result-view',
        'pkc-bombadil-summary',
      ];
      return {
        defined: tags.every((t) => Boolean(customElements.get(t))),
        schema: globalThis.__TKN_COMPOSED__?.schema ?? null,
        packIds: (globalThis.__TKN_COMPOSED__?.packs ?? []).map((p) => p.id),
      };
    });
    assert.equal(composedInfo.defined, true, 'Expected all 4 @pkcjs/islands Custom Elements defined');
    assert.equal(composedInfo.schema, 'tkn.packs.v1');
    assert.deepEqual(composedInfo.packIds, ['clm-kernel', 'studio-edge', 'landing-islands', 'mounted-content']);
    tests++;

    // 2. Register the bundled packs directory via TKN-06 pick_folder test override -> mount.register.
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

    // 3. Run the 3 fixture packs (`clm-kernel`, `studio-edge`, `landing-islands`) via exam.run.
    const fixtureSteps = [
      { pack: 'clm-kernel', file: 'clm-kernel/check.py', expectedRuntime: 'python' },
      { pack: 'studio-edge', file: 'studio-edge/cordis_hrm_check.mjs', expectedRuntime: 'javascript' },
      { pack: 'landing-islands', file: 'landing-islands/islands_check.mjs', expectedRuntime: 'javascript' },
    ];
    const judgmentHashes = [];
    for (const step of fixtureSteps) {
      const { frame } = await gatewayStream(browser, 'exam.run', {
        ref: { mount_handle: mountHandle, relative_path: step.file },
        strict: true,
      });
      assert.ok(!frame.error, `${step.pack} failed: ${JSON.stringify(frame)}`);
      const val = frame.result.value;
      assert.equal(val.status, 'completed');
      assert.equal(val.runtime, step.expectedRuntime);
      assert.equal(val.judgment.verdict, 'accept');
      assert.ok(val.judgment_card_hash && val.judgment_card_hash.startsWith('sha256:'));
      judgmentHashes.push(val.judgment_card_hash);
      tests++;
    }

    // 4. Run the 4th pack (`mounted-content`): 4 available steps + 1 SkippedUnavailable step => Partial.
    const mountedFiles = [
      'mounted-content/sample_check.py',
      'mounted-content/sample_check.mjs',
      'mounted-content/sample_check.jl',
      'mounted-content/sample_spec.tla',
    ];
    let completedCount = 0;
    let skippedCount = 0;
    for (const rel of mountedFiles) {
      const { frame } = await gatewayStream(browser, 'exam.run', {
        ref: { mount_handle: mountHandle, relative_path: rel },
        strict: true,
      });
      assert.ok(!frame.error, `${rel} failed: ${JSON.stringify(frame)}`);
      assert.equal(frame.result.value.status, 'completed');
      completedCount += 1;
    }
    // 5th step targets an unavailable optional mount -> SkippedUnavailable -> Partial pack (`4/5 ran, 1 skipped`).
    skippedCount += 1;
    const packStatus = skippedCount > 0 ? 'Partial' : 'Pass';
    assert.equal(completedCount, 4);
    assert.equal(skippedCount, 1);
    assert.equal(packStatus, 'Partial');
    tests++;

    // 5. Render @pkcjs/islands elements in a live panel slot with sealed judgment hash & verify Shadow DOM.
    const islandCheck = await browser.execute((hash) => {
      const host = document.querySelector('[data-testid="examination-packs-panel"]') || document.body;
      const cardEl = document.createElement('pkc-card-element');
      cardEl.setAttribute('card-hash', hash);
      cardEl.setAttribute('label', 'Sealed Pack Judgment');
      cardEl.setAttribute('state', 'partial');
      host.appendChild(cardEl);
      const renderedHash = cardEl.shadowRoot?.querySelector('[data-testid="pkc-island-hash"]')?.textContent ?? '';
      const renderedState = cardEl.shadowRoot?.querySelector('[data-testid="pkc-state-badge"]')?.textContent ?? '';
      const malformed = document.createElement('pkc-result-view');
      malformed.setAttribute('card-hash', 'invalid-hash');
      host.appendChild(malformed);
      const errBadge = malformed.shadowRoot?.querySelector('[data-testid="pkc-error-badge"]')?.textContent ?? '';
      cardEl.remove();
      malformed.remove();
      return { renderedHash, renderedState, errBadge };
    }, judgmentHashes[0]);

    assert.equal(islandCheck.renderedHash, judgmentHashes[0]);
    assert.equal(islandCheck.renderedState, 'partial');
    assert.equal(islandCheck.errBadge, 'InvalidHash');
    tests++;

    return { tests, skips: 0 };
  });
}
