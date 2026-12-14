import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { canonicalJson, sha256 } from '../lib/canonical-json.mjs';
import { createVerified, refusal } from '../lib/identity.mjs';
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
  name: 'mesh-routing-control',
  requires: ['TKN_NODE_BIN', 'TKN_RNSD_BIN', 'TKN_RETICULUM_SIDECAR', 'TKN_RNS_PYTHON'],
  min_tests: 7,
};

function makeNetworkIdentitySecret() {
  const seed = randomBytes(32);
  const xPrv = createHash('sha256').update(seed).update(':x25519').digest();
  const edPrv = createHash('sha256').update(seed).update(':ed25519').digest();
  const prv64Hex = Buffer.concat([xPrv, edPrv]).toString('hex');
  const xPkcs8 = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), xPrv]);
  const edPkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), edPrv]);
  const xPubDer = createPublicKey(createPrivateKey({ key: xPkcs8, format: 'der', type: 'pkcs8' }))
    .export({ format: 'der', type: 'spki' });
  const edPubDer = createPublicKey(createPrivateKey({ key: edPkcs8, format: 'der', type: 'pkcs8' }))
    .export({ format: 'der', type: 'spki' });
  const pub64 = Buffer.concat([xPubDer.subarray(xPubDer.length - 32), edPubDer.subarray(edPubDer.length - 32)]);
  const identityHash = createHash('sha256').update(pub64).digest().subarray(0, 16).toString('hex');
  return { prv64Hex, identityHash };
}

async function readSnapshot(node, method) {
  let snap;
  const { reply } = node.start(method, {}, (ev) => {
    snap = ev.payload;
  });
  await reply;
  return snap;
}

async function waitForPeer(node, destHash, rung, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await node.call('peer.list', {});
    const found = (res.peers ?? []).find((p) => p.destination_hash === destHash);
    if (found && (!rung || found.rung === rung)) return found;
    await delay(250);
  }
  throw new Error(`peer ${destHash} not observed within ${timeoutMs}ms`);
}

async function waitForPath(node, destHash, expectPresent, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = await readSnapshot(node, 'routing.paths');
    const hit = (snap.paths ?? []).some((p) => p.destination_hash === destHash);
    if (hit === expectPresent) return snap;
    await delay(250);
  }
  throw new Error(`path ${destHash} expectPresent=${expectPresent} failed within ${timeoutMs}ms`);
}

async function stopLabNode(node) {
  if (!node) return;
  try {
    await node.call('reticulum.stop', {});
  } catch {}
  await node.close().catch(() => {});
}

