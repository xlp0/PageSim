import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from '../lib/canonical-json.mjs';
import { checkMethodTable } from '../lib/preflight.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-namespace',
  requires: ['TKN_APP_BINARY', 'TKN_TEST_PICK_PATH'],
  min_tests: 5,
};

export async function run({ paths, profile, output, baseline }) {
  const { TKN_APP_BINARY: binary, TKN_TEST_PICK_PATH: pickDir } = paths;
  return withApp({ binary, profile, output, pickPath: pickDir }, async ({ browser }) => {
    let tests = 0;

    // 1. Verify method table baseline (including ns.list / ns.resolve) and unlock console identity.
    await selectWindow(browser, 'console');
    checkMethodTable(await gateway(browser, 'node.methods'), baseline);
    await restoreOrCreate(browser, undefined, randomBytes(24).toString('base64url'));
    await selectWindow(browser, 'console');
    tests++;

    // 2. Write a mount-only file, retain an independent tape card, and pick + register mount via Namespace Pane.
    const mountOnlyBytes = Buffer.from('TKN-24 mount only native fixture bytes');
    const mountOnlyHash = 'sha256:' + sha256(mountOnlyBytes);
    await writeFile(join(pickDir, 'mount_only.txt'), mountOnlyBytes, { flag: 'wx' });

    const retainedBytes = Buffer.from('TKN-24 retained tape card bytes');
    const retainedHandle = 'urn:mcard:mcard:record:note:retained';
    const put = await gateway(browser, 'card.put', {
      content: retainedBytes.toString('base64'),
      handle: retainedHandle,
    });
    const retainedHash = put.hash;

    const pickBtn = await browser.$('[data-testid="namespace-pick-folder-btn"]');
    await pickBtn.waitForClickable();
    await pickBtn.click();
    const regBtn = await browser.$('[data-testid="namespace-register-mount-btn"]');
    await regBtn.waitForClickable();
    await regBtn.click();

    let mountHandle;
    await browser.waitUntil(async () => {
      const listing = await gateway(browser, 'ns.list', { path: '/mounts' });
      mountHandle = listing.entries?.[0]?.name;
      return Boolean(mountHandle);
    });
    tests++;

    // 3. Browse /mounts/<handle>, open mount_only.txt via Namespace Pane, assert zero raw paths & traversal refusals.
    await (await browser.$('[data-testid="namespace-root-mounts"]')).click();
    const openMountBtn = await browser.$(`[data-testid="namespace-mount-item-${mountHandle}"] button`);
    await openMountBtn.waitForClickable();
    await openMountBtn.click();

    const fileRow = await browser.$('[data-testid="namespace-entry-mount_only.txt"]');
    await fileRow.waitForDisplayed();
    const resolveBtn = await browser.$('[data-testid="namespace-select-mount_only.txt"]');
    await resolveBtn.waitForClickable();
    await resolveBtn.click();

    const selectedPanel = await browser.$('[data-testid="namespace-selected-panel"]');
    await selectedPanel.waitForDisplayed();
    const selectedText = await selectedPanel.getText();
    assert.ok(selectedText.includes(mountOnlyHash), `Expected hash ${mountOnlyHash} in ${selectedText}`);

    const paneText = await (await browser.$('[data-testid="namespace-pane-presenter"]')).getText();
    assert.ok(!paneText.includes(pickDir), `Namespace pane leaked pickDir ${pickDir}`);
    assert.ok(!/(?:\/Users\/|\/tmp\/|\/var\/|\/private\/|\/home\/)/.test(paneText), `Raw filesystem path in pane: ${paneText}`);

    await assert.rejects(
      gateway(browser, 'ns.resolve', { path: `/mounts/${mountHandle}/../secret.txt` }),
      /NamespaceSegmentUnresolved/,
    );
    await assert.rejects(
      gateway(browser, 'ns.resolve', { path: '/var/db/content_memory.db' }),
      /NamespaceSegmentUnresolved/,
    );
    tests++;

    // 4. Revoke mount, confirm segment disappears, mount-only file becomes unavailable, and retained card stays readable.
    const revokeBtn = await browser.$(`[data-testid="namespace-revoke-${mountHandle}"]`);
    await revokeBtn.waitForClickable();
    await revokeBtn.click();
    await browser.waitUntil(async () => {
      const after = await gateway(browser, 'ns.list', { path: '/mounts' });
      return Array.isArray(after.entries) && after.entries.length === 0;
    });
    await assert.rejects(
      gateway(browser, 'ns.resolve', { path: `/mounts/${mountHandle}/mount_only.txt` }),
      /NamespaceSegmentUnresolved/,
    );
    const retainedCard = await gateway(browser, 'card.get', { hash: retainedHash });
    assert.equal(retainedCard.content, retainedBytes.toString('base64'));
    await (await browser.$('[data-testid="namespace-root-handles"]')).click();
    await (await browser.$(`[data-testid="namespace-entry-${retainedHandle}"]`)).waitForDisplayed();
    tests++;

    // 5. Exercise Peer Pane refresh controls without starting local discovery announcements.
    const peerPane = await browser.$('[data-testid="peer-pane-presenter"]');
    const refreshPeers = await browser.$('[data-testid="peer-pane-refresh-peers-btn"]');
    await refreshPeers.waitForClickable();
    await refreshPeers.click();
    await browser.waitUntil(async () => Boolean(await peerPane.getAttribute('data-peers-read-at')));
    const refreshPaths = await browser.$('[data-testid="peer-pane-refresh-paths-btn"]');
    await refreshPaths.waitForClickable();
    await refreshPaths.click();
    await browser.waitUntil(async () => {
      const pathsReadAt = await peerPane.getAttribute('data-paths-read-at');
      const readTimes = await (await browser.$('[data-testid="peer-pane-read-times"]')).getText();
      return Boolean(pathsReadAt) && !readTimes.includes('not yet read');
    });
    assert.equal(await (await browser.$('[data-testid="peer-pane-error"]')).isExisting(), false);
    tests++;

    return { tests, skips: 0 };
  });
}
