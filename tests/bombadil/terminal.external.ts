// Bombadil explores a test page under simulated terminal conditions through PageSim's external driver
// (scripts/bombadil/terminal-driver.mjs). The page is a polynomial interface: each state is a position,
// and the actions generated from it are its directions, the terminal changes plus a Click for every
// test id the state lists. The properties are the laws of the terminal lens (tests/fixtures/terminal-laws.js),
// so Bombadil checks, in whichever engine the driver runs, that the page observes what the simulator set.
import { always, eventually, now } from "@antithesishq/bombadil";
import { actions, extract, float, integer, weighted } from "@antithesishq/bombadil/external";
import { putGetViolations, sameView } from "../fixtures/terminal-laws.js";

type Terminal = Record<string, string | null> | null;
type State = {
  url: string;
  applied: { kind: string; change: Record<string, unknown> | null } | null;
  before: Terminal;
  terminal: Terminal;
  targets: string[];
  errors: string[];
  /** Errors raised while a document was being torn down by a navigation; reported, not judged. */
  teardownErrors: number;
};

const state = extract((s: State) => s);

/** PutGet: after a terminal change, the page reads back every field the change set. */
export const putGet = always(now(() => {
  const change = state.current.applied?.change;
  return !change || putGetViolations(change, state.current.terminal).length === 0;
}));

/** GetPut: re-asserting what the page reports leaves every reading as it was. */
export const getPut = always(now(() =>
  state.current.applied?.kind !== "Reassert" || sameView(state.current.before, state.current.terminal)));

/** The page reports its terminal in every state, and the current document throws nothing while explored. */
export const probePresent = always(now(() => state.current.terminal !== null));
export const noPageErrors = always(now(() => state.current.errors.length === 0));

/** Witnesses that the exploration reached both orientations. */
export const witnessLandscape = eventually(now(() => state.current.terminal?.orientation === "landscape")).within(60, "seconds");
export const witnessPortrait = eventually(now(() => state.current.terminal?.orientation === "portrait")).within(60, "seconds");

// The terminal directions, as data: Bombadil fills each generated leaf. Generators are non-negative,
// so the ranges sit in one quadrant (around Singapore for position, a device near rest for motion).
const terminalChanges = weighted([
  [3, actions(() => [{ Rotate: null }])],
  [2, actions(() => [{ SetPosition: { latitude: float([1.2, 1.5]), longitude: float([103.6, 104.0]) } }])],
  [4, actions(() => [{ Motion: { x: float([0, 4]), y: float([0, 4]), z: float([8, 10]) } }])],
  // DeviceOrientation ranges are half-open: alpha [0, 360), beta [-180, 180), gamma [-90, 90). Chromium
  // refuses gamma 90 itself, as exploration found.
  [4, actions(() => [{ Tilt: { alpha: integer([0, 359]), beta: integer([0, 90]), gamma: integer([0, 89]) } }])],
  [2, actions(() => [{ Reassert: null }])],
  [1, actions(() => [{ Reload: null }])],
]);

/** The Click directions available from the current position. */
const clicks = actions(() => state.current.targets.map((target) => ({ Click: { target } })));

export const terminalActions = weighted([
  [8, terminalChanges],
  [2, clicks],
]);
