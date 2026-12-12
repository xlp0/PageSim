import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { canonicalJson, sha256 } from '../lib/canonical-json.mjs';
import { createVerified } from '../lib/identity.mjs';
import { withNode } from '../lib/stdio-node.mjs';

export const meta = { name: 'turn-sequences', requires: ['TKN_NODE_BIN'], min_tests: 200 };

function combineVerdict(a, b) {
  if (a === 'refuse' || b === 'refuse') return 'refuse';
  if (a === 'unresolved' || b === 'unresolved') return 'unresolved';
  return 'accept';
}

function outcomeToVerdict(o) {
  if (o === 'accepted') return 'accept';
  if (o === 'refused') return 'refuse';
  return 'unresolved';
}

function okFold(outcomes) {
  return outcomes.reduce((acc, o) => combineVerdict(acc, outcomeToVerdict(o)), 'accept');
}

function makeClmDoc(tag, extraPost = null) {
  const posts = extraPost ? `["q1", "${extraPost}"]` : '["q1"]';
  return (
    `clm:\n` +
    `  abstract_spec:\n` +
    `    purpose: seq_${tag}\n` +
    `    invariants:\n` +
    `      preconditions: ["p1"]\n` +
    `      postconditions: ${posts}\n` +
    `  concrete_impl:\n` +
    `    operation: op_${tag}\n` +
    `    runtime: rust\n` +
    `  balanced_exp:\n` +
    `    expectation: ok_${tag}\n`
  );
}

function makeConvMsg(owner, nonce, text) {
  const conv = { schema: 'tkn.conversation.v1', owner, channel: 'lab', nonce };
  const convRef = 'sha256:' + sha256(canonicalJson(conv));
  const msgBuf = Buffer.from(text, 'utf8');
  const msgRef = 'sha256:' + sha256(msgBuf);
  const msg = { encoding: 'base64', content: msgBuf.toString('base64') };
  return { conv, convRef, msg, msgRef };
}

async function putCard(node, text) {
  const r = await node.call('card.put', { content: Buffer.from(text, 'utf8').toString('base64') });
  return r.hash;
}

