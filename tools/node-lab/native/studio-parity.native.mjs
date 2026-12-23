import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { checkMethodTable } from '../lib/preflight.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-studio-parity',
  requires: ['TKN_APP_BINARY'],
  min_tests: 3,
};

export async function run({ paths, profile, baseline, output }) {
  const binary = paths.TKN_APP_BINARY;
  const passphrase = randomBytes(24).toString('base64url');

  return withApp({ binary, profile, output }, async ({ browser }) => {
    let tests = 0;
    const steps = [];
    const guards = {
      relocate_intents: 0,
      file_drop_bytes: 0,
    };

    await selectWindow(browser, 'console');
    checkMethodTable(await gateway(browser, 'node.methods'), baseline);
    await restoreOrCreate(browser, undefined, passphrase);
    await selectWindow(browser, 'workbench');
    const refreshBtn = await browser.$('[data-testid="workbench-refresh-cards"]');
    await refreshBtn.waitForDisplayed({ timeout: 20000 });
    await refreshBtn.click();
    await browser.waitUntil(
      async () => (await browser.$$('[data-testid^="workbench-card-btn-"]')).length > 0,
      { timeout: 20000 },
    );

    const cardCount = async () => (await gateway(browser, 'card.list', { limit: 100 })).items.length;
    const handleCount = async () => (await gateway(browser, 'handle.list', { limit: 100 })).items.length;
    const baseCards = await cardCount();
    const baseHandles = await handleCount();

    await refreshBtn.click();
    await browser.waitUntil(
      async () => (await browser.$$('[data-testid^="workbench-card-btn-"]')).length > 0,
      { timeout: 20000 },
    );
    assert.equal(await cardCount(), baseCards, 'Refreshing the panel must not write cards');
    assert.equal(await handleCount(), baseHandles, 'Refreshing the panel must not bind handles');
    steps.push('read_only_refresh');
    tests++;

    // 2. File-tree handle move: 1 handle.relocate intent + WCAG 2.2 SC 2.5.7 non-drag twin.
    const { hash: hCard } = await gateway(browser, 'card.put', {
      content: Buffer.from('relocate parity payload', 'utf8').toString('base64'),
    });
    const fromHandle = 'urn:mcard:mcard:knowledge:workspace-source';
    const toHandle = 'urn:mcard:mcard:knowledge:workspace-moved';
    await gateway(browser, 'handle.bind', { handle: fromHandle, hash: hCard });

    const relocateBtn = await browser.$('[data-testid="workbench-relocate-button"]');
    await relocateBtn.waitForDisplayed({ timeout: 20000 });
    await browser.execute(() => document.querySelector('[data-testid="workbench-relocate-button"]')?.scrollIntoView({ block: 'center' }));
    await relocateBtn.click();
    const relocateStatus = await browser.$('[data-testid="workbench-relocate-status"]');
    await relocateStatus.waitForDisplayed({ timeout: 20000 });
    assert.ok((await relocateStatus.getText()).includes('Relocated'));
    const resolvedMoved = await gateway(browser, 'handle.resolve', { handle: toHandle });
    assert.equal(resolvedMoved.hash, hCard);
    const resolvedOld = await gateway(browser, 'handle.resolve', { handle: fromHandle });
    assert.notEqual(resolvedOld.hash, hCard, 'Original handle must advance to RELOCATE transition card');
    const transitionCard = await gateway(browser, 'card.get', { hash: resolvedOld.hash });
    const transitionBody = JSON.parse(Buffer.from(transitionCard.content, 'base64').toString('utf8'));
    assert.equal(transitionBody.kind, 'RELOCATE');
    assert.equal(transitionBody.toHandle, toHandle);
    assert.equal(await handleCount(), baseHandles + 2, 'Expected exactly 1 bind + 1 relocate handle');
    guards.relocate_intents = 1;
    steps.push('file_tree_relocate_non_drag_twin');
    tests++;

    // 3. OS file drop on database modal reaching WebView as bytes with zero raw path.
    const dropText = await browser.execute(async () => {
      const zone = document.querySelector('[data-testid="workbench-file-drop-zone"]');
      const dt = new DataTransfer();
      const file = new File([new Uint8Array([77, 67, 65, 82, 68, 33])], 'sample.bin', { type: 'application/octet-stream' });
      dt.items.add(file);
      const ev = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
      zone.dispatchEvent(ev);
      await new Promise((r) => setTimeout(r, 150));
      return document.querySelector('[data-testid="workbench-file-drop-summary"]')?.textContent || '';
    });
    assert.ok(dropText.includes('6 bytes'), `expected 6 bytes in drop summary, got: ${dropText}`);
    assert.ok(!/\/home\/|\/Users\/|[A-Z]:\\/.test(dropText), 'OS file drop must not leak raw filesystem path');
    guards.file_drop_bytes = 6;
    steps.push('os_file_drop_bytes_only');
    tests++;

    console.log(JSON.stringify({ suite: meta.name, steps, distribution_guards: guards }));
    return { tests, skips: 0, steps, distribution_guards: guards };
  });
}
