import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import fc from 'fast-check';
import { canonicalJson } from '../lib/canonical-json.mjs';
import { checkCases } from '../lib/properties.mjs';
import { withNode } from '../lib/stdio-node.mjs';

export const meta = {
  name: 'identity-console',
  requires: ['TKN_NODE_BIN'],
  min_tests: 200,
};

const CONSOLE_IDENTITY_METHODS = [
  ['identity.chain', {}],
  ['identity.rotate_node', {}],
  ['identity.delegate_agent', { name: 'wb-denied', capabilities: ['card.read'] }],
  ['identity.revoke', { subject: 'did:key:z6MkDenied', reason: 'test' }],
  ['petname.set', { name: 'denied', subject: 'did:key:z6MkDenied' }],
  ['petname.list', {}],
  ['grant.issue', { peer: 'did:key:z6MkDenied', actions: ['service.pkc.asset.read'] }],
  ['grant.revoke', { peer: 'did:key:z6MkDenied' }],
];

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function b58Encode(bytes) {
  let num = BigInt('0x' + Buffer.from(bytes).toString('hex'));
  let out = '';
  while (num > 0n) {
    out = B58[Number(num % 58n)] + out;
    num /= 58n;
  }
  for (const b of bytes) {
    if (b === 0) out = '1' + out;
    else break;
  }
  return out;
}

function b58Decode(str) {
  let num = 0n;
  for (const ch of str) {
    const idx = B58.indexOf(ch);
    assert.ok(idx >= 0, 'invalid base58 char: ' + ch);
    num = num * 58n + BigInt(idx);
  }
  let hex = num === 0n ? '' : num.toString(16);
  if (hex.length % 2 === 1) hex = '0' + hex;
  const body = hex ? Buffer.from(hex, 'hex') : Buffer.alloc(0);
  let zeros = 0;
  for (const ch of str) {
    if (ch === '1') zeros += 1;
    else break;
  }
  return Buffer.concat([Buffer.alloc(zeros), body]);
}

function verifyDelegationSignature(body, signatureB64, delegatorKeyB58) {
  const rawPub = b58Decode(delegatorKeyB58);
  assert.equal(rawPub.length, 32, 'delegator key must be 32 raw Ed25519 bytes');
  const pubKey = createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, rawPub]),
    format: 'der',
    type: 'spki',
  });
  const payload = Buffer.concat([
    Buffer.from(body.card, 'utf8'),
    Buffer.from([0]),
    Buffer.from(canonicalJson(body), 'utf8'),
  ]);
  const sig = Buffer.from(signatureB64, 'base64');
  assert.equal(verify(null, payload, pubKey, sig), true, 'agent delegation signature must verify against node key');
}

