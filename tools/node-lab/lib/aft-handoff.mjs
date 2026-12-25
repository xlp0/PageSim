/**
 * AFT-11 DoD-AFT-11-09: the packaged workbench hands the console one verified MCard reference, and the
 * console's own read is the destination read. The suite selects a probe card in the workbench, presses
 * "Open PKC Node Console", and reads the console's `console-handoff` element, which Studio renders only after
 * the console resolved the handoff handle and checked both card addresses through its own commands
 * (consoleHandoff.ts readConsoleHandoff). The suite then reads the reference once more from the console
 * window's gateway, so the record holds two reads of one address from the destination.
 */
import { selectView } from './aft-parity-probe.mjs';

const QUALIFIED = /^(blake3|sha256):[0-9a-f]{64}$/;
export const HANDOFF_PROBE = 'AFT-11 console handoff probe\n';
// consoleHandoff.ts CONSOLE_HANDOFF_HANDLE: the record handle the workbench writes.
const HANDOFF_HANDLE = 'urn:mcard:mcard:record:pkc-node-console-handoff';
const ATTEMPTS = 4;
const SETTLE_MS = 5000;
const HANDOFF_WIDTH = 1440;
const HANDOFF_HEIGHT = 900;

/** In-page: the console's verified handoff element, or null. */
export function readHandoffElement() {
  const el = document.querySelector('[data-testid="console-handoff"]');
  if (!el) return null;
  return {
    reference: el.getAttribute('data-reference') || '', handoff: el.getAttribute('data-handoff') || '',
    verified: el.getAttribute('data-verified') === 'true',
  };
}

/** The handoff evidence the root gate judges, or a refusal naming what is missing. */
export function handoffEvidence({ reference, element, gatewayHash, window = 'console' }) {
  if (!QUALIFIED.test(reference ?? '')) throw new Error(`the probe card has no qualified reference: ${reference}`);
  if (!element) throw new Error('the console showed no verified handoff');
  if (element.reference !== reference) throw new Error(`the console read ${element.reference}, not ${reference}`);
  if (!element.verified || !QUALIFIED.test(element.handoff)) throw new Error('the console did not verify the handoff card');
  if (gatewayHash !== reference) throw new Error('the console gateway does not serve the handed-over card');
  return {
    payload: { reference },
    handoff_card: element.handoff,
    destination_read: { window, place: `${window}:gateway`, method: 'card.get', hash: element.reference, verified: true },
  };
}

async function view(browser, name) {
  const selected = await browser.execute(selectView, { view: name });
  if (!selected?.found) throw new Error(`the workbench has no ${name} view`);
}

async function click(browser, selector) {
  const el = await browser.$(selector);
  await el.waitForClickable({ timeout: 20000 });
  await el.click();
}

/** Drive the packaged handoff once; `selectWindow`, `gateway` and `resize` are the WebDriver helpers. */
export async function observeHandoff(browser, { selectWindow, gateway, resize }) {
  await selectWindow(browser, 'workbench');
  // The width sweep leaves the window at its narrowest; the handoff runs at the reference width.
  await resize(HANDOFF_WIDTH, HANDOFF_HEIGHT);
  const { hash: reference } = await gateway(browser, 'card.put', {
    content: Buffer.from(HANDOFF_PROBE, 'utf8').toString('base64'),
  });
  // The card list sits in the concrete view and the handoff control in the topology view.
  await view(browser, 'concrete');
  await click(browser, '[data-testid="workbench-refresh-cards"]');
  await click(browser, `[data-testid="workbench-card-btn-${reference}"]`);
  let element = null;
  for (let attempt = 0; attempt < ATTEMPTS && element?.reference !== reference; attempt += 1) {
    await selectWindow(browser, 'workbench');
    await view(browser, 'topology');
    // An operator presses the button in the focused workbench; a WebDriver click never moves OS focus, so the
    // workbench takes it first through its own core:window:allow-set-focus grant, as an operator's click would.
    await browser.execute(() => window.__TAURI_INTERNALS__.invoke('plugin:window|set_focus', { label: 'workbench' }));
    await click(browser, 'button=Open PKC Node Console');
    await selectWindow(browser, 'console');
    const deadline = Date.now() + SETTLE_MS;
    do {
      element = await browser.execute(readHandoffElement);
      if (element?.reference === reference) break;
      await browser.pause(250);
    } while (Date.now() < deadline);
  }
  const served = await gateway(browser, 'card.get', { hash: reference });
  if (element?.reference !== reference) {
    // Say whether the workbench wrote the handoff card, so a failure names its side.
    const written = await gateway(browser, 'handle.resolve', { handle: HANDOFF_HANDLE })
      .then((r) => r?.hash ?? null, (error) => `unresolved: ${String(error?.message ?? error).slice(0, 120)}`);
    await selectWindow(browser, 'workbench');
    const alert = await browser.execute(() => document.querySelector('[role="alert"]')?.textContent ?? null);
    throw new Error(`the console showed no verified handoff (handle: ${written}; workbench alert: ${alert})`);
  }
  return handoffEvidence({ reference, element, gatewayHash: served?.hash });
}
