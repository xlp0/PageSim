import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import fc from 'fast-check';
import { canonicalJson, sha256 } from '../lib/canonical-json.mjs';
import { createVerified } from '../lib/identity.mjs';
import { allocatePort, startLabNode, startRnsd, verifyRnsdVersion } from '../lib/mesh-lab.mjs';
import { checkCases } from '../lib/properties.mjs';

export const meta = {
  name: 'seed-fetch',
  requires: ['TKN_NODE_BIN', 'TKN_RNSD_BIN', 'TKN_RETICULUM_SIDECAR', 'TKN_RNS_PYTHON'],
  min_tests: 100,
};

const MDU = 431;
const SIZES = [1, 64, 340, 352, MDU - 1, MDU, MDU + 1, 1024, 2048];

async function waitForPeer(node, destHash, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await node.call('peer.list', {});
    if ((res.peers ?? []).some((p) => p.destination_hash === destHash)) return;
    await delay(250);
  }
  throw new Error(`peer ${destHash} not observed within ${timeoutMs}ms`);
}

function clientPolicy(presence, port) {
  return {
    version: 1,
    sequence: 1,
    presence,
    transport: false,
    interfaces: [{
      name: 'LabTCP',
      kind: 'TCPClientInterface',
      enabled: true,
      target_host: '127.0.0.1',
      target_port: port,
    }],
    issued_at: new Date().toISOString(),
  };
}

