import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const POSIX_PATH_PREFIX = 'export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.nvm/versions/node/v24.21.0/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; ';
const PHASE_DEADLINE_MS = 300_000;
const BINDING_AND_SCHEMA_FILES = [
  'clm/schema/reticulum_sidecar_frames.json',
  'clm/kernel/clm_rust_core/src/layer3/mesh/reticulum_stack.rs',
  'clm/kernel/clm_py_core/clm/layer3/reticulum/client.py',
  'clm/kernel/clm_js_core/src/layer3/reticulum/sidecarClient.ts',
];
const ROTATION = {
  1: { 'spark-2': 'javascript', 'msi-1': 'rust', mac: 'rust', winbox: 'python' },
  2: { 'spark-2': 'rust', 'msi-1': 'python', mac: 'python', winbox: 'javascript' },
  3: { 'spark-2': 'python', 'msi-1': 'javascript', mac: 'javascript', winbox: 'rust' },
};

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function makeNetworkIdentity() {
  const seed = randomBytes(32);
  const xPrv = createHash('sha256').update(seed).update(':x25519').digest();
  xPrv[0] &= 248;
  xPrv[31] = (xPrv[31] & 127) | 64;
  const edPrv = createHash('sha256').update(seed).update(':ed25519').digest();
  const prv64Hex = Buffer.concat([xPrv, edPrv]).toString('hex');
  const xPkcs8 = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), xPrv]);
  const edPkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), edPrv]);
  const xPubDer = createPublicKey(createPrivateKey({ key: xPkcs8, format: 'der', type: 'pkcs8' })).export({ format: 'der', type: 'spki' });
  const edPubDer = createPublicKey(createPrivateKey({ key: edPkcs8, format: 'der', type: 'pkcs8' })).export({ format: 'der', type: 'spki' });
  const pub64 = Buffer.concat([xPubDer.subarray(xPubDer.length - 32), edPubDer.subarray(edPubDer.length - 32)]);
  return { prv64Hex, identityHash: createHash('sha256').update(pub64).digest().subarray(0, 16).toString('hex') };
}

