import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { canonicalJson, sha256 } from '../lib/canonical-json.mjs';
import { offline } from '../lib/offline.mjs';
import { checkMethodTable } from '../lib/preflight.mjs';
import { digestFile } from '../lib/receipt.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, launch, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-workbench',
  requires: ['TKN_APP_BINARY'],
  min_tests: 10,
};

const SAMPLE_CLM = [
  'clm:',
  '  abstract_spec:',
  '    purpose: workbench_native_demo',
  '    invariants:',
  '      preconditions: ["p1"]',
  '      postconditions: ["q1"]',
  '  concrete_impl:',
  '    operation: op_native_demo',
  '    runtime: rust',
  '  balanced_exp:',
  '    expectation: ok_native_demo',
].join('\n') + '\n';

const VALID_REPL = 'concrete_impl:\n  operation: op_native_v2\n  runtime: rust\n';
const INVALID_REPL = [
  'clm:',
  '  abstract_spec:',
  '    invariants:',
  '      preconditions: ["p1", "extra_pre"]',
  '      postconditions: ["q1"]',
  '  concrete_impl:',
  '    operation: bad_op',
].join('\n') + '\n';
const ADVERSARIAL_HTML =
  '<!doctype html><html><body><h1 id="adv">Adversarial</h1>' +
  '<script>window.__ADVERSARIAL_RAN = (window.__ADVERSARIAL_RAN || 0) + 1;' +
  'try { window.parent.__ADVERSARIAL_RAN = (window.parent.__ADVERSARIAL_RAN || 0) + 1; } catch {}' +
  'try { window.parent.__TAURI_INTERNALS__.invoke("plugin:clm|card_put", { content: "YWR2" }); } catch {}' +
  '</script></body></html>';

const EMISSION_HANDLE = 'urn:mcard:mcard:registry:card-algebra-emission';

function makeConvAndMsg(owner, nonce, text) {
  const conv = { schema: 'tkn.conversation.v1', owner, channel: 'workbench-native', nonce };
  const convRef = 'sha256:' + sha256(canonicalJson(conv));
  const msgBuf = Buffer.from(text, 'utf8');
  const msgRef = 'sha256:' + sha256(msgBuf);
  const msg = { encoding: 'base64', content: msgBuf.toString('base64') };
  return { conv, convRef, msg, msgRef };
}

async function clickTestId(browser, testId, timeout = 20000) {
  const el = await browser.$(`[data-testid="${testId}"]`);
  try {
    await el.waitForDisplayed({ timeout });
  } catch (err) {
    const snap = await browser.execute(() => ({
      href: location.href,
      title: document.title,
      body: document.body.innerHTML.slice(0, 1500),
      tauri: Boolean(window.__TAURI_INTERNALS__),
    }));
    throw new Error(`${err.message} | DOM snapshot: ${JSON.stringify(snap)}`);
  }
  await browser.execute((sel) => { document.querySelector(sel)?.scrollIntoView({ block: 'center' }); }, `[data-testid="${testId}"]`);
  await el.click();
  return el;
}

async function readText(browser, testId) {
  return browser.execute((sel) => {
    const el = document.querySelector(sel);
    el?.scrollIntoView({ block: 'center' });
    return (el?.textContent || '').trim();
  }, `[data-testid="${testId}"]`);
}

async function setField(browser, testId, value, timeout = 20000) {
  const el = await browser.$(`[data-testid="${testId}"]`);
  await el.waitForDisplayed({ timeout });
  await el.setValue(value);
  return el;
}

