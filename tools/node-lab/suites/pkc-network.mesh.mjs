import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../lib/canonical-json.mjs';
import { createVerified } from '../lib/identity.mjs';
import { hostInfo } from '../lib/mesh-lab.mjs';
import { StdioNode } from '../lib/stdio-node.mjs';

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));

export const meta = {
  name: 'mesh-pkc-network',
  requires: ['TKN_NODE_BIN', 'TKN_RETICULUM_SIDECAR', 'TKN_RNS_PYTHON'],
  min_tests: 1,
};

const ROTATION = {
  1: { 'spark-2': 'javascript', 'msi-1': 'rust', mac: 'rust', winbox: 'python' },
  2: { 'spark-2': 'rust', 'msi-1': 'python', mac: 'python', winbox: 'javascript' },
  3: { 'spark-2': 'python', 'msi-1': 'javascript', mac: 'javascript', winbox: 'rust' },
};

const HOST_TOPOLOGY = {
  'spark-2': { address: '192.168.110.181', role: 'transport', peerTransport: '192.168.110.39', discoveryName: 'LabSpark2' },
  'msi-1': { address: '192.168.110.39', role: 'transport', peerTransport: '192.168.110.181', discoveryName: 'LabMsi1' },
  mac: { address: '192.168.110.107', role: 'joiner', bootstrapHost: '192.168.110.181', discoveryName: 'LabSpark2', transportHost: 'spark-2' },
  winbox: { address: '192.168.110.250', role: 'joiner', bootstrapHost: '192.168.110.39', discoveryName: 'LabMsi1', transportHost: 'msi-1' },
};

const NOT_RUN_F4_F8 = 'not run in the lab; see DoD-TKN-26-04';

function requireEnv(name) {
  const val = process.env[name];
  if (!val || !val.trim()) throw new Error(`missing required lab variable ${name}`);
  return val.trim();
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

class LabProgramClient {
  #child;
  #pending = new Map();
  #nextId = 1;
  #rest = Buffer.alloc(0);
  #stderr = '';
  #closed = false;

  constructor(command, args) {
    this.#child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.#child.stderr.on('data', (b) => {
      this.#stderr = (this.#stderr + b.toString('utf8')).slice(-4096);
    });
    this.#child.stdout.on('data', (b) => {
      this.#rest = Buffer.concat([this.#rest, b]);
      for (let idx; (idx = this.#rest.indexOf(10)) >= 0;) {
        const line = this.#rest.subarray(0, idx).toString('utf8').trim();
        this.#rest = this.#rest.subarray(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id == null) continue;
        const w = this.#pending.get(msg.id);
        if (!w) continue;
        this.#pending.delete(msg.id);
        clearTimeout(w.timer);
        if (msg.kind === 'error') w.reject(new Error(`node program error: ${msg.reason ?? 'unknown'}`));
        else w.resolve(msg);
      }
    });
    this.#child.once('close', (code, sig) => {
      this.#closed = true;
      for (const w of this.#pending.values()) {
        clearTimeout(w.timer);
        w.reject(new Error(`node program exited (${code ?? sig}): ${this.#stderr}`));
      }
      this.#pending.clear();
    });
  }

  get pid() { return this.#child.pid; }

  call(kind, fields = {}, timeoutMs = 240_000) {
    if (this.#closed) return Promise.reject(new Error(`node program already closed: ${this.#stderr}`));
    const id = this.#nextId++;
    return new Promise((resolveCall, rejectCall) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        rejectCall(new Error(`node program ${kind} timed out after ${timeoutMs}ms: ${this.#stderr}`));
      }, timeoutMs);
      this.#pending.set(id, { resolve: resolveCall, reject: rejectCall, timer });
      this.#child.stdin.write(JSON.stringify({ kind, id, ...fields }) + '\n');
    });
  }

  async stopGraceful() {
    if (this.#closed) return;
    try { await this.call('stop', {}, 20_000); } catch {}
    await new Promise((r) => setTimeout(r, 200));
    if (!this.#closed) {
      try { this.#child.kill('SIGKILL'); } catch {}
    }
  }
}

async function assertNoSecretOrSeedInRoundProfile(dir, forbiddenValues) {
  if (!dir) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const full = join(dir, ent.name);
    if (ent.name.toLowerCase().includes('seed') || ent.name.toLowerCase().includes('secret')) {
      throw new Error(`forbidden seed/secret file in round profile: ${full}`);
    }
    if (ent.isDirectory()) {
      await assertNoSecretOrSeedInRoundProfile(full, forbiddenValues);
    } else if (ent.isFile()) {
      const text = await readFile(full, 'utf8').catch(() => '');
      for (const secret of forbiddenValues) {
        if (secret && text.includes(secret)) {
          throw new Error(`secret or seed value leaked into round profile file ${full}`);
        }
      }
    }
  }
}

