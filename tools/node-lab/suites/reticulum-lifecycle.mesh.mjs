import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { canonicalJson, sha256 } from '../lib/canonical-json.mjs';
import { createVerified } from '../lib/identity.mjs';
import {
  allocatePort,
  countLeftoverProcesses,
  hostInfo,
  startLabNode,
  startReferenceApp,
  startRnsd,
  startSidecarPeer,
  verifyRnsdVersion,
} from '../lib/mesh-lab.mjs';

export const meta = {
  name: 'mesh-reticulum-lifecycle',
  requires: ['TKN_NODE_BIN', 'TKN_RNSD_BIN', 'TKN_RETICULUM_SIDECAR', 'TKN_RNS_PYTHON'],
  min_tests: 8,
};

function makeClmDoc(tag) {
  return [
    'clm:',
    '  abstract_spec:',
    `    purpose: mesh_${tag}`,
    '    invariants:',
    '      preconditions: ["p1"]',
    '      postconditions: ["q1"]',
    '  concrete_impl:',
    `    operation: op_${tag}`,
    '    runtime: rust',
    '  balanced_exp:',
    `    expectation: ok_${tag}`,
    '',
  ].join('\n');
}

/**
 * Matches Python `create_rns_identity_from_seed` and Rust `derive_rns_keypair_from_seed`:
 * X25519 pub (32 B) || Ed25519 pub (32 B) derived from sha256(seed || ":x25519") and sha256(seed || ":ed25519").
 */
function deriveRnsPub64Hex(seedHex) {
  const seed = Buffer.from(seedHex, 'hex');
  const xPrv = createHash('sha256').update(seed).update(':x25519').digest();
  const edPrv = createHash('sha256').update(seed).update(':ed25519').digest();
  // PKCS#8 DER prefix for 32-byte raw X25519 / Ed25519 private key
  const xPkcs8 = Buffer.concat([
    Buffer.from('302e020100300506032b656e04220420', 'hex'),
    xPrv,
  ]);
  const edPkcs8 = Buffer.concat([
    Buffer.from('302e020100300506032b657004220420', 'hex'),
    edPrv,
  ]);
  const xPubDer = createPublicKey(createPrivateKey({ key: xPkcs8, format: 'der', type: 'pkcs8' }))
    .export({ format: 'der', type: 'spki' });
  const edPubDer = createPublicKey(createPrivateKey({ key: edPkcs8, format: 'der', type: 'pkcs8' }))
    .export({ format: 'der', type: 'spki' });
  const xPub32 = xPubDer.subarray(xPubDer.length - 32);
  const edPub32 = edPubDer.subarray(edPubDer.length - 32);
  return Buffer.concat([xPub32, edPub32]).toString('hex');
}

function policyBody(presence, relayPort, sequence) {
  return {
    version: 1,
    sequence,
    presence,
    transport: false,
    interfaces: [
      {
        name: 'Lab TCP Relay',
        kind: 'TCPClientInterface',
        enabled: true,
        target_host: '127.0.0.1',
        target_port: relayPort,
      },
    ],
    issued_at: new Date().toISOString(),
  };
}

async function waitForPeer(node, destHash, rung, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await node.call('peer.list', {});
    const found = (res.peers ?? []).find((p) => p.destination_hash === destHash);
    if (found && found.rung === rung) return found;
    await delay(250);
  }
  throw new Error(`peer ${destHash} did not reach rung ${rung} within ${timeoutMs}ms`);
}

async function waitForIdentifiedDid(node, expectedDid, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await node.call('peer.list', {});
    const hit = (res.identified_links ?? []).find((row) => row.node_did === expectedDid);
    if (hit) return hit;
    await delay(200);
  }
  throw new Error(`identified peer DID ${expectedDid} was not reported within ${timeoutMs}ms`);
}