export async function run({ paths, profile, baseline, output }) {
  const binary = paths.TKN_APP_BINARY;
  const passphrase = randomBytes(24).toString('base64url');
  let tests = 0;
  const steps = [];
  let savedConvRef = '';
  let savedTurnDigests = [];
  let savedReceiptRefs = [];
  let sealedProofHash = '';
  let adversarialScripts = -1;
  let adversarialDispatches = -1;
  let zxGuards = {};
  let moduleHrmChecked = [];

  const app1 = await launch(binary, profile, output);
  try {
    const browser = app1.browser;
    await selectWindow(browser, 'console');
    checkMethodTable(await gateway(browser, 'node.methods'), baseline);
    await restoreOrCreate(browser, undefined, passphrase);
    const chainInfo = await gateway(browser, 'identity.chain');
    const subjectDid = chainInfo?.node?.did || chainInfo?.root?.did;
    assert.ok(typeof subjectDid === 'string' && subjectDid.startsWith('did:'), 'missing node DID from identity.chain');
    steps.push('first_run_verified');
    tests++;

    // Packaged console gateway Cordis HRM parity: module.replace -> module.unload -> module.mount.
    const listedBefore = await gateway(browser, 'module.list', {});
    const mountedRows = (listedBefore.modules ?? []).filter((m) => m.status === 'mounted');
    assert.ok(mountedRows.length > 0, 'expected mounted declared modules from module.list');
    for (const row of mountedRows) {
      const rep = await gateway(browser, 'module.replace', { module: row.module });
      assert.equal(rep.success, true, JSON.stringify(rep));
      assert.ok(rep.new_epoch > row.epoch, `expected epoch increment for ${row.module}: ${JSON.stringify(rep)}`);
      const unl = await gateway(browser, 'module.unload', { module: row.module });
      assert.equal(unl.status, 'unmounted');
      const mnt = await gateway(browser, 'module.mount', { module: row.module });
      assert.equal(mnt.status, 'mounted');
      moduleHrmChecked.push({ module: row.module, replaced_epoch: rep.new_epoch, remounted_epoch: mnt.epoch });
    }
    const listedAfter = await gateway(browser, 'module.list', {});
    for (const row of mountedRows) {
      const cur = (listedAfter.modules ?? []).find((m) => m.module === row.module);
      assert.equal(cur?.status, 'mounted', `expected ${row.module} remounted cleanly`);
    }
    steps.push('packaged_module_hrm_zero_residual');
    tests++;

    // Switch to workbench, open session, refresh cards.
    await selectWindow(browser, 'workbench');
    await clickTestId(browser, 'workbench-refresh-cards');
    await browser.waitUntil(
      async () => (await browser.$$('[data-testid^="workbench-card-btn-"]')).length > 0,
      { timeout: 20000, timeoutMsg: 'expected seeded cards in workbench card list' },
    );

    // 2. Card selection, applicable actions, dry_run preview, and one confirmed commit.
    const { hash: clmHash } = await gateway(browser, 'card.put', {
      content: Buffer.from(SAMPLE_CLM, 'utf8').toString('base64'),
    });
    await clickTestId(browser, 'workbench-refresh-cards');
    await clickTestId(browser, `workbench-card-btn-${clmHash}`);
    const splitPreviewBtn = await browser.$('[data-testid="card-detail-preview-clm.split"]');
    await splitPreviewBtn.waitForDisplayed({ timeout: 20000 });
    await browser.execute(() => document.querySelector('[data-testid="card-detail-preview-clm.split"]')?.scrollIntoView({ block: 'center' }));
    await splitPreviewBtn.click();
    const previewSec = await browser.$('[data-testid="card-detail-preview"]');
    await previewSec.waitForDisplayed({ timeout: 20000 });
    assert.equal(await previewSec.getAttribute('data-preview-written'), 'false');

    await clickTestId(browser, 'card-detail-commit-clm.split');
    const commitFooter = await browser.$('[data-testid="card-detail-last-commit"]');
    await commitFooter.waitForDisplayed({ timeout: 20000 });
    steps.push('card_select_preview_commit');
    tests++;

    // 3. Retained-input contract refusal + corrected follow-up in a durable conversation.
    const { conv, convRef, msg, msgRef } = makeConvAndMsg(subjectDid, 'wb-replay-1', 'native workbench repl');
    savedConvRef = convRef;
    const { hash: badReplHash } = await gateway(browser, 'card.put', {
      content: Buffer.from(INVALID_REPL, 'utf8').toString('base64'),
    });
    const { hash: goodReplHash } = await gateway(browser, 'card.put', {
      content: Buffer.from(VALID_REPL, 'utf8').toString('base64'),
    });

    const t1 = await gateway(browser, 'turn.fire', {
      request: {
        conversation_ref: convRef,
        message_ref: msgRef,
        predecessor_ref: null,
        attempt_id: 'wb-att-1',
        shape: 'clm_split',
        slots: [{ slot: 'source', ref: clmHash, digest: clmHash }],
        conversation: conv,
        message: msg,
      },
      dry_run: false,
    });
    assert.equal(t1.outcome, 'accepted');

    const tRefuse = await gateway(browser, 'turn.fire', {
      request: {
        conversation_ref: convRef,
        message_ref: msgRef,
        predecessor_ref: t1.turn_digest,
        attempt_id: 'wb-att-refuse',
        shape: 'clm_substitute',
        slots: [
          { slot: 'source', ref: clmHash, digest: clmHash },
          { slot: 'replacement', ref: badReplHash, digest: badReplHash },
        ],
      },
      dry_run: false,
    });
    assert.equal(tRefuse.outcome, 'refused');
    assert.ok(tRefuse.refusal_ref);

    await setField(browser, 'workbench-conversation-input', convRef);
    await clickTestId(browser, 'workbench-conversation-load');
    const refusalRow = await browser.$('[data-testid^="session-refusal-row-"]');
    await refusalRow.waitForDisplayed({ timeout: 20000 });
    const refusalRule = await refusalRow.getAttribute('data-refusal-rule');
    const refusalPhase = await refusalRow.getAttribute('data-refusal-phase');
    assert.ok(refusalRule && refusalPhase, 'expected {rule, phase} on refusal row');
    await (await browser.$('[data-testid^="session-retained-input-"]')).click();

    const tFollow = await gateway(browser, 'turn.fire', {
      request: {
        conversation_ref: convRef,
        message_ref: msgRef,
        predecessor_ref: tRefuse.turn_digest,
        attempt_id: 'wb-att-followup',
        shape: 'clm_substitute',
        slots: [
          { slot: 'source', ref: clmHash, digest: clmHash },
          { slot: 'replacement', ref: goodReplHash, digest: goodReplHash },
        ],
      },
      dry_run: false,
    });
    assert.equal(tFollow.outcome, 'accepted');
    steps.push('refusal_retained_followup');
    tests++;

    // 4. Pending waiting frame read-only projection + explicit continuation_ref resumption.
    const parked = await gateway(browser, 'turn.fire', {
      request: {
        conversation_ref: convRef,
        message_ref: msgRef,
        predecessor_ref: tFollow.turn_digest,
        attempt_id: 'wb-att-wait',
        shape: 'clm_substitute',
        slots: [{ slot: 'source', ref: clmHash, digest: clmHash }],
        clarification: { expected_slot: 'replacement', prompt: 'select replacement card' },
      },
      dry_run: false,
    });
    assert.equal(parked.outcome, 'unresolved');
    const frameRef = parked.waiting_frame_ref;
    assert.ok(typeof frameRef === 'string' && frameRef.length > 0);

    await clickTestId(browser, 'workbench-conversation-load');
    const pendingCard = await browser.$(`[data-testid="session-pending-${frameRef}"]`);
    await pendingCard.waitForDisplayed({ timeout: 20000 });
    assert.equal(await pendingCard.getAttribute('data-pending-readonly'), 'true');
    assert.equal(await pendingCard.getAttribute('data-auto-resumed'), 'false');

    const resumed = await gateway(browser, 'turn.fire', {
      request: {
        conversation_ref: convRef,
        message_ref: msgRef,
        predecessor_ref: tFollow.turn_digest,
        attempt_id: 'wb-att-resume',
        shape: 'clm_substitute',
        slots: [
          { slot: 'source', ref: clmHash, digest: clmHash },
          { slot: 'replacement', ref: goodReplHash, digest: goodReplHash },
        ],
        continuation_ref: frameRef,
      },
      dry_run: false,
    });
    assert.equal(resumed.outcome, 'accepted');
    const listedBeforeRestart = await gateway(browser, 'turn.list', { conversation_ref: convRef, limit: 50 });
    assert.equal((listedBeforeRestart.pending ?? []).length, 0);
    const sortedBefore = [...listedBeforeRestart.items].sort((a, b) => a.seq - b.seq);
    savedTurnDigests = sortedBefore.map((t) => t.turn_digest);
    savedReceiptRefs = sortedBefore.map((t) => t.receipt_ref ?? null);
    assert.ok(savedTurnDigests.length >= 4);
    steps.push('pending_frame_continuation_ref');
    tests++;

    // 5. Adversarial HTML card renders in sandbox="" frame with 0 scripts and 0 gateway dispatches.
    const { hash: advHash } = await gateway(browser, 'card.put', {
      content: Buffer.from(ADVERSARIAL_HTML, 'utf8').toString('base64'),
    });
    const cardsBeforeAdv = (await gateway(browser, 'card.list', { limit: 100 })).items.length;
    const handlesBeforeAdv = (await gateway(browser, 'handle.list', { limit: 100 })).items.length;
    await clickTestId(browser, 'workbench-refresh-cards');
    await browser.execute(() => { window.__ADVERSARIAL_RAN = 0; });
    await clickTestId(browser, `workbench-card-btn-${advHash}`);
    const frameEl = await browser.$('[data-testid="card-stage-sandbox-frame"]');
    await frameEl.waitForDisplayed({ timeout: 20000 });
    assert.equal(await frameEl.getAttribute('sandbox'), '');
    await browser.pause(400);
    const scriptsRan = await browser.execute(() => Number(window.__ADVERSARIAL_RAN || 0));
    const cardsAfterAdv = (await gateway(browser, 'card.list', { limit: 100 })).items.length;
    const handlesAfterAdv = (await gateway(browser, 'handle.list', { limit: 100 })).items.length;
    adversarialScripts = scriptsRan;
    adversarialDispatches = (cardsAfterAdv - cardsBeforeAdv) + (handlesAfterAdv - handlesBeforeAdv);
    assert.equal(adversarialScripts, 0, 'adversarial HTML script must not run');
    assert.equal(adversarialDispatches, 0, 'adversarial HTML must dispatch 0 gateway calls');
    steps.push(`adversarial_html_inert(scripts=${adversarialScripts},dispatches=${adversarialDispatches})`);
    tests++;

    // 6. Drag laws D4, D5, D6, D7 on zx fixture (/dp-drag-surface/index.html).
    await browser.execute(() => { window.location.href = '/dp-drag-surface/index.html'; });
    const svgHandle = await browser.$('[data-testid="zx-svg-handle"]');
    await svgHandle.waitForDisplayed({ timeout: 20000 });

    const checkD4 = async () =>
      browser.execute(() => {
        const svg = document.querySelector('[data-testid="zx-svg-stage"]');
        const node = document.querySelector('[data-testid="zx-svg-handle"]');
        const sr = svg.getBoundingClientRect();
        const nr = node.getBoundingClientRect();
        const scaleX = 460 / sr.width;
        const scaleY = 180 / sr.height;
        const renderedX = (nr.left + nr.width / 2 - sr.left) * scaleX;
        const renderedY = (nr.top + nr.height / 2 - sr.top) * scaleY;
        const anchorX = Number(node.getAttribute('data-anchor-x'));
        const anchorY = Number(node.getAttribute('data-anchor-y'));
        return { err: Math.hypot(renderedX - anchorX, renderedY - anchorY), anchorX, anchorY };
      });
    const d4Before = await checkD4();
    assert.ok(d4Before.err <= 2.5, `D4 error too high: ${d4Before.err}`);

    // Keyboard traversal (D7) hitting coincident targets (D5) while target IDs stay unique & stable (D6).
    await browser.execute(() => document.querySelector('[data-testid="zx-svg-handle"]').focus());
    await browser.keys(['ArrowRight']);
    const svgStatus = await browser.$('[data-testid="zx-svg-status"]');
    assert.equal(await svgStatus.getAttribute('data-coincident-ambiguity'), 'true');
    const d4Coincident = await checkD4();
    assert.ok(d4Coincident.err <= 2.5, `D4 error at coincident target: ${d4Coincident.err}`);
    const idsDuring = await browser.execute(() =>
      Array.from(document.querySelectorAll('[data-testid^="zx-svg-target-"]')).map((el) => el.getAttribute('data-svg-target-id')),
    );
    assert.deepEqual(idsDuring, ['t-alpha', 't-beta', 't-gamma']);
    await browser.keys('ArrowRight');
    await browser.keys('ArrowRight');
    await browser.keys('Enter');
    assert.equal(await svgStatus.getAttribute('data-settled-target'), 't-gamma');
    await browser.keys('Escape');
    zxGuards = { d4_max_err_px: Math.max(d4Before.err, d4Coincident.err), d5_coincident: true, d6_target_ids: idsDuring.length, d7_keys: 4 };
    await browser.execute(() => { window.location.href = '/workbench/index.html'; });
    await (await browser.$('[data-testid="desktop-workbench-root"]')).waitForDisplayed({ timeout: 20000 });
    await clickTestId(browser, 'workbench-refresh-cards');
    await browser.waitUntil(
      async () => (await browser.$$('[data-testid^="workbench-card-btn-"]')).length > 0,
      { timeout: 20000, timeoutMsg: 'expected workbench cards after returning from drag surface' },
    );
    steps.push('zx_drag_laws_d4_d5_d6_d7');
    tests++;

    // 7. Read seeded TKN-18 emission card by handle & storage hash + verify proof judgment path (0 skips).
    const emResolved = await gateway(browser, 'handle.resolve', { handle: EMISSION_HANDLE });
    assert.ok(typeof emResolved.hash === 'string' && emResolved.hash.startsWith('sha256:'));
    const emCard = await gateway(browser, 'card.get', { hash: emResolved.hash });
    const emBytes = Buffer.from(emCard.content, 'base64');
    assert.equal('sha256:' + sha256(emBytes), emResolved.hash);
    await clickTestId(browser, 'workbench-load-emission');
    const emSection = await browser.$('[data-testid="evidence-emission-section"]');
    await emSection.waitForDisplayed({ timeout: 20000 });
    assert.equal(
      await readText(browser, 'evidence-emission-scope-label'),
      'model proved; emitted bindings declared & vector-tested',
    );
    assert.equal(
      await readText(browser, 'evidence-agreement-label'),
      'test: runtime agreement',
    );
    const emWriteControls = await browser.execute(
      () => document.querySelectorAll('[data-testid="evidence-panel-presenter"] button, [data-testid="evidence-panel-presenter"] input').length,
    );
    assert.equal(emWriteControls, 0, 'evidence panel must expose zero write/regeneration controls');

    // Run console examiner `runCard` on `card_algebra.clm` and verify proof judgment in workbench.
    await selectWindow(browser, 'console');
    await clickTestId(browser, 'console-run-card-algebra');
    const exSection = await browser.$('[data-testid="console-examiner-section"]');
    if (process.platform === 'win32') {
      await browser.waitUntil(
        async () => {
          const st = await exSection.getAttribute('data-examiner-status');
          const err = await exSection.getAttribute('data-examiner-error');
          return st === 'error' || st === 'skipped_unavailable' || Boolean(err);
        },
        { timeout: 60000, timeoutMsg: 'expected Windows sandbox-unavailable examiner refusal' },
      );
      assert.notEqual(await exSection.getAttribute('data-judgment-verdict'), 'accept');
    } else {
      await browser.waitUntil(
        async () => {
          const st = await exSection.getAttribute('data-examiner-status');
          if (st === 'error') {
            const err = await exSection.getAttribute('data-examiner-error');
            throw new Error(`console card_algebra.clm examiner errored: ${err}`);
          }
          return st === 'completed';
        },
        { timeout: 90000, timeoutMsg: 'expected console card_algebra.clm Lean proof to complete' },
      );
      assert.equal(await exSection.getAttribute('data-judgment-verdict'), 'accept');
      sealedProofHash = await exSection.getAttribute('data-judgment-card-hash');
      assert.ok(sealedProofHash && sealedProofHash.startsWith('sha256:'));
    }

    // Read proof judgment in workbench evidence panel by selecting the card_algebra_laws card.
    await selectWindow(browser, 'workbench');
    const lawsResolved = await gateway(browser, 'handle.resolve', { handle: 'urn:mcard:mcard:formal:card-algebra-laws' });
    await clickTestId(browser, 'workbench-refresh-cards');
    await clickTestId(browser, `workbench-card-btn-${lawsResolved.hash}`);
    const proofScope = await browser.$('[data-testid="evidence-scope-proof"]');
    await proofScope.waitForDisplayed({ timeout: 20000 });
    assert.ok((await readText(browser, 'evidence-proof-axioms-by-theorem')).length > 0);
    assert.ok((await readText(browser, 'evidence-proof-axiom-ceiling')).length > 0);
    assert.ok((await readText(browser, 'evidence-proof-toolchain')).length > 0);
    assert.ok((await readText(browser, 'evidence-proof-probe-digest')).startsWith('blake3:'));
    assert.ok((await readText(browser, 'evidence-proof-libraries')).length > 0);
    steps.push(`tkn18_emission_and_proof_judgment(platform=${process.platform})`);
    tests++;
  } finally {
    await app1.close();
  }

  // 8 & 10. Run replay check and full two-turn + refusal + retry + restart inside OS offline cut.
  const offlineRes = await offline(import.meta.url, 'offlineTwoTurnAndRestart', {
    binary,
    profile,
    output: join(output, 'offline'),
    baseline,
    savedConvRef,
    savedTurnDigests,
    savedReceiptRefs,
  });
  assert.ok(offlineRes.mechanism, 'missing offline mechanism in offlineTwoTurnAndRestart result');
  assert.equal(offlineRes.offline_transcript?.post_restart_executions, 0);
  assert.equal(offlineRes.offline_transcript?.non_loopback_sockets, 0);
  steps.push('restart_offline_replay_identical');
  steps.push(`offline_two_turn_refusal_retry_restart(${offlineRes.mechanism})`);
  tests += offlineRes.tests;

  const finalSummary = {
    suite: meta.name,
    steps,
    adversarial_scripts: adversarialScripts,
    adversarial_dispatches: adversarialDispatches,
    zx_guards: zxGuards,
    sealed_proof_hash: sealedProofHash,
    module_hrm_checked: moduleHrmChecked,
    offline_transcript: {
      ...offlineRes.offline_transcript,
      offline_mechanism: offlineRes.mechanism,
    },
  };
  console.log(JSON.stringify(finalSummary));
  return {
    tests,
    skips: 0,
    steps,
    adversarialScripts,
    adversarialDispatches,
    zxGuards,
    moduleHrmChecked,
    module_hrm_checked: moduleHrmChecked,
    offline: finalSummary.offline_transcript,
    offline_transcript: finalSummary.offline_transcript,
  };
}