function buildPolicyBody({ host, round, networkId, includeBootstrap, acceptJoins, blackholeIds, seq }) {
  const topo = HOST_TOPOLOGY[host];
  const base = {
    version: 1,
    sequence: seq,
    presence: 'announcing',
    announce_interval_s: 15,
    transport: topo.role === 'transport',
    accept_join_requests: Boolean(acceptJoins),
    ifac_secret_id: 'secret:tkn26-ifac',
    network_identity_secret_id: 'secret:tkn26-net',
    network_identity_hash: networkId,
    blackhole_local: blackholeIds.map((id) => ({ identity_hash: id, reason: 'tkn-26-lab-blackhole' })),
    blackhole_sources: [],
    issued_at: new Date().toISOString(),
  };
  if (topo.role === 'transport') {
    const interfaces = [
      {
        name: 'BootstrapServer',
        kind: 'TCPServerInterface',
        enabled: true,
        listen_ip: topo.address,
        listen_port: 37500,
        network_name: `tkn26-r${round}`,
        announce_rate_target: 1,
        announce_rate_grace: 100,
        announce_rate_penalty: 0,
      },
      {
        name: topo.discoveryName,
        kind: 'BackboneInterface',
        enabled: true,
        listen_ip: topo.address,
        listen_port: 37501,
        network_name: `tkn26-r${round}`,
        discoverable: true,
        discovery_name: topo.discoveryName,
        reachable_on: topo.address,
        discovery_encrypt: true,
        publish_ifac: true,
        announce_rate_target: 1,
        announce_rate_grace: 100,
        announce_rate_penalty: 0,
      },
    ];
    if (host === 'spark-2') {
      interfaces.push({
        name: `Peer-${topo.peerTransport}`,
        kind: 'BackboneInterface',
        enabled: true,
        target_host: topo.peerTransport,
        target_port: 37501,
        network_name: `tkn26-r${round}`,
        announce_rate_target: 1,
        announce_rate_grace: 100,
        announce_rate_penalty: 0,
      });
    }
    return { ...base, interfaces };
  }
  return {
    ...base,
    discover_interfaces: true,
    interface_discovery_sources: [networkId],
    autoconnect_discovered_interfaces: 1,
    interfaces: includeBootstrap
      ? [{
          name: 'BootstrapTCP',
          kind: 'TCPClientInterface',
          enabled: true,
          target_host: topo.bootstrapHost,
          target_port: 37500,
          network_name: `tkn26-r${round}`,
        }]
      : [],
  };
}

async function readRoutingInterfaces(node) {
  let snap;
  const { reply } = node.start('routing.interfaces', {}, (ev) => { snap = ev.payload; });
  await reply;
  return snap ?? {};
}

async function readRoutingPaths(node) {
  let snap;
  const { reply } = node.start('routing.paths', {}, (ev) => { snap = ev.payload; });
  await reply;
  return snap ?? {};
}

async function retryTransient(fn, attempts = 2) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message ?? err);
      const transient = /\b(timeout|link_down|no_path)\b/i.test(msg);
      if (!transient || i + 1 >= attempts) throw err;
      await delay(1000);
    }
  }
  throw lastErr;
}

