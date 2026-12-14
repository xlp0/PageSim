import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { createVerified, refusal } from '../lib/identity.mjs';
import { allocatePort, sha256Hex } from '../lib/mesh-lab.mjs';
import { checkCases } from '../lib/properties.mjs';
import { withNode } from '../lib/stdio-node.mjs';

export const meta = {
  name: 'routing-policy',
  requires: ['TKN_NODE_BIN', 'TKN_RETICULUM_SIDECAR'],
  min_tests: 200,
};

const TKN20_KINDS = [
  'TCPClientInterface',
  'TCPServerInterface',
  'AutoInterface',
  'BackboneInterface',
];
const RNS_MODES = ['full', 'gateway', 'access_point', 'roaming', 'boundary', 'internal'];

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

function parseRenderedConfig(render) {
  let section = '';
  let cur = null;
  const reticulum = {};
  const interfaces = [];
  const yn = (v) => v === 'Yes';
  for (const raw of render.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[[') && line.endsWith(']]')) {
      if (cur) interfaces.push(cur);
      cur = { name: line.slice(2, -2), announce_cap: 2 };
      continue;
    }
    if (line.startsWith('[') && line.endsWith(']')) {
      if (cur) {
        interfaces.push(cur);
        cur = null;
      }
      section = line.slice(1, -1);
      continue;
    }
    const eq = line.indexOf('=');
    assert.ok(eq > 0, `unexpected render line: ${line}`);
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    if (section === 'reticulum') {
      if (k === 'share_instance' || k === 'enable_transport' || k === 'respond_to_probes' || k === 'publish_blackhole' || k === 'discover_interfaces') {
        reticulum[k] = yn(v);
      } else if (k === 'blackhole_sources' || k === 'interface_discovery_sources') {
        reticulum[k] = v.split(',').map((s) => s.trim()).filter(Boolean);
      } else if (k === 'autoconnect_discovered_interfaces') {
        reticulum[k] = Number(v);
      } else {
        reticulum[k] = v;
      }
    } else if (section === 'interfaces' && cur) {
      if (k === 'enabled' || k === 'outgoing' || k === 'ingress_control' || k === 'discoverable' || k === 'publish_ifac' || k === 'discovery_encrypt') {
        cur[k] = yn(v);
      } else if (['target_port', 'listen_port', 'discovery_port', 'data_port', 'bitrate', 'announce_cap', 'announce_rate_target', 'announce_rate_grace', 'announce_rate_penalty', 'ifac_size'].includes(k)) {
        cur[k] = Number(v);
      } else {
        cur[k] = v;
      }
    }
  }
  if (cur) interfaces.push(cur);
  return { reticulum, interfaces };
}

async function makeSidecarWrapper(dir, realBin, countFile, modeFile) {
  const wrapper = join(dir, 'sidecar-wrapper.sh');
  const script = `#!/bin/sh
echo "spawn" >> "${countFile}"
MODE=$(cat "${modeFile}" 2>/dev/null || echo normal)
if [ "$MODE" = "fail_apply" ]; then
  read SEED
  read LINE
  CID=$(printf '%s' "$LINE" | sed -n 's/.*"id":\\([0-9]*\\).*/\\1/p')
  printf '{"id":%s,"kind":"refused","reason":"config_mismatch"}\\n' "\${CID:-1}"
  exit 1
elif [ "$MODE" = "timeout" ]; then
  read SEED
  read LINE
  sleep 25
  exit 0
fi
exec "${realBin}" "$@"
`;
  await writeFile(wrapper, script, { mode: 0o755 });
  await chmod(wrapper, 0o755);
  return wrapper;
}