export async function run({ paths, output }) {
  const startedAt = Date.now();
  const rnsdVersion = verifyRnsdVersion(paths.TKN_RNSD_BIN);
  const relayPort = await allocatePort();

  const rnsdDir = join(output, 'rnsd');
  const refDir = join(output, 'ref-app');
  const obsDir = join(output, 'observer');
  const nodeADir = join(output, 'node-a');
  const nodeBDir = join(output, 'node-b');
  await Promise.all([
    mkdir(nodeADir, { recursive: true, mode: 0o700 }),
    mkdir(nodeBDir, { recursive: true, mode: 0o700 }),
  ]);

  let rnsd, refApp, observer, nodeA, nodeB;
  const trackedPids = [];
  let testsPassed = 0;
  const observations = [];
  let identifiedDid = null;

  try {
    rnsd = await startRnsd({ rnsdBin: paths.TKN_RNSD_BIN, configDir: rnsdDir, port: relayPort });
    trackedPids.push(rnsd.child.pid);

    refApp = await startReferenceApp({
      pythonBin: paths.TKN_RNS_PYTHON,
      configDir: refDir,
      relayPort,
    });
    trackedPids.push(refApp.child.pid);
    // Warm refApp's one-time RNS announce stamp in parallel during the 60s listening window
    // (`clm.tkn07.reference` is disjoint from `pkc.node`).
    await delay(500);
    refApp.send({ kind: 'announce' });

    observer = await startSidecarPeer({
      sidecarBin: paths.TKN_RETICULUM_SIDECAR,
      configDir: obsDir,
      relayPort,
    });
    trackedPids.push(observer.child.pid);
    await observer.call({ kind: 'announce_watch', app_name: 'pkc', aspects: ['node'] });

    // Start Node A and open a TKN-11 conversation before starting Reticulum.
    nodeA = startLabNode({
      nodeBin: paths.TKN_NODE_BIN,
      profileDir: nodeADir,
      sidecarBin: paths.TKN_RETICULUM_SIDECAR,
      role: 'console',
    });
    trackedPids.push(nodeA.child.pid);
    await createVerified(nodeA, 'mesh-node-a');
    const sessionA = await nodeA.open();

    const srcCard = await nodeA.call('card.put', {
      content: Buffer.from(makeClmDoc('lifecycle'), 'utf8').toString('base64'),
    });
    const conv = {
      schema: 'tkn.conversation.v1',
      owner: sessionA.subject,
      channel: 'mesh-lab',
      nonce: 'tkn20-conv-1',
    };
    const convRef = 'sha256:' + sha256(canonicalJson(conv));
    const msgBuf = Buffer.from('mesh-lifecycle-open-turn', 'utf8');
    const msgRef = 'sha256:' + sha256(msgBuf);
    const turn1 = await nodeA.call('turn.fire', {
      request: {
        conversation_ref: convRef,
        message_ref: msgRef,
        predecessor_ref: null,
        attempt_id: 'mesh-t1',
        shape: 'clm_split',
        slots: [{ slot: 'source', ref: srcCard.hash, digest: srcCard.hash }],
        conversation: conv,
        message: { encoding: 'base64', content: msgBuf.toString('base64') },
      },
      dry_run: false,
    });
    assert.equal(turn1.outcome, 'accepted');
    const turnsBefore = await nodeA.call('turn.list', { conversation_ref: convRef });
    const turnCountBefore = (turnsBefore.items ?? turnsBefore.turns ?? []).length;
    assert.equal(turnCountBefore, 1, 'expected 1 TKN-11 turn before Reticulum start');

    // Case 1: Zero interfaces starts offline; listening policy emits 0 announces over 60 s.
    const st0 = await nodeA.call('reticulum.status', {});
    assert.equal(st0.state, 'offline');
    assert.equal(st0.interface_count, 0);

    const p1 = await nodeA.call('routing.policy.apply', {
      body: policyBody('listening', relayPort, 1),
      expected_sequence: 0,
    });
    assert.equal(p1.sealed_sequence, 1);
    assert.equal(p1.started, false);

    const startedListen = await nodeA.call('reticulum.start', {});
    assert.equal(startedListen.state, 'listening');
    const destA = startedListen.destination_hash;
    assert.ok(destA && destA.length === 32, `invalid destA: ${destA}`);

    const listenStartIdx = observer.events().length;
    await delay(60_000);
    const listeningAnnounces = observer
      .events()
      .slice(listenStartIdx)
      .filter((e) => e.kind === 'announce_heard' && e.destination_hash === destA);
    assert.equal(
      listeningAnnounces.length,
      0,
      `expected 0 announces while listening over 60s, saw ${listeningAnnounces.length}`,
    );
    testsPassed += 1;

    // Start Node B in listening mode so it watches `pkc.node` announces on the relay.
    nodeB = startLabNode({
      nodeBin: paths.TKN_NODE_BIN,
      profileDir: nodeBDir,
      sidecarBin: paths.TKN_RETICULUM_SIDECAR,
      role: 'console',
    });
    trackedPids.push(nodeB.child.pid);
    await createVerified(nodeB, 'mesh-node-b');
    await nodeB.open();
    await nodeB.call('routing.policy.apply', {
      body: policyBody('listening', relayPort, 1),
      expected_sequence: 0,
    });
    const startedB = await nodeB.call('reticulum.start', {});
    assert.equal(startedB.state, 'listening');
    await delay(500);

    // Case 2: Applying `announcing` policy emits exactly 1 `pkc.node` announce within 60 s
    // with equal destination hash and 34-byte (0x01 || sha256(card) || 0x00) app_data.
    const annStartIdx = observer.events().length;
    const p2 = await nodeA.call('routing.policy.apply', {
      body: policyBody('announcing', relayPort, 2),
      expected_sequence: 1,
    });
    assert.equal(p2.sealed_sequence, 2);
    assert.equal(p2.active_sequence, 2);
    assert.equal(p2.state, 'announcing');

    const annFrame = await observer.waitForEvent(
      (e) => e.kind === 'announce_heard' && e.destination_hash === destA,
      60_000,
      annStartIdx,
      'announcing-phase pkc.node announce',
    );
    const exportedA = await nodeA.call('reticulum.binding_export', {});
    const cardASha = sha256(canonicalJson(exportedA.card));
    const appDataBuf = Buffer.from(annFrame.app_data, 'base64');
    assert.equal(appDataBuf.length, 34, 'app_data must be 34 bytes');
    assert.equal(appDataBuf[0], 0x01, 'coordinate algorithm tag must be 0x01');
    assert.equal(appDataBuf.subarray(1, 33).toString('hex'), cardASha);
    assert.equal(appDataBuf[33], 0x00, 'join_policy byte must be 0x00');
    // Confirm exactly 1 announce emitted from this transition (no duplicate burst).
    await delay(1500);
    const allAnnounces = observer
      .events()
      .slice(annStartIdx)
      .filter((e) => e.kind === 'announce_heard' && e.destination_hash === destA);
    assert.equal(allAnnounces.length, 1, `expected 1 announce, got ${allAnnounces.length}`);
    observations.push({ phase: 'announcing', destination_hash: destA, app_data_len: appDataBuf.length });
    testsPassed += 1;

    // Case 3: Restart on same storage leaves destination stamp file byte-identical.
    const stampPath = join(nodeADir, 'reticulum', 'storage', 'stamps', `${destA}.dstamp`);
    let stampBefore = null;
    for (let i = 0; i < 60; i++) {
      try {
        stampBefore = await readFile(stampPath);
        if (stampBefore.length > 0) break;
      } catch {}
      await delay(250);
    }
    assert.ok(stampBefore && stampBefore.length > 0, `destination stamp file missing at ${stampPath}`);

    await nodeA.call('reticulum.stop', {});
    await nodeA.close();
    nodeA = startLabNode({
      nodeBin: paths.TKN_NODE_BIN,
      profileDir: nodeADir,
      sidecarBin: paths.TKN_RETICULUM_SIDECAR,
      role: 'console',
    });
    trackedPids.push(nodeA.child.pid);
    await nodeA.open();
    const restartAnnIdx = observer.events().length;
    const restartedA = await nodeA.call('reticulum.start', {});
    assert.equal(restartedA.state, 'announcing');
    assert.equal(restartedA.destination_hash, destA);
    await observer.waitForEvent(
      (e) => e.kind === 'announce_heard' && e.destination_hash === destA,
      60_000,
      restartAnnIdx,
      'post-restart pkc.node announce',
    );
    const stampAfter = await readFile(stampPath);
    assert.equal(
      Buffer.compare(stampBefore, stampAfter),
      0,
      'destination stamp file must stay byte-identical across restart on same storage',
    );
    testsPassed += 1;

    // Case 4 & 5: Node B lists Node A `heard`, then `proven` (verify_only: true), then `held` (verify_only: false).
    await waitForPeer(nodeB, destA, 'heard', 30_000);
    testsPassed += 1;

    const proven = await nodeB.call('peer.import_binding', {
      destination_hash: destA,
      verify_only: true,
    });
    assert.equal(proven.rung, 'proven');
    await waitForPeer(nodeB, destA, 'proven', 10_000);
    testsPassed += 1;

    const held = await nodeB.call('peer.import_binding', {
      destination_hash: destA,
      verify_only: false,
    });
    assert.equal(held.rung, 'held');
    await waitForPeer(nodeB, destA, 'held', 10_000);
    testsPassed += 1;

    // Case 6: TKN-07 reference application digests one resource sent over the unmodified stack.
    refApp.send({ kind: 'announce' });
    await delay(500);
    const refLinked = await observer.call(
      { kind: 'link', destination_hash: refApp.destinationHash },
      { longOp: true, timeoutMs: 90_000 },
    );
    const payload = randomBytes(4096);
    const payloadSha = createHash('sha256').update(payload).digest('hex');
    const refDigestIdx = refApp.events().length;
    await observer.call({
      kind: 'resource_begin',
      link_id: refLinked.link_id,
      length: payload.length,
      algorithm: 'sha256',
    });
    await observer.call({
      kind: 'resource_chunk',
      link_id: refLinked.link_id,
      index: 0,
      data: payload.toString('base64'),
    });
    await observer.call(
      {
        kind: 'resource_end',
        link_id: refLinked.link_id,
        length: payload.length,
        sha256: payloadSha,
      },
      { longOp: true, timeoutMs: 60_000 },
    );
    const digestEvent = await refApp.waitFor(
      (e) => e.kind === 'digest',
      30_000,
      refDigestIdx,
      'reference-app resource digest',
    );
    assert.equal(digestEvent.algorithm, 'sha256');
    assert.equal(digestEvent.length, payload.length);
    assert.equal(digestEvent.digest, payloadSha);
    await observer.call({ kind: 'link_close', link_id: refLinked.link_id });
    testsPassed += 1;

    // Case 7: Paired peer calling `identify` is reported with the DID its binding card names.
    const obsPub64 = deriveRnsPub64Hex(observer.seed);
    const extStep1 = await nodeA.call('reticulum.binding_export', {
      reticulum_public_key: obsPub64,
    });
    const signed = await observer.call({
      kind: 'sign',
      data: extStep1.signing_bytes_base64,
    });
    const extIssued = await nodeA.call('reticulum.binding_export', {
      reticulum_public_key: obsPub64,
      reticulum_signature: signed.signature,
    });
    await nodeA.call('peer.import_binding', { card: extIssued.card });
    const linkToA = await observer.call(
      { kind: 'link', destination_hash: destA },
      { longOp: true, timeoutMs: 60_000 },
    );
    await observer.call({ kind: 'identify', link_id: linkToA.link_id });
    const idHit = await waitForIdentifiedDid(nodeA, extIssued.card.node_did, 20_000);
    identifiedDid = idHit.node_did;
    assert.equal(identifiedDid, extIssued.card.node_did);
    await observer.call({ kind: 'link_close', link_id: linkToA.link_id });
    testsPassed += 1;

    // Case 8: TKN-11 turn counter of the open local conversation is unchanged after late announce & restart.
    const turnsAfter = await nodeA.call('turn.list', { conversation_ref: convRef });
    const turnCountAfter = (turnsAfter.items ?? turnsAfter.turns ?? []).length;
    assert.equal(
      turnCountAfter,
      turnCountBefore,
      `TKN-11 turn counter changed across announce/restart: ${turnCountBefore} -> ${turnCountAfter}`,
    );
    testsPassed += 1;
  } finally {
    if (nodeB) {
      try {
        await nodeB.call('reticulum.stop', {});
      } catch {}
      await nodeB.close().catch(() => {});
    }
    if (nodeA) {
      try {
        await nodeA.call('reticulum.stop', {});
      } catch {}
      await nodeA.close().catch(() => {});
    }
    if (observer) await observer.stop().catch(() => {});
    if (refApp) await refApp.stop().catch(() => {});
    if (rnsd) await rnsd.stop().catch(() => {});
  }

  const leftovers = countLeftoverProcesses(trackedPids);
  assert.equal(leftovers, 0, `expected 0 leftover processes, found ${leftovers}`);

  const wallMs = Date.now() - startedAt;
  assert.ok(wallMs < 240_000, `run exceeded 240s budget: ${wallMs}ms`);

  return {
    tests: testsPassed,
    skips: 0,
    wall_ms: wallMs,
    host: hostInfo(),
    rnsd_version: rnsdVersion,
    observations,
    identified_peer_did: identifiedDid,
    leftover_processes: leftovers,
  };
}
