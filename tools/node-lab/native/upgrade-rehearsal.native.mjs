import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { sha256 } from '../lib/canonical-json.mjs';
import { appEnvironment } from '../lib/environment.mjs';
import { checkMethodTable } from '../lib/preflight.mjs';
import { stopGroup } from '../lib/process-group.mjs';
import { gateway, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-upgrade-rehearsal',
  requires: ['TKN_APP_BINARY'],
  min_tests: 4,
};

const FIXTURE_DIR = new URL('../fixtures/profiles/tkn-25-pre-upgrade/', import.meta.url);
const EXPECTED_SOURCE_BINARY_SHA = '3918c39e6f1dbbf14064f25b50c6f0308f947dc069b4dde510c2045fe0c35dc8';

function canonicalSortKey(row) {
  const obj = {};
  for (let i = 0; i < row.length; i++) obj[String(i)] = row[i];
  return JSON.stringify(row);
}

function encodeCell(val) {
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
    return Buffer.from(val).toString('base64');
  }
  return val;
}

function snapshotTables(dir, manifestTables) {
  const byDb = new Map();
  for (const key of Object.keys(manifestTables)) {
    const [dbRel, table] = key.split('::');
    if (!byDb.has(dbRel)) byDb.set(dbRel, []);
    byDb.get(dbRel).push(table);
  }
  const actual = {};
  for (const [dbRel, tables] of byDb.entries()) {
    const db = new DatabaseSync(join(dir, dbRel), { readOnly: true });
    try {
      const integ = db.prepare('PRAGMA integrity_check').get();
      assert.equal(integ.integrity_check, 'ok', `integrity_check failed on ${dbRel}`);
      for (const table of tables) {
        const rows = db.prepare(`SELECT * FROM "${table}"`).all();
        const encoded = rows.map((rowObj) => Object.values(rowObj).map(encodeCell));
        encoded.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
        const canonical = JSON.stringify(encoded);
        const isMetaTable = dbRel.startsWith('db/aux/') && table === 'projection_meta';
        actual[`${dbRel}::${table}`] = {
          row_count: encoded.length,
          rows_sha256: sha256(canonical),
          rows_set: new Set(encoded.map((r) => canonicalSortKey(r))),
          ...(isMetaTable ? { meta_map: new Map(encoded.map((r) => [r[0], r[1]])) } : {}),
        };
      }
    } finally {
      db.close();
    }
  }
  return actual;
}

function assertZeroLostRows(actual, expected) {
  for (const [key, exp] of Object.entries(expected)) {
    const got = actual[key];
    assert.ok(got, `missing table snapshot ${key}`);
    assert.ok(
      got.row_count >= exp.row_count,
      `lost rows in ${key}: actual=${got.row_count} < expected=${exp.row_count}`,
    );
    if (exp.meta_map && got.meta_map) {
      for (const [metaKey, expVal] of exp.meta_map.entries()) {
        assert.ok(got.meta_map.has(metaKey), `missing meta key ${metaKey} in ${key} after upgrade/restore`);
        if (metaKey === 'card_count') {
          assert.ok(
            Number(got.meta_map.get('card_count')) >= Number(expVal),
            `card_count decreased in ${key}: actual=${got.meta_map.get('card_count')} < expected=${expVal}`,
          );
        }
      }
      continue;
    }
    for (const rowKey of exp.rows_set) {
      assert.ok(got.rows_set.has(rowKey), `missing preserved row in ${key} after upgrade/restore`);
    }
  }
}

async function verifyDurableStateViaGateway({ binary, profileDir, outputDir, baseline, manifest }) {
  return withApp({ binary, profile: profileDir, output: outputDir }, async ({ browser }) => {
    await selectWindow(browser, 'console');
    checkMethodTable(await gateway(browser, 'node.methods'), baseline);
    const status = await gateway(browser, 'identity.first_run_status');
    assert.equal(status.step, 'initialized', 'reopened upgrade fixture must stay initialized');

    await selectWindow(browser, 'workbench');
    try {
      await gateway(browser, 'session.open', { window: 'workbench' });
    } catch (err) {
      if (!/InvalidParams/i.test(String(err))) throw err;
    }
    const resolved = await gateway(browser, 'handle.resolve', { handle: manifest.handle });
    assert.equal(resolved.hash, manifest.src_hash, 'fixture handle digest lost across migration');
    const card = await gateway(browser, 'card.get', { hash: manifest.src_hash });
    assert.equal('sha256:' + sha256(Buffer.from(card.content, 'base64')), manifest.src_hash);

    const turns = await gateway(browser, 'turn.list', {
      conversation_ref: manifest.conversation_ref,
      limit: 50,
    });
    const digests = (turns.items ?? []).map((t) => t.turn_digest);
    for (const expectedDigest of manifest.turn_digests) {
      assert.ok(digests.includes(expectedDigest), `missing durable turn digest ${expectedDigest}`);
    }
    const receipts = (turns.items ?? []).map((t) => t.receipt_ref).filter(Boolean);
    assert.ok(receipts.includes(manifest.receipt_ref), 'missing durable receipt_ref');
    const refusals = (turns.items ?? []).map((t) => t.refusal_ref).filter(Boolean);
    assert.ok(refusals.includes(manifest.refusal_ref), 'missing durable refusal_ref');
    return { verified_turns: digests.length };
  });
}

