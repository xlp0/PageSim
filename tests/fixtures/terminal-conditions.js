/**
 * Terminal conditions: the page simulator's one description of the terminal a page runs on.
 *
 * A condition is engine × device × orientation × position × sensor readings. It builds on the
 * ERB-05 device matrix (device-matrix.js) and adds geolocation and sensor events. Each condition
 * records its fidelity: what the engine emulates natively, what the simulator dispatches as a
 * synthetic event, and what it cannot emulate at all, so a run never claims more than it drove.
 */

import { BUILTIN_DEVICES } from '../../js/device-registry.js';
import { toPlaywrightContext } from './device-matrix.js';

export const ENGINES = ['chromium', 'firefox', 'webkit'];

// What each engine emulates natively under Playwright; anything else is synthetic or absent.
const NATIVE = {
  // Chromium's native device-orientation override is reliable; its native devicemotion path needs
  // accelerometer, linear-acceleration and gyroscope together, and overriding those replaces the
  // orientation reading with nulls, so motion is dispatched synthetically everywhere.
  chromium: { mobile: true, touch: true, geolocation: true, motion: false, tilt: true },
  firefox: { mobile: false, touch: true, geolocation: true, motion: false, tilt: false },
  webkit: { mobile: true, touch: true, geolocation: true, motion: false, tilt: false },
};

/** A Seoul-centred default fix, so a condition always carries a concrete position. */
export const DEFAULT_POSITION = { latitude: 37.5665, longitude: 126.978, accuracy: 10 };
/** A device lying flat: gravity on z, no rotation. */
export const RESTING = { motion: { x: 0, y: 0, z: 9.8 }, tilt: { alpha: 0, beta: 0, gamma: 0 } };

function device(id) {
  const profile = BUILTIN_DEVICES.find((entry) => entry.id === id);
  if (!profile) throw new Error(`Unknown device ${id}`);
  return profile;
}

/** One terminal condition, with the fidelity its engine can give it. */
export function terminalCondition({
  engine,
  deviceId,
  orientation,
  position = DEFAULT_POSITION,
  motion = RESTING.motion,
  tilt = RESTING.tilt,
}) {
  if (!ENGINES.includes(engine)) throw new Error(`Unknown engine ${engine}`);
  const profile = device(deviceId);
  const native = NATIVE[engine];
  const context = toPlaywrightContext(profile, orientation);
  const fidelity = {
    viewport: 'native',
    orientation: 'viewport',
    touch: context.hasTouch ? (native.touch ? 'native' : 'absent') : 'off',
    mobile: context.isMobile ? (native.mobile ? 'native' : 'absent') : 'off',
    geolocation: native.geolocation ? 'native' : 'absent',
    motion: native.motion ? 'native' : 'synthetic',
    tilt: native.tilt ? 'native' : 'synthetic',
  };
  return {
    engine,
    device: profile.id,
    orientation: orientation || profile.defaultOrientation,
    position,
    motion,
    tilt,
    fidelity,
    context,
  };
}

/** A matrix of conditions over engines, devices and orientations, at one position and reading. */
export function terminalMatrix({
  engines = ENGINES,
  deviceIds = ['iphone-16-pro', 'ipad-air-11', 'desktop-standard'],
  orientations = ['portrait', 'landscape'],
  position = DEFAULT_POSITION,
  motion = RESTING.motion,
  tilt = RESTING.tilt,
} = {}) {
  return engines.flatMap((engine) =>
    deviceIds.flatMap((deviceId) =>
      orientations.map((orientation) => terminalCondition({ engine, deviceId, orientation, position, motion, tilt })),
    ),
  );
}

/** Playwright context options for a condition; an option the engine rejects is dropped and recorded. */
export function contextOptions(condition) {
  const { isMobile, ...rest } = condition.context;
  const options = {
    ...rest,
    geolocation: condition.position,
    permissions: ['geolocation'],
  };
  if (isMobile && NATIVE[condition.engine].mobile) options.isMobile = true;
  return options;
}

/**
 * Drives the condition's sensor readings into the page. Tilt goes through Chromium's native device
 * orientation override where it exists; every engine also receives synthetic devicemotion and
 * deviceorientation events, so a listening page observes the same readings everywhere.
 */
export async function applySensors(page, condition) {
  const { motion, tilt } = condition;
  if (NATIVE[condition.engine].tilt) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('DeviceOrientation.setDeviceOrientationOverride', tilt);
  }
  await page.evaluate(({ motion: m, tilt: t }) => {
    const motionEvent = new Event('devicemotion');
    Object.defineProperty(motionEvent, 'accelerationIncludingGravity', { value: { ...m } });
    Object.defineProperty(motionEvent, 'interval', { value: 16 });
    window.dispatchEvent(motionEvent);
    const tiltEvent = new Event('deviceorientation');
    for (const [key, value] of Object.entries(t)) Object.defineProperty(tiltEvent, key, { value });
    window.dispatchEvent(tiltEvent);
  }, { motion, tilt });
}
