import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handoffEvidence } from '../../../tools/node-lab/lib/aft-handoff.mjs';

const reference = `blake3:${'1'.repeat(64)}`;
const handoff = `blake3:${'2'.repeat(64)}`;
const element = { reference, handoff, verified: true };

test('records the console read of the handed-over reference', () => {
  const evidence = handoffEvidence({ reference, element, gatewayHash: reference });
  assert.deepEqual(evidence.payload, { reference });
  assert.deepEqual(evidence.destination_read,
    { window: 'console', place: 'console:gateway', method: 'card.get', hash: reference, verified: true });
  assert.equal(evidence.handoff_card, handoff);
});

test('refuses when the console showed nothing, another reference or an unverified card', () => {
  assert.throws(() => handoffEvidence({ reference, element: null, gatewayHash: reference }), /no verified handoff/);
  assert.throws(() => handoffEvidence({ reference, element: { ...element, reference: handoff }, gatewayHash: reference }),
    /not blake3/);
  assert.throws(() => handoffEvidence({ reference, element: { ...element, verified: false }, gatewayHash: reference }),
    /did not verify/);
});

test('refuses when the console gateway does not serve the card', () => {
  assert.throws(() => handoffEvidence({ reference, element, gatewayHash: undefined }), /does not serve/);
});