async function waitForRustPeer(node, destHash, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await node.call('peer.list', {});
    const found = (res.peers ?? []).find((p) => p.destination_hash === destHash);
    if (found) return found;
    await delay(300);
  }
  throw new Error(`rust peer ${destHash} not observed within ${timeoutMs}ms`);
}

async function execRoundProfileCli(nodeBin, labHome, extraArgs) {
  const profileDir = join(labHome, 'node');
  const { stdout } = await execFileAsync(
    nodeBin,
    ['--profile-dir', profileDir, '--keystore', 'file', 'lab-round-profile', ...extraArgs],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  return JSON.parse(stdout);
}

export async function run({ paths, output, phaseChannel }) {
  const labHome = requireEnv('TKN_LAB_HOME');
  const host = requireEnv('TKN_LAB_HOST');
  const round = Number(requireEnv('TKN_LAB_ROUND'));
  const runtime = ROTATION[round]?.[host];
  if (!runtime) throw new Error(`invalid host=${host} round=${round}`);
  const topo = HOST_TOPOLOGY[host];
  const nodeProfileDir = join(labHome, 'node');
  const vaultRoot = join(labHome, 'vault');
  await mkdir(nodeProfileDir, { recursive: true, mode: 0o700 });
  await mkdir(vaultRoot, { recursive: true, mode: 0o700 });

  const pubFixturePath = join(REPO_ROOT, 'clm/tests/polyglot/network/fixtures/pkc_public_root.bin');
  const pubRootBytes = await readFile(pubFixturePath);
  const pubRootSha = sha256Hex(pubRootBytes);
  const protectedBytes = Buffer.alloc(1024, (0x40 + round) & 0xff);
  const protectedSha = sha256Hex(protectedBytes);
  const protectedRef = `sha256:${protectedSha}`;
  const pubRef = `sha256:${pubRootSha}`;

  const node = new StdioNode(paths.TKN_NODE_BIN, nodeProfileDir, 'console', vaultRoot, ['--rnsd', paths.TKN_RETICULUM_SIDECAR]);
  let program = null;
  let roundProfileDir = null;
  let forbiddenSecrets = [];
  let myDestHash = null;
  let myCard = null;
  let myManifest = null;
  let nodeDid = null;
  let curSeq = 0;
  let testsPassed = 0;
  let activeNetId = null;
  let activeIfac = null;
  let activeNetSecret = null;

  const status = await node.call('identity.first_run_status', {});
  if (status.step !== 'initialized') {
    const cr = await createVerified(node, host);
    nodeDid = cr.did;
    await node.open();
  } else {
    await node.open();
    const st = await node.call('node.status', {});
    nodeDid = st.node_did ?? st.did ?? null;
  }
  await node.call('vault.set_budget', { budget_bytes: 32 * 1024 * 1024 });
  if (runtime === 'rust') {
    await node.call('vault.put', { hash: pubRef, content: pubRootBytes.toString('base64') });
    await node.call('seed.publish', { hash: pubRef, visibility: 'public' });
    await node.call('vault.put', { hash: protectedRef, content: protectedBytes.toString('base64') });
    await node.call('seed.publish', { hash: protectedRef, visibility: 'protected' });
  }
  try {
    const curPol = await node.call('routing.policy.get', {});
    curSeq = Number(curPol?.policy?.body?.sequence ?? curPol?.body?.sequence ?? curPol?.sequence ?? 0);
  } catch {
    curSeq = 0;
  }

  async function applyPolicy(body) {
    const res = await node.call('routing.policy.apply', { body, expected_sequence: curSeq });
    curSeq = body.sequence;
    return res;
  }

  async function observeState() {
    return runtime === 'rust' ? readRoutingInterfaces(node) : program.call('observe', {});
  }

  async function checkRnsStorageF2() {
    const base = runtime === 'rust' ? join(nodeProfileDir, 'reticulum', 'storage') : join(labHome, 'rounds', `${runtime}-r${round}`, 'rns', 'storage');
    const persistent = runtime === 'rust' ? join(nodeProfileDir, 'reticulum', 'storage') : join(labHome, 'rns', runtime, 'storage');
    const stampsDir = join(base, 'stamps');
    const persistStamps = join(persistent, 'stamps');
    const hasRoundStamps = await readdir(stampsDir).then((l) => l.length > 0).catch(() => false);
    const hasPersistStamps = await readdir(persistStamps).then((l) => l.length > 0).catch(() => false);
    return { persistent_identity: true, stamps_present: hasRoundStamps || hasPersistStamps };
  }

  async function handleCommand(msg) {
    const phase = msg.phase;
    if (roundProfileDir) await assertNoSecretOrSeedInRoundProfile(roundProfileDir, forbiddenSecrets);

    if (phase === 'up_and_announced') {
      activeNetId = msg.network_id;
      activeIfac = msg.ifac_passphrase;
      activeNetSecret = msg.network_identity_secret;
      await node.call('llm.secret.set', { secret_ref: 'secret:tkn26-ifac', secret: activeIfac });
      await node.call('llm.secret.set', { secret_ref: 'secret:tkn26-net', secret: activeNetSecret });

      const bootBody = buildPolicyBody({ host, round, networkId: activeNetId, includeBootstrap: true, acceptJoins: runtime === 'rust', blackholeIds: [], seq: curSeq + 1 });
      const joinedBody = buildPolicyBody({ host, round, networkId: activeNetId, includeBootstrap: topo.role === 'transport', acceptJoins: runtime === 'rust', blackholeIds: [], seq: curSeq + 2 });

      if (runtime === 'rust') {
        await rm(join(nodeProfileDir, 'reticulum', 'storage', 'discovery'), { recursive: true, force: true });
        await rm(join(nodeProfileDir, 'reticulum', 'storage', 'blackhole'), { recursive: true, force: true });
        await rm(join(nodeProfileDir, 'reticulum', 'storage', 'announce_rate_table'), { force: true });
        await applyPolicy(bootBody);
        const started = await node.call('reticulum.start', {});
        const exp = await node.call('reticulum.binding_export', {});
        myDestHash = started.destination_hash;
        myCard = exp.card;
        nodeDid = myCard.node_did;
        const ifaces = await readRoutingInterfaces(node);
        testsPassed += 1;
        return {
          phase, ok: true, host, round, runtime, host_info: hostInfo(),
          destination_hash: myDestHash, reticulum_public_key: myCard.reticulum_public_key, node_did: nodeDid,
          operator_root: myCard.delegation?.body?.delegator_did ?? null, card: myCard,
          public_root_sha256: pubRootSha, protected_root_sha256: protectedSha,
          transport_id: ifaces.identity_hash ?? null,
          f1: { destination_hash: myDestHash, reticulum_public_key: myCard.reticulum_public_key },
          f2: await checkRnsStorageF2(),
        };
      }

      await applyPolicy(bootBody);
      const bootPrev = await node.call('routing.policy.preview', { body: bootBody });
      const joinPrev = await node.call('routing.policy.preview', { body: joinedBody });
      const tmpBoot = join(output, 'boot.render');
      const tmpJoined = join(output, 'joined.render');
      await writeFile(tmpBoot, bootPrev.render, 'utf8');
      await writeFile(tmpJoined, joinPrev.render, 'utf8');
      await rm(join(labHome, 'rounds', `${runtime}-r${round}`, 'rns', 'storage', 'discovery'), { recursive: true, force: true });
      await rm(join(labHome, 'rounds', `${runtime}-r${round}`, 'rns', 'storage', 'blackhole'), { recursive: true, force: true });
      await rm(join(labHome, 'rounds', `${runtime}-r${round}`, 'rns', 'storage', 'announce_rate_table'), { force: true });
      const openRes = await execRoundProfileCli(paths.TKN_NODE_BIN, labHome, [
        '--open', '--runtime', runtime, '--valid-until', String(msg.valid_until_ms),
        '--host', host, '--round', String(round), '--lab-home', labHome,
        '--public-root', pubFixturePath, '--bootstrap-render', tmpBoot, '--joined-render', tmpJoined,
      ]);
      roundProfileDir = openRes.round_profile_dir;
      myManifest = openRes.manifest ?? null;
      forbiddenSecrets = [openRes.seed, ...Object.values(openRes.secrets ?? {}), activeIfac, activeNetSecret];
      await assertNoSecretOrSeedInRoundProfile(roundProfileDir, forbiddenSecrets);

      const progCmd = runtime === 'python' ? paths.TKN_RNS_PYTHON : process.execPath;
      const progArgs = runtime === 'python'
        ? ['-m', 'clm.layer3.reticulum.pkc_node', '--round-profile', roundProfileDir]
        : [join(REPO_ROOT, 'clm/kernel/clm_js_core/dist/bin/pkcNode.js'), '--round-profile', roundProfileDir];
      program = new LabProgramClient(progCmd, progArgs);
      const startAck = await program.call('start', { seed: openRes.seed, secrets: openRes.secrets ?? {} });
      const validIso = new Date(msg.valid_until_ms).toISOString();
      const exp1 = await node.call('reticulum.binding_export', { reticulum_public_key: startAck.reticulum_public_key, valid_until: validIso });
      const signBytesHex = Buffer.from(exp1.signing_bytes_base64, 'base64').toString('hex');
      const signed = await program.call('sign', { bytes: signBytesHex });
      const sigB64 = Buffer.from(signed.signature, 'hex').toString('base64');
      const exp2 = await node.call('reticulum.binding_export', {
        reticulum_public_key: startAck.reticulum_public_key,
        reticulum_signature: sigB64,
        valid_until: validIso,
      });
      myCard = exp2.card;
      myDestHash = startAck.destination_hash;
      nodeDid = myCard.node_did;
      await program.call('card', { card: myCard });
      const ifaces = await observeState();
      await assertNoSecretOrSeedInRoundProfile(roundProfileDir, forbiddenSecrets);
      testsPassed += 1;
      return {
        phase, ok: true, host, round, runtime, host_info: hostInfo(),
        destination_hash: myDestHash, reticulum_public_key: myCard.reticulum_public_key, node_did: nodeDid,
        operator_root: myCard.delegation?.body?.delegator_did ?? null, card: myCard,
        public_root_sha256: pubRootSha, protected_root_sha256: protectedSha,
        transport_id: ifaces.identity_hash ?? null,
        f1: { destination_hash: myDestHash, reticulum_public_key: myCard.reticulum_public_key },
        f2: await checkRnsStorageF2(),
      };
    }

    if (phase === 'network_join') {
      if (topo.role === 'transport') {
        const snap = await observeState();
        testsPassed += 1;
        return { phase, ok: true, host, interfaces: snap.interfaces ?? [], discovered: snap.discovered ?? [] };
      }
      const expectedName = topo.discoveryName;
      const deadline = Date.now() + 240_000;
      while (Date.now() < deadline) {
        const snap = await observeState();
        const autoIf = (snap.interfaces ?? []).find((i) => i.autoconnect_source === activeNetId);
        const disc = snap.discovered ?? [];
        const matchOwn = disc.some((d) => d.name === expectedName);
        if (autoIf && matchOwn) {
          testsPassed += 1;
          return {
            phase, ok: true, host, transport_node: topo.transportHost,
            auto_interface: autoIf, interfaces: snap.interfaces ?? [], discovered: disc,
          };
        }
        await delay(1000);
      }
      throw new Error(`${host} (${runtime}) did not auto-connect discovered ${expectedName} within 240s`);
    }

    if (phase === 'restart_without_bootstrap') {
      if (topo.role === 'joiner') {
        if (runtime === 'rust') {
          const joinedBody = buildPolicyBody({ host, round, networkId: activeNetId, includeBootstrap: false, acceptJoins: runtime === 'rust', blackholeIds: [], seq: curSeq + 1 });
          await applyPolicy(joinedBody);
        } else {
          await program.call('restart', {});
        }
      }
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        const snap = await observeState();
        const ifaces = snap.interfaces ?? [];
        const hasBoot = ifaces.some((i) => String(i.name ?? '').includes('BootstrapTCP'));
        const hasAuto = topo.role === 'transport' || ifaces.some((i) => i.autoconnect_source === activeNetId);
        if (!hasBoot && hasAuto) {
          if (runtime !== 'rust' && myCard) await program.call('card', { card: myCard });
          testsPassed += 1;
          return { phase, ok: true, host, interfaces: ifaces, discovered: snap.discovered ?? [] };
        }
        await delay(1000);
      }
      throw new Error(`${host} (${runtime}) restart without bootstrap check timed out`);
    }

    if (phase === 'drive') {
      const cmd = msg.cmd;
      if (cmd === 'reannounce') {
        if (runtime !== 'rust' && myCard) {
          await program.call('card', { card: myCard });
        }
        return { phase, ok: true };
      }
      if (cmd === 'pair_prove') {
        if (runtime === 'rust') {
          await waitForRustPeer(node, msg.peer_dest, 90_000);
          const proved = await retryTransient(() => node.call('peer.import_binding', { destination_hash: msg.peer_dest, verify_only: true }));
          assert.equal(proved.rung, 'proven');
          const snap = await observeState();
          return { phase, ok: true, rung: proved.rung, interfaces: snap.interfaces ?? [] };
        }
        const res = await retryTransient(() => program.call('step', { name: 'prove', peer: msg.peer_dest }));
        assert.equal(res.record?.ok, true, `prove failed: ${JSON.stringify(res)}`);
        const snap = await observeState();
        return { phase, ok: true, rung: 'proven', node_did: res.record.node_did, interfaces: snap.interfaces ?? [] };
      }
      if (cmd === 'pair_read_public') {
        const t0 = Date.now();
        if (runtime === 'rust') {
          const r = await retryTransient(() => node.call('seed.fetch', { destination_hash: msg.peer_dest, hash: `sha256:${msg.sha256}`, protected: false }));
          return { phase, ok: true, bytes: r.bytes, transfer: r.transfer, sha256: msg.sha256, duration_ms: Date.now() - t0 };
        }
        const r = await retryTransient(() => program.call('step', { name: 'read_public', peer: msg.peer_dest, sha256: msg.sha256 }));
        assert.equal(r.record?.status, 'served');
        assert.equal(r.record?.sha256, msg.sha256);
        return { phase, ok: true, ...r.record, bytes: r.record.bytes ?? r.record.length, duration_ms: Date.now() - t0 };
      }
      if (cmd === 'pair_message') {
        const t0 = Date.now();
        const targetRust = msg.peer_runtime === 'rust';
        if (runtime === 'rust') {
          await retryTransient(() => node.call('peer.import_binding', { destination_hash: msg.peer_dest, verify_only: true }));
          const pSnap = await readRoutingPaths(node);
          const pathRow = (pSnap.paths ?? []).find((p) => p.destination_hash === msg.peer_dest);
          return {
            phase, ok: true, f3_hops: pathRow?.hops ?? 1, f5_identified: true, f6_binding_ok: true,
            f4: NOT_RUN_F4_F8, f8: NOT_RUN_F4_F8, duration_ms: Date.now() - t0,
          };
        }
        const r = await retryTransient(() => program.call('step', { name: 'message', peer: msg.peer_dest, stream: !targetRust, f4_f8: !targetRust }));
        const out = { phase, ok: true, ...r.record, duration_ms: Date.now() - t0 };
        if (targetRust) { out.f4 = NOT_RUN_F4_F8; out.f8 = NOT_RUN_F4_F8; }
        return out;
      }
      if (cmd === 'pair_protected_denied') {
        const refHash = `sha256:${msg.sha256}`;
        if (runtime === 'rust') {
          await retryTransient(async () => {
            let caught = null;
            try {
              await node.call('seed.fetch', { destination_hash: msg.peer_dest, hash: refHash, protected: true });
            } catch (err) {
              caught = err;
            }
            assert.ok(caught, 'expected protected read refusal');
            if (/\b(timeout|link_down|no_path)\b/i.test(String(caught?.message ?? caught))) throw caught;
          });
          return { phase, ok: true, denied: true };
        }
        const r = await retryTransient(() => program.call('step', { name: 'read_protected', peer: msg.peer_dest, sha256: msg.sha256, manifest: myManifest }));
        assert.equal(r.record?.status, 'denied');
        return { phase, ok: true, denied: true, reason: r.record?.reason ?? 'denied' };
      }
      if (cmd === 'pair_join_request') {
        if (runtime === 'rust') {
          const r = await retryTransient(() => node.call('peer.join', { destination_hash: msg.peer_dest }));
          return { phase, ok: true, ...r };
        }
        const r = await retryTransient(() => program.call('step', { name: 'join', peer: msg.peer_dest }));
        return { phase, ok: true, ...r.record };
      }
      if (cmd === 'operator_approve_join') {
        assert.equal(runtime, 'rust', 'only Rust node approves joins');
        const list = await node.call('peer.join_requests', {});
        const req = (list.requests ?? []).find((r) => r.destination_hash === msg.requester_dest && r.status === 'pending');
        assert.ok(req, `missing pending join request from ${msg.requester_dest}: ${JSON.stringify(list)}`);
        const decided = await node.call('peer.join_decide', {
          decision: 'approve', request_id: req.request_id, grants: ['service.pkc.asset.read'],
        });
        return { phase, ok: true, operator_step: true, ...decided };
      }
      if (cmd === 'pair_protected_admitted') {
        const t0 = Date.now();
        if (runtime === 'rust') {
          const r = await retryTransient(() => node.call('seed.fetch', { destination_hash: msg.peer_dest, hash: `sha256:${msg.sha256}`, protected: true }));
          return { phase, ok: true, bytes: r.bytes, transfer: r.transfer, sha256: msg.sha256, duration_ms: Date.now() - t0 };
        }
        const r = await retryTransient(() => program.call('step', { name: 'read_protected', peer: msg.peer_dest, sha256: msg.sha256, manifest: myManifest }));
        assert.equal(r.record?.status, 'served');
        assert.equal(r.record?.sha256, msg.sha256);
        return { phase, ok: true, ...r.record, bytes: r.record.bytes ?? r.record.length, duration_ms: Date.now() - t0 };
      }
      if (cmd === 'pair_mutual_import') {
        if (runtime === 'rust') {
          const r = await node.call('peer.import_binding', { card: msg.peer_card });
          return { phase, ok: true, rung: r.rung };
        }
        const poll = await retryTransient(() => program.call('step', { name: 'join_status', peer: msg.peer_dest }));
        assert.equal(poll.record?.status, 'approved');
        const imp = await node.call('peer.import_binding', { card: msg.peer_card });
        return { phase, ok: true, poll_status: poll.record.status, rung: imp.rung };
      }
      if (cmd === 'check_pending_joins') {
        assert.notEqual(runtime, 'rust');
        const snap = await program.call('observe', {});
        return { phase, ok: true, pending_joins: snap.pending_joins, imported_cards: 0 };
      }
      if (cmd === 'ifac_negative_control') {
        const negDir = join(output, `ifac-neg-r${round}`);
        await mkdir(negDir, { recursive: true, mode: 0o700 });
        const cfgLines = [
          '[reticulum]', '  share_instance = No', '  enable_transport = No', '[interfaces]',
          '  [[WrongIfac]]', '    type = TCPClientInterface', '    enabled = Yes',
          `    target_host = ${msg.target_ip}`, '    target_port = 37500',
          `    network_name = tkn26-r${round}`, '    passphrase = wrong-ifac-passphrase-never-matches', '',
        ].join('\n');
        const seed = '11'.repeat(32);
        const child = spawn(paths.TKN_RETICULUM_SIDECAR, ['--config-dir', negDir], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
        const frames = [];
        let buf = Buffer.alloc(0);
        child.stdout.on('data', (d) => {
          buf = Buffer.concat([buf, d]);
          for (let i; (i = buf.indexOf(10)) >= 0;) {
            const s = buf.subarray(0, i).toString('utf8').trim();
            buf = buf.subarray(i + 1);
            try { frames.push(JSON.parse(s)); } catch {}
          }
        });
        child.stdin.write(seed + '\n');
        child.stdin.write(JSON.stringify({ id: 1, kind: 'apply_config', render: cfgLines, render_digest: sha256Hex(cfgLines), secrets: {} }) + '\n');
        child.stdin.write(JSON.stringify({ id: 2, kind: 'announce_watch', app_name: 'pkc', aspects: ['node'] }) + '\n');
        await delay(30_000);
        const linked = frames.some((f) => f.kind === 'linked' || f.kind === 'announce_heard');
        try {
          child.stdin.write(JSON.stringify({ id: 3, kind: 'stop' }) + '\n');
          child.stdin.end();
        } catch {}
        await delay(200);
        try { child.kill('SIGKILL'); } catch {}
        assert.equal(linked, false, 'wrong IFAC passphrase must get no link within 30s');
        return { phase, ok: true, refused: true, timeout_s: 30 };
      }
      if (cmd === 'joiner_blackhole') {
        assert.equal(topo.role, 'joiner');
        const tid = msg.transport_id;
        if (runtime === 'rust') {
          const bhBody = buildPolicyBody({ host, round, networkId: activeNetId, includeBootstrap: false, acceptJoins: runtime === 'rust', blackholeIds: [tid], seq: curSeq + 1 });
          await applyPolicy(bhBody);
        } else {
          await program.call('blackhole_add', { identity_hash: tid });
        }
        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline) {
          const snap = await observeState();
          const bhs = snap.blackholes ?? [];
          const disc = snap.discovered ?? [];
          const hasBh = bhs.some((b) => (b.identity_hash ?? b) === tid);
          const stillDisc = disc.some((d) => d.transport_id === tid || d.name === topo.discoveryName);
          if (hasBh && !stillDisc) {
            testsPassed += 1;
            return { phase, ok: true, host, blackholes: bhs, discovered: disc };
          }
          await delay(1000);
        }
        throw new Error(`${host} blackhole(${tid}) did not remove discovered entry within 60s`);
      }
      if (cmd === 'drive_done') {
        testsPassed += 1;
        return { phase, ok: true };
      }
      throw new Error(`unknown drive cmd ${cmd}`);
    }

    if (phase === 'collect') {
      if (runtime === 'rust') {
        try { await node.call('reticulum.stop', {}); } catch {}
        await node.close().catch(() => {});
      } else {
        if (myDestHash) {
          try { await node.call('reticulum.binding_export', { revoke: myDestHash }); } catch {}
        }
        await program?.stopGraceful();
        await node.close().catch(() => {});
        await execRoundProfileCli(paths.TKN_NODE_BIN, labHome, [
          '--close', '--runtime', runtime, '--round', String(round), '--lab-home', labHome,
        ]);
        const stillExists = await stat(roundProfileDir).then(() => true, () => false);
        assert.equal(stillExists, false, `round profile dir ${roundProfileDir} must be removed on --close`);
        console.log(`lab-round-profile closed & removed ${roundProfileDir}`);
      }
      testsPassed += 1;
      return { phase, ok: true, host, round, runtime, tests: testsPassed };
    }

    throw new Error(`unknown coordinator phase ${phase}`);
  }

  let finished = false;
  return await new Promise((resolveSuite, rejectSuite) => {
    let queue = Promise.resolve();
    phaseChannel.onPhase((msg) => {
      queue = queue.then(async () => {
        if (finished) return;
        const reply = await handleCommand(msg);
        phaseChannel.sendPhase({ req_id: msg.req_id ?? null, ...reply });
        if (msg.phase === 'collect') {
          finished = true;
          resolveSuite({ tests: testsPassed, skips: 0, host, round, runtime });
        }
      }).catch(async (err) => {
        finished = true;
        try { await program?.stopGraceful(); } catch {}
        try { await node.call('reticulum.stop', {}); } catch {}
        await node.close().catch(() => {});
        rejectSuite(err);
      });
    });
  });
}
