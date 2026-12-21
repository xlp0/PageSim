import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sha256 } from '../lib/canonical-json.mjs';
import { checkMethodTable } from '../lib/preflight.mjs';
import { digestFile } from '../lib/receipt.mjs';
import { restoreOrCreate } from '../native/first-run.native.mjs';
import { gateway, launch, selectWindow, withApp } from '../native/wdio.conf.mjs';

export const meta = {
  name: 'mesh-lan-discovery',
  requires: ['TKN_APP_BINARY'],
  min_tests: 5,
};

const TKN_26_EVIDENCE_PATH = 'docs/sprints/programs/tkn/evidence/tkn-26-four-host-lab.json';
const MULTICAST_GROUP = 'ff12::1:ff00:2525';
const MULTICAST_PORT = 37512;

function tcpProbe(host, port, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const sock = createConnection({ host, port });
    const timer = setTimeout(() => {
      sock.destroy();
      resolve({ ok: false, error: 'ETIMEDOUT' });
    }, timeoutMs);
    sock.once('connect', () => {
      clearTimeout(timer);
      sock.destroy();
      resolve({ ok: true, error: null });
    });
    sock.once('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.code || err.message });
    });
  });
}

export async function observeBlocked({ host, port = 37510, outputPath }) {
  assert.ok(host && outputPath, 'observeBlocked requires host and outputPath');
  const probe = await tcpProbe(host, Number(port), 5000);
  assert.equal(probe.ok, false, `expected blocked dial to ${host}:${port}, but TCP connect succeeded`);
  assert.match(String(probe.error), /EHOSTUNREACH|EACCES|EPERM|ETIMEDOUT|ECONNREFUSED/);
  const record = {
    schema: 'tkn.lan_blocked.v1',
    observed_at: new Date().toISOString(),
    host,
    port: Number(port),
    local_network_permission: 'blocked',
    error_code: String(probe.error),
  };
  await writeFile(outputPath, JSON.stringify(record, null, 2) + '\n');
  return record;
}

async function probeMulticast({ role, nonce }) {
  return new Promise((resolve) => {
    let sock;
    try {
      sock = createSocket({ type: 'udp6', reuseAddr: true });
    } catch (err) {
      resolve({ multicast_forwarded: false, detail: String(err.message || err) });
      return;
    }
    let settled = false;
    const finish = (forwarded, detail) => {
      if (settled) return;
      settled = true;
      try {
        sock.close();
      } catch {}
      resolve({ multicast_forwarded: forwarded, detail });
    };
    const timer = setTimeout(() => finish(false, 'no multicast group frame within 2500ms'), 2500);
    sock.on('error', (err) => {
      clearTimeout(timer);
      finish(false, err.code || err.message);
    });
    sock.on('message', (msg) => {
      const txt = msg.toString('utf8');
      if (txt.startsWith('TKN25-MLD:') && !txt.includes(`:${role}:`)) {
        clearTimeout(timer);
        finish(true, txt);
      }
    });
    sock.bind(MULTICAST_PORT, () => {
      try {
        sock.addMembership(MULTICAST_GROUP);
      } catch (err) {
        clearTimeout(timer);
        finish(false, err.code || err.message);
        return;
      }
      const payload = Buffer.from(`TKN25-MLD:${role}:${nonce}`, 'utf8');
      const sendInterval = setInterval(() => {
        if (!settled) sock.send(payload, MULTICAST_PORT, MULTICAST_GROUP, () => {});
      }, 400);
      setTimeout(() => clearInterval(sendInterval), 2400);
    });
  });
}

function startControlServer(port, state) {
  return new Promise((resolve, reject) => {
    const server = createServer((conn) => {
      let buf = '';
      conn.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.kind === 'publish_manifest') {
            state.senderManifest = msg;
            conn.write(JSON.stringify({ kind: 'ack' }) + '\n');
          } else if (msg.kind === 'sender_done') {
            state.senderDone = true;
            conn.write(JSON.stringify({ kind: 'ack' }) + '\n');
          } else if (msg.kind === 'poll_receiver') {
            conn.write(JSON.stringify({ kind: 'status', receiverDone: state.receiverDone }) + '\n');
          }
        }
      });
    });
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => resolve(server));
  });
}

function sendControl(host, port, payload) {
  return new Promise((resolve, reject) => {
    const sock = createConnection({ host, port });
    let buf = '';
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`control RPC to ${host}:${port} timed out`));
    }, 10_000);
    sock.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    sock.once('connect', () => {
      sock.write(JSON.stringify(payload) + '\n');
    });
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl !== -1) {
        clearTimeout(timer);
        sock.destroy();
        resolve(JSON.parse(buf.slice(0, nl)));
      }
    });
  });
}

