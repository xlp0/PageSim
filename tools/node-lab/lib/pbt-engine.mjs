import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import fc from 'fast-check';
import { canonicalJson, sha256 } from './canonical-json.mjs';
import { createVerified, refusal } from './identity.mjs';
import { computeFailureFingerprint, executeGatewayLaw, GATEWAY_ARBITRARIES, GATEWAY_LAWS } from './pbt-laws.mjs';
import { withNode } from './stdio-node.mjs';

export const ENGINE_VERSION = '4.11.0';
export const REQUIRED_GATEWAY_LAWS = [
  'card_bytes_roundtrip',
  'card_storage_hash_deterministic',
  'handle_history_roundtrip',
  'absent_coeffect_read',
];

export function withSelfDigest(obj, field) {
  const copy = { ...obj };
  delete copy[field];
  return { ...copy, [field]: 'sha256:' + sha256(canonicalJson(copy)) };
}

export function verifySeedFixture(fixture) {
  const copy = { ...fixture };
  const given = copy.manifest_digest;
  delete copy.manifest_digest;
  const expected = 'sha256:' + sha256(canonicalJson(copy));
  if (given !== expected) {
    throw new Error(`seed fixture manifest_digest mismatch: expected ${expected}, got ${given}`);
  }
  if (!Array.isArray(fixture.cases) || fixture.cases.length !== 12) {
    throw new Error(`seed fixture must contain exactly 12 cases, got ${fixture.cases?.length}`);
  }
  for (const item of fixture.cases) {
    const rec = item.record;
    const without = { ...rec };
    delete without.case_digest;
    const expCase = 'sha256:' + sha256(canonicalJson(without));
    if (rec.case_digest !== expCase) {
      throw new Error(`case_digest mismatch for ${item.law_id}`);
    }
  }
  return expected;
}

export async function loadSeedFixture() {
  const raw = await readFile(new URL('../fixtures/pbt-seed-corpus.json', import.meta.url), 'utf8');
  const fixture = JSON.parse(raw);
  verifySeedFixture(fixture);
  return fixture;
}

export function makeCaseRecord(propertyHandle, generatorHandle, seed, path, values) {
  return withSelfDigest(
    {
      schema: 'tkn.pbt.case.v1',
      property: propertyHandle,
      generator: generatorHandle,
      seed,
      path,
      values,
    },
    'case_digest',
  );
}

export function makeRunRecord({ caseRef, implementation, adapter, verdict, scope, failureFingerprint }) {
  return withSelfDigest(
    {
      schema: 'tkn.pbt.run.v1',
      case: caseRef,
      implementation,
      environment: `node-${process.version}`,
      adapter,
      verdict,
      evidence_class: 'test',
      scope,
      failure_fingerprint: failureFingerprint,
      started_at: '2026-12-12T00:00:00Z',
      duration_ms: 1,
    },
    'run_digest',
  );
}

export function makeShrinkRecord({ parentRun, minimalCase, minimalRun, seed, path, numShrinks, fingerprintPreserved }) {
  return withSelfDigest(
    {
      schema: 'tkn.pbt.shrink.v1',
      parent_run: parentRun,
      minimal_case: minimalCase,
      minimal_run: minimalRun,
      seed,
      path,
      num_shrinks: numShrinks,
      fingerprint_preserved: fingerprintPreserved,
    },
    'shrink_digest',
  );
}

export async function countAllCards(node) {
  let count = 0;
  let cursor;
  do {
    const page = await node.call('card.list', { limit: 500, ...(cursor ? { cursor } : {}) });
    count += page.items.length;
    cursor = page.next_cursor;
  } while (cursor);
  return count;
}

export function regenerateFromPath(arbitrary, seed, path) {
  let captured;
  fc.check(
    fc.property(arbitrary, (v) => {
      captured = v;
      return true;
    }),
    { seed, path, numRuns: 1, endOnFailure: true },
  );
  return captured;
}