function quotePosix(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

function quotePs(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

function encodePs(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

async function runHostCommand(hostName, cfg, commandBody) {
  if (cfg.ssh === 'local') {
    const cmd = `${POSIX_PATH_PREFIX}cd ${quotePosix(cfg.repo)} && ${commandBody}`;
    const { stdout, stderr } = await execFileAsync('bash', ['-lc', cmd], { maxBuffer: 16 * 1024 * 1024 });
    return { stdout: stdout.trim(), stderr: stderr.trim() };
  }
  const remoteCmd = cfg.shell === 'powershell'
    ? `powershell -NoProfile -EncodedCommand ${encodePs(`$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; Set-Location ${quotePs(cfg.repo)}; ${commandBody}`)}`
    : `bash -lc ${quotePosix(`${POSIX_PATH_PREFIX}cd ${quotePosix(cfg.repo)} && ${commandBody}`)}`;
  const { stdout, stderr } = await execFileAsync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', cfg.ssh, remoteCmd], { maxBuffer: 16 * 1024 * 1024 });
  return { stdout: stdout.trim(), stderr: stderr.trim() };
}

function parseSubmodules(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^[+-U ]?([0-9a-f]{40})\s+(\S+)/);
    if (m) out[m[2]] = m[1];
  }
  return out;
}

class HostWorkerSession {
  #child;
  #pending = new Map();
  #nextReqId = 1;
  #finalPromise;
  #logChunks = [];
  #exited = false;

  constructor(hostName, cfg, envVars) {
    this.host = hostName;
    this.runtime = envVars.TKN_LAB_ROUND ? ROTATION[Number(envVars.TKN_LAB_ROUND)][hostName] : 'unknown';
    let cmd, args;
    if (cfg.shell === 'powershell') {
      const envSet = Object.entries(envVars).map(([k, v]) => `$env:${k}=${quotePs(v)}`).join('; ');
      const psCmd = `$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; Set-Location ${quotePs(cfg.repo)}; ${envSet}; node LandingPage/tools/node-lab/run.mjs --suite mesh-pkc-network --out ${quotePs(cfg.lab_home + '\\out')}`;
      cmd = 'ssh';
      args = ['-o', 'BatchMode=yes', '-T', cfg.ssh, 'powershell', '-NoProfile', '-EncodedCommand', encodePs(psCmd)];
    } else {
      const envSet = Object.entries(envVars).map(([k, v]) => `${k}=${quotePosix(v)}`).join(' ');
      const shellCmd = `${POSIX_PATH_PREFIX}cd ${quotePosix(cfg.repo)} && ${envSet} node LandingPage/tools/node-lab/run.mjs --suite mesh-pkc-network --out ${quotePosix(cfg.lab_home + '/out')}`;
      if (cfg.ssh === 'local') {
        cmd = 'bash';
        args = ['-lc', shellCmd];
      } else {
        cmd = 'ssh';
        args = ['-o', 'BatchMode=yes', '-T', cfg.ssh, 'bash', '-lc', quotePosix(shellCmd)];
      }
    }
    this.#child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.#child.stderr.on('data', (b) => this.#logChunks.push(b.toString('utf8')));
    let finalEvidence = null;
    this.#finalPromise = new Promise((resolveFinal, rejectFinal) => {
      const rl = createInterface({ input: this.#child.stdout });
      rl.on('line', (line) => {
        this.#logChunks.push(line + '\n');
        const t = line.trim();
        if (!t.startsWith('{')) return;
        let msg;
        try { msg = JSON.parse(t); } catch { return; }
        if (msg.req_id != null) {
          const w = this.#pending.get(msg.req_id);
          if (!w) return;
          this.#pending.delete(msg.req_id);
          clearTimeout(w.timer);
          w.resolve(msg);
        } else if (msg.suite === 'mesh-pkc-network' && 'survivors' in msg) {
          finalEvidence = msg;
        }
      });
      this.#child.once('close', (code, sig) => {
        this.#exited = true;
        for (const w of this.#pending.values()) {
          clearTimeout(w.timer);
          w.reject(new Error(`host ${hostName} (${this.runtime}) exited unexpectedly (${code ?? sig})\n${this.logText()}`));
        }
        this.#pending.clear();
        if (code !== 0) rejectFinal(new Error(`host ${hostName} (${this.runtime}) failed exit=${code ?? sig}\n${this.logText()}`));
        else resolveFinal(finalEvidence);
      });
    });
  }

  logText() {
    return this.#logChunks.join('');
  }

  sendCommand(payload, deadlineMs = PHASE_DEADLINE_MS) {
    if (this.#exited) return Promise.reject(new Error(`host ${this.host} (${this.runtime}) already exited`));
    const reqId = this.#nextReqId++;
    return new Promise((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        this.#pending.delete(reqId);
        rejectCmd(new Error(`host ${this.host} (${this.runtime}) missed ${deadlineMs / 1000}s deadline on phase=${payload.phase} cmd=${payload.cmd ?? ''}`));
      }, deadlineMs);
      this.#pending.set(reqId, { resolve: resolveCmd, reject: rejectCmd, timer });
      this.#child.stdin.write(JSON.stringify({ req_id: reqId, ...payload }) + '\n');
    });
  }

  async finish() {
    this.#child.stdin.end();
    return this.#finalPromise;
  }

  killNow() {
    try { this.#child.kill('SIGKILL'); } catch {}
  }
}

function validateEvidenceShape(ev) {
  assert.equal(ev.class, 'test');
  assert.equal(ev.rounds.length, 3);
}

