import assert from 'node:assert/strict';
import fc from 'fast-check';
import { canonicalJson, sha256 } from './canonical-json.mjs';

export function computeFailureFingerprint(lawId, errorKind, messageShape) {
  return 'sha256:' + sha256(canonicalJson({ law_id: lawId, error_kind: errorKind, message_shape: messageShape }));
}

function asBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

export const GATEWAY_ARBITRARIES = {
  card_bytes_roundtrip: fc
    .oneof(
      fc.constant(Buffer.alloc(0)),
      fc.uint8Array({ minLength: 1, maxLength: 64 }).map((arr) => Buffer.from(arr)),
      fc.string({ minLength: 0, maxLength: 64 }).map((s) => Buffer.from(s, 'utf8')),
      fc.record({ k: fc.string({ minLength: 1, maxLength: 12 }), n: fc.integer({ min: -100, max: 100 }) }).map((o) =>
        Buffer.from(canonicalJson({ k: o.k, n: o.n }), 'utf8'),
      ),
    )
    .map((buf) => ({ payload_b64: asBase64(buf) })),

  card_storage_hash_deterministic: fc
    .uint8Array({ minLength: 0, maxLength: 64 })
    .map((arr) => ({ payload_b64: asBase64(arr) })),

  handle_history_roundtrip: fc
    .record({
      slug: fc.stringMatching(/^[a-z0-9]{4,12}$/),
      payloads: fc.uniqueArray(fc.string({ minLength: 1, maxLength: 24 }), { minLength: 2, maxLength: 4 }),
    })
    .map(({ slug, payloads }) => ({
      slug,
      payloads_b64: payloads.map((s) => asBase64(Buffer.from(s, 'utf8'))),
    })),

  absent_coeffect_read: fc
    .record({
      absent_slug: fc.stringMatching(/^[a-z0-9]{6,12}$/),
      present_slug: fc.stringMatching(/^[a-z0-9]{6,12}$/),
      payload: fc.string({ minLength: 1, maxLength: 32 }),
    })
    .filter(({ absent_slug, present_slug }) => absent_slug !== present_slug)
    .map(({ absent_slug, present_slug, payload }) => ({
      absent_slug,
      present_slug,
      payload_b64: asBase64(Buffer.from(payload, 'utf8')),
    })),
};

export const GATEWAY_LAWS = {
  async card_bytes_roundtrip(node, values) {
    assert.equal(typeof values?.payload_b64, 'string');
    const submitted = Buffer.from(values.payload_b64, 'base64');
    const expectedHash = 'sha256:' + sha256(submitted);
    const put = await node.call('card.put', { content: values.payload_b64 });
    assert.equal(put.hash, expectedHash);
    const got = await node.call('card.get', { hash: put.hash });
    assert.equal(got.hash, expectedHash);
    assert.deepEqual(Buffer.from(got.content, 'base64'), submitted);
  },

  async card_storage_hash_deterministic(node, values) {
    assert.equal(typeof values?.payload_b64, 'string');
    const p1 = await node.call('card.put', { content: values.payload_b64 });
    const p2 = await node.call('card.put', { content: values.payload_b64 });
    assert.equal(p1.hash, p2.hash);
    assert.equal(p1.hash, 'sha256:' + sha256(Buffer.from(values.payload_b64, 'base64')));
  },

  async handle_history_roundtrip(node, values, counters) {
    assert.equal(typeof values?.slug, 'string');
    assert.ok(Array.isArray(values?.payloads_b64) && values.payloads_b64.length >= 2);
    const handle = `urn:mcard:mcard:record:pbt-hist-${values.slug}-${counters.seq++}`;
    const hashes = [];
    for (const content of values.payloads_b64) {
      const put = await node.call('card.put', { content });
      await node.call('handle.bind', { handle, hash: put.hash });
      hashes.push(put.hash);
    }
    const resolved = await node.call('handle.resolve', { handle });
    assert.equal(resolved.hash, hashes.at(-1));
    const hist = await node.call('handle.history', { handle });
    assert.deepEqual(hist.items, hashes.slice(0, -1));
    // Companion check: a no-op rebind to the current head records a duplicate history entry,
    // which fails strict unchanged-history equality as the documented failing companion.
    await node.call('handle.bind', { handle, hash: hashes.at(-1) });
    const histAfterNoop = await node.call('handle.history', { handle });
    let noopFailedAsExpected = false;
    try {
      assert.deepEqual(histAfterNoop.items, hist.items);
    } catch {
      noopFailedAsExpected = true;
    }
    assert.equal(noopFailedAsExpected, true, 'no-op rebind companion must fail unchanged-history check');
    assert.deepEqual(histAfterNoop.items, hashes);
    counters.noopRebindVerified++;
  },

  async absent_coeffect_read(node, values, counters) {
    assert.equal(typeof values?.absent_slug, 'string');
    assert.equal(typeof values?.present_slug, 'string');
    const absentHandle = `urn:mcard:mcard:record:pbt-absent-${values.absent_slug}-${counters.seq++}`;
    let refused = false;
    try {
      await node.call('handle.resolve', { handle: absentHandle });
    } catch (err) {
      refused = err?.kind === 'Unavailable';
    }
    assert.equal(refused, true, 'absent handle read must fail cleanly with Unavailable');
    counters.absentReads++;

    const presentHandle = `urn:mcard:mcard:record:pbt-present-${values.present_slug}-${counters.seq++}`;
    const put = await node.call('card.put', { content: values.payload_b64 });
    await node.call('handle.bind', { handle: presentHandle, hash: put.hash });
    const resolved = await node.call('handle.resolve', { handle: presentHandle });
    assert.equal(resolved.hash, put.hash);
    counters.presentReads++;
  },
};

export async function executeGatewayLaw(node, lawId, values, counters) {
  const fn = GATEWAY_LAWS[lawId];
  if (!fn) {
    throw new Error(`unregistered gateway law_id: ${lawId}`);
  }
  await fn(node, values, counters);
}