export async function run({ paths, output, baseline }) {
  const binary = paths.TKN_APP_BINARY;
  const manifestUrl = new URL('manifest.json', FIXTURE_DIR);
  const { readFile } = await import('node:fs/promises');
  const manifest = JSON.parse(await readFile(manifestUrl, 'utf8'));
  assert.equal(
    manifest.source_binary_sha256,
    EXPECTED_SOURCE_BINARY_SHA,
    'fixture manifest source_binary_sha256 mismatch',
  );

  let tests = 0;

  // 1. Stage verified pre-upgrade backup and confirm every table row digest matches manifest.json.
  const backupDir = join(output, 'backup');
  await cp(FIXTURE_DIR, backupDir, { recursive: true });
  const stagedAux = join(backupDir, 'db', '_aux');
  if (existsSync(stagedAux)) {
    await rename(stagedAux, join(backupDir, 'db', 'aux'));
  }
  const backupSnap = snapshotTables(backupDir, manifest.tables);
  for (const [key, exp] of Object.entries(manifest.tables)) {
    assert.equal(backupSnap[key].row_count, exp.row_count, `backup row_count mismatch for ${key}`);
    assert.equal(backupSnap[key].rows_sha256, exp.rows_sha256, `backup digest mismatch for ${key}`);
  }
  tests++;

  // 2. Clean migration copy: start current build on copy of 80fbd455 fixture and confirm 0 lost rows.
  const work1Dir = join(output, 'work-clean');
  await cp(backupDir, work1Dir, { recursive: true });
  await verifyDurableStateViaGateway({
    binary,
    profileDir: work1Dir,
    outputDir: join(output, 'clean-run'),
    baseline,
    manifest,
  });
  const work1Snap = snapshotTables(work1Dir, manifest.tables);
  assertZeroLostRows(work1Snap, backupSnap);
  tests++;

  // 3. Outside-process mid-migration kill on second copy (zero kernel fault seam).
  const work2Dir = join(output, 'work-killed');
  await cp(backupDir, work2Dir, { recursive: true });
  const useXvfb = process.platform === 'linux' && !process.env.DISPLAY;
  const cmd = useXvfb ? 'xvfb-run' : binary;
  const args = useXvfb ? ['-a', binary] : [];
  const child = spawn(cmd, args, {
    env: appEnvironment(work2Dir),
    detached: process.platform !== 'win32',
    stdio: 'ignore',
    windowsHide: true,
  });
  const exitPromise = new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  await delay(150);
  try {
    if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
    else child.kill('SIGKILL');
  } catch {}
  const faultExit = await exitPromise;
  await stopGroup(child.pid).catch(() => {});
  assert.ok(
    faultExit.signal !== null || faultExit.code !== 0,
    `expected forced mid-migration kill failure, got code=${faultExit.code} signal=${faultExit.signal}`,
  );
  tests++;

  // 4. Restore untouched backup, reopen with current build, verify integrity & 0 lost rows (R6).
  await rm(work2Dir, { recursive: true, force: true });
  const restoredDir = join(output, 'work-restored');
  await cp(backupDir, restoredDir, { recursive: true });
  await verifyDurableStateViaGateway({
    binary,
    profileDir: restoredDir,
    outputDir: join(output, 'restored-run'),
    baseline,
    manifest,
  });
  const restoredSnap = snapshotTables(restoredDir, manifest.tables);
  assertZeroLostRows(restoredSnap, backupSnap);
  tests++;

  const summary = {
    suite: meta.name,
    source_commit: manifest.source_commit,
    source_binary_sha256: manifest.source_binary_sha256,
    tables_verified: Object.keys(manifest.tables).length,
    lost_rows: 0,
    turn_digests_verified: manifest.turn_digests,
    receipt_ref_verified: manifest.receipt_ref,
    refusal_ref_verified: manifest.refusal_ref,
  };
  console.log(JSON.stringify(summary));
  return { tests, skips: 0, ...summary };
}
