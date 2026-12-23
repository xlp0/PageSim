import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DRAG_SPEC_IR_SCHEMA_VERSION,
  DRAG_SPEC_IR_V2_SCHEMA_VERSION,
  compileDragSpec,
  projectDragSpecToZx,
} from '@pkcjs/poly-ir';
import { DEFAULT_LAB_DRAG_SPEC, DEFAULT_LAB_SNAPSHOT } from '../fixtures/labDragFixtures.js';
import { createAtom } from '../../src/islands/createAtom.js';
import { checkDependencyManifests } from '../../scripts/check-pkc-client-contract.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('AFT-04C lab uses one finite v2 direction set for pointer, keyboard and touch', () => {
  const spec = DEFAULT_LAB_DRAG_SPEC;
  assert.equal(spec.schemaVersion, DRAG_SPEC_IR_V2_SCHEMA_VERSION);
  assert.equal(spec.observationSpace.kind, 'euclidean2d');
  assert.equal(spec.root.tieBreak, 'ambiguous');
  const compiled = compileDragSpec(spec);
  for (const { targetId, anchor } of spec.root.candidates) {
    assert.ok(Number.isFinite(anchor.x) && Number.isFinite(anchor.y));
    const pointer = compiled.preview(DEFAULT_LAB_SNAPSHOT, { pointer2d: anchor, modality: 'pointer' });
    assert.equal(pointer.state, 'candidate');
    assert.equal(pointer.targetId, targetId);
    assert.deepEqual(pointer.candidateIntent.payload.anchor, anchor);
    for (const modality of ['touch', 'keyboard']) {
      const viaId = compiled.preview(DEFAULT_LAB_SNAPSHOT, { selectedTargetId: targetId, modality });
      assert.deepEqual(viaId.candidateIntent.payload, pointer.candidateIntent.payload);
      assert.equal(viaId.candidateIntent.inputModality, modality);
    }
  }
  const tie = compiled.preview(DEFAULT_LAB_SNAPSHOT, { pointer2d: { x: 544, y: 0 } });
  assert.equal(tie.state, 'ambiguous');
  assert.deepEqual(tie.tiedTargetIds, ['slot-compact', 'slot-tablet']);
  assert.equal(tie.candidateIntent, undefined);
  const zx = projectDragSpecToZx(spec, { previewState: tie.state });
  assert.equal(zx.readOnly, true);
  assert.equal(zx.equivalenceLawsAsserted, false);
});

test('AFT-04C refuses missing tie policy and non-finite directions', () => {
  const spec = structuredClone(DEFAULT_LAB_DRAG_SPEC);
  delete spec.root.tieBreak;
  assert.throws(() => compileDragSpec(spec), /tieBreak/);
  spec.root.tieBreak = 'ambiguous';
  spec.root.candidates[0].anchor.x = Infinity;
  assert.throws(() => compileDragSpec(spec), /non-finite number/);
});

test('AFT-04C client refuses a local, floating or substituted poly-ir pin', () => {
  const read = file => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, file)));
  const pkg = read('package.json');
  const lock = read('package-lock.json');
  assert.deepEqual(checkDependencyManifests(pkg, lock), []);
  for (const pin of ['file:./preview', 'workspace:*', 'link:../preview', '^0.0.1']) {
    const changed = structuredClone(pkg);
    changed.dependencies['@pkcjs/poly-ir'] = pin;
    assert.ok(checkDependencyManifests(changed, lock).some(v => v.includes('poly-ir')));
  }
  lock.packages['node_modules/@pkcjs/poly-ir'].resolved = 'file:./preview';
  assert.ok(checkDependencyManifests(pkg, lock).some(v => v.includes('poly-ir')));
});

