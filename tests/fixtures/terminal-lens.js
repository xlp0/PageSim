/**
 * The terminal lens on a Playwright page: `get` reads what the page reports about its terminal and
 * `put` applies a declarative change to it. The laws it must satisfy live in terminal-laws.js.
 */
import { TERMINAL_FIELDS } from './terminal-laws.js';

/** The marker of a test page's terminal probe (mcard-studio's `installTerminalProbe`). */
export const PROBE = '[data-terminal-probe]';
/** How long native sensor events get to land before a reading is trusted. */
export const SETTLE_MS = 300;
const POSITION_ACCURACY_M = 5;

/** get: the page's own readings, as a frozen object, or null when the page has no probe. */
export async function get(page, selector = PROBE) {
  const view = await page.evaluate(({ selector: probe, fields }) => {
    const root = document.querySelector(probe);
    return root ? Object.fromEntries(fields.map((field) => [field, root.getAttribute(`data-${field}`)])) : null;
  }, { selector, fields: TERMINAL_FIELDS });
  return view ? Object.freeze(view) : null;
}

// One DevTools session per page: Chromium refuses a second session's override of a sensor another
// session already overrides, so every tilt on a page goes through the same session.
const sessions = new WeakMap();

async function devtools(page) {
  if (!sessions.has(page)) sessions.set(page, page.context().newCDPSession(page));
  return sessions.get(page);
}

async function dispatchSensors(page, { motion, tilt }, nativeTilt) {
  // Chromium's native device-orientation override is the one native sensor path that holds; every
  // engine also gets synthetic events, so a listening page observes the same readings everywhere.
  if (tilt && nativeTilt) {
    const cdp = await devtools(page);
    await cdp.send('DeviceOrientation.clearDeviceOrientationOverride');
    await cdp.send('DeviceOrientation.setDeviceOrientationOverride', tilt);
  }
  await page.evaluate(({ motion: m, tilt: t }) => {
    if (m) {
      const motionEvent = new Event('devicemotion');
      Object.defineProperty(motionEvent, 'accelerationIncludingGravity', { value: { ...m } });
      Object.defineProperty(motionEvent, 'interval', { value: 16 });
      window.dispatchEvent(motionEvent);
    }
    if (t) {
      const tiltEvent = new Event('deviceorientation');
      for (const [key, value] of Object.entries(t)) Object.defineProperty(tiltEvent, key, { value });
      window.dispatchEvent(tiltEvent);
    }
  }, { motion: motion ?? null, tilt: tilt ?? null });
}

/**
 * put: apply a declarative change (`viewport`, `position`, `motion`, `tilt`) and let it settle.
 * A test page reads its position once, at load, so a position change reloads the page; it is applied
 * first, so the viewport and sensor readings in the same change land on the reloaded page. That order
 * is what keeps GetPut lawful: re-asserting every reading restores them all.
 */
export async function put(page, change, { nativeTilt = false } = {}) {
  if (change.position) {
    await page.context().setGeolocation({ accuracy: POSITION_ACCURACY_M, ...change.position });
    await page.reload();
  }
  if (change.viewport) await page.setViewportSize(change.viewport);
  if (change.motion || change.tilt) await dispatchSensors(page, change, nativeTilt);
  await page.waitForTimeout(SETTLE_MS);
}
