import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sha256 } from '../lib/canonical-json.mjs';
import { createVerified } from '../lib/identity.mjs';
import { allocatePort, startLabNode, startRnsd, verifyRnsdVersion } from '../lib/mesh-lab.mjs';
import { checkMethodTable } from '../lib/preflight.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-seed-catalog',
  requires: ['TKN_APP_BINARY', 'TKN_NODE_BIN', 'TKN_RNSD_BIN', 'TKN_RETICULUM_SIDECAR'],
  min_tests: 5,
};

async function waitForPeer(node, destHash, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await node.call('peer.list', {});
    if ((res.peers ?? []).some((p) => p.destination_hash === destHash)) return;
    await delay(250);
  }
  throw new Error(`peer ${destHash} not observed within ${timeoutMs}ms`);
}

async function sumDirBytes(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += await sumDirBytes(full);
    else if (entry.isFile()) total += (await stat(full)).size;
  }
  return total;
}

export async function run({ paths, profile, output, baseline }) {
  const {
    TKN_APP_BINARY: binary,
    TKN_NODE_BIN: nodeBin,
    TKN_RNSD_BIN: rnsdBin,
    TKN_RETICULUM_SIDECAR: sidecar,
  } = paths;
  verifyRnsdVersion(rnsdBin);

  const appVault = join(output, 'app-vault');
  const labProf = join(output, 'lab-prof');
  const labVault = join(output, 'lab-vault');
  const rnsdDir = join(output, 'rnsd-relay');
  await Promise.all([
    mkdir(appVault, { recursive: true, mode: 0o700 }),
    mkdir(labProf, { recursive: true, mode: 0o700 }),
    mkdir(labVault, { recursive: true, mode: 0o700 }),
  ]);

  const relayPort = await allocatePort();
  const rnsd = await startRnsd({ rnsdBin, configDir: rnsdDir, port: relayPort });
  const labNode = startLabNode({ nodeBin, profileDir: labProf, sidecarBin: sidecar, vaultRoot: labVault });
  const BUDGET_BYTES = 2048;

  try {
    await createVerified(labNode, 'seed-catalog-replica');
    await labNode.open();
    await labNode.call('vault.set_budget', { budget_bytes: BUDGET_BYTES });
    await labNode.call('routing.policy.apply', {
      body: {
        version: 1,
        sequence: 1,
        presence: 'listening',
        transport: false,
        interfaces: [{
          name: 'ReplicaTCP',
          kind: 'TCPClientInterface',
          enabled: true,
          target_host: '127.0.0.1',
          target_port: relayPort,
        }],
        issued_at: new Date().toISOString(),
      },
      expected_sequence: 0,
    });
    await labNode.call('reticulum.start', {});

    return await withApp(
      {
        binary,
        profile,
        output,
        pickPath: appVault,
        args: [`--rnsd=${sidecar}`],
      },
      async ({ browser }) => {
        let tests = 0;
        try {
          // 1. Verify 105-method gateway table baseline, unlock console, and bind vault
          await selectWindow(browser, 'console');
          checkMethodTable(await gateway(browser, 'node.methods'), baseline);
          tests++;

          await restoreOrCreate(browser, undefined, randomBytes(24).toString('base64url'));
          await selectWindow(browser, 'console');
          for (const label of ['Choose a vault folder', 'Use selected vault folder']) {
            const el = await browser.$('button=' + label);
            await el.waitForClickable();
            await el.click();
          }
          await browser.waitUntil(async () => {
            try {
              return typeof (await gateway(browser, 'vault.status')).budget_bytes === 'number';
            } catch {
              return false;
            }
          });

          // 2. Verify SeedCatalogPresenter mounts cleanly in console window
          await browser.waitUntil(
            async () => await browser.$('[data-testid="seed-catalog-presenter"]').isExisting(),
            { timeout: 20_000, timeoutMsg: 'SeedCatalogPresenter did not mount in console window' },
          );
          const panelText = await browser.$('[data-testid="seed-catalog-presenter"]').getText();
          assert.match(panelText, /Mesh Seed Catalog/);
          tests++;

          // 3. Configure app budget + announcing Reticulum, publish 512B + 4096B public roots, verify UI refresh
          await gateway(browser, 'vault.set_budget', { budget_bytes: 4 * 1024 * 1024 });
          await gateway(browser, 'routing.policy.apply', {
            body: {
              version: 1,
              sequence: 1,
              presence: 'announcing',
              transport: false,
              interfaces: [{
                name: 'AppTCP',
                kind: 'TCPClientInterface',
                enabled: true,
                target_host: '127.0.0.1',
                target_port: relayPort,
              }],
              issued_at: new Date().toISOString(),
            },
            expected_sequence: 0,
          });
          const appStart = await gateway(browser, 'reticulum.start', {});
          const appDest = appStart.destination_hash;
          assert.ok(appDest, 'packaged app must report destination_hash');

          const blob1 = randomBytes(512);
          const hash1 = 'sha256:' + sha256(blob1);
          const blobBig = randomBytes(4096);
          const hashBig = 'sha256:' + sha256(blobBig);
          await gateway(browser, 'vault.put', { hash: hash1, content: blob1.toString('base64') });
          await gateway(browser, 'vault.put', { hash: hashBig, content: blobBig.toString('base64') });
          const pub1 = await gateway(browser, 'seed.publish', { hash: hash1, visibility: 'public' });
          assert.equal(pub1.visibility, 'public');
          const pubBig = await gateway(browser, 'seed.publish', { hash: hashBig, visibility: 'public' });
          assert.equal(pubBig.visibility, 'public');

          const catalog = await gateway(browser, 'seed.catalog', {});
          assert.ok((catalog.roots ?? []).some((r) => r.hash === hash1 && r.visibility === 'public'));
          const joins = await gateway(browser, 'peer.join_requests', {});
          assert.ok(Array.isArray(joins.requests));

          const refreshBtn = await browser.$('[data-testid="seed-catalog-refresh-btn"]');
          await refreshBtn.click();
          await browser.waitUntil(
            async () => await browser.$(`[data-testid="seed-root-${hash1}"]`).isExisting(),
            { timeout: 10_000, timeoutMsg: 'Published seed root did not appear in SeedCatalogPresenter' },
          );
          tests++;

          // 4. Replicate 512B root to lab node, verify replica reported as held and content matches
          const announceTimeoutMs = process.platform === 'linux' ? 30_000 : 120_000;
          await waitForPeer(labNode, appDest, announceTimeoutMs);
          const repOk = await labNode.call('seed.replicate', {
            destination_hash: appDest,
            hash: hash1,
            pin: true,
            visibility: 'public',
          });
          assert.equal(repOk.bytes, 512);
          assert.equal(repOk.pinned, true);
          assert.equal((await labNode.call('vault.get', { hash: hash1 })).content, blob1.toString('base64'));
          const labCat = await labNode.call('seed.catalog', {});
          const entry = (labCat.roots ?? []).find((r) => r.hash === hash1);
          assert.ok(entry, 'replicated root must appear in lab seed.catalog');
          assert.equal(typeof entry.origin?.mesh, 'string', 'origin must be mesh with sender DID');
          assert.ok((entry.replicas ?? []).includes(appDest), 'replica entry must record source destination');
          tests++;

          // 5. Refuse over-budget replication (4096B > 2048B budget), verify on-disk bytes within budget & workbench guard
          await assert.rejects(
            labNode.call('seed.replicate', {
              destination_hash: appDest,
              hash: hashBig,
              pin: true,
              visibility: 'public',
            }),
            /BudgetExceeded/i,
          );
          const diskBlobBytes = await sumDirBytes(join(labVault, 'blobs'));
          assert.equal(diskBlobBytes, 512, `expected 512B on disk, got ${diskBlobBytes}`);
          assert.ok(diskBlobBytes <= BUDGET_BYTES, `on-disk vault bytes ${diskBlobBytes} exceeded budget ${BUDGET_BYTES}`);
          const labStatus = await labNode.call('vault.status', {});
          assert.equal(labStatus.pinned_bytes, 512);
          assert.equal(labStatus.evictable_bytes, 0);

          await selectWindow(browser, 'workbench');
          await assert.rejects(
            gateway(browser, 'seed.publish', { hash: hash1, visibility: 'public' }),
            /not allowed|CapabilityDenied|denied|unauthorized/i,
          );
          tests++;

          return { tests, skips: 0 };
        } finally {
          try { await gateway(browser, 'reticulum.stop', {}); } catch {}
        }
      },
    );
  } finally {
    try { await labNode.call('reticulum.stop', {}); } catch {}
    await labNode.close().catch(() => {});
    await rnsd.stop().catch(() => {});
  }
}