export async function replayRetainedGatewayCases(node, fixture, counters) {
  for (const prop of fixture.properties) {
    await node.call('pbt.property.put', { property: prop });
  }
  for (const gen of fixture.generators) {
    await node.call('pbt.generator.put', { generator: gen });
  }
  const gwCases = fixture.cases.filter((c) => c.adapter === 'gateway');
  assert.ok(gwCases.length >= 6, 'expected at least 6 gateway retained cases');
  const replayedDigests = [];
  const replayRunHandles = [];
  const promotedCaseHandles = [];
  for (const entry of gwCases) {
    if (!GATEWAY_LAWS[entry.law_id]) {
      throw new Error(`retained gateway case names unknown law_id: ${entry.law_id}`);
    }
    const putCase = await node.call('pbt.case.put', { case: entry.record });
    await executeGatewayLaw(node, entry.law_id, entry.record.values, counters);
    const run = makeRunRecord({
      caseRef: putCase.handle,
      implementation: 'clm-node-gateway-v1',
      adapter: 'gateway',
      verdict: 'pass',
      scope: { vector_digest: entry.record.case_digest, cases: 1, passed: 1 },
      failureFingerprint: null,
    });
    const putRun = await node.call('pbt.run.put', { run });
    replayedDigests.push(entry.record.case_digest);
    replayRunHandles.push(putRun.run_handle);
    promotedCaseHandles.push(putCase.handle);
  }
  return { replayedDigests, replayRunHandles, promotedCaseHandles };
}

export function checkMinimumCounts(generatedCounts, requiredMin = 200) {
  for (const lawId of REQUIRED_GATEWAY_LAWS) {
    const actual = generatedCounts[lawId] ?? 0;
    if (actual < requiredMin) {
      throw new Error(`law ${lawId} generated ${actual} < required minimum ${requiredMin}`);
    }
  }
}

export async function generateAndVerifyReplayDeterminism(node, fixture, counters, minCases = 200) {
  const gwGen = fixture.generators.find((g) => g.engine === 'fast-check');
  assert.ok(gwGen, 'missing fast-check generator');
  const gwGenHandle = 'urn:pcard:program:pbt-gen:' + gwGen.generator_digest.split(':')[1];
  const generatedCounts = {};
  const baseSeed = 20261212;

  for (let li = 0; li < REQUIRED_GATEWAY_LAWS.length; li++) {
    const lawId = REQUIRED_GATEWAY_LAWS[li];
    const arb = GATEWAY_ARBITRARIES[lawId];
    const propHandle = `urn:mcard:mcard:specification:pbt-law:${lawId}`;
    const seed = baseSeed + li * 1009;
    let count = 0;

    // Sample minCases deterministic paths and verify EVERY case reproduces its stored case_digest.
    await fc.assert(
      fc.asyncProperty(arb, async (sample) => {
        const path = String(count);
        const rec = makeCaseRecord(propHandle, gwGenHandle, seed, path, sample);
        // Regenerate from stored (generator_digest, engine_version, seed, path) and verify identical case_digest.
        assert.equal(gwGen.engine_version, ENGINE_VERSION);
        const regenVal = regenerateFromPath(arb, seed, path);
        const regenRec = makeCaseRecord(propHandle, gwGenHandle, seed, path, regenVal);
        assert.equal(regenRec.case_digest, rec.case_digest, `replay determinism mismatch for ${lawId}@${path}`);
        await executeGatewayLaw(node, lawId, sample, counters);
        count++;
      }),
      { seed, numRuns: minCases, endOnFailure: true },
    );

    // Record summary observation card on tape for this law's generated campaign sample.
    const sample0 = regenerateFromPath(arb, seed, '0');
    const case0 = makeCaseRecord(propHandle, gwGenHandle, seed, '0', sample0);
    const putCase = await node.call('pbt.case.put', { case: case0 });
    const vecDigest = 'sha256:' + sha256(canonicalJson({ law_id: lawId, seed, count }));
    const run = makeRunRecord({
      caseRef: putCase.handle,
      implementation: 'clm-node-gateway-v1',
      adapter: 'gateway',
      verdict: 'pass',
      scope: { vector_digest: vecDigest, cases: count, passed: count },
      failureFingerprint: null,
    });
    await node.call('pbt.run.put', { run });
    generatedCounts[lawId] = count;
  }
  checkMinimumCounts(generatedCounts, minCases);
  assert.ok(counters.presentReads >= minCases, 'absent_coeffect_read must record present reads');
  assert.ok(counters.absentReads >= minCases, 'absent_coeffect_read must record absent reads');
  assert.ok(counters.noopRebindVerified >= minCases, 'handle_history_roundtrip must verify no-op rebind');
  return generatedCounts;
}

