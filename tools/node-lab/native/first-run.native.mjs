import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sha256 } from '../lib/canonical-json.mjs';
import { checkMethodTable } from '../lib/preflight.mjs';
import { startCensus } from '../lib/socket-census.mjs';
import { gateway, launch, selectWindow } from './wdio.conf.mjs';

export const meta = { name: 'native-first-run', requires: ['TKN_APP_BINARY'], min_tests: 8 };
const fixture = {
  text: 'sha256:2e663818f41f0b5a95fee11b625033589a14ecc697486ae1bba6a0fe357d5424',
  sqlite: 'sha256:6641fe8a2070007a6db8ff03aee275a5948d5016680cf2079491db1228396990',
};
// Restore and export each derive a key from the passphrase: about 3.5 s on the Windows row,
// too close to wdio's 5 s default wait.
const KEY_DERIVATION_WAIT = 20000;
async function field(browser, selector, text, timeout) {
  const el = await browser.$(selector);
  await el.waitForDisplayed(timeout ? { timeout } : undefined);
  await el.setValue(text);
}
async function click(browser, selector) {
  const el = await browser.$(selector);
  await el.waitForClickable();
  await el.click();
}
async function selectCard(browser, hash) {
  const card = await browser.$('button=' + hash);
  while (!(await card.isExisting()) && (await browser.$('button=More cards').isDisplayed()))
    await click(browser, 'button=More cards');
  await click(browser, 'button=' + hash);
}
export async function restoreOrCreate(browser, previous, passphrase) {
  if (previous) {
    await click(browser, 'summary');
    await field(browser, 'textarea[name=bundle]', previous);
    await field(browser, 'input[name=passphrase]', passphrase);
    await field(browser, 'input[name=epoch]', '0');
    await click(browser, 'button=Restore identity');
  } else {
    await field(browser, 'input[name=name]', 'PageSim desktop');
    await click(browser, 'button=Create identity');
  }
  await field(browser, 'input[autocomplete=new-password]', passphrase, KEY_DERIVATION_WAIT);
  await click(browser, 'button=Export recovery bundle');
  const exported = await browser.$('textarea[readonly]');
  await exported.waitForDisplayed({ timeout: KEY_DERIVATION_WAIT });
  const bundle = await exported.getValue();
  await field(browser, 'textarea[name=bundle]', bundle);
  await field(browser, 'input[name=passphrase]', passphrase);
  await click(browser, 'button=Verify recovery');
  await browser.waitUntil(
    async () => (await gateway(browser, 'identity.first_run_status')).step === 'initialized',
    { timeout: 20000 },
  );
  return { bundle, did: JSON.parse(Buffer.from(bundle, 'base64')).root_did };
}
async function ready(profile, baseline) {
  const record = JSON.parse(await readFile(join(profile, 'ready.json')));
  assert.equal(record.flavour, 'test');
  assert.equal(record.profile_dir_overridden, true);
  assert.equal(record.method_table_digest, 'sha256:' + baseline.rows_sha256);
  assert.ok(Number.isInteger(record.mount_count) && record.mount_count >= 0);
  return record;
}
export async function run({ paths, profile, baseline, output }) {
  const binary = paths.TKN_APP_BINARY,
    passphrase = randomBytes(24).toString('base64url');
  const census = startCensus(binary, join(output, 'sockets.jsonl'));
  let sockets,
    webview,
    original,
    tests = 0;
  try {
    for (const restore of [false, true]) {
      const dir = restore ? await mkdtemp(join(output, 'restore-')) : profile;
      const app = await launch(binary, dir, output);
      try {
        const browser = app.browser;
        await selectWindow(browser, 'console');
        checkMethodTable(await gateway(browser, 'node.methods'), baseline);
        webview = await browser.execute(() => navigator.userAgent);
        await ready(dir, baseline);
        census.sample();
        assert.equal((await gateway(browser, 'identity.first_run_status')).step, 'none');
        const created = await restoreOrCreate(browser, original?.bundle, passphrase);
        if (restore) {
          assert.equal(created.did, original.did);
          tests++;
          continue;
        }
        original = created;
        tests++;
        await selectWindow(browser, 'workbench');
        await click(browser, 'button=Refresh cards');
        await selectCard(browser, fixture.text);
        const text = await browser.$('section[aria-label="Card preview"] pre');
        await text.waitForDisplayed();
        assert.equal('sha256:' + sha256(await text.getProperty('textContent')), fixture.text);
        tests++;
        await selectCard(browser, fixture.sqlite);
        await (
          await browser.$('[data-testid=sqlite-schema-presenter]')
        ).waitForDisplayed();
        const { DatabaseSync } = await import('node:sqlite');
        const dbPath = join(output, 'sample.sqlite');
        const db = new DatabaseSync(dbPath);
        let sqliteBytes;
        try {
          db.exec('CREATE TABLE sample(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO sample VALUES (1, \'ok\');');
          db.close();
          sqliteBytes = await readFile(dbPath);
        } finally {
          await rm(dbPath, { force: true });
        }
        const { hash: validSqliteHash } = await gateway(browser, 'card.put', {
          content: sqliteBytes.toString('base64'),
        });
        await click(browser, 'button=Refresh cards');
        await selectCard(browser, validSqliteHash);
        await (
          await browser.$('[data-testid=sqlite-schema-presenter][data-ok=true] [role=tab]')
        ).waitForDisplayed();
        tests++;
        await assert.rejects(gateway(browser, 'module.list'), /denied|allowed|permission|capability/i);
        tests++;
        const markup =
          '<html><script type="application/json" id="untrusted-card">{"command":"example"}</script></html>';
        const { hash } = await gateway(browser, 'card.put', {
          content: Buffer.from(markup).toString('base64'),
        });
        await click(browser, 'button=Refresh cards');
        // Tauri 2.13 exposes the real callback registry for debugging. Both transport routes
        // register success/error callbacks here, even when custom-protocol fetch is unavailable.
        await browser.execute(() => {
          const map = window.__TAURI_INTERNALS__.callbacks,
            original = map.set;
          window.__pageSimCallbacks = 0;
          map.set = function (...args) {
            window.__pageSimCallbacks++;
            return original.apply(this, args);
          };
        });
        const registrations = () => browser.execute(() => window.__pageSimCallbacks);
        const before = await registrations();
        await gateway(browser, 'node.status');
        assert.equal((await registrations()) - before, 2, 'IPC observation positive control');
        const control = await registrations();
        await selectCard(browser, fixture.text);
        await browser.waitUntil(
          async () => 'sha256:' + sha256(await text.getProperty('textContent')) === fixture.text,
        );
        const readCallbacks = (await registrations()) - control;
        assert.ok(readCallbacks >= 2, 'preview did not issue its stream IPC');
        const start = await registrations();
        await selectCard(browser, hash);
        await browser.waitUntil(async () => (await text.getProperty('textContent')) === markup);
        assert.equal(await browser.$('section[aria-label="Card preview"] script').isExisting(), false);
        await delay(300);
        assert.equal((await registrations()) - start - readCallbacks, 0, 'additional IPC from HTML preview');
        tests++;
        await browser.closeWindow();
        await selectWindow(browser, 'console');
        assert.ok((await gateway(browser, 'node.status')).max_inline_card_bytes > 0);
        tests++;
        census.sample();
        tests++;
      } finally {
        await app.close();
      }
      await delay(150);
    }
    sockets = census.finish();
  } finally {
    census.stop();
  }
  return { tests, skips: 0, sockets, webview };
}