test('PKC-06 PageSim Dragology preview parity across pointer, keyboard, and touch', () => {
  const ir = {
    schemaVersion: DRAG_SPEC_IR_SCHEMA_VERSION,
    specId: 'parity-spec',
    inputPortType: 'position',
    outputPortType: 'position',
    unit: 'px',
    root: {
      op: 'chain',
      id: 'c-root',
      steps: [
        {
          op: 'guard',
          id: 'g-mode',
          predicate: { kind: 'eq', field: 'mode', value: 'active' },
          child: {
            op: 'whenFar',
            id: 'wf-1',
            anchor: 500,
            threshold: 400,
            near: DEFAULT_LAB_DRAG_SPEC.root,
            far: {
              op: 'coproduct',
              id: 'cp-1',
              branches: [
                { op: 'between', id: 'bw-fallback', min: 100, max: 900, targetId: 'slot-tablet', clamp: true },
              ],
            },
          },
        },
        {
          op: 'product',
          id: 'pr-1',
          factors: [
            { op: 'between', id: 'bw-clamp', min: 0, max: 1400, targetId: 'slot-tablet', clamp: true },
            { op: 'vary', id: 'v-snap', parameter: 'snapCoord', targetId: 'slot-tablet', step: 16 },
          ],
        },
      ],
    },
  };

  const compiled = compileDragSpec(ir);
  const ptr = compiled.preview(DEFAULT_LAB_SNAPSHOT, { pointerCoord: 760, params: { mode: 'active', snapCoord: 760 }, modality: 'pointer' });
  const kbd = compiled.preview(DEFAULT_LAB_SNAPSHOT, { pointerCoord: 760, params: { mode: 'active', snapCoord: 760 }, modality: 'keyboard' });
  const tch = compiled.preview(DEFAULT_LAB_SNAPSHOT, { pointerCoord: 760, params: { mode: 'active', snapCoord: 760 }, modality: 'touch' });

  assert.equal(ptr.state, 'candidate');
  assert.equal(ptr.targetId, 'slot-tablet');
  assert.deepEqual(kbd.candidateIntent.payload, ptr.candidateIntent.payload);
  assert.deepEqual(tch.candidateIntent.payload, ptr.candidateIntent.payload);

  // Tie detection -> ambiguous
  const tied = compileDragSpec(
    {
      schemaVersion: DRAG_SPEC_IR_SCHEMA_VERSION,
      specId: 'tie-spec',
      inputPortType: 'position',
      outputPortType: 'position',
      unit: 'px',
      root: {
        op: 'closest',
        id: 'tie',
        candidates: [
          { targetId: 'a', position: 0 },
          { targetId: 'b', position: 100 },
        ],
      },
    },
  ).preview(DEFAULT_LAB_SNAPSHOT, { pointerCoord: 50 });
  assert.equal(tied.state, 'ambiguous');

  // Blocked affordance
  const blocked = compileDragSpec(DEFAULT_LAB_DRAG_SPEC).preview({ ...DEFAULT_LAB_SNAPSHOT, affordanceIds: [] }, { pointerCoord: 320 });
  assert.equal(blocked.state, 'blocked');

  // Stale snapshot cancellation & budget exhaustion
  const cancelled = compileDragSpec(DEFAULT_LAB_DRAG_SPEC).preview(DEFAULT_LAB_SNAPSHOT, { initialSnapshotVersion: 99 });
  assert.equal(cancelled.state, 'cancelled');
  const budgeted = compileDragSpec(ir, { maxOps: 1 }).preview(DEFAULT_LAB_SNAPSHOT, { pointerCoord: 760, params: { mode: 'active' } });
  assert.equal(budgeted.state, 'blocked');
  assert.equal(budgeted.reason, 'budget_exceeded');

  // Read-only ZX diagram projection & Atom subscription cleanup
  const zx = projectDragSpecToZx(ir, { previewState: 'candidate' });
  assert.equal(zx.readOnly, true);
  assert.equal(zx.equivalenceLawsAsserted, false);
  assert.ok(zx.spiders.length >= 4);

  const atom = createAtom(0);
  const seen = [];
  const unsub = atom.subscribe((v) => seen.push(v));
  atom.set(1);
  unsub();
  atom.set(2);
  assert.deepEqual(seen, [0, 1]);
});

test('PkcCardIsland uses <pkc-card> and preact/hooks with zero React, ws, fetch, or clm-kernel imports', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'src/islands/PkcCardIsland.jsx'), 'utf8');
  assert.ok(src.includes('<pkc-card'), 'PkcCardIsland must render <pkc-card>');
  assert.ok(src.includes("from 'preact/hooks'"), 'PkcCardIsland must use preact/hooks');
  assert.equal(/\bfrom\s+['"](?:react|react-dom|ws|clm-kernel)/.test(src), false);
  assert.equal(/\bfetch\s*\(/.test(src), false);
});