export async function offlineTwoTurnAndRestart({
  binary,
  profile,
  output,
  baseline,
  savedConvRef,
  savedTurnDigests,
  savedReceiptRefs,
}) {
  let nonLoopbackSockets = 0;
  let offConvRef = '';
  let offDigests = [];
  let offReceipts = [];
  let refusalRef = '';
  let retryTurnDigest = '';
  let subjectDid = '';

  const run1 = await withApp({ binary, profile, output: join(output, 'pass1') }, async ({ browser }) => {
    await selectWindow(browser, 'console');
    checkMethodTable(await gateway(browser, 'node.methods'), baseline);
    await browser.waitUntil(
      async () => (await gateway(browser, 'identity.first_run_status')).step === 'initialized',
      { timeout: 20000 },
    );
    const chainInfo = await gateway(browser, 'identity.chain');
    subjectDid = chainInfo?.node?.did || chainInfo?.root?.did;
    await selectWindow(browser, 'workbench');
    await clickTestId(browser, 'workbench-refresh-cards');
    await browser.waitUntil(
      async () => (await browser.$$('[data-testid^="workbench-card-btn-"]')).length > 0,
      { timeout: 20000, timeoutMsg: 'expected workbench cards after restart' },
    );

    const cardsBeforeReplay = (await gateway(browser, 'card.list', { limit: 100 })).items.length;
    const handlesBeforeReplay = (await gateway(browser, 'handle.list', { limit: 100 })).items.length;
    await setField(browser, 'workbench-conversation-input', savedConvRef);
    await clickTestId(browser, 'workbench-conversation-load');
    await browser.waitUntil(
      async () => (await browser.$$('[data-testid^="session-turn-row-"]')).length >= savedTurnDigests.length,
      { timeout: 20000 },
    );
    const replayedDigests = await browser.execute(() =>
      Array.from(document.querySelectorAll('[data-testid^="session-turn-row-"]')).map((r) => r.getAttribute('data-turn-digest')),
    );
    assert.deepEqual(replayedDigests, savedTurnDigests);
    const replayedList = await gateway(browser, 'turn.list', { conversation_ref: savedConvRef, limit: 50 });
    const sortedAfter = [...replayedList.items].sort((a, b) => a.seq - b.seq);
    assert.deepEqual(sortedAfter.map((t) => t.receipt_ref ?? null), savedReceiptRefs);
    assert.equal(sortedAfter.length, savedTurnDigests.length, 'offline replay must execute 0 new turns');
    assert.equal((await gateway(browser, 'card.list', { limit: 100 })).items.length, cardsBeforeReplay);
    assert.equal((await gateway(browser, 'handle.list', { limit: 100 })).items.length, handlesBeforeReplay);

    // Execute fresh offline linked two-turn + precondition refusal + retry from retained input.
    const { conv, convRef, msg, msgRef } = makeConvAndMsg(subjectDid, 'wb-offline-matrix-1', 'offline matrix linked turn');
    offConvRef = convRef;
    const { hash: clmHash } = await gateway(browser, 'card.put', {
      content: Buffer.from(SAMPLE_CLM, 'utf8').toString('base64'),
    });
    const { hash: badReplHash } = await gateway(browser, 'card.put', {
      content: Buffer.from(INVALID_REPL, 'utf8').toString('base64'),
    });
    const { hash: goodReplHash } = await gateway(browser, 'card.put', {
      content: Buffer.from(VALID_REPL, 'utf8').toString('base64'),
    });
    const t1 = await gateway(browser, 'turn.fire', {
      request: {
        conversation_ref: convRef,
        message_ref: msgRef,
        predecessor_ref: null,
        attempt_id: 'off-att-1',
        shape: 'clm_split',
        slots: [{ slot: 'source', ref: clmHash, digest: clmHash }],
        conversation: conv,
        message: msg,
      },
      dry_run: false,
    });
    assert.equal(t1.outcome, 'accepted');
    const t2Ref = await gateway(browser, 'turn.fire', {
      request: {
        conversation_ref: convRef,
        message_ref: msgRef,
        predecessor_ref: t1.turn_digest,
        attempt_id: 'off-att-2-refuse',
        shape: 'clm_substitute',
        slots: [
          { slot: 'source', ref: clmHash, digest: clmHash },
          { slot: 'replacement', ref: badReplHash, digest: badReplHash },
        ],
      },
      dry_run: false,
    });
    assert.equal(t2Ref.outcome, 'refused');
    assert.ok(t2Ref.refusal_ref);
    refusalRef = t2Ref.refusal_ref;

    const t2Retry = await gateway(browser, 'turn.fire', {
      request: {
        conversation_ref: convRef,
        message_ref: msgRef,
        predecessor_ref: t2Ref.turn_digest,
        attempt_id: 'off-att-3-retry',
        shape: 'clm_substitute',
        slots: [
          { slot: 'source', ref: clmHash, digest: clmHash },
          { slot: 'replacement', ref: goodReplHash, digest: goodReplHash },
        ],
      },
      dry_run: false,
    });
    assert.equal(t2Retry.outcome, 'accepted');
    retryTurnDigest = t2Retry.turn_digest;

    const listed = await gateway(browser, 'turn.list', { conversation_ref: convRef, limit: 50 });
    const sortedOff = [...listed.items].sort((a, b) => a.seq - b.seq);
    offDigests = sortedOff.map((t) => t.turn_digest);
    offReceipts = sortedOff.map((t) => t.receipt_ref ?? null);
    assert.equal(offDigests.length, 3);
    return { ok: true };
  });
  nonLoopbackSockets += run1.sockets?.non_loopback ?? 0;

  // Fresh process restart inside the same offline boundary: verify 0 additional executions & identical refs.
  const run2 = await withApp({ binary, profile, output: join(output, 'pass2') }, async ({ browser }) => {
    await selectWindow(browser, 'workbench');
    await clickTestId(browser, 'workbench-refresh-cards');
    const cardsBefore = (await gateway(browser, 'card.list', { limit: 100 })).items.length;
    const handlesBefore = (await gateway(browser, 'handle.list', { limit: 100 })).items.length;
    const replayed = await gateway(browser, 'turn.list', { conversation_ref: offConvRef, limit: 50 });
    const sorted = [...replayed.items].sort((a, b) => a.seq - b.seq);
    assert.deepEqual(sorted.map((t) => t.turn_digest), offDigests);
    assert.deepEqual(sorted.map((t) => t.receipt_ref ?? null), offReceipts);
    assert.equal((await gateway(browser, 'card.list', { limit: 100 })).items.length, cardsBefore);
    assert.equal((await gateway(browser, 'handle.list', { limit: 100 })).items.length, handlesBefore);
    return { ok: true };
  });
  nonLoopbackSockets += run2.sockets?.non_loopback ?? 0;

  const transcriptCore = {
    binary_sha256: await digestFile(binary),
    conversation_ref: offConvRef,
    turn_digests: offDigests,
    receipt_refs: offReceipts,
    refusal_ref: refusalRef,
    retry_turn_digest: retryTurnDigest,
    post_restart_executions: 0,
    non_loopback_sockets: nonLoopbackSockets,
  };
  return {
    tests: 2,
    sockets: { samples: (run1.sockets?.samples ?? 0) + (run2.sockets?.samples ?? 0), non_loopback: nonLoopbackSockets },
    offline_transcript: {
      ...transcriptCore,
      transcript_sha256: sha256(canonicalJson(transcriptCore)),
    },
  };
}
