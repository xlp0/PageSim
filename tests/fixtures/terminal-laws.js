/**
 * The laws of the terminal lens, as pure functions with no imports, so that both the page simulator
 * (Node) and a Bombadil specification (Bombadil's own JavaScript engine) can load them.
 *
 * The page simulator treats the terminal a page runs on as a lens on the page, following the
 * declarative UI patterns of the vault's notes (polynomial interfaces and lenses). The forward view
 * (get) is what the page itself reports through its probe attributes; the backward update (put) sets
 * part of the terminal from a declarative change such as `{ motion: { x, y, z } }`. A lawful lens
 * satisfies:
 *
 *   PutGet  get(put(p, c)) agrees with c on every field c sets: the page observes what was set.
 *   GetPut  put(p, get(p)) leaves get(p) unchanged: re-asserting what the page reports is a no-op.
 *   PutPut  put(put(p, c1), c2) = put(p, c2): the last change wins; PutGet at each step implies it.
 */

/** The probe attributes a test page reports its terminal through (`data-<field>`). */
export const TERMINAL_FIELDS = Object.freeze(['viewport', 'orientation', 'pointer', 'position', 'motion', 'tilt']);

/** How the page spells each reading; one table, so the simulator, the driver and the laws agree. */
export const SPELL = Object.freeze({
  viewport: ({ width, height }) => `${width}x${height}`,
  orientation: ({ width, height }) => (width > height ? 'landscape' : 'portrait'),
  position: ({ latitude, longitude }) => `${latitude},${longitude}`,
  motion: ({ x, y, z }) => `${x},${y},${z}`,
  tilt: ({ alpha, beta, gamma }) => `${alpha},${beta},${gamma}`,
});

/** The readings a change must produce: the fields PutGet compares. */
export function expectedView(change) {
  const view = {};
  if (change.viewport) {
    view.viewport = SPELL.viewport(change.viewport);
    view.orientation = SPELL.orientation(change.viewport);
  }
  for (const field of ['position', 'motion', 'tilt']) {
    if (change[field]) view[field] = SPELL[field](change[field]);
  }
  return Object.freeze(view);
}

/** PutGet: the fields of `change` the page does not read back as set (empty when the law holds). */
export function putGetViolations(change, view) {
  const expected = expectedView(change);
  return Object.keys(expected).filter((field) => !view || view[field] !== expected[field]);
}

/** GetPut: re-asserting the reported terminal left every reading as it was. */
export function sameView(before, after) {
  if (!before || !after) return before === after;
  return TERMINAL_FIELDS.every((field) => before[field] === after[field]);
}

const numbers = (text) => (text ? text.split(/[,x]/).map(Number) : null);

/** The change that re-asserts what the page reports, so GetPut can be exercised. */
export function changeFromView(view) {
  const change = {};
  const viewport = numbers(view?.viewport);
  if (viewport) change.viewport = { width: viewport[0], height: viewport[1] };
  const position = numbers(view?.position);
  if (position) change.position = { latitude: position[0], longitude: position[1] };
  const motion = numbers(view?.motion);
  if (motion) change.motion = { x: motion[0], y: motion[1], z: motion[2] };
  const tilt = numbers(view?.tilt);
  if (tilt) change.tilt = { alpha: tilt[0], beta: tilt[1], gamma: tilt[2] };
  return Object.freeze(change);
}