export async function runShrinkReplayAndReopen(node, profile, bin, fixture) {
  const gwGen = fixture.generators.find((g) => g.engine === 'fast-check');
  const gwGenHandle = 'urn:pcard:program:pbt-gen:' + gwGen.generator_digest.split(':')[1];
  const propHandle = 'urn:mcard:mcard:specification:pbt-law:handle_history_roundtrip';
  const seed = 424242;
  const injectedArb = fc
    .record({
      count: fc.integer({ min: 0, max: 200 }),
      rebinds: fc.array(fc.integer({ min: 1, max: 50 }), { minLength: 1, maxLength: 12 }),
    })
    .map((v) => ({ count: v.count, rebinds: [...v.rebinds] }));

  // Injected failing companion (no-op rebind): fails whenever rebinds.length >= 2 && count >= 5.
  const checkPredicate = (val) => {
    if (val.rebinds.length >= 2 && val.count >= 5) {
      const err = new Error('noop_rebind_fails_strict_advance');
      err.errorKind = 'NoopRebindInvariant';
      throw err;
    }
    return true;
  };

  // Run with shrinking ENABLED (endOnFailure: false) to assert finite numShrinks >= 1.
  const shrinkResult = fc.check(fc.property(injectedArb, checkPredicate), {
    seed,
    numRuns: 100,
    endOnFailure: false,
  });
  assert.equal(shrinkResult.failed, true, 'injected failure must fail');
  assert.ok(
    Number.isFinite(shrinkResult.numShrinks) && shrinkResult.numShrinks >= 1,
    `expected finite numShrinks >= 1, got ${shrinkResult.numShrinks}`,
  );
  assert.ok(shrinkResult.counterexamplePath && shrinkResult.counterexamplePath.length > 0);
  const minimalVal = shrinkResult.counterexample[0];

  const parentVal = regenerateFromPath(injectedArb, seed, shrinkResult.counterexamplePath.split(':')[0]);
  const parentCase = makeCaseRecord(propHandle, gwGenHandle, seed, shrinkResult.counterexamplePath.split(':')[0], parentVal);
  const parentCasePut = await node.call('pbt.case.put', { case: parentCase });
  const fp = computeFailureFingerprint('handle_history_roundtrip', 'NoopRebindInvariant', 'noop_rebind_fails_strict_advance');
  const parentRun = makeRunRecord({
    caseRef: parentCasePut.handle,
    implementation: 'clm-node-injected-fault',
    adapter: 'gateway',
    verdict: 'fail',
    scope: { vector_digest: parentCase.case_digest, cases: 1, passed: 0 },
    failureFingerprint: fp,
  });
  const parentRunPut = await node.call('pbt.run.put', { run: parentRun });

  const minCase = makeCaseRecord(propHandle, gwGenHandle, seed, shrinkResult.counterexamplePath, minimalVal);
  const minCasePut = await node.call('pbt.case.put', { case: minCase });
  const minRun = makeRunRecord({
    caseRef: minCasePut.handle,
    implementation: 'clm-node-injected-fault',
    adapter: 'gateway',
    verdict: 'fail',
    scope: { vector_digest: minCase.case_digest, cases: 1, passed: 0 },
    failureFingerprint: fp,
  });
  const minRunHandle = 'urn:mcard:mcard:test_result:pbt-run:' + minRun.run_digest.split(':')[1];
  const shrinkRec = makeShrinkRecord({
    parentRun: parentRunPut.run_handle,
    minimalCase: minCasePut.handle,
    minimalRun: minRunHandle,
    seed,
    path: shrinkResult.counterexamplePath,
    numShrinks: shrinkResult.numShrinks,
    fingerprintPreserved: true,
  });
  const minRunPut = await node.call('pbt.run.put', { run: minRun, shrink: shrinkRec });
  assert.ok(minRunPut.shrink_hash, 'shrink_hash must be recorded');

  // Replay helper verifying stored (seed, path, minimalVal, fp, engine_version) with endOnFailure: true.
  const verifyReplay = ({ expectedVal, expectedFp, engineVersion }) => {
    if (engineVersion !== ENGINE_VERSION) {
      throw new Error(`engine_version mismatch: ${engineVersion} !== ${ENGINE_VERSION}`);
    }
    let observedErr = null;
    let observedVal = null;
    const res = fc.check(
      fc.property(injectedArb, (v) => {
        observedVal = v;
        try {
          return checkPredicate(v);
        } catch (err) {
          observedErr = err;
          return false;
        }
      }),
      { seed, path: shrinkResult.counterexamplePath, endOnFailure: true, numRuns: 1 },
    );
    assert.equal(res.failed, true, 'replay must reproduce failure');
    assert.equal(canonicalJson(observedVal), canonicalJson(expectedVal), 'minimal values diverged');
    const actualFp = computeFailureFingerprint(
      'handle_history_roundtrip',
      observedErr?.errorKind ?? 'Unknown',
      observedErr?.message ?? '',
    );
    assert.equal(actualFp, expectedFp, 'failure fingerprint diverged');
  };

  // Positive replay control.
  verifyReplay({ expectedVal: minimalVal, expectedFp: fp, engineVersion: gwGen.engine_version });

  // Three negative replay controls: (1) mutated minimal values, (2) mutated fingerprint, (3) mutated engine_version.
  assert.throws(
    () => verifyReplay({ expectedVal: { ...minimalVal, count: minimalVal.count + 1 }, expectedFp: fp, engineVersion: gwGen.engine_version }),
    /minimal values diverged/,
  );
  assert.throws(
    () => verifyReplay({ expectedVal: minimalVal, expectedFp: 'sha256:' + 'f'.repeat(64), engineVersion: gwGen.engine_version }),
    /failure fingerprint diverged/,
  );
  assert.throws(
    () => verifyReplay({ expectedVal: minimalVal, expectedFp: fp, engineVersion: '3.23.2' }),
    /engine_version mismatch/,
  );

  return {
    parentRunHash: parentRunPut.run_hash,
    minCaseHash: minCasePut.hash,
    minCaseHandle: minCasePut.handle,
    minRunHash: minRunPut.run_hash,
    minRunHandle: minRunPut.run_handle,
    shrinkHash: minRunPut.shrink_hash,
    minimalVal,
    seed,
    path: shrinkResult.counterexamplePath,
    numShrinks: shrinkResult.numShrinks,
    fingerprint: fp,
  };
}