function randomEd25519KeyB58() {
  const { publicKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return b58Encode(der.subarray(der.length - 32));
}

export async function run({ paths, profile }) {
  const nodeDir = await mkdtemp(join(profile, 'id-console-'));
  const passphrase = randomBytes(16).toString('hex');
  try {
    // 1. Provision identity on the console node, then verify workbench is denied ALL 8 console methods.
    await withNode(paths.TKN_NODE_BIN, nodeDir, 'console', async (node) => {
      await node.call('identity.create', { node_name: 'lab-console-node' });
      const exp = await node.call('identity.export_recovery', { passphrase });
      await node.call('identity.verify_recovery', { bundle: exp.bundle, passphrase });
      await node.open();
    });

    await withNode(paths.TKN_NODE_BIN, nodeDir, 'workbench', async (wb) => {
      await wb.open();
      for (const [method, params] of CONSOLE_IDENTITY_METHODS) {
        await assert.rejects(
          wb.call(method, params),
          (err) => err.kind === 'CapabilityDenied',
          `workbench must be denied ${method}`,
        );
      }
      // Workbench CAN invoke handle.relocate because it holds card.write in BOTH sets.
      const put = await wb.call('card.put', {
        content: Buffer.from('relocate-check').toString('base64'),
        handle: 'urn:mcard:mcard:content:inbox-a',
      });
      const moved = await wb.call('handle.relocate', {
        from: 'urn:mcard:mcard:content:inbox-a',
        to: 'urn:mcard:mcard:content:done-a',
      });
      assert.equal(moved.hash, put.hash);
      const resolved = await wb.call('handle.resolve', { handle: 'urn:mcard:mcard:content:done-a' });
      assert.equal(resolved.hash, put.hash);
    });

    // 2. Run 200+ generated command sequences over the live console identity node.
    const revokedKeys = new Set();
    const boundPetnames = new Map();
    const activeAgents = [];
    const peerPool = Array.from({ length: 6 }, () => randomEd25519KeyB58());
    let seqCounter = 0;
    let expectedNodeSeq = 0;

    return await withNode(paths.TKN_NODE_BIN, nodeDir, 'console', async (node) => {
      await node.open();
      const initial = await node.call('identity.chain', {});
      assert.equal(initial.reticulum_binding, null, 'Reticulum binding must be null prior to TKN-20');
      assert.equal(initial.node.sequence, 0);

      const cmdArb = fc.oneof(
        fc.record({ kind: fc.constant('chain') }),
        fc.record({ kind: fc.constant('delegate'), cap: fc.constantFrom('card.read', 'card.write') }),
        fc.record({ kind: fc.constant('revoke_agent') }),
        fc.record({ kind: fc.constant('rotate_node') }),
        fc.record({ kind: fc.constant('petname_new'), peerIdx: fc.integer({ min: 0, max: peerPool.length - 1 }) }),
        fc.record({ kind: fc.constant('petname_collide'), peerIdx: fc.integer({ min: 0, max: peerPool.length - 1 }) }),
        fc.record({
          kind: fc.constant('grant_issue'),
          peerIdx: fc.integer({ min: 0, max: peerPool.length - 1 }),
          action: fc.constantFrom('service.pkc.asset.read', 'service.pkc.tape.mutate', 'service.pkc.transfer.settle'),
        }),
        fc.record({ kind: fc.constant('grant_revoke'), peerIdx: fc.integer({ min: 0, max: peerPool.length - 1 }) }),
      );

      return checkCases(meta, cmdArb, async (cmd) => {
        seqCounter += 1;
        if (cmd.kind === 'chain') {
          const ch = await node.call('identity.chain', {});
          assert.equal(ch.node.sequence, expectedNodeSeq);
          assert.equal(ch.reticulum_binding, null);
          const revSet = new Set(ch.revocations.map((r) => r.subject_key));
          for (const rk of revokedKeys) {
            assert.ok(revSet.has(rk), `revoked key ${rk} disappeared from chain`);
          }
          for (const ag of ch.agents) {
            if (revokedKeys.has(ag.key)) assert.equal(ag.revoked, true);
          }
        } else if (cmd.kind === 'delegate') {
          const chBefore = await node.call('identity.chain', {});
          const name = `ag${seqCounter}`;
          const del = await node.call('identity.delegate_agent', {
            name,
            capabilities: [cmd.cap],
          });
          assert.equal(del.delegator_did, chBefore.node.did);
          assert.equal(del.delegator_key, chBefore.node.key);
          verifyDelegationSignature(del.body, del.signature, chBefore.node.key);
          activeAgents.push({ did: del.did, key: del.key });
        } else if (cmd.kind === 'revoke_agent') {
          if (activeAgents.length === 0) return;
          const target = activeAgents.pop();
          const rev = await node.call('identity.revoke', {
            subject: target.did,
            reason: 'property-revocation',
            cause: 'rotated',
          });
          assert.equal(rev.subject_key, target.key);
          revokedKeys.add(target.key);
          const ch = await node.call('identity.chain', {});
          const match = ch.agents.find((a) => a.key === target.key);
          assert.ok(match && match.revoked === true, 'revoked agent must report revoked=true');
        } else if (cmd.kind === 'rotate_node') {
          const chBefore = await node.call('identity.chain', {});
          const oldKey = chBefore.node.key;
          const rot = await node.call('identity.rotate_node', {});
          expectedNodeSeq += 1;
          assert.equal(rot.sequence, expectedNodeSeq);
          assert.equal(rot.revoked_previous, true);
          assert.notEqual(rot.key, oldKey);
          revokedKeys.add(oldKey);
          // Re-open console session under the newly rotated node key.
          await node.call('session.close', {});
          await node.open();
          const chAfter = await node.call('identity.chain', {});
          assert.equal(chAfter.node.sequence, expectedNodeSeq);
          assert.equal(chAfter.node.key, rot.key);
        } else if (cmd.kind === 'petname_new') {
          const pname = `peer-${seqCounter}`;
          const subject = peerPool[cmd.peerIdx];
          const set = await node.call('petname.set', { name: pname, subject });
          assert.equal(set.name, pname);
          assert.equal(set.subject_key, subject);
          assert.equal(set.identity_code.length, 16);
          boundPetnames.set(pname, subject);
          const listed = await node.call('petname.list', {});
          const names = listed.items.map((i) => i.name);
          assert.equal(new Set(names).size, names.length, 'petnames must remain locally unique');
        } else if (cmd.kind === 'petname_collide') {
          if (boundPetnames.size === 0) return;
          const [existingName, existingKey] = boundPetnames.entries().next().value;
          const otherKey = peerPool.find((k) => k !== existingKey);
          await assert.rejects(
            node.call('petname.set', { name: existingName, subject: otherKey }),
            (err) => err.kind === 'CapabilityDenied',
            'duplicate petname collision without previous_subject must fail',
          );
        } else if (cmd.kind === 'grant_issue') {
          const peer = peerPool[cmd.peerIdx];
          const g = await node.call('grant.issue', { peer, actions: [cmd.action] });
          assert.equal(g.peer_key, peer);
          assert.equal(g.revoked, false);
          assert.deepEqual(g.actions, [cmd.action]);
        } else if (cmd.kind === 'grant_revoke') {
          const peer = peerPool[cmd.peerIdx];
          const g = await node.call('grant.revoke', { peer, reason: 'revoked-in-pbt' });
          assert.equal(g.peer_key, peer);
          assert.equal(g.revoked, true);
          assert.deepEqual(g.actions, []);
        }
      });
    });
  } finally {
    await rm(nodeDir, { recursive: true, force: true });
  }
}