export async function run({ paths, profile }) {
  const bin = paths.TKN_NODE_BIN;

  const foldRecords = [];
  const vectorRecords = [];

  await withNode(bin, profile, 'console', async (node) => {
    await createVerified(node, 'turn-lab');
    const { subject } = await node.call('session.open', { window: 'console' });

    const shapesResp = await node.call('turn.shapes', {});
    assert.ok(shapesResp.shapes.length >= 5, 'expected >= 5 declared turn shapes');

    const replOkHash = await putCard(node, 'concrete_impl:\n  operation: repl_v2\n  runtime: rust\n');
    const augOkHash = await putCard(node, 'postcondition: "q_aug"\n');

    // 1. 200 generated three-turn sequences through live `turn.fire`
    let seqIndex = 0;
    const arb = fc.record({
      tag: fc.stringMatching(/^[a-z0-9]{2,8}$/),
      op2: fc.constantFrom('clm_substitute', 'clm_augment'),
      step3Mode: fc.constantFrom('split', 'unresolved_wait'),
    });

    await fc.assert(
      fc.asyncProperty(arb, async ({ tag, op2, step3Mode }) => {
        const idx = seqIndex++;
        const srcHash = await putCard(node, makeClmDoc(`${tag}_${idx}`));
        const { conv, convRef, msg, msgRef } = makeConvMsg(subject, `seq-${idx}`, `turn-seq-${idx}`);

        // Turn 1: clm_substitute or clm_augment from source
        const t1Slots =
          op2 === 'clm_substitute'
            ? [
                { slot: 'source', ref: srcHash, digest: srcHash },
                { slot: 'replacement', ref: replOkHash, digest: replOkHash },
              ]
            : [
                { slot: 'source', ref: srcHash, digest: srcHash },
                { slot: 'augmentation', ref: augOkHash, digest: augOkHash },
              ];
        const t1 = await node.call('turn.fire', {
          request: {
            conversation_ref: convRef,
            message_ref: msgRef,
            predecessor_ref: null,
            attempt_id: `s1-${idx}`,
            shape: op2,
            slots: t1Slots,
            conversation: conv,
            message: msg,
          },
          dry_run: false,
        });
        assert.equal(t1.outcome, 'accepted');
        const out1Hash = t1.produced[0].hash;

        // Turn 2: clm_split on Turn 1's exact output digest
        const t2 = await node.call('turn.fire', {
          request: {
            conversation_ref: convRef,
            message_ref: msgRef,
            predecessor_ref: t1.turn_digest,
            attempt_id: `s2-${idx}`,
            shape: 'clm_split',
            slots: [{ slot: 'source', ref: out1Hash, digest: out1Hash }],
          },
          dry_run: false,
        });
        assert.equal(t2.outcome, 'accepted');
        const [aOut, cOut, bOut] = t2.produced;

        // Turn 3: either clm_merge (accepted) or explicit waiting-frame clarification (unresolved)
        let o3;
        let t3Digest = null;
        if (step3Mode === 'unresolved_wait') {
          const t3 = await node.call('turn.fire', {
            request: {
              conversation_ref: convRef,
              message_ref: msgRef,
              predecessor_ref: t2.turn_digest,
              attempt_id: `s3-${idx}`,
              shape: 'clm_substitute',
              slots: [{ slot: 'source', ref: out1Hash, digest: out1Hash }],
              clarification: { expected_slot: 'replacement', prompt: 'awaiting child' },
            },
            dry_run: false,
          });
          assert.equal(t3.outcome, 'unresolved');
          o3 = 'unresolved';
        } else {
          const t3 = await node.call('turn.fire', {
            request: {
              conversation_ref: convRef,
              message_ref: msgRef,
              predecessor_ref: t2.turn_digest,
              attempt_id: `s3-${idx}`,
              shape: 'clm_merge',
              slots: [
                { slot: 'abstract', ref: aOut.hash, digest: aOut.hash },
                { slot: 'concrete', ref: cOut.hash, digest: cOut.hash },
                { slot: 'balanced', ref: bOut.hash, digest: bOut.hash },
              ],
            },
            dry_run: false,
          });
          assert.equal(t3.outcome, 'accepted');
          o3 = 'accepted';
          t3Digest = t3.turn_digest;
        }

        const outcomes = [t1.outcome, t2.outcome, o3];
        const whole = okFold(outcomes);
        const split1 = combineVerdict(okFold(outcomes.slice(0, 1)), okFold(outcomes.slice(1)));
        const split2 = combineVerdict(okFold(outcomes.slice(0, 2)), okFold(outcomes.slice(2)));
        assert.equal(whole, split1);
        assert.equal(whole, split2);
        if (o3 === 'unresolved') {
          assert.equal(whole, 'unresolved');
        }
        if (idx < 10) {
          foldRecords.push({ idx, outcomes, whole, split1, split2 });
          vectorRecords.push({
            idx,
            t1_digest: t1.turn_digest,
            t2_digest: t2.turn_digest,
            t3_digest: t3Digest,
            verdict: whole,
          });
        }
      }),
      { numRuns: 200, seed: 20261212 },
    );

    // 2. Disjoint-slot commutativity in both orders -> identical output hashes and logical marking
    const srcA = await putCard(node, makeClmDoc('disjoint_a'));
    const srcB = await putCard(node, makeClmDoc('disjoint_b'));
    const runDisjointOrder = async (order, nonce) => {
      const { conv, convRef, msg, msgRef } = makeConvMsg(subject, nonce, 'disjoint');
      const bootstrap = await node.call('turn.fire', {
        request: {
          conversation_ref: convRef,
          message_ref: msgRef,
          predecessor_ref: null,
          attempt_id: 'boot',
          shape: 'clm_split',
          slots: [{ slot: 'source', ref: srcA, digest: srcA }],
          conversation: conv,
          message: msg,
        },
        dry_run: false,
      });
      const outMap = {};
      for (const which of order) {
        if (which === 'A') {
          const r = await node.call('turn.fire', {
            request: {
              conversation_ref: convRef,
              message_ref: msgRef,
              predecessor_ref: bootstrap.turn_digest,
              attempt_id: 'slot-A',
              shape: 'clm_merge',
              slots: [
                { slot: 'abstract', ref: bootstrap.produced[0].hash, digest: bootstrap.produced[0].hash },
                { slot: 'concrete', ref: bootstrap.produced[1].hash, digest: bootstrap.produced[1].hash },
              ],
            },
            dry_run: false,
          });
          assert.equal(r.outcome, 'accepted');
          outMap.A = r.produced.map((p) => p.hash);
        } else {
          const r = await node.call('turn.fire', {
            request: {
              conversation_ref: convRef,
              message_ref: msgRef,
              predecessor_ref: bootstrap.turn_digest,
              attempt_id: 'slot-B',
              shape: 'clm_augment',
              slots: [
                { slot: 'source', ref: srcB, digest: srcB },
                { slot: 'augmentation', ref: augOkHash, digest: augOkHash },
              ],
            },
            dry_run: false,
          });
          assert.equal(r.outcome, 'accepted');
          outMap.B = r.produced.map((p) => p.hash);
        }
      }
      return outMap;
    };

    const ab = await runDisjointOrder(['A', 'B'], 'disjoint-ab');
    const ba = await runDisjointOrder(['B', 'A'], 'disjoint-ba');
    assert.deepEqual(ab, ba, 'disjoint-slot pairs must commute to identical output hashes');

    // Write verification evidence files only when explicitly requested via TKN_EVIDENCE_DIR (`INV-TKN-10`).
    const evidenceDir = process.env.TKN_EVIDENCE_DIR;
    if (evidenceDir) {
      await mkdir(evidenceDir, { recursive: true });
      await writeFile(
        resolve(evidenceDir, 'tkn-11-turn-vectors.json'),
        JSON.stringify(
          {
            schema: 'tkn.11.turn_vectors_evidence.v1',
            generated_sequences: seqIndex,
            disjoint_slot_commutativity: { ab, ba, identical: true },
            sample_sequences: vectorRecords,
          },
          null,
          2,
        ) + '\n',
        'utf8',
      );
      await writeFile(
        resolve(evidenceDir, 'tkn-11-fold-report.json'),
        JSON.stringify(
          {
            schema: 'tkn.11.fold_report.v1',
            unit_ok_empty: okFold([]),
            pair_checks: {
              accept_unresolved: combineVerdict('accept', 'unresolved'),
              unresolved_refuse: combineVerdict('unresolved', 'refuse'),
              accept_accept: combineVerdict('accept', 'accept'),
            },
            total_three_turn_sequences: seqIndex,
            split_point_samples: foldRecords,
          },
          null,
          2,
        ) + '\n',
        'utf8',
      );
    }
  });

  return {
    tests: 201,
    skips: 0,
    cases: ['200-three-turn-sequences-and-unresolved-child', 'disjoint-slot-commutativity'],
  };
}
