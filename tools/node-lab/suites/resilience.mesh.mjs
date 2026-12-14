import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sha256 } from '../lib/canonical-json.mjs';
import { createVerified } from '../lib/identity.mjs';
import { allocatePort, countLeftoverProcesses, startLabNode, startRnsd, verifyRnsdVersion } from '../lib/mesh-lab.mjs';

export const meta = {
  name: 'mesh-resilience',
  requires: ['TKN_NODE_BIN', 'TKN_RNSD_BIN', 'TKN_RETICULUM_SIDECAR', 'TKN_RNS_PYTHON'],
  min_tests: 3,
};

async function waitForPeer(node, destHash, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await node.call('peer.list', {});
    if ((res.peers ?? []).some((p) => p.destination_hash === destHash)) return;
    await delay(250);
  }
  throw new Error(`peer ${destHash} not observed within ${timeoutMs}ms`);
}

async function readPaths(node) {
  let snap;
  const { reply } = node.start('routing.paths', {}, (ev) => { snap = ev.payload; });
  await reply;
  return snap?.paths ?? [];
}

async function waitForPath(node, destHash, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = (await readPaths(node)).find((p) => p.destination_hash === destHash);
    if (row) return row;
    await delay(250);
  }
  throw new Error(`path to ${destHash} not observed within ${timeoutMs}ms`);
}

async function waitForInterfaces(node, minCount, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let snap;
    const { reply } = node.start('routing.interfaces', {}, (ev) => { snap = ev.payload; });
    await reply;
    if ((snap?.interfaces ?? []).length >= minCount) return snap.interfaces;
    await delay(250);
  }
  throw new Error(`expected >= ${minCount} interfaces within ${timeoutMs}ms`);
}

function readTransportHash(pythonBin, identityPath) {
  return execFileSync(
    pythonBin,
    ['-c', 'import RNS, sys; print(RNS.Identity.from_file(sys.argv[1]).hash.hex())', identityPath],
    { encoding: 'utf8' },
  ).trim();
}

async function stopNode(node) {
  if (!node) return;
  try { await node.call('reticulum.stop', {}); } catch {}
  await node.close().catch(() => {});
}

function makePolicy(presence, transport, interfaces) {
  return { version: 1, sequence: 1, presence, transport, interfaces, issued_at: new Date().toISOString() };
}