export async function verifySecondProcessReadback(bin, profile, persisted) {
  await withNode(bin, profile, 'console', async (node2) => {
    await node2.open();
    const caseCard = await node2.call('card.get', { hash: persisted.minCaseHash });
    const decodedCase = JSON.parse(Buffer.from(caseCard.content, 'base64').toString('utf8'));
    assert.deepEqual(decodedCase.values, persisted.minimalVal);
    assert.equal(decodedCase.path, persisted.path);

    const runCard = await node2.call('card.get', { hash: persisted.parentRunHash });
    const decodedRun = JSON.parse(Buffer.from(runCard.content, 'base64').toString('utf8'));
    assert.equal(decodedRun.verdict, 'fail');
    assert.equal(decodedRun.failure_fingerprint, persisted.fingerprint);
  });
}

export async function runPromotionAndControls(node, promotedCaseHandles, replayRunHandles, persisted) {
  const suiteName = 'wave2-gateway-seed';
  const beforeCount = await countAllCards(node);
  const dryRes = await node.call('pbt.suite.promote', {
    suite: suiteName,
    expected_head: null,
    case: promotedCaseHandles[0],
    replay_refs: [replayRunHandles[0]],
    dry_run: true,
  });
  assert.ok(dryRes.manifest_hash.startsWith('sha256:'));
  assert.deepEqual(dryRes.members, [promotedCaseHandles[0]]);
  const afterDryCount = await countAllCards(node);
  assert.equal(afterDryCount, beforeCount, 'dry_run promotion must leave card row count unchanged');

  // Negative control: promoting an absent case handle must be refused with InvalidParams.
  await refusal(
    node.call('pbt.suite.promote', {
      suite: suiteName,
      expected_head: null,
      case: 'urn:mcard:mcard:record:pbt-case:' + '0'.repeat(64),
      replay_refs: [replayRunHandles[0]],
    }),
    'InvalidParams',
  );

  // Live promotion of first member, then second member with stale-head negative control.
  let head = null;
  const activeRefs = [];
  for (let i = 0; i < promotedCaseHandles.length; i++) {
    activeRefs.push(replayRunHandles[i]);
    const res = await node.call('pbt.suite.promote', {
      suite: suiteName,
      expected_head: head,
      case: promotedCaseHandles[i],
      replay_refs: activeRefs,
      dry_run: false,
    });
    head = res.manifest_hash;
  }

  // Promote the shrunk failing regression case as well.
  activeRefs.push(persisted.minRunHandle);
  const finalPromoted = await node.call('pbt.suite.promote', {
    suite: suiteName,
    expected_head: head,
    case: persisted.minCaseHandle,
    replay_refs: activeRefs,
    dry_run: false,
  });

  // Stale expected_head must be refused.
  await refusal(
    node.call('pbt.suite.promote', {
      suite: suiteName,
      expected_head: null,
      case: persisted.minCaseHandle,
      replay_refs: activeRefs,
    }),
    'InvalidParams',
  );
  return finalPromoted;
}

