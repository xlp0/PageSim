import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { createVerified } from '../lib/identity.mjs';
import { withNode } from '../lib/stdio-node.mjs';

export const meta = { name: 'library-sets', requires: ['TKN_NODE_BIN'], min_tests: 200 };

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
const LEAN_LIB_PATH = resolve(REPO_ROOT, 'clm/tools/formal/witnesses/tkn_17_card_algebra_lean.library.json');
const TLA_LIB_PATH = resolve(REPO_ROOT, 'clm/tools/formal/witnesses/tkn_17_card_algebra_tla.library.json');
const CARD_PATH = resolve(REPO_ROOT, 'clm/tools/formal/card_algebra.clm');
const LEAN_SRC_PATH = resolve(REPO_ROOT, 'clm/tools/formal/lean/CardAlgebraLaws.lean');
const TLA_SRC_PATH = resolve(REPO_ROOT, 'clm/tools/formal/tlaplus/CardAlgebraLaws.tla');
const TLA_CFG_PATH = resolve(REPO_ROOT, 'clm/tools/formal/tlaplus/CardAlgebraLaws.cfg');

function renderTlaVal(val) {
  if (val === null) return '[t |-> "null"]';
  if (typeof val === 'boolean') return `[t |-> "bool", v |-> ${val ? 'TRUE' : 'FALSE'}]`;
  if (typeof val === 'number') return `[t |-> "nat", v |-> ${val}]`;
  if (typeof val === 'string') return `[t |-> "str", v |-> "${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
  if (Array.isArray(val)) return `[t |-> "arr", v |-> <<${val.map(renderTlaVal).join(', ')}>>]`;
  const pairs = Object.keys(val).sort().map((k) => `<<${renderTlaVal(k)}, ${renderTlaVal(val[k])}>>`);
  return `[t |-> "obj", v |-> <<${pairs.join(', ')}>>]`;
}

async function putCard(node, buf) {
  const r = await node.call('card.put', { content: buf.toString('base64') });
  return r.hash;
}

async function examRun(node, params) {
  return node.start('exam.run', params, () => {}).reply;
}

export async function run({ paths, profile }) {
  const bin = paths.TKN_NODE_BIN;
  const leanLib = JSON.parse(await readFile(LEAN_LIB_PATH, 'utf8'));
  const tlaLib = JSON.parse(await readFile(TLA_LIB_PATH, 'utf8'));
  const [cardBytes, leanSrc, tlaSrc, tlaCfg] = await Promise.all([
    readFile(CARD_PATH),
    readFile(LEAN_SRC_PATH),
    readFile(TLA_SRC_PATH),
    readFile(TLA_CFG_PATH),
  ]);

  return await withNode(bin, profile, 'console', async (node) => {
    await createVerified(node, 'library-sets-lab');
    await node.call('session.open', { window: 'console' });

    const ccHash = await putCard(node, cardBytes);
    const leanSrcHash = await putCard(node, leanSrc);
    const tlaSrcHash = await putCard(node, tlaSrc);
    const tlaCfgHash = await putCard(node, tlaCfg);
    const bareLeanHash = await putCard(node, Buffer.from('theorem bare_ok : 2 + 2 = 4 := rfl\n', 'utf8'));
    const badCmdHash = await putCard(node, Buffer.from('theorem bad_cmd : 1 = 1 := rfl\n#eval 1 + 1\n', 'utf8'));

    // 1. Seed one real accepted Lean run with CardAlgebra library set -> extract lawRows -> run TLC with TLA+ set.
    let leanAcceptCount = 0;
    let tlaAcceptCount = 0;
    const sealedHandles = [];

    const leanRes = await examRun(node, {
      ref: leanSrcHash,
      runtime: 'lean',
      profile: 'lean_stable',
      strict: true,
      candidate_card: ccHash,
      library_sets: [leanLib.set_digest],
      axiom_probe: {
        theorems: [
          'augment_only_adds_conditions',
          'card_algebra_laws',
          'split_merge_returns_same_faces',
          'substitute_keeps_abstract_and_balanced',
        ],
        rows: ['lawRows'],
      },
    });
    assert.equal(leanRes.status, 'completed');
    assert.equal(leanRes.judgment.verdict, 'accept');
    assert.deepEqual(leanRes.judgment.libraries, [leanLib.set_digest]);
    assert.ok(Array.isArray(leanRes.rows?.lawRows) && leanRes.rows.lawRows.length > 0);
    leanAcceptCount += 1;
    sealedHandles.push(leanRes.judgment_card_hash);

    const rowsTla = `---- MODULE CardAlgebraRows ----\nRows == <<${leanRes.rows.lawRows.map(renderTlaVal).join(', ')}>>\n====\n`;
    const rowsHash = await putCard(node, Buffer.from(rowsTla, 'utf8'));

    const tlaRes = await examRun(node, {
      ref: tlaSrcHash,
      config_ref: tlaCfgHash,
      runtime: 'tlaplus',
      profile: 'tlc',
      strict: true,
      candidate_card: ccHash,
      library_sets: [tlaLib.set_digest],
      staged_inputs: [{ name: 'CardAlgebraRows.tla', digest: rowsHash }],
    });
    assert.equal(tlaRes.status, 'completed');
    assert.equal(tlaRes.judgment.verdict, 'accept');
    assert.deepEqual(tlaRes.judgment.libraries, [tlaLib.set_digest]);
    tlaAcceptCount += 1;
    sealedHandles.push(tlaRes.judgment_card_hash);

    // 2. Run >= 200 generated command sequences over exam.probe, exam.run (with/without library_sets),
    //    exam.witnesses, exam.cancel, and card.get.
    const seqArb = fc.record({
      op: fc.constantFrom(
        'probe_lean',
        'probe_tla',
        'run_unknown_set',
        'run_cross_runtime_set',
        'run_bare_user_cmd_refuse',
        'run_bare_without_set_unresolved',
        'witnesses_list',
        'card_get_sealed',
        'cancel_idle',
      ),
      limit: fc.integer({ min: 1, max: 10 }),
      bogusHex: fc.stringMatching(/^[0-9a-f]{64}$/),
    });

    let completed = 0;
    let bareUnresolvedDone = false;
    await fc.assert(
      fc.asyncProperty(seqArb, async (step) => {
        if (step.op === 'probe_lean') {
          const p = await node.call('exam.probe', { runtime: 'lean', profile: 'lean_stable' });
          assert.equal(p.probes.length, 1);
          assert.equal(p.probes[0].runtime, 'lean');
          if (!p.probes[0].available) assert.equal(p.probes[0].status, 'SkippedUnavailable');
        } else if (step.op === 'probe_tla') {
          const p = await node.call('exam.probe', { runtime: 'tlaplus', profile: 'tlc' });
          assert.equal(p.probes.length, 1);
          assert.equal(p.probes[0].runtime, 'tlaplus');
        } else if (step.op === 'run_unknown_set') {
          const digest = step.bogusHex === leanLib.set_digest ? '0'.repeat(64) : step.bogusHex;
          await assert.rejects(
            examRun(node, { ref: bareLeanHash, runtime: 'lean', library_sets: [digest] }),
            (e) => e.kind === 'LibrarySetUnknown',
          );
        } else if (step.op === 'run_cross_runtime_set') {
          await assert.rejects(
            examRun(node, { ref: bareLeanHash, runtime: 'lean', library_sets: [tlaLib.set_digest] }),
            (e) => e.kind === 'LibrarySetUnknown',
          );
        } else if (step.op === 'run_bare_user_cmd_refuse') {
          const r = await examRun(node, { ref: badCmdHash, runtime: 'lean' });
          assert.equal(r.judgment.verdict, 'refuse');
          assert.deepEqual(r.judgment.libraries, []);
        } else if (step.op === 'run_bare_without_set_unresolved') {
          if (!bareUnresolvedDone) {
            const r = await examRun(node, { ref: bareLeanHash, runtime: 'lean' });
            assert.equal(r.judgment.verdict, 'unresolved');
            assert.deepEqual(r.judgment.libraries, []);
            bareUnresolvedDone = true;
          } else {
            const p = await node.call('exam.probe', { runtime: 'lean' });
            assert.equal(p.probes[0].runtime, 'lean');
          }
        } else if (step.op === 'witnesses_list') {
          const w = await node.call('exam.witnesses', { limit: step.limit });
          assert.ok(Array.isArray(w.items) && w.items.length >= 1 && w.items.length <= step.limit);
          for (const item of w.items) {
            if (item.judgment?.verdict === 'accept') {
              assert.ok(Array.isArray(item.judgment.libraries) && item.judgment.libraries.length > 0);
              if (item.judgment.evidence_class === 'proof') {
                assert.deepEqual(item.judgment.libraries, [leanLib.set_digest]);
              } else if (item.judgment.evidence_class === 'model_check') {
                assert.deepEqual(item.judgment.libraries, [tlaLib.set_digest]);
              }
            }
          }
        } else if (step.op === 'card_get_sealed') {
          const target = sealedHandles[completed % sealedHandles.length];
          const card = await node.call('card.get', { hash: target });
          const parsed = JSON.parse(Buffer.from(card.content, 'base64').toString('utf8'));
          assert.equal(parsed.verdict, 'accept');
        } else if (step.op === 'cancel_idle') {
          await assert.rejects(
            node.call('exam.cancel', { id: 999999 }),
            (e) => e.kind === 'InvalidParams' || e.kind === 'NotFound',
          );
        }
        completed += 1;
      }),
      { numRuns: 200, seed: 20261213 },
    );

    assert.ok(completed >= 200, `expected >= 200 sequences, ran ${completed}`);
    assert.ok(leanAcceptCount >= 1 && tlaAcceptCount >= 1, 'expected >= 1 accept per set-bearing runtime');
    return { tests: completed, skips: 0, survivors: [], leanAcceptCount, tlaAcceptCount };
  });
}
