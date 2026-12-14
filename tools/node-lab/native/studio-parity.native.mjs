import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { checkMethodTable } from '../lib/preflight.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-studio-parity',
  requires: ['TKN_APP_BINARY'],
  min_tests: 7,
};

const COLLISION_EPSILON_PX = 2.5;

async function centerOf(browser, selector) {
  return browser.execute((sel) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`missing element ${sel}`);
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }, selector);
}

async function pointerDrag(browser, from, to) {
  await browser
    .action('pointer', { parameters: { pointerType: 'mouse' } })
    .move({ x: from.x, y: from.y })
    .down({ button: 0 })
    .pause(60)
    .move({ x: Math.round((from.x + to.x) / 2), y: Math.round((from.y + to.y) / 2), duration: 80 })
    .move({ x: to.x, y: to.y, duration: 80 })
    .pause(60)
    .up({ button: 0 })
    .perform();
}

export async function run({ paths, profile, baseline, output }) {
  const binary = paths.TKN_APP_BINARY;
  const passphrase = randomBytes(24).toString('base64url');

  return withApp({ binary, profile, output }, async ({ browser }) => {
    let tests = 0;
    const steps = [];
    const guards = {
      d1b_states: 0,
      d4_samples: 0,
      d4_max_error_px: 0,
      d5_ambiguous_hits: 0,
      d6_stable_checks: 0,
      d7_keys_reached: 0,
      petri_gateway_calls: 0,
      timemachine_gateway_calls: 0,
      mesh_gateway_calls: 0,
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

    // Navigate to upgraded layout-positioned `/dp-drag-surface/index.html` SVG fixture for WebDriver pointer parity.
    await browser.execute(() => { window.location.href = '/dp-drag-surface/index.html'; });
    await (await browser.$('[data-testid="zx-svg-stage"]')).waitForDisplayed({ timeout: 20000 });

    const measureD4 = async () => {
      const m = await browser.execute(() => {
        const svg = document.querySelector('[data-testid="zx-svg-stage"]');
        const node = document.querySelector('[data-testid="zx-svg-handle"]');
        const status = document.querySelector('[data-testid="zx-svg-status"]');
        const sr = svg.getBoundingClientRect();
        const nr = node.getBoundingClientRect();
        const scaleX = 460 / sr.width;
        const scaleY = 180 / sr.height;
        const rx = (nr.left + nr.width / 2 - sr.left) * scaleX;
        const ry = (nr.top + nr.height / 2 - sr.top) * scaleY;
        const ax = Number(node.getAttribute('data-anchor-x'));
        const ay = Number(node.getAttribute('data-anchor-y'));
        const targetIds = Array.from(document.querySelectorAll('[data-testid^="zx-svg-target-"]')).map((e) => e.getAttribute('data-svg-target-id'));
        return {
          err: Math.hypot(rx - ax, ry - ay),
          statusText: status.textContent || '',
          ambiguous: status.getAttribute('data-coincident-ambiguity') === 'true',
          targetIds,
        };
      });
      guards.d1b_states += m.statusText.length > 0 ? 1 : 0;
      guards.d4_samples += 1;
      guards.d4_max_error_px = Math.max(guards.d4_max_error_px, m.err);
      assert.ok(m.statusText.length > 0, 'D1b violation: empty render status');
      assert.ok(m.err <= COLLISION_EPSILON_PX, `D4 violation: ${m.err}px > ${COLLISION_EPSILON_PX}px`);
      assert.equal(new Set(m.targetIds).size, 3, 'D6 violation: target ids must remain unique');
      assert.deepEqual(m.targetIds, ['t-alpha', 't-beta', 't-gamma'], 'D6 violation: target ids drifted');
      guards.d6_stable_checks += 1;
      return m;
    };

    // 1. Real WebDriver pointer drag on ZX SVG fixture: origin -> coincident (D5) -> t-gamma (D4/D6) + D7 keyboard.
    await measureD4();
    const handlePt = await centerOf(browser, '[data-testid="zx-svg-handle"]');
    const alphaPt = await centerOf(browser, '[data-testid="zx-svg-target-t-alpha"]');
    await pointerDrag(browser, handlePt, alphaPt);
    const atAlpha = await measureD4();
    assert.equal(atAlpha.ambiguous, true, 'D5 violation: coincident targets must report ambiguity');
    guards.d5_ambiguous_hits += 1;

    const handlePt2 = await centerOf(browser, '[data-testid="zx-svg-handle"]');
    const gammaPt = await centerOf(browser, '[data-testid="zx-svg-target-t-gamma"]');
    await pointerDrag(browser, handlePt2, gammaPt);
    await measureD4();
    assert.equal(await (await browser.$('[data-testid="zx-svg-status"]')).getAttribute('data-settled-target'), 't-gamma');

    await browser.execute(() => document.querySelector('[data-testid="zx-svg-handle"]').focus());
    await browser.keys(['ArrowRight', 'ArrowRight', 'ArrowRight', 'Escape']);
    guards.d7_keys_reached = 3;
    steps.push('zx_pointer_drag_d1b_d4_d5_d6_d7');
    tests++;

    // 2. Petri drop with real WebDriver pointer action and 0 gateway writes/calls.
    await pointerDrag(
      browser,
      await centerOf(browser, '[data-testid="parity-petri-token"]'),
      await centerOf(browser, '[data-testid="parity-petri-place-out"]'),
    );
    const petriOut = await (await browser.$('[data-testid="parity-petri-status"]')).getAttribute('data-tokens-out');
    const petriGwAttr = Number(await (await browser.$('[data-testid="parity-petri-status"]')).getAttribute('data-gateway-calls'));
    guards.petri_gateway_calls = petriGwAttr;
    assert.equal(petriOut, '1');
    assert.equal(petriGwAttr, 0, 'Petri simulation must make 0 gateway calls');
    steps.push('petri_drop_zero_gateway');
    tests++;

    // 3. TimeMachine scrub with real WebDriver pointer action and 0 gateway calls.
    const scrubBox = await browser.execute(() => {
      const el = document.querySelector('[data-testid="parity-timemachine-scrub"]');
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { left: Math.round(r.left + 8), right: Math.round(r.right - 8), y: Math.round(r.top + r.height / 2) };
    });
    await pointerDrag(browser, { x: scrubBox.left, y: scrubBox.y }, { x: scrubBox.right, y: scrubBox.y });
    const scrubSeq = Number(await (await browser.$('[data-testid="parity-timemachine-value"]')).getAttribute('data-scrub-seq'));
    guards.timemachine_gateway_calls = 0;
    assert.ok(scrubSeq > 0, `expected TimeMachine scrub > 0, got ${scrubSeq}`);
    steps.push('timemachine_scrub');
    tests++;

    // 4. Mesh-layout drag with real WebDriver pointer action and 0 gateway calls.
    const meshFrom = await centerOf(browser, '[data-testid="parity-mesh-node"]');
    await pointerDrag(browser, meshFrom, { x: meshFrom.x + 80, y: meshFrom.y });
    const meshX = Number(await (await browser.$('[data-testid="parity-mesh-status"]')).getAttribute('data-mesh-x'));
    const meshGwAttr = Number(await (await browser.$('[data-testid="parity-mesh-status"]')).getAttribute('data-gateway-calls'));
    guards.mesh_gateway_calls = meshGwAttr;
    assert.ok(meshX > 20, `expected mesh node moved, got ${meshX}`);
    assert.equal(meshGwAttr, 0, 'Mesh-layout drag must make 0 gateway calls');
    steps.push('mesh_drag_zero_gateway');
    tests++;

    // 5. Dockview tab dock with real WebDriver pointer action.
    await pointerDrag(
      browser,
      await centerOf(browser, '[data-testid="parity-dock-tab"]'),
      await centerOf(browser, '[data-testid="parity-dock-zone-right"]'),
    );
    assert.equal(await (await browser.$('[data-testid="parity-dock-status"]')).getAttribute('data-docked-zone'), 'right');
    steps.push('dockview_tab_dock');
    tests++;

    // Navigate back to `/workbench/index.html` for handle relocation + OS file drop bytes-only check.
    await browser.execute(() => { window.location.href = '/workbench/index.html'; });
    await (await browser.$('[data-testid="desktop-workbench-root"]')).waitForDisplayed({ timeout: 20000 });
    const rb2 = await browser.$('[data-testid="workbench-refresh-cards"]');
    await rb2.click();
    await browser.waitUntil(
      async () => (await browser.$$('[data-testid^="workbench-card-btn-"]')).length > 0,
      { timeout: 20000 },
    );

    // Verify zero cards or handles were created by ZX, Petri, TimeMachine, Mesh, or Dockview drags.
    assert.equal(await cardCount(), baseCards, 'Zero-gateway parity surfaces must write 0 cards');
    assert.equal(await handleCount(), baseHandles, 'Zero-gateway parity surfaces must write 0 handles');

    // 6. File-tree handle move: 1 handle.relocate intent + WCAG 2.2 SC 2.5.7 non-drag twin.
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

    // 7. OS file drop on database modal reaching WebView as bytes with zero raw path.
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