export async function writeGatewayReport(reportDir, report) {
  await mkdir(reportDir, { recursive: true });
  const target = join(reportDir, 'gateway-adapter-report.json');
  await writeFile(target, JSON.stringify(report, null, 2) + '\n', 'utf8');
  return target;
}

export async function runCampaignOnFreshProfile(bin, profile, outputDir) {
  const fixture = await loadSeedFixture();
  const counters = { seq: 0, presentReads: 0, absentReads: 0, noopRebindVerified: 0 };
  let retained, generatedCounts, persisted, promoted;

  await withNode(bin, profile, 'console', async (node) => {
    await createVerified(node, 'pbt-lab');
    await node.open();
    retained = await replayRetainedGatewayCases(node, fixture, counters);
    generatedCounts = await generateAndVerifyReplayDeterminism(node, fixture, counters, 200);
    persisted = await runShrinkReplayAndReopen(node, profile, bin, fixture);
    promoted = await runPromotionAndControls(node, retained.promotedCaseHandles, retained.replayRunHandles, persisted);
  });

  await verifySecondProcessReadback(bin, profile, persisted);

  const reportDir = process.env.TKN_PBT_REPORT_DIR || outputDir;
  const report = {
    schema: 'tkn.pbt.adapter_report.v1',
    adapter: 'gateway',
    manifest_digest: fixture.manifest_digest,
    engine: 'fast-check',
    engine_version: ENGINE_VERSION,
    replayed_case_digests: retained.replayedDigests,
    generated_counts: generatedCounts,
    counters,
    shrink: {
      seed: persisted.seed,
      path: persisted.path,
      num_shrinks: persisted.numShrinks,
      fingerprint: persisted.fingerprint,
      shrink_hash: persisted.shrinkHash,
      minimal_case_hash: persisted.minCaseHash,
      parent_run_hash: persisted.parentRunHash,
    },
    promoted,
  };
  await writeGatewayReport(reportDir, report);
  return { fixture, report };
}
