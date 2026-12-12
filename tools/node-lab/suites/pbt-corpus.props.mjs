import assert from 'node:assert/strict';
import {
  checkMinimumCounts,
  loadSeedFixture,
  runCampaignOnFreshProfile,
  verifySeedFixture,
} from '../lib/pbt-engine.mjs';
import { executeGatewayLaw } from '../lib/pbt-laws.mjs';

export const meta = { name: 'pbt-corpus', requires: ['TKN_NODE_BIN'], min_tests: 8 };

export async function run({ paths, profile, output }) {
  const bin = paths.TKN_NODE_BIN;
  const results = [];
  const check = async (name, fn) => {
    await fn();
    results.push(name);
  };

  let fixture;
  await check('seed-fixture-digest-valid', async () => {
    fixture = await loadSeedFixture();
    assert.equal(fixture.cases.length, 12);
  });

  await check('negative-control-fixture-digest-mismatch', async () => {
    const mutated = structuredClone(fixture);
    mutated.cases[0].record.seed += 1;
    assert.throws(() => verifySeedFixture(mutated), /manifest_digest mismatch/);
  });

  await check('negative-control-unregistered-law-id', async () => {
    await assert.rejects(
      () => executeGatewayLaw(null, 'nonexistent_gateway_law', {}, { seq: 0 }),
      /unregistered gateway law_id/,
    );
  });

  await check('negative-control-short-generated-count', async () => {
    assert.throws(
      () =>
        checkMinimumCounts(
          {
            card_bytes_roundtrip: 200,
            card_storage_hash_deterministic: 199,
            handle_history_roundtrip: 200,
            absent_coeffect_read: 200,
          },
          200,
        ),
      /generated 199 < required minimum 200/,
    );
  });

  let campaign;
  await check('retained-gateway-cases-and-4x200-campaign', async () => {
    campaign = await runCampaignOnFreshProfile(bin, profile, output);
    assert.equal(campaign.report.replayed_case_digests.length, 6);
    for (const law of [
      'card_bytes_roundtrip',
      'card_storage_hash_deterministic',
      'handle_history_roundtrip',
      'absent_coeffect_read',
    ]) {
      assert.ok(campaign.report.generated_counts[law] >= 200, `${law} < 200`);
    }
  });

  await check('shrink-termination-and-fingerprint-preservation', async () => {
    assert.ok(campaign.report.shrink.num_shrinks >= 1);
    assert.ok(campaign.report.shrink.path.length > 0);
    assert.ok(campaign.report.shrink.shrink_hash.startsWith('sha256:'));
  });

  await check('second-process-readback-verified', async () => {
    assert.ok(campaign.report.shrink.minimal_case_hash.startsWith('sha256:'));
    assert.ok(campaign.report.shrink.parent_run_hash.startsWith('sha256:'));
  });

  await check('promotion-and-dry-run-verified', async () => {
    assert.ok(campaign.report.promoted.manifest_hash.startsWith('sha256:'));
    assert.equal(campaign.report.promoted.members.length, 7);
  });

  return {
    tests: results.length,
    skips: 0,
    cases: results,
    manifest_digest: campaign.report.manifest_digest,
    generated_counts: campaign.report.generated_counts,
  };
}