async function runLifecycleChecks(bin, realSidecar) {
  const dir = await mkdtemp(join(tmpdir(), 'tkn21-life-'));
  try {
    const profile = join(dir, 'profile');
    const countFile = join(dir, 'spawns.log');
    const modeFile = join(dir, 'mode.txt');
    await writeFile(modeFile, 'normal');
    const wrapper = await makeSidecarWrapper(dir, realSidecar, countFile, modeFile);
    const port = await allocatePort();
    const spawnCount = async () => {
      const txt = await readFile(countFile, 'utf8').catch(() => '');
      return txt.split('\n').filter(Boolean).length;
    };
    const mkBody = (seq, targetPort) => ({
      version: 1,
      sequence: seq,
      presence: 'listening',
      transport: false,
      interfaces: [{
        name: `TCP-${seq}`,
        kind: 'TCPClientInterface',
        enabled: true,
        target_host: '127.0.0.1',
        target_port: targetPort,
        mode: 'full',
        announce_cap: 2,
      }],
      issued_at: '2026-12-14T12:00:00Z',
    });

    await withNode(bin, profile, 'console', async (node) => {
      await createVerified(node);
      await node.open();
      await node.call('node.status', {});
    });

    // Configure sidecar wrapper before running lifecycle transitions.
    await writeFile(
      join(profile, 'node-config.json'),
      JSON.stringify({ rnsd_path: wrapper }, null, 2) + '\n',
    );

    await withNode(bin, profile, 'console', async (node) => {
      await node.open();
      // 1. Apply seq 1 while stopped, then start -> 1 spawn
      const b1 = mkBody(1, port);
      const a1 = await node.call('routing.policy.apply', { body: b1, expected_sequence: 0 });
      assert.equal(a1.sealed_sequence, 1);
      assert.equal(a1.started, false);
      assert.equal(await spawnCount(), 0);
      await node.call('reticulum.start', {});
      assert.equal(await spawnCount(), 1);

      // 2. Valid apply while running restarts stack exactly once -> spawnCount becomes 2
      const b2 = mkBody(2, port + 1);
      const a2 = await node.call('routing.policy.apply', { body: b2, expected_sequence: 1 });
      assert.equal(a2.sealed_sequence, 2);
      assert.equal(a2.active_sequence, 2);
      assert.equal(await spawnCount(), 2);

      // 3. Stale proposal (expected_sequence: 1 when sealed is 2) causes zero restarts
      await refusal(
        node.call('routing.policy.apply', { body: mkBody(2, port + 2), expected_sequence: 1 }),
        'InvalidParams',
      );
      assert.equal(await spawnCount(), 2);

      // 4. Simulated activation failure preserves active_sequence at n (2); retry adds no card
      await writeFile(modeFile, 'fail_apply');
      const b3 = mkBody(3, port + 3);
      await assert.rejects(
        node.call('routing.policy.apply', { body: b3, expected_sequence: 2 }),
      );
      const gFail = await node.call('routing.policy.get', {});
      assert.equal(gFail.sealed_sequence, 3);
      assert.equal(gFail.active_sequence, 2);

      await writeFile(modeFile, 'normal');
      const r3 = await node.call('routing.policy.apply', { body: b3, expected_sequence: 2 });
      assert.equal(r3.sealed_sequence, 3);
      assert.equal(r3.active_sequence, 3);

      // 5. Missing 20s ready deadline keeps active_sequence at n (3); retry adds no policy card
      await writeFile(modeFile, 'timeout');
      const b4 = mkBody(4, port + 4);
      await assert.rejects(
        node.call('routing.policy.apply', { body: b4, expected_sequence: 3 }),
      );
      const gTo = await node.call('routing.policy.get', {});
      assert.equal(gTo.sealed_sequence, 4);
      assert.equal(gTo.active_sequence, 3);

      await writeFile(modeFile, 'normal');
      const r4 = await node.call('routing.policy.apply', { body: b4, expected_sequence: 3 });
      assert.equal(r4.sealed_sequence, 4);
      assert.equal(r4.active_sequence, 4);

      await node.call('reticulum.stop', {});
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function run({ paths, output }) {
  const bin = paths.TKN_NODE_BIN;
  await runLifecycleChecks(bin, paths.TKN_RETICULUM_SIDECAR);

  const profile = await mkdtemp(join(output, 'props-'));
  const netId = makeNetworkIdentitySecret();
  const classify = {
    kinds: Object.fromEntries(TKN20_KINDS.map((k) => [k, 0])),
    modes: Object.fromEntries(RNS_MODES.map((m) => [m, 0])),
    announceCaps: { '1': 0, '2': 0, '100': 0 },
    setClasses: { minimal: 0, transport_join: 0, invalid: 0 },
  };

  try {
    return await withNode(bin, profile, 'console', async (node) => {
      await createVerified(node);
      await node.open();
      await node.call('llm.secret.set', { secret_ref: 'secret:net-id', secret: netId.prv64Hex });

      const arb = fc.record({
        kindIdx: fc.integer({ min: 0, max: 3 }),
        modeIdx: fc.integer({ min: 0, max: 5 }),
        cap: fc.constantFrom(1, 2, 100),
        setClass: fc.constantFrom('minimal', 'transport_join', 'invalid'),
        presence: fc.constantFrom('listening', 'announcing'),
        respond: fc.boolean(),
        acceptJoin: fc.boolean(),
        port: fc.integer({ min: 14000, max: 55000 }),
      });

      const res = await checkCases(meta, arb, async (s) => {
        const kind = TKN20_KINDS[s.kindIdx];
        const mode = RNS_MODES[s.modeIdx];
        classify.kinds[kind] += 1;
        classify.modes[mode] += 1;
        classify.announceCaps[String(s.cap)] += 1;
        classify.setClasses[s.setClass] += 1;

        const iface = {
          name: `Iface-${kind}-${mode}`,
          kind,
          enabled: true,
          mode,
          announce_cap: s.cap,
          outgoing: true,
          ingress_control: true,
        };
        if (kind === 'TCPClientInterface') {
          iface.target_host = '127.0.0.1';
          iface.target_port = s.port;
        } else if (kind === 'TCPServerInterface' || kind === 'BackboneInterface') {
          iface.listen_ip = '127.0.0.1';
          iface.listen_port = s.port;
        } else {
          iface.group_id = 'pkc-lan';
          iface.discovery_scope = 'link';
        }

        const body = {
          version: 1,
          sequence: 1,
          presence: s.presence,
          transport: s.setClass === 'transport_join',
          respond_to_probes: s.respond,
          accept_join_requests: s.acceptJoin,
          ifac_secret_id: 'secret:ifac-1',
          interfaces: [iface],
          issued_at: '2026-12-14T12:00:00Z',
        };
        if (s.setClass === 'transport_join') {
          body.network_identity_secret_id = 'secret:net-id';
          body.network_identity_hash = netId.identityHash;
          body.discover_interfaces = true;
          body.autoconnect_discovered_interfaces = 1;
          body.interface_discovery_sources = [netId.identityHash];
          iface.discoverable = true;
          iface.discovery_name = 'TransportNode';
          iface.reachable_on = '127.0.0.1';
          iface.discovery_encrypt = true;
          iface.publish_ifac = true;
        } else if (s.setClass === 'invalid') {
          iface.publish_ifac = true;
          iface.discovery_encrypt = false;
        }

        if (s.setClass === 'invalid') {
          await refusal(node.call('routing.policy.preview', { body }), 'InvalidParams');
          const g = await node.call('routing.policy.get', {});
          assert.equal(g.sealed_sequence, 0);
          return;
        }
        if (kind === 'BackboneInterface' && process.platform !== 'linux') {
          await refusal(node.call('routing.policy.preview', { body }), 'PolicyFieldUnsupported');
          return;
        }

        const p1 = await node.call('routing.policy.preview', { body });
        const p2 = await node.call('routing.policy.preview', { body });
        assert.equal(p1.render, p2.render);
        assert.equal(p1.render_digest, p2.render_digest);
        assert.equal(sha256Hex(p1.render), p1.render_digest);

        const parsed = parseRenderedConfig(p1.render);
        assert.equal(parsed.reticulum.share_instance, false);
        assert.equal(parsed.reticulum.publish_blackhole, false);
        assert.equal(parsed.reticulum.enable_transport, body.transport);
        assert.equal(parsed.reticulum.respond_to_probes, body.respond_to_probes);
        assert.equal(parsed.interfaces.length, 1);
        assert.equal(parsed.interfaces[0].type, kind);
        assert.equal(parsed.interfaces[0].mode, mode);
        assert.equal(parsed.interfaces[0].announce_cap, s.cap);
        assert.equal(parsed.interfaces[0].passphrase, 'secret:ifac-1');
      });

      for (const k of TKN20_KINDS) assert.ok(classify.kinds[k] > 0, `unsampled kind: ${k}`);
      for (const m of RNS_MODES) assert.ok(classify.modes[m] > 0, `unsampled mode: ${m}`);
      console.log(JSON.stringify({ classify }));
      return { ...res, classify };
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