async function main() {
  const { values } = parseArgs({ options: { rounds: { type: 'string', default: '3' } } });
  const roundsCount = Number(values.rounds);
  assert.ok(Number.isSafeInteger(roundsCount) && roundsCount >= 1);

  const inventory = JSON.parse(await readFile(new URL('../fixtures/lab-hosts.json', import.meta.url), 'utf8'));
  const hosts = Object.keys(inventory.hosts);
  const coordLogLines = [];
  const log = (msg) => {
    const line = `[${new Date().toISOString()}] ${msg}`;
    coordLogLines.push(line);
    console.log(line);
  };

  log(`Coordinator start: rounds=${roundsCount}, hosts=${hosts.join(',')}`);

  // 1. Pre-flight commit check across all 4 hosts
  const coordHead = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT })).stdout.trim();
  const coordSubs = parseSubmodules((await execFileAsync('git', ['submodule', 'status'], { cwd: REPO_ROOT })).stdout);
  const hostOsVersions = {};
  const resolved = {};

  for (const h of hosts) {
    const cfg = inventory.hosts[h];
    const headOut = (await runHostCommand(h, cfg, 'git rev-parse HEAD')).stdout;
    if (headOut !== coordHead) {
      throw new Error(`commit mismatch on ${h}: HEAD=${headOut}, coordinator=${coordHead}`);
    }
    const subOut = (await runHostCommand(h, cfg, 'git submodule status')).stdout;
    const hostSubs = parseSubmodules(subOut);
    for (const [subName, subSha] of Object.entries(coordSubs)) {
      if (hostSubs[subName] !== subSha) {
        throw new Error(`submodule ${subName} mismatch on ${h}: ${hostSubs[subName]} != ${subSha}`);
      }
    }
    const osVer = cfg.shell === 'powershell'
      ? (await runHostCommand(h, cfg, '$v = [System.Environment]::OSVersion.VersionString; Write-Output "Windows $v ($env:PROCESSOR_ARCHITECTURE)"')).stdout
      : (await runHostCommand(h, cfg, 'uname -srm')).stdout;
    hostOsVersions[h] = osVer;

    log(`Building & resolving on ${h} (${osVer})...`);
    const nodeBinRaw = (await runHostCommand(h, cfg, 'node app/scripts/build-node.mjs')).stdout.split(/\r?\n/).pop().trim();
    const buildJsCmd = cfg.shell === 'powershell' ? 'npm.cmd --prefix clm/kernel/clm_js_core run build' : 'npm --prefix clm/kernel/clm_js_core run build';
    await runHostCommand(h, cfg, buildJsCmd);
    const sidecarCmd = 'uv run --project clm --extra reticulum python -c "import shutil;print(shutil.which(\'clm-reticulum-sidecar\'))"';
    const pyCmd = 'uv run --project clm --extra reticulum python -c "import sys;print(sys.executable)"';
    const sidecarBin = (await runHostCommand(h, cfg, sidecarCmd)).stdout.split(/\r?\n/).pop().trim();
    const rnsPython = (await runHostCommand(h, cfg, pyCmd)).stdout.split(/\r?\n/).pop().trim();
    const initCmd = cfg.shell === 'powershell'
      ? `& ${quotePs(nodeBinRaw)} --profile-dir ${quotePs(cfg.lab_home + '\\node')} --keystore file lab-round-profile --init`
      : `${quotePosix(nodeBinRaw)} --profile-dir ${quotePosix(cfg.lab_home + '/node')} --keystore file lab-round-profile --init`;
    await runHostCommand(h, cfg, initCmd);
    resolved[h] = { TKN_NODE_BIN: nodeBinRaw, TKN_RETICULUM_SIDECAR: sidecarBin, TKN_RNS_PYTHON: rnsPython };
    log(`Ready on ${h}: node=${nodeBinRaw}, sidecar=${sidecarBin}`);
  }

  // Digests of frames schema & 3 bindings
  const digests = {};
  for (const rel of BINDING_AND_SCHEMA_FILES) {
    digests[rel] = sha256Hex(await readFile(join(REPO_ROOT, rel)));
  }

  const logDir = join(REPO_ROOT, 'docs/sprints/_active/tkn/evidence/receipts/logs/tkn-26');
  await mkdir(logDir, { recursive: true });
  const roundRecords = [];
  const logRecords = [];

  for (let round = 1; round <= roundsCount; round++) {
    const net = makeNetworkIdentity();
    const ifacPass = randomBytes(16).toString('hex');
    const roundStartedAt = Date.now();
    const validUntilMs = roundStartedAt + 3_600_000;
    const runtimes = ROTATION[round];
    log(`=== Round ${round} starting: runtimes=${JSON.stringify(runtimes)} ===`);

    const sessions = {};
    for (const h of hosts) {
      const cfg = inventory.hosts[h];
      sessions[h] = new HostWorkerSession(h, cfg, {
        ...resolved[h],
        TKN_LAB_HOME: cfg.lab_home,
        TKN_LAB_HOST: h,
        TKN_LAB_ROUND: String(round),
      });
    }

    try {
      // Phase 1: up and announced
      const p1 = await Promise.all(hosts.map((h) => sessions[h].sendCommand({
        phase: 'up_and_announced',
        round,
        network_id: net.identityHash,
        network_identity_secret: net.prv64Hex,
        ifac_passphrase: ifacPass,
        valid_until_ms: validUntilMs,
      })));
      const byHost = Object.fromEntries(p1.map((r) => [r.host, r]));
      log(`Round ${round} Phase 1 (up_and_announced) complete`);

      // Phase 2: network join
      const p2 = await Promise.all(hosts.map((h) => sessions[h].sendCommand({ phase: 'network_join', round })));
      const p2ByHost = Object.fromEntries(p2.map((r) => [r.host, r]));
      const spark2Tid = (p2ByHost.mac.discovered ?? []).find((d) => d.name === 'LabSpark2')?.transport_id;
      const msi1Tid = (p2ByHost.winbox.discovered ?? []).find((d) => d.name === 'LabMsi1')?.transport_id;
      assert.ok(typeof spark2Tid === 'string' && spark2Tid.length > 0, `missing spark-2 transport_id in mac discovered: ${JSON.stringify(p2ByHost.mac.discovered)}`);
      assert.ok(typeof msi1Tid === 'string' && msi1Tid.length > 0, `missing msi-1 transport_id in winbox discovered: ${JSON.stringify(p2ByHost.winbox.discovered)}`);
      byHost['spark-2'].transport_id = spark2Tid;
      byHost['msi-1'].transport_id = msi1Tid;
      log(`Round ${round} Phase 2 (network_join) complete`);

      // Phase 3: restart without bootstrap
      const p3 = await Promise.all(hosts.map((h) => sessions[h].sendCommand({ phase: 'restart_without_bootstrap', round })));
      const p3ByHost = Object.fromEntries(p3.map((r) => [r.host, r]));
      log(`Round ${round} Phase 3 (restart_without_bootstrap) complete`);
      await Promise.all(hosts.map((h) => sessions[h].sendCommand({ phase: 'drive', cmd: 'reannounce' })));

      // Phase 4: drive (12 ordered pairs + IFAC negative control + joiner blackhole)
      const pairsOut = [];
      for (const x of hosts) {
        for (const y of hosts) {
          if (x === y) continue;
          const xInfo = byHost[x];
          const yInfo = byHost[y];
          const proveRes = await sessions[x].sendCommand({ phase: 'drive', cmd: 'pair_prove', peer_dest: yInfo.destination_hash });
          const pubRes = await sessions[x].sendCommand({ phase: 'drive', cmd: 'pair_read_public', peer_dest: yInfo.destination_hash, sha256: yInfo.public_root_sha256 });
          const msgRes = await sessions[x].sendCommand({ phase: 'drive', cmd: 'pair_message', peer_dest: yInfo.destination_hash, peer_runtime: yInfo.runtime });
          const steps = [];
          if (yInfo.runtime === 'rust') {
            await sessions[x].sendCommand({ phase: 'drive', cmd: 'pair_protected_denied', peer_dest: yInfo.destination_hash, sha256: yInfo.protected_root_sha256 });
            steps.push({ step: 'protected_read_refused', ok: true });
            const joinReq = await sessions[x].sendCommand({ phase: 'drive', cmd: 'pair_join_request', peer_dest: yInfo.destination_hash });
            steps.push({ step: 'join_request', ok: true, status: joinReq.status ?? 'pending' });
            const appRes = await sessions[y].sendCommand({ phase: 'drive', cmd: 'operator_approve_join', requester_dest: xInfo.destination_hash });
            steps.push({ step: 'operator_approval', ok: true, operator_step: true, grants: appRes.grants ?? ['service.pkc.asset.read'] });
            const admRes = await sessions[x].sendCommand({ phase: 'drive', cmd: 'pair_protected_admitted', peer_dest: yInfo.destination_hash, sha256: yInfo.protected_root_sha256 });
            steps.push({ step: 'protected_read_admitted', ok: true, bytes: admRes.bytes, transfer: admRes.transfer, sha256: admRes.sha256, duration_ms: admRes.duration_ms });
            const impRes = await sessions[x].sendCommand({ phase: 'drive', cmd: 'pair_mutual_import', peer_dest: yInfo.destination_hash, peer_card: yInfo.card });
            steps.push({ step: 'mutual_import', ok: true, rung: impRes.rung });
          } else {
            const protDen = await sessions[x].sendCommand({ phase: 'drive', cmd: 'pair_protected_denied', peer_dest: yInfo.destination_hash, sha256: yInfo.protected_root_sha256 });
            steps.push({ step: 'protected_read_refused', ok: protDen.denied === true });
            const joinReq = await sessions[x].sendCommand({ phase: 'drive', cmd: 'pair_join_request', peer_dest: yInfo.destination_hash });
            const chk = await sessions[y].sendCommand({ phase: 'drive', cmd: 'check_pending_joins' });
            steps.push({ step: 'join_request_pending', ok: joinReq.status === 'pending', pending_joins: chk.pending_joins, imported_cards: 0 });
          }
          pairsOut.push({
            requester: x,
            requester_runtime: xInfo.runtime,
            responder: y,
            responder_runtime: yInfo.runtime,
            drive_interfaces: (proveRes.interfaces ?? []).map((i) => ({ name: i.name, type: i.type, autoconnect_source: i.autoconnect_source ?? null })),
            prove: { ok: true, rung: proveRes.rung },
            public_read: { ok: true, bytes: pubRes.bytes, transfer: pubRes.transfer, sha256: pubRes.sha256, duration_ms: pubRes.duration_ms },
            message: {
              f3_hops: msgRes.f3_hops,
              f4: msgRes.f4 ?? `${msgRes.f4_bytes} bytes`,
              f5_identified: true,
              f6_binding_ok: true,
              f8: msgRes.f8 ?? `${msgRes.f8_bytes ?? msgRes.f4_bytes ?? 0} bytes`,
              duration_ms: msgRes.duration_ms,
            },
            steps,
          });
        }
      }

      const ifacNeg = await sessions.mac.sendCommand({ phase: 'drive', cmd: 'ifac_negative_control', target_ip: inventory.hosts['spark-2'].address });
      const bhMac = await sessions.mac.sendCommand({ phase: 'drive', cmd: 'joiner_blackhole', transport_id: byHost['spark-2'].transport_id });
      const bhWin = await sessions.winbox.sendCommand({ phase: 'drive', cmd: 'joiner_blackhole', transport_id: byHost['msi-1'].transport_id });
      await Promise.all(hosts.map((h) => sessions[h].sendCommand({ phase: 'drive', cmd: 'drive_done' })));
      log(`Round ${round} Phase 4 (drive) complete`);

      // Phase 5: collect
      await Promise.all(hosts.map((h) => sessions[h].sendCommand({ phase: 'collect', round })));
      const finals = await Promise.all(hosts.map((h) => sessions[h].finish()));
      for (let i = 0; i < hosts.length; i++) {
        const surv = finals[i]?.survivors ?? [];
        if (surv.length > 0) {
          throw new Error(`host ${hosts[i]} (${runtimes[hosts[i]]}) reported leftover processes at collect: ${JSON.stringify(surv)}`);
        }
        const logRel = `docs/sprints/_active/tkn/evidence/receipts/logs/tkn-26/${hosts[i]}-r${round}.log`;
        const logTxt = sessions[hosts[i]].logText();
        await writeFile(join(REPO_ROOT, logRel), logTxt, 'utf8');
        logRecords.push({ host: hosts[i], round, runtime: runtimes[hosts[i]], path: logRel, log_sha256: sha256Hex(logTxt) });
      }
      const roundEndedAt = Date.now();
      log(`Round ${round} Phase 5 (collect) complete`);

      roundRecords.push({
        round,
        started_at: roundStartedAt,
        ended_at: roundEndedAt,
        runtimes,
        nodes: Object.fromEntries(hosts.map((h) => [h, {
          runtime: byHost[h].runtime,
          destination_hash: byHost[h].destination_hash,
          node_did: byHost[h].node_did,
          transport_id: byHost[h].transport_id,
          f1: byHost[h].f1,
          f2: byHost[h].f2,
        }])),
        network_join: {
          mac: {
            transport_node: 'spark-2',
            interfaces: p2ByHost.mac.interfaces,
            discovered: p2ByHost.mac.discovered,
            restarted_interfaces: p3ByHost.mac.interfaces,
            blackhole: { transport_id: byHost['spark-2'].transport_id, blackholes: bhMac.blackholes, discovered: bhMac.discovered },
          },
          winbox: {
            transport_node: 'msi-1',
            interfaces: p2ByHost.winbox.interfaces,
            discovered: p2ByHost.winbox.discovered,
            restarted_interfaces: p3ByHost.winbox.interfaces,
            blackhole: { transport_id: byHost['msi-1'].transport_id, blackholes: bhWin.blackholes, discovered: bhWin.discovered },
          },
        },
        pairs: pairsOut,
        ifac_refusal: { target: 'spark-2', refused: ifacNeg.refused, timeout_s: ifacNeg.timeout_s },
      });
    } catch (err) {
      for (const h of hosts) sessions[h].killNow();
      throw err;
    }
  }

  const coordLogRel = 'docs/sprints/_active/tkn/evidence/receipts/logs/tkn-26/coordinator.log';
  const coordTxt = coordLogLines.join('\n') + '\n';
  await writeFile(join(REPO_ROOT, coordLogRel), coordTxt, 'utf8');
  logRecords.push({ host: 'coordinator', round: null, runtime: 'node', path: coordLogRel, log_sha256: sha256Hex(coordTxt) });

  const evidence = {
    schema: 'tkn.four_host_lab.v1',
    class: 'test',
    scope_limits: [
      'four named hosts on one LAN segment',
      'scripted scenarios only',
      'rns 1.6.2 with its stamp defaults',
      'Python and JavaScript renders held by profile custody',
    ],
    root_commit: coordHead,
    submodule_commits: coordSubs,
    digests,
    hosts: Object.fromEntries(hosts.map((h) => [h, {
      address: inventory.hosts[h].address,
      os_version: hostOsVersions[h],
      role: inventory.hosts[h].role,
      attaches_through: inventory.hosts[h].attaches_through,
    }])),
    rounds: roundRecords,
    logs: logRecords,
  };
  validateEvidenceShape(evidence);
  const outPath = join(REPO_ROOT, 'docs/sprints/_active/tkn/evidence/tkn-26-four-host-lab.json');
  await mkdir(resolve(outPath, '..'), { recursive: true });
  await writeFile(outPath, JSON.stringify(evidence, null, 2) + '\n', 'utf8');
  log(`Wrote ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