export async function run({ paths, output }) {
  const startedAt = Date.now();
  const rnsdVersion = verifyRnsdVersion(paths.TKN_RNSD_BIN);
  const trackedPids = [];
  let testsPassed = 0;
  let rnsd, refApp, observer;
  let midNode, outerA, outerB, outerB2;
  const summary = { cases: [] };

  try {
    // 1. Disabled interface emits 0 packets/announces over 60s
    const pRelay = await allocatePort();
    const rnsdDir = join(output, 'rnsd-1');
    const refDir = join(output, 'ref-1');
    const obsDir = join(output, 'obs-1');
    const disDir = join(output, 'node-disabled');
    await Promise.all([mkdir(disDir, { recursive: true, mode: 0o700 })]);
    rnsd = await startRnsd({ rnsdBin: paths.TKN_RNSD_BIN, configDir: rnsdDir, port: pRelay });
    trackedPids.push(rnsd.child.pid);
    refApp = await startReferenceApp({ pythonBin: paths.TKN_RNS_PYTHON, configDir: refDir, relayPort: pRelay });
    trackedPids.push(refApp.child.pid);
    observer = await startSidecarPeer({ sidecarBin: paths.TKN_RETICULUM_SIDECAR, configDir: obsDir, relayPort: pRelay });
    trackedPids.push(observer.child.pid);
    await observer.call({ kind: 'announce_watch', app_name: 'pkc', aspects: ['node'] });

    const disabledNode = startLabNode({ nodeBin: paths.TKN_NODE_BIN, profileDir: disDir, sidecarBin: paths.TKN_RETICULUM_SIDECAR });
    trackedPids.push(disabledNode.child.pid);
    await createVerified(disabledNode, 'disabled-node');
    await disabledNode.open();
    await disabledNode.call('routing.policy.apply', {
      body: {
        version: 1,
        sequence: 1,
        presence: 'announcing',
        transport: false,
        interfaces: [{
          name: 'DisabledTCP',
          kind: 'TCPClientInterface',
          enabled: false,
          target_host: '127.0.0.1',
          target_port: pRelay,
        }],
        issued_at: new Date().toISOString(),
      },
      expected_sequence: 0,
    });
    const stDisabled = await disabledNode.call('reticulum.start', {});
    const obsIdx1 = observer.events().length;
    await delay(60_000);
    const leaked = observer.events().slice(obsIdx1).filter((e) => e.destination_hash === stDisabled.destination_hash);
    assert.equal(leaked.length, 0, 'disabled interface must emit 0 announces/packets over 60s');
    await stopLabNode(disabledNode);
    await observer.stop();
    await refApp.stop();
    await rnsd.stop();
    observer = refApp = rnsd = null;
    summary.cases.push('disabled_interface_silent_60s');
    testsPassed += 1;

    // 2. IFAC mismatch yields no link within 30s
    const pIfac = await allocatePort();
    const ifacSrvDir = join(output, 'ifac-srv');
    const ifacCliDir = join(output, 'ifac-cli');
    await Promise.all([mkdir(ifacSrvDir, { recursive: true, mode: 0o700 }), mkdir(ifacCliDir, { recursive: true, mode: 0o700 })]);
    const ifacSrv = startLabNode({ nodeBin: paths.TKN_NODE_BIN, profileDir: ifacSrvDir, sidecarBin: paths.TKN_RETICULUM_SIDECAR });
    const ifacCli = startLabNode({ nodeBin: paths.TKN_NODE_BIN, profileDir: ifacCliDir, sidecarBin: paths.TKN_RETICULUM_SIDECAR });
    trackedPids.push(ifacSrv.child.pid, ifacCli.child.pid);
    await createVerified(ifacSrv, 'ifac-srv');
    await createVerified(ifacCli, 'ifac-cli');
    await ifacSrv.open();
    await ifacCli.open();
    await ifacSrv.call('llm.secret.set', { secret_ref: 'secret:ifac-a', secret: 'alpha-passphrase' });
    await ifacCli.call('llm.secret.set', { secret_ref: 'secret:ifac-b', secret: 'beta-passphrase' });
    await ifacSrv.call('routing.policy.apply', {
      body: {
        version: 1, sequence: 1, presence: 'announcing', transport: false,
        ifac_secret_id: 'secret:ifac-a',
        interfaces: [{ name: 'IfacSrv', kind: 'TCPServerInterface', enabled: true, listen_ip: '127.0.0.1', listen_port: pIfac, network_name: 'net-alpha' }],
        issued_at: new Date().toISOString(),
      },
      expected_sequence: 0,
    });
    await ifacCli.call('routing.policy.apply', {
      body: {
        version: 1, sequence: 1, presence: 'listening', transport: false,
        ifac_secret_id: 'secret:ifac-b',
        interfaces: [{ name: 'IfacCli', kind: 'TCPClientInterface', enabled: true, target_host: '127.0.0.1', target_port: pIfac, network_name: 'net-beta' }],
        issued_at: new Date().toISOString(),
      },
      expected_sequence: 0,
    });
    const stIfacSrv = await ifacSrv.call('reticulum.start', {});
    await ifacCli.call('reticulum.start', {});
    await delay(30_000);
    await refusal(ifacCli.call('peer.import_binding', { destination_hash: stIfacSrv.destination_hash, verify_only: true }), 'InvalidParams');
    const pathsMismatch = await readSnapshot(ifacCli, 'routing.paths');
    assert.equal((pathsMismatch.paths ?? []).some((p) => p.destination_hash === stIfacSrv.destination_hash), false);
    await stopLabNode(ifacCli);
    await stopLabNode(ifacSrv);
    summary.cases.push('ifac_mismatch_no_link_30s');
    testsPassed += 1;

    // 3. Middle node with transport=true carries path/link between outer nodes within 30s
    const pMid = await allocatePort();
    const midDir = join(output, 'mid');
    const aDir = join(output, 'outer-a');
    const bDir = join(output, 'outer-b');
    const b2Dir = join(output, 'outer-b2');
    await Promise.all([
      mkdir(midDir, { recursive: true, mode: 0o700 }),
      mkdir(aDir, { recursive: true, mode: 0o700 }),
      mkdir(bDir, { recursive: true, mode: 0o700 }),
      mkdir(b2Dir, { recursive: true, mode: 0o700 }),
    ]);
    midNode = startLabNode({ nodeBin: paths.TKN_NODE_BIN, profileDir: midDir, sidecarBin: paths.TKN_RETICULUM_SIDECAR });
    outerA = startLabNode({ nodeBin: paths.TKN_NODE_BIN, profileDir: aDir, sidecarBin: paths.TKN_RETICULUM_SIDECAR });
    outerB = startLabNode({ nodeBin: paths.TKN_NODE_BIN, profileDir: bDir, sidecarBin: paths.TKN_RETICULUM_SIDECAR });
    trackedPids.push(midNode.child.pid, outerA.child.pid, outerB.child.pid);
    await createVerified(midNode, 'mid');
    await createVerified(outerA, 'outer-a');
    await createVerified(outerB, 'outer-b');
    await midNode.open();
    await outerA.open();
    await outerB.open();

    const midBody = (seq, transport) => ({
      version: 1, sequence: seq, presence: 'listening', transport,
      blackhole_local: transport ? [{ identity_hash: 'ab'.repeat(16), reason: 'local-check' }] : [],
      blackhole_sources: [],
      interfaces: [{ name: 'MidTCP', kind: 'TCPServerInterface', enabled: true, listen_ip: '127.0.0.1', listen_port: pMid }],
      issued_at: new Date().toISOString(),
    });
    await midNode.call('routing.policy.apply', { body: midBody(1, true), expected_sequence: 0 });
    await midNode.call('reticulum.start', {});

    // Preview confirms blackhole_local stays out of render while routing.interfaces exposes it
    const midPreview = await midNode.call('routing.policy.preview', { body: midBody(2, true) });
    assert.equal(midPreview.render.includes('blackhole_local'), false);
    assert.equal(midPreview.render.includes('publish_blackhole = No'), true);
    assert.equal(midPreview.render.includes('blackhole_sources = ,'), true);
    const midIfaces = await readSnapshot(midNode, 'routing.interfaces');
    assert.ok((midIfaces.blackholes ?? []).some((b) => b.identity_hash === 'ab'.repeat(16)), 'local blackhole visible in routing.interfaces');
    summary.cases.push('local_blackhole_split');
    testsPassed += 1;

    await outerB.call('routing.policy.apply', {
      body: {
        version: 1, sequence: 1, presence: 'listening', transport: false,
        interfaces: [{ name: 'BClient', kind: 'TCPClientInterface', enabled: true, target_host: '127.0.0.1', target_port: pMid }],
        issued_at: new Date().toISOString(),
      },
      expected_sequence: 0,
    });
    await outerB.call('reticulum.start', {});

    await outerA.call('routing.policy.apply', {
      body: {
        version: 1, sequence: 1, presence: 'announcing', transport: false,
        interfaces: [{ name: 'AClient', kind: 'TCPClientInterface', enabled: true, target_host: '127.0.0.1', target_port: pMid }],
        issued_at: new Date().toISOString(),
      },
      expected_sequence: 0,
    });
    const stA = await outerA.call('reticulum.start', {});
    const destA = stA.destination_hash;

    const announceTimeoutMs = process.platform === 'linux' ? 30_000 : 90_000;
    await waitForPeer(outerB, destA, null, announceTimeoutMs);
    const linkStart = Date.now();
    await waitForPath(outerB, destA, true, 30_000);
    const provedA = await outerB.call('peer.import_binding', { destination_hash: destA, verify_only: true });
    assert.equal(provedA.rung, 'proven');
    assert.ok(Date.now() - linkStart < 30_000, 'path + binding link took >= 30s');
    summary.cases.push('transport_enabled_relay_30s');
    testsPassed += 1;

    // 4. Drop path removes destA from routing.paths within 5s
    await outerB.call('routing.path.drop', { destination_hash: destA });
    await waitForPath(outerB, destA, false, 5_000);
    summary.cases.push('drop_path_5s');
    testsPassed += 1;

    // 5. Disable transport on middle node -> fresh outer peer sees no path within 60s
    await midNode.call('routing.policy.apply', { body: midBody(2, false), expected_sequence: 1 });
    await delay(500);
    outerB2 = startLabNode({ nodeBin: paths.TKN_NODE_BIN, profileDir: b2Dir, sidecarBin: paths.TKN_RETICULUM_SIDECAR });
    trackedPids.push(outerB2.child.pid);
    await createVerified(outerB2, 'outer-b2');
    await outerB2.open();
    await outerB2.call('routing.policy.apply', {
      body: {
        version: 1, sequence: 1, presence: 'listening', transport: false,
        interfaces: [{ name: 'B2Client', kind: 'TCPClientInterface', enabled: true, target_host: '127.0.0.1', target_port: pMid }],
        issued_at: new Date().toISOString(),
      },
      expected_sequence: 0,
    });
    await outerB2.call('reticulum.start', {});
    await delay(500);
    await outerA.call('routing.policy.apply', {
      body: {
        version: 1, sequence: 2, presence: 'announcing', transport: false,
        interfaces: [{ name: 'AClient', kind: 'TCPClientInterface', enabled: true, target_host: '127.0.0.1', target_port: pMid }],
        issued_at: new Date().toISOString(),
      },
      expected_sequence: 1,
    });
    await delay(60_000);
    const noPaths = await readSnapshot(outerB2, 'routing.paths');
    assert.equal((noPaths.paths ?? []).some((p) => p.destination_hash === destA), false, 'disabled transport must forward zero paths over 60s');
    summary.cases.push('transport_disabled_no_path_60s');
    testsPassed += 1;

    await Promise.all([stopLabNode(outerB2), stopLabNode(outerB), stopLabNode(outerA), stopLabNode(midNode)]);
    outerB2 = outerB = outerA = midNode = null;

    // 6. Network-join over BackboneInterface (Linux host required per TKN-21)
    assert.equal(process.platform, 'linux', 'BackboneInterface auto-connect case requires Linux host');
    const labNet = makeNetworkIdentitySecret();
    const otherNet = makeNetworkIdentitySecret();
    const pBoot = await allocatePort();
    const pBackbone = await allocatePort();
    const jMidDir = join(output, 'join-mid');
    const j1Dir = join(output, 'join-good');
    const j2Dir = join(output, 'join-bad');
    await Promise.all([
      mkdir(jMidDir, { recursive: true, mode: 0o700 }),
      mkdir(j1Dir, { recursive: true, mode: 0o700 }),
      mkdir(j2Dir, { recursive: true, mode: 0o700 }),
    ]);
    const jMid = startLabNode({ nodeBin: paths.TKN_NODE_BIN, profileDir: jMidDir, sidecarBin: paths.TKN_RETICULUM_SIDECAR });
    const j1 = startLabNode({ nodeBin: paths.TKN_NODE_BIN, profileDir: j1Dir, sidecarBin: paths.TKN_RETICULUM_SIDECAR });
    const j2 = startLabNode({ nodeBin: paths.TKN_NODE_BIN, profileDir: j2Dir, sidecarBin: paths.TKN_RETICULUM_SIDECAR });
    trackedPids.push(jMid.child.pid, j1.child.pid, j2.child.pid);
    await createVerified(jMid, 'join-mid');
    await createVerified(j1, 'join-1');
    await createVerified(j2, 'join-2');
    await jMid.open();
    await j1.open();
    await j2.open();
    for (const [n, net] of [[jMid, labNet], [j1, labNet], [j2, otherNet]]) {
      await n.call('llm.secret.set', { secret_ref: 'secret:join-ifac', secret: 'shared-lab-ifac-secret' });
      await n.call('llm.secret.set', { secret_ref: 'secret:join-net', secret: net.prv64Hex });
    }
    const midJoinBody = {
      version: 1, sequence: 1, presence: 'listening', transport: true,
      ifac_secret_id: 'secret:join-ifac',
      network_identity_secret_id: 'secret:join-net',
      network_identity_hash: labNet.identityHash,
      interfaces: [
        { name: 'BootTCP', kind: 'TCPServerInterface', enabled: true, listen_ip: '127.0.0.1', listen_port: pBoot, network_name: 'join-net' },
        {
          name: 'PubBackbone', kind: 'BackboneInterface', enabled: true, listen_ip: '127.0.0.2', listen_port: pBackbone,
          network_name: 'join-net', discoverable: true, discovery_name: 'LabMiddle', reachable_on: '127.0.0.2',
          discovery_encrypt: true, publish_ifac: true,
        },
      ],
      issued_at: new Date().toISOString(),
    };
    const midJoinPrev = await jMid.call('routing.policy.preview', { body: midJoinBody });
    assert.equal(midJoinPrev.render.includes('network_identity = secret:join-net'), true);
    assert.equal(midJoinPrev.render.includes(labNet.prv64Hex), false);
    await jMid.call('routing.policy.apply', { body: midJoinBody, expected_sequence: 0 });
    await jMid.call('reticulum.start', {});

    for (const [n, net] of [[j1, labNet], [j2, otherNet]]) {
      await n.call('routing.policy.apply', {
        body: {
          version: 1, sequence: 1, presence: 'listening', transport: false,
          ifac_secret_id: 'secret:join-ifac',
          network_identity_secret_id: 'secret:join-net',
          network_identity_hash: net.identityHash,
          discover_interfaces: true,
          interface_discovery_sources: [net.identityHash],
          autoconnect_discovered_interfaces: 1,
          interfaces: [{ name: 'BootClient', kind: 'TCPClientInterface', enabled: true, target_host: '127.0.0.1', target_port: pBoot, network_name: 'join-net' }],
          issued_at: new Date().toISOString(),
        },
        expected_sequence: 0,
      });
      await n.call('reticulum.start', {});
    }

    const joinDeadline = Date.now() + 120_000;
    let joinedSnap = null;
    let lastSnap = null;
    while (Date.now() < joinDeadline) {
      const snap = await readSnapshot(j1, 'routing.interfaces');
      lastSnap = snap;
      const hasDisc = (snap.discovered ?? []).some((d) => d.name === 'LabMiddle');
      const hasAuto = (snap.interfaces ?? []).some((i) => i.autoconnect_source === labNet.identityHash);
      if (hasDisc && hasAuto) {
        joinedSnap = snap;
        break;
      }
      await delay(1000);
    }
    assert.ok(joinedSnap, `joiner 1 did not auto-connect within 120s: lastSnap=${JSON.stringify(lastSnap)}`);
    const badSnap = await readSnapshot(j2, 'routing.interfaces');
    assert.equal((badSnap.interfaces ?? []).some((i) => Boolean(i.autoconnect_source)), false, 'wrong-identity joiner must connect to none');
    assert.equal((await j1.call('peer.list', {})).peers.length, 0);
    await Promise.all([stopLabNode(j2), stopLabNode(j1), stopLabNode(jMid)]);
    summary.cases.push('network_join_autoconnect_120s');
    testsPassed += 1;
  } finally {
    await Promise.allSettled([
      stopLabNode(outerB2),
      stopLabNode(outerB),
      stopLabNode(outerA),
      stopLabNode(midNode),
      observer?.stop(),
      refApp?.stop(),
      rnsd?.stop(),
    ]);
  }

  const leftovers = countLeftoverProcesses(trackedPids);
  assert.equal(leftovers, 0, `expected 0 leftover processes, found ${leftovers}`);
  const wallMs = Date.now() - startedAt;
  assert.ok(wallMs < 480_000, `run exceeded 480s budget: ${wallMs}ms`);
  return { tests: testsPassed, skips: 0, wall_ms: wallMs, host: hostInfo(), rnsd_version: rnsdVersion, ...summary, leftover_processes: leftovers };
}