export async function run({ paths, output }) {
  verifyRnsdVersion(paths.TKN_RNSD_BIN);
  const relayPort = await allocatePort();
  const rnsd = await startRnsd({
    rnsdBin: paths.TKN_RNSD_BIN,
    configDir: join(output, 'rnsd'),
    port: relayPort,
  });

  const nodes = [];
  const counts = {
    public: 0,
    protected: 0,
    anon: 0,
    identified: 0,
    frames: 0,
    resource: 0,
    denied: 0,
  };
  let nextSlot = 0;
  const recentByFetcher = [[], [], []];

  async function bootNode(name, presence, idx) {
    const pDir = join(output, `prof-${name}-${idx}`);
    const vDir = join(output, `vault-${name}-${idx}`);
    await Promise.all([
      mkdir(pDir, { recursive: true, mode: 0o700 }),
      mkdir(vDir, { recursive: true, mode: 0o700 }),
    ]);
    const node = startLabNode({
      nodeBin: paths.TKN_NODE_BIN,
      profileDir: pDir,
      sidecarBin: paths.TKN_RETICULUM_SIDECAR,
      vaultRoot: vDir,
    });
    nodes.push(node);
    await createVerified(node, name);
    const { subject } = await node.open();
    await node.call('vault.set_budget', { budget_bytes: 32 * 1024 * 1024 });
    await node.call('routing.policy.apply', { body: clientPolicy(presence, relayPort), expected_sequence: 0 });
    const started = await node.call('reticulum.start', {});
    return { node, dest: started.destination_hash, subject };
  }

  try {
    const anon = await bootNode('anon', 'listening', 0);
    const fetchers = [
      await bootNode('id-0', 'listening', 0),
      await bootNode('id-1', 'listening', 1),
      await bootNode('id-2', 'listening', 2),
    ];
    await delay(500);
    const pub = await bootNode('pub', 'announcing', 0);

    const announceTimeoutMs = process.platform === 'linux' ? 30_000 : 120_000;
    const pubExport = await pub.node.call('reticulum.binding_export', {});
    const pubCard = pubExport.card;
    for (const f of fetchers) {
      await waitForPeer(f.node, pub.dest, announceTimeoutMs);
      const proved = await f.node.call('peer.import_binding', { destination_hash: pub.dest, verify_only: true });
      assert.equal(proved.rung, 'proven', '/pkc/binding must prove pkc.node destination');
      const exp = await f.node.call('reticulum.binding_export', {});
      await pub.node.call('peer.import_binding', { card: exp.card });
      await pub.node.call('grant.issue', {
        peer: exp.card.delegation.body.delegator_key,
        actions: ['service.pkc.asset.read'],
      });
    }
    await waitForPeer(anon.node, pub.dest, announceTimeoutMs);

    // PCard-shaped vault delivery must not alter turn.list
    const srcHash = (await fetchers[0].node.call('card.put', {
      content: Buffer.from('clm:\n  abstract_spec:\n    purpose: p0\n    invariants:\n      preconditions: ["p1"]\n      postconditions: ["q1"]\n  concrete_impl:\n    operation: o0\n    runtime: rust\n  balanced_exp:\n    expectation: e0\n', 'utf8').toString('base64'),
    })).hash;
    const augHash = (await fetchers[0].node.call('card.put', {
      content: Buffer.from('postcondition: "q_aug"\n', 'utf8').toString('base64'),
    })).hash;
    const conv = { schema: 'tkn.conversation.v1', owner: fetchers[0].subject, channel: 'lab', nonce: 'seed-1' };
    const convRef = 'sha256:' + sha256(canonicalJson(conv));
    const msgBuf = Buffer.from('hello-turn', 'utf8');
    const msgRef = 'sha256:' + sha256(msgBuf);
    const t0 = await fetchers[0].node.call('turn.fire', {
      request: {
        conversation_ref: convRef,
        message_ref: msgRef,
        predecessor_ref: null,
        attempt_id: 'seed-init',
        shape: 'clm_augment',
        slots: [
          { slot: 'source', ref: srcHash, digest: srcHash },
          { slot: 'augmentation', ref: augHash, digest: augHash },
        ],
        conversation: conv,
        message: { encoding: 'base64', content: msgBuf.toString('base64') },
      },
      dry_run: false,
    });
    assert.equal(t0.outcome, 'accepted');
    const turnsBefore = await fetchers[0].node.call('turn.list', { conversation_ref: convRef });
    assert.ok(Array.isArray(turnsBefore.items ?? turnsBefore.entries ?? turnsBefore.turns), JSON.stringify(turnsBefore));
    const pcardBlob = Buffer.from(canonicalJson({ kind: 'pcard', card_type: 'pcard', title: 'mesh-pcard' }));
    const pcardHash = 'sha256:' + sha256(pcardBlob);
    await pub.node.call('vault.put', { hash: pcardHash, content: pcardBlob.toString('base64') });
    await pub.node.call('seed.publish', { hash: pcardHash, visibility: 'public' });
    const fetchedPcard = await fetchers[0].node.call('seed.fetch', { destination_hash: pub.dest, hash: pcardHash });
    assert.equal(fetchedPcard.bytes, pcardBlob.length);
    const turnsAfter = await fetchers[0].node.call('turn.list', { conversation_ref: convRef });
    assert.deepEqual(turnsAfter, turnsBefore, 'vault PCard delivery must leave turn.list unchanged');

    const seenByIdx = new Map();
    const gen = fc.record({
      size: fc.constantFrom(...SIZES),
      visibility: fc.constantFrom('public', 'protected'),
      caller: fc.constantFrom('anon', 'identified'),
      fill: fc.integer({ min: 1, max: 250 }),
    });

    const outcome = await checkCases(meta, gen, async ({ size, visibility, caller, fill }, index) => {
      const payload = Buffer.alloc(size, (fill + index) & 0xff);
      payload[0] = index & 0xff;
      const hash = 'sha256:' + sha256(payload);
      const b64 = payload.toString('base64');

      if (!seenByIdx.has(hash)) {
        await pub.node.call('vault.put', { hash, content: b64 });
        await pub.node.call('seed.publish', { hash, visibility });
        seenByIdx.set(hash, visibility);
      } else {
        await pub.node.call('seed.publish', { hash, visibility });
      }
      counts[visibility] += 1;
      counts[caller] += 1;

      if (caller === 'anon') {
        if (visibility === 'protected') {
          counts.denied += 1;
          await assert.rejects(
            anon.node.call('seed.fetch', { destination_hash: pub.dest, hash, protected: false }),
          );
          return;
        }
        const res = await anon.node.call('seed.fetch', { destination_hash: pub.dest, hash, protected: false });
        assert.equal(res.bytes, size);
        counts[res.transfer] += 1;
        assert.equal((await anon.node.call('vault.get', { hash })).content, b64);
        assert.equal(typeof pubCard.destination_hash, 'string');
        return;
      }

      const fIdx = nextSlot++ % fetchers.length;
      const now = Date.now();
      const hist = recentByFetcher[fIdx].filter((t) => now - t < 10_200);
      if (hist.length >= 14) {
        await delay(Math.max(50, 10_300 - (now - hist[0])));
      }
      const f = fetchers[fIdx];
      recentByFetcher[fIdx] = [...hist, Date.now()];
      const res = await f.node.call('seed.fetch', {
        destination_hash: pub.dest,
        hash,
        protected: visibility === 'protected',
      });
      assert.equal(res.bytes, size);
      counts[res.transfer] += 1;
      assert.equal((await f.node.call('vault.get', { hash })).content, b64);
    });

    console.log(JSON.stringify({ suite: meta.name, seed: outcome.seed, tests: outcome.tests, counts }));
    return outcome;
  } finally {
    await Promise.all(nodes.map(async (n) => {
      try { await n.call('reticulum.stop', {}); } catch {}
      await n.close().catch(() => {});
    }));
    await rnsd.stop().catch(() => {});
  }
}
