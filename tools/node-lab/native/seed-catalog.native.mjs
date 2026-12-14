import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from '../lib/canonical-json.mjs';
import { checkMethodTable } from '../lib/preflight.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-seed-catalog',
  requires: ['TKN_APP_BINARY', 'TKN_RNSD_BIN', 'TKN_RETICULUM_SIDECAR'],
  min_tests: 4,
};

export async function run({ paths, profile, output, baseline }) {
  const { TKN_APP_BINARY: binary, TKN_RETICULUM_SIDECAR: sidecar } = paths;
  const vaultRoot = join(output, 'vault');
  await mkdir(vaultRoot, { recursive: true, mode: 0o700 });

  return await withApp(
    {
      binary,
      profile,
      output,
      pickPath: vaultRoot,
      args: ['--rnsd', sidecar],
    },
    async ({ browser }) => {
      let tests = 0;

      // 1. Verify 105-method gateway table baseline and unlock console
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

      // 3. Configure vault budget, put + publish a seed root, and inspect seed.catalog + peer.join_requests
      await gateway(browser, 'vault.set_budget', { budget_bytes: 4 * 1024 * 1024 });
      const blob = Buffer.from('native-seed-catalog-blob');
      const hash = 'sha256:' + sha256(blob);
      await gateway(browser, 'vault.put', { hash, content: blob.toString('base64') });
      const pub = await gateway(browser, 'seed.publish', { hash, visibility: 'public' });
      assert.equal(pub.visibility, 'public');

      const catalog = await gateway(browser, 'seed.catalog', {});
      assert.ok((catalog.roots ?? []).some((r) => r.hash === hash && r.visibility === 'public'));
      const joins = await gateway(browser, 'peer.join_requests', {});
      assert.ok(Array.isArray(joins.requests));
      tests++;

      // 4. Refresh UI button displays the newly published root and workbench refuses seed.publish
      const refreshBtn = await browser.$('[data-testid="seed-catalog-refresh-btn"]');
      await refreshBtn.click();
      await browser.waitUntil(
        async () => await browser.$(`[data-testid="seed-root-${hash}"]`).isExisting(),
        { timeout: 10_000, timeoutMsg: 'Published seed root did not appear in SeedCatalogPresenter' },
      );

      await selectWindow(browser, 'workbench');
      await assert.rejects(
        gateway(browser, 'seed.publish', { hash, visibility: 'public' }),
        /not allowed|CapabilityDenied|denied|unauthorized/i,
      );
      tests++;

      return { tests, skips: 0 };
    },
  );
}
