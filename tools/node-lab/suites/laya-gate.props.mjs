import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import fc from 'fast-check';
import { checkCases } from '../lib/properties.mjs';
import { withNode } from '../lib/stdio-node.mjs';

export const meta = {
  name: 'laya-gate',
  requires: ['TKN_NODE_BIN'],
  min_tests: 200,
};

async function resolveHead(node, handle) {
  try {
    const res = await node.call('handle.resolve', { handle });
    return res?.hash ?? null;
  } catch {
    return null;
  }
}

export async function run({ paths, output }) {
  const { TKN_NODE_BIN: bin } = paths;
  const profile = await mkdtemp(join(output, 'laya-gate-'));

  try {
    // 1. Bootstrap node identity in console session.
    await withNode(bin, profile, 'console', async (node) => {
      await node.call('identity.create', { node_name: 'laya-lab' });
      const exp = await node.call('identity.export_recovery', { passphrase: 'lab-passphrase-strong' });
      await node.call('identity.verify_recovery', { bundle: exp.bundle, passphrase: 'lab-passphrase-strong' });
      await node.open();
    });

    const casesArb = fc.record({
      kind: fc.constantFrom(
        'allow_note',
        'deny_secret',
        'deny_prefix',
        'deny_schema',
        'deny_capability',
        'deny_anchor',
        'deny_shrink',
        'deny_gate_error',
      ),
      slug: fc.stringMatching(/^[a-z0-9]{4,10}$/),
      title: fc.stringMatching(/^[A-Za-z0-9 ]{3,20}$/),
      body: fc.stringMatching(/^[A-Za-z0-9 .,]{12,48}$/),
    });

    let caseIdx = 0;
    const committedByHandle = new Map();
    let caseRes = null;

    await withNode(bin, profile, 'console', async (node) => {
      await node.open();

      // Seed 4 anchor handles with 200-byte bodies so every handle stays below page limit 100.
      const anchorBody = 'x'.repeat(200);
      const anchors = [];
      for (let i = 0; i < 4; i += 1) {
        const anchorHandle = `urn:mcard:mcard:knowledge:note:lab-anchor-${i}`;
        const seeded = await node.call('agent.propose_write', {
          target_handle: anchorHandle,
          card_kind: 'knowledge:note',
          content: { title: `anchor-${i}`, body: anchorBody, created_at: '2026-12-12T00:00:00Z' },
          decided_at: '2026-12-12T00:00:00Z',
        });
        assert.equal(seeded.verdict, 'allow');
        assert.ok(seeded.committed_hash);
        assert.ok(seeded.verdict_ref);
        anchors.push({ handle: anchorHandle, head: seeded.committed_hash });
        committedByHandle.set(anchorHandle, {
          hash: seeded.committed_hash,
          verdictDigest: seeded.verdict_digest,
        });
      }

      caseRes = await checkCases(meta, casesArb, async (tc) => {
        caseIdx += 1;
        const handle = `urn:mcard:mcard:knowledge:note:pbt-${caseIdx}-${tc.slug}`;
        const t1 = '2026-12-12T01:00:00Z';
        const t2 = '2026-12-12T02:00:00Z';

        if (tc.kind === 'allow_note') {
          const payload = { title: tc.title, body: tc.body, created_at: t1 };
          const res = await node.call('agent.propose_write', {
            target_handle: handle,
            card_kind: 'knowledge:note',
            content: payload,
            decided_at: t1,
          });
          assert.equal(res.verdict, 'allow');
          assert.ok(res.committed_hash && res.committed_hash.startsWith('sha256:'));
          assert.ok(res.verdict_ref && res.verdict_ref.startsWith('sha256:'));
          assert.equal(res.payload_digest, res.committed_hash);

          // Committed head must equal committed_hash and verdict card must be readable & bound.
          const head = await resolveHead(node, handle);
          assert.equal(head, res.committed_hash);
          const vCard = await node.call('card.get', { hash: res.verdict_ref });
          const vObj = JSON.parse(Buffer.from(vCard.content, 'base64').toString('utf8'));
          assert.equal(vObj.verdict, 'allow');
          assert.equal(vObj.payload_digest, res.committed_hash);
          assert.equal(vObj.verdict_digest, res.verdict_digest);
          committedByHandle.set(handle, {
            hash: res.committed_hash,
            verdictDigest: res.verdict_digest,
          });
          return;
        }

        // Denied proposal variants.
        let targetHandle = handle;
        let expectedReason = '';
        let reqParams = null;

        const { handle: anchorHandle, head: anchorHead } = anchors[caseIdx % anchors.length];
        if (tc.kind === 'deny_secret') {
          expectedReason = 'SecretPatternMatch';
          reqParams = {
            target_handle: targetHandle,
            card_kind: 'knowledge:note',
            content: { title: tc.title, body: 'leak sk-AbCdEf0123456789GhIjKlMnOp', created_at: t1 },
          };
        } else if (tc.kind === 'deny_prefix') {
          targetHandle = `urn:mcard:key:pbt-${caseIdx}-${tc.slug}`;
          expectedReason = 'HandlePrefixDenied';
          reqParams = {
            target_handle: targetHandle,
            card_kind: 'knowledge:note',
            content: { title: tc.title, body: tc.body, created_at: t1 },
            delegated_handle_families: ['agent:all'],
          };
        } else if (tc.kind === 'deny_schema') {
          expectedReason = 'SchemaInvalid';
          reqParams = {
            target_handle: targetHandle,
            card_kind: 'knowledge:note',
            content: { title: tc.title }, // missing body & created_at
          };
        } else if (tc.kind === 'deny_capability') {
          expectedReason = 'CapabilityNotDelegated';
          reqParams = {
            target_handle: targetHandle,
            card_kind: 'knowledge:note',
            content: { title: tc.title, body: tc.body, created_at: t1 },
            delegated_handle_families: ['execution:trace'],
          };
        } else if (tc.kind === 'deny_anchor') {
          targetHandle = anchorHandle;
          expectedReason = 'AnchorStale';
          reqParams = {
            target_handle: targetHandle,
            card_kind: 'knowledge:note',
            content: { title: tc.title, body: anchorBody, created_at: t1 },
            expected_previous: 'sha256:' + '0'.repeat(64),
          };
        } else if (tc.kind === 'deny_shrink') {
          targetHandle = anchorHandle;
          expectedReason = 'ShrinkOverLimit';
          reqParams = {
            target_handle: targetHandle,
            card_kind: 'knowledge:note',
            content: { title: 't', body: 'tiny', created_at: t1 },
            expected_previous: anchorHead,
          };
        } else {
          targetHandle = anchorHandle;
          expectedReason = 'GateError';
          reqParams = {
            target_handle: targetHandle,
            card_kind: 'knowledge:note',
            content: { title: tc.title, body: anchorBody, created_at: t1 },
            expected_previous: 'not-a-valid-sha256-anchor',
          };
        }

        const headBefore = await resolveHead(node, targetHandle);
        const beforeVerdicts = (await node.call('agent.verdicts', { target_handle: targetHandle, limit: 100 })).items;

        const r1 = await node.call('agent.propose_write', { ...reqParams, decided_at: t1 });
        assert.equal(r1.verdict, 'deny');
        assert.equal(r1.deny_reason, expectedReason);
        assert.equal(r1.committed_hash, undefined);
        assert.ok(r1.audit_ref && r1.audit_ref.startsWith('sha256:'));

        // Head must remain completely unchanged.
        const headAfter = await resolveHead(node, targetHandle);
        assert.equal(headAfter, headBefore, `Denied write mutated head for ${targetHandle}`);

        // Exactly one deny record added for this target handle.
        const afterVerdicts = (await node.call('agent.verdicts', { target_handle: targetHandle, limit: 100 })).items;
        const added = afterVerdicts.filter((v) => v.verdict === 'deny' && v.verdict_digest === r1.verdict_digest);
        assert.ok(added.length >= 1, 'Expected deny record readable through agent.verdicts');
        if (beforeVerdicts.length < 100) {
          assert.equal(afterVerdicts.length, beforeVerdicts.length + 1);
        }

        // Same proposal under different decided_at yields identical decision, reason, and verdict_digest.
        const r2 = await node.call('agent.propose_write', { ...reqParams, decided_at: t2 });
        assert.equal(r2.verdict, r1.verdict);
        assert.equal(r2.deny_reason, r1.deny_reason);
        assert.equal(r2.verdict_digest, r1.verdict_digest);
        assert.equal(await resolveHead(node, targetHandle), headBefore);
      });

      // Verify every committed handle in the run has a matching bound allow verdict in agent.verdicts.
      for (const [h, info] of committedByHandle.entries()) {
        const list = (await node.call('agent.verdicts', { target_handle: h, limit: 100 })).items;
        const match = list.find(
          (v) => v.verdict === 'allow' && v.payload_digest === info.hash && v.verdict_digest === info.verdictDigest,
        );
        assert.ok(match, `Committed handle ${h} missing bound allow verdict`);
      }
    });

    console.log(`laya-gate fast-check seed=${caseRes.seed} tests=${caseRes.tests}`);
    return { tests: caseRes.tests + 1, skips: 0, seed: caseRes.seed };
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