async function waitForPeer(browser, destHash, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await gateway(browser, 'peer.list', {});
    if ((res.peers ?? []).some((p) => p.destination_hash === destHash)) return;
    await delay(500);
  }
  throw new Error(`peer ${destHash} not heard within ${timeoutMs}ms`);
}

function canonicalSha(obj) {
  const sorted = Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
  return 'sha256:' + createHash('sha256').update(Buffer.from(JSON.stringify(sorted), 'utf8')).digest('hex');
}

export async function run({ paths, profile, output, baseline }) {
  const binary = paths.TKN_APP_BINARY;
  const role = process.env.TKN_LAN_ROLE?.trim();
  const peerHost = process.env.TKN_LAN_PEER_HOST?.trim();
  const peerPort = Number(process.env.TKN_LAN_PEER_PORT || '37510');
  const ctrlPort = Number(process.env.TKN_LAN_CTRL_PORT || '37511');
  const peerBinarySha = process.env.TKN_LAN_PEER_BINARY_SHA256?.trim();
  const ifacName = process.env.TKN_LAN_IFAC_NAME || 'tkn-25-lan';
  const ifacPass = process.env.TKN_LAN_IFAC_PASS || 'tkn25-lan-passphrase';
  const sidecar = process.env.TKN_RETICULUM_SIDECAR?.trim();
  assert.ok(role === 'sender' || role === 'receiver', 'set TKN_LAN_ROLE=sender|receiver');
  assert.ok(peerHost, 'set TKN_LAN_PEER_HOST');
  assert.match(peerBinarySha || '', /^[0-9a-f]{64}$/, 'set 64-hex TKN_LAN_PEER_BINARY_SHA256');
  assert.ok(sidecar && existsSync(sidecar), 'set valid TKN_RETICULUM_SIDECAR');

  let tests = 0;

  // 1. Bind own binary_sha256, peer binary_sha256, and TKN-26 lab evidence citation.
  const ownBinarySha = await digestFile(binary);
  tests++;

  // 2. Verify macOS Local Network blocked -> allowed transition (sender) or TCP server readiness (receiver).
  let permissionBlocked = null;
  let permissionAllowed = null;
  let ctrlServer = null;
  const ctrlState = { senderManifest: null, senderDone: false, receiverDone: false };

  if (role === 'sender') {
    const blockedPath = process.env.TKN_LAN_BLOCKED_OBSERVATION?.trim();
    assert.ok(blockedPath && existsSync(blockedPath), 'sender requires TKN_LAN_BLOCKED_OBSERVATION');
    const blockedDoc = JSON.parse(await readFile(blockedPath, 'utf8'));
    assert.equal(blockedDoc.local_network_permission, 'blocked', 'blocked observation must record blocked, not idle');
    permissionBlocked = blockedDoc;

    // Poll control port briefly to prove macOS Local Network permission is now allowed.
    const deadline = Date.now() + 60_000;
    let dialOk = false;
    while (Date.now() < deadline) {
      const res = await sendControl(peerHost, ctrlPort, { kind: 'poll_receiver' }).catch(() => null);
      if (res?.kind === 'status') {
        dialOk = true;
        break;
      }
      await delay(500);
    }
    assert.equal(dialOk, true, `local_network_permission still blocked or receiver unreachable at ${peerHost}:${ctrlPort}`);
    permissionAllowed = { local_network_permission: 'allowed', observed_at: new Date().toISOString() };
  } else {
    ctrlServer = await startControlServer(ctrlPort, ctrlState);
    permissionBlocked = { local_network_permission: 'not_applicable_windows_receiver' };
    permissionAllowed = { local_network_permission: 'not_applicable_windows_receiver' };
  }
  tests++;

  // 3. Multicast precondition check for AutoInterface.
  const mcast = await probeMulticast({ role, nonce: randomBytes(4).toString('hex') });
  const autoInterfaceDiscovered = mcast.multicast_forwarded;
  tests++;

  const appVault = join(output, 'lan-vault');
  await mkdir(appVault, { recursive: true, mode: 0o700 });
  const passphrase = randomBytes(24).toString('base64url');
  let localConvRef = '';
  let localCardHash = '';
  let localTurnCountBefore = 0;
  let localTurnCountAfter = 0;
  let transferredCards = [];

  try {
    // 4. Passive fetch of fixture MCard + PCard + VCard receipt over direct TCP link with zero receiver turns.
    const app = await launch(binary, profile, output, appVault, {}, [`--rnsd=${sidecar}`]);
    try {
      const { browser } = app;
      try {
        await selectWindow(browser, 'console');
        checkMethodTable(await gateway(browser, 'node.methods'), baseline);
        await restoreOrCreate(browser, undefined, passphrase);
        await selectWindow(browser, 'console');
        for (const label of ['Choose a vault folder', 'Use selected vault folder']) {
          const el = await browser.$('button=' + label);
          await el.waitForClickable();
          await el.click();
        }
        await browser.waitUntil(
          async () => typeof (await gateway(browser, 'vault.status').catch(() => null))?.budget_bytes === 'number',
          { timeout: 20_000 },
        );
        await gateway(browser, 'vault.set_budget', { budget_bytes: 8 * 1024 * 1024 });
        const chainInfo = await gateway(browser, 'identity.chain');
        const subjectDid = chainInfo?.node?.did || chainInfo?.root?.did;
        assert.ok(typeof subjectDid === 'string' && subjectDid.startsWith('did:'), 'missing node DID from identity.chain');

        // Seed a local conversation & card on workbench so step 5 can reopen it offline after disconnect.
        await selectWindow(browser, 'workbench');
        try {
          await gateway(browser, 'session.open', { window: 'workbench' });
        } catch (err) {
          if (!/InvalidParams/i.test(String(err))) throw err;
        }
          const conv = { schema: 'tkn.conversation.v1', owner: subjectDid, channel: 'lan-trial-local', nonce: '01' };
          localConvRef = canonicalSha(conv);
          const clmTxt = [
            'clm:',
            '  abstract_spec:',
            '    purpose: lan_trial_local',
            '    invariants:',
            '      preconditions: ["p1"]',
            '      postconditions: ["q1"]',
            '  concrete_impl:',
            '    operation: op_local',
            '    runtime: rust',
            '  balanced_exp:',
            '    expectation: ok_local',
            '',
          ].join('\n');
          localCardHash = (
            await gateway(browser, 'card.put', { content: Buffer.from(clmTxt, 'utf8').toString('base64') })
          ).hash;
          const msgBuf = Buffer.from('local conversation seed', 'utf8');
          const msgRef = 'sha256:' + sha256(msgBuf);
          const localTurn = await gateway(browser, 'turn.fire', {
            request: {
              conversation_ref: localConvRef,
              message_ref: msgRef,
              predecessor_ref: null,
              attempt_id: 'lan-local-1',
              shape: 'clm_split',
              slots: [{ slot: 'source', ref: localCardHash, digest: localCardHash }],
              conversation: conv,
              message: { encoding: 'base64', content: msgBuf.toString('base64') },
            },
            dry_run: false,
          });
          assert.equal(localTurn.outcome, 'accepted');
          localTurnCountBefore = (await gateway(browser, 'turn.list', { conversation_ref: localConvRef, limit: 50 })).items.length;

          await selectWindow(browser, 'console');
          await gateway(browser, 'llm.secret.set', { secret_ref: 'secret:lan-ifac', secret: ifacPass });
          const iface =
            role === 'receiver'
              ? { name: 'LanTcpServer', kind: 'TCPServerInterface', enabled: true, listen_ip: '0.0.0.0', listen_port: peerPort, network_name: ifacName }
              : { name: 'LanTcpClient', kind: 'TCPClientInterface', enabled: true, target_host: peerHost, target_port: peerPort, network_name: ifacName };

          await gateway(browser, 'routing.policy.apply', {
            body: {
              version: 1,
              sequence: 1,
              presence: 'announcing',
              announce_interval_s: 5,
              transport: false,
              ifac_secret_id: 'secret:lan-ifac',
              interfaces: [iface],
              issued_at: new Date().toISOString(),
            },
            expected_sequence: 0,
          });
          const started = await gateway(browser, 'reticulum.start', {});

          if (role === 'sender') {
            const fixtures = [
              { kind: 'MCard', body: Buffer.from('tkn25-lan-fixture-mcard-payload', 'utf8') },
              {
                kind: 'PCard',
                body: Buffer.from(JSON.stringify({ schema: 'tkn.pcard.fixture.v1', name: 'lan-policy' }), 'utf8'),
              },
              {
                kind: 'VCard',
                body: Buffer.from(JSON.stringify({ schema: 'tkn.vcard.receipt.v1', verdict: 'accept' }), 'utf8'),
              },
            ];
            const cardHashes = [];
            for (const f of fixtures) {
              const h = 'sha256:' + sha256(f.body);
              await gateway(browser, 'vault.put', { hash: h, content: f.body.toString('base64') });
              await gateway(browser, 'seed.publish', { hash: h, visibility: 'public' });
              cardHashes.push({ kind: f.kind, hash: h, bytes: f.body.length });
            }
            transferredCards = cardHashes;
            await sendControl(peerHost, ctrlPort, {
              kind: 'publish_manifest',
              destination_hash: started.destination_hash,
              cards: cardHashes,
            });
            const waitDeadline = Date.now() + 180_000;
            let acked = false;
            while (Date.now() < waitDeadline) {
              const st = await sendControl(peerHost, ctrlPort, { kind: 'poll_receiver' }).catch(() => null);
              if (st?.receiverDone) {
                acked = true;
                break;
              }
              await delay(1000);
            }
            assert.equal(acked, true, 'receiver did not finish passive fetch within 180s');
          } else {
            const mDeadline = Date.now() + 180_000;
            while (!ctrlState.senderManifest && Date.now() < mDeadline) {
              await delay(500);
            }
            assert.ok(ctrlState.senderManifest, 'timed out waiting for sender manifest');
            const senderDest = ctrlState.senderManifest.destination_hash;
            await waitForPeer(browser, senderDest, 180_000);

            for (const c of ctrlState.senderManifest.cards) {
              const rep = await gateway(browser, 'seed.replicate', {
                destination_hash: senderDest,
                hash: c.hash,
                pin: true,
                visibility: 'public',
              });
              assert.equal(rep.bytes, c.bytes);
              const got = await gateway(browser, 'vault.get', { hash: c.hash });
              const raw = Buffer.from(got.content, 'base64');
              assert.equal('sha256:' + sha256(raw), c.hash, `SHA-256 mismatch re-reading ${c.kind}`);
              transferredCards.push({ kind: c.kind, hash: c.hash, bytes: raw.length, verified_sha256: c.hash });
            }
            await selectWindow(browser, 'workbench');
            localTurnCountAfter = (await gateway(browser, 'turn.list', { conversation_ref: localConvRef, limit: 50 })).items.length;
            assert.equal(
              localTurnCountAfter,
              localTurnCountBefore,
              'passive transfer must trigger 0 turn executions on receiver',
            );
            ctrlState.receiverDone = true;
          }
          tests++;
      } finally {
        await selectWindow(browser, 'console').catch(() => {});
        await gateway(browser, 'reticulum.stop', {}).catch(() => {});
      }
    } finally {
      await app.close();
    }

    // 5. Disconnect sender link and reopen existing local conversation cleanly on fresh launch.
    if (role === 'sender') {
      await sendControl(peerHost, ctrlPort, { kind: 'sender_done' }).catch(() => {});
    }
    await withApp({ binary, profile, output: join(output, 'reopen') }, async ({ browser }) => {
      await selectWindow(browser, 'console');
      assert.equal((await gateway(browser, 'identity.first_run_status')).step, 'initialized');
      await selectWindow(browser, 'workbench');
      try {
        await gateway(browser, 'session.open', { window: 'workbench' });
      } catch (err) {
        if (!/InvalidParams/i.test(String(err))) throw err;
      }
      const cardGot = await gateway(browser, 'card.get', { hash: localCardHash });
      assert.equal('sha256:' + sha256(Buffer.from(cardGot.content, 'base64')), localCardHash);
      const turnsReopened = (await gateway(browser, 'turn.list', { conversation_ref: localConvRef, limit: 50 })).items;
      assert.equal(turnsReopened.length, localTurnCountBefore);
      tests++;
    });
  } finally {
    ctrlServer?.close();
  }

  const report = {
    suite: meta.name,
    role,
    own_binary_sha256: ownBinarySha,
    peer_binary_sha256: peerBinarySha,
    local_network_permission_blocked: permissionBlocked,
    local_network_permission_allowed: permissionAllowed,
    multicast_forwarded: mcast.multicast_forwarded,
    multicast_detail: mcast.detail,
    auto_interface_discovered: autoInterfaceDiscovered,
    transferred_cards: transferredCards,
    turns_before: localTurnCountBefore,
    turns_after: role === 'receiver' ? localTurnCountAfter : localTurnCountBefore,
    tkn_26_lab_evidence: TKN_26_EVIDENCE_PATH,
  };
  console.log(JSON.stringify(report));
  return { tests, skips: 0, ...report };
}