export async function run({ paths, output }) {
  const startedAt = Date.now();
  verifyRnsdVersion(paths.TKN_RNSD_BIN);
  const deadlineMs = process.platform === 'linux' ? 180_000 : 360_000;
  const deadline = startedAt + deadlineMs;
  const trackedPids = [];
  const activeNodes = [];
  const activeRelays = [];
  const attemptLogs = [];
  let testsPassed = 0;
  const announceTimeoutMs = process.platform === 'linux' ? 30_000 : 120_000;

  async function bootNode(label, presence, transport, interfaces) {
    const pDir = join(output, `prof-${label}`);
    const vDir = join(output, `vault-${label}`);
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
    activeNodes.push(node);
    trackedPids.push(node.child.pid);
    await createVerified(node, label);
    await node.open();
    await node.call('vault.set_budget', { budget_bytes: 16 * 1024 * 1024 });
    await node.call('routing.policy.apply', { body: makePolicy(presence, transport, interfaces), expected_sequence: 0 });
    const st = await node.call('reticulum.start', {});
    return { node, dest: st.destination_hash, identityHash: st.identity_hash };
  }

  try {
    // 1. 3-node multi-hop forwarding across transport relay (nodeA <-> midNode(transport) <-> nodeC)
    const pMid = await allocatePort();
    const mid = await bootNode('mid', 'listening', true, [
      { name: 'MidSrv', kind: 'TCPServerInterface', enabled: true, listen_ip: '127.0.0.1', listen_port: pMid },
    ]);
    const nodeC = await bootNode('node-c', 'listening', false, [
      { name: 'CToMid', kind: 'TCPClientInterface', enabled: true, target_host: '127.0.0.1', target_port: pMid },
    ]);
    await waitForInterfaces(mid.node, 2, 15_000);
    await delay(500);
    const nodeA = await bootNode('node-a', 'announcing', false, [
      { name: 'AToMid', kind: 'TCPClientInterface', enabled: true, target_host: '127.0.0.1', target_port: pMid },
    ]);
    assert.ok(mid.dest && nodeA.dest && nodeC.dest);
    await waitForPeer(nodeC.node, nodeA.dest, announceTimeoutMs);
    await waitForPath(nodeC.node, nodeA.dest, 30_000);

    const blob1 = randomBytes(1024);
    const hash1 = 'sha256:' + sha256(blob1);
    await nodeA.node.call('vault.put', { hash: hash1, content: blob1.toString('base64') });
    await nodeA.node.call('seed.publish', { hash: hash1, visibility: 'public' });
    const fetch3Hop = await nodeC.node.call('seed.fetch', { destination_hash: nodeA.dest, hash: hash1 });
    assert.equal(fetch3Hop.bytes, blob1.length);
    assert.equal((await nodeC.node.call('vault.get', { hash: hash1 })).content, blob1.toString('base64'));
    attemptLogs.push({ case: 'three_hop_forwarding', attempts: fetch3Hop.attempts });
    testsPassed += 1;

    await Promise.all([stopNode(nodeA.node), stopNode(nodeC.node), stopNode(mid.node)]);
    assert.ok(Date.now() < deadline, `resilience run exceeded ${deadlineMs}ms after case 1`);

    // 2. Failover across two independent relays when the active next_hop path fails before/during transfer,
    //    plus 3. Publisher-offline replica delivery from nodeB -> nodeC2.
    const pR1 = await allocatePort();
    const pR2 = await allocatePort();
    const relay1 = await startRnsd({ rnsdBin: paths.TKN_RNSD_BIN, configDir: join(output, 'rnsd-1'), port: pR1 });
    const relay2 = await startRnsd({ rnsdBin: paths.TKN_RNSD_BIN, configDir: join(output, 'rnsd-2'), port: pR2 });
    activeRelays.push(relay1, relay2);
    trackedPids.push(relay1.child.pid, relay2.child.pid);

    const dualIfaces = (tag) => [
      { name: `${tag}-R1`, kind: 'TCPClientInterface', enabled: true, target_host: '127.0.0.1', target_port: pR1 },
      { name: `${tag}-R2`, kind: 'TCPClientInterface', enabled: true, target_host: '127.0.0.1', target_port: pR2 },
    ];

    const consumer = await bootNode('con-failover', 'listening', false, dualIfaces('Con'));
    await delay(1000);
    const pub = await bootNode('pub-failover', 'announcing', false, dualIfaces('Pub'));

    await waitForPeer(consumer.node, pub.dest, announceTimeoutMs);
    await consumer.node.call('peer.import_binding', { destination_hash: pub.dest, verify_only: true });
    const activePath = await waitForPath(consumer.node, pub.dest, 30_000);
    const r1Hash = readTransportHash(paths.TKN_RNS_PYTHON, join(output, 'rnsd-1', 'storage', 'transport_identity'));
    const r2Hash = readTransportHash(paths.TKN_RNS_PYTHON, join(output, 'rnsd-2', 'storage', 'transport_identity'));
    const cutRelay1 = activePath.next_hop === r2Hash ? false : true;
    const downedRelay = cutRelay1 ? relay1 : relay2;
    const survivingHash = cutRelay1 ? r2Hash : r1Hash;
    const survivingPort = cutRelay1 ? pR2 : pR1;
    const singleSurviving = (tag) => [
      { name: `${tag}-Surv`, kind: 'TCPClientInterface', enabled: true, target_host: '127.0.0.1', target_port: survivingPort },
    ];

    const blob2 = randomBytes(2048);
    const hash2 = 'sha256:' + sha256(blob2);
    await pub.node.call('vault.put', { hash: hash2, content: blob2.toString('base64') });
    await pub.node.call('seed.publish', { hash: hash2, visibility: 'public' });

    // Sever ONLY the active relay; pub + consumer stay connected over survivingPort
    await downedRelay.stop();
    await delay(300);

    const replicated = await consumer.node.call('seed.replicate', {
      destination_hash: pub.dest,
      hash: hash2,
      pin: true,
      visibility: 'public',
    });
    assert.equal(replicated.bytes, blob2.length);
    assert.ok(replicated.attempts.length >= 1 && replicated.attempts.length <= 4, 'must complete within 3 retries');
    for (const att of replicated.attempts) {
      assert.ok('next_hop' in att, 'every attempt must log next_hop');
    }
    const postPath = (await readPaths(consumer.node)).find((p) => p.destination_hash === pub.dest);
    assert.equal(postPath?.next_hop, survivingHash, 'post-failover path must use surviving relay next_hop');
    attemptLogs.push({
      case: 'active_next_hop_failover',
      initial_next_hop: activePath.next_hop ?? null,
      attempts: replicated.attempts,
    });
    testsPassed += 1;

    // Case 3: Publisher goes offline; consumer fetches replicated blob from replica node on survivingPort
    const replica = await bootNode('replica-b', 'listening', false, singleSurviving('Rep'));
    await replica.node.call('peer.import_binding', { destination_hash: pub.dest, verify_only: true });
    const repB = await replica.node.call('seed.replicate', {
      destination_hash: pub.dest,
      hash: hash2,
      pin: true,
      visibility: 'public',
    });
    assert.equal(repB.bytes, blob2.length);
    await stopNode(pub.node);

    const lateConsumer = await bootNode('late-consumer', 'listening', false, singleSurviving('Late'));
    await delay(1000);
    await replica.node.call('routing.policy.apply', {
      body: makePolicy('announcing', false, singleSurviving('Rep')),
      expected_sequence: 1,
    });
    await waitForPeer(lateConsumer.node, replica.dest, announceTimeoutMs);
    const fromReplica = await lateConsumer.node.call('seed.fetch', { destination_hash: replica.dest, hash: hash2 });
    assert.equal(fromReplica.bytes, blob2.length);
    assert.equal((await lateConsumer.node.call('vault.get', { hash: hash2 })).content, blob2.toString('base64'));
    attemptLogs.push({ case: 'publisher_offline_replica_delivery', attempts: fromReplica.attempts });
    testsPassed += 1;

    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs < deadlineMs, `resilience run exceeded ${deadlineMs}ms (${elapsedMs}ms)`);
    console.log(JSON.stringify({ suite: meta.name, elapsed_ms: elapsedMs, tests: testsPassed, attemptLogs }));
    return { tests: testsPassed, skips: 0 };
  } finally {
    await Promise.all(activeNodes.map(stopNode));
    await Promise.all(activeRelays.map((r) => r.stop().catch(() => {})));
    const survivors = countLeftoverProcesses(trackedPids);
    assert.equal(survivors, 0, `expected 0 leftover processes, got ${survivors}`);
  }
}
