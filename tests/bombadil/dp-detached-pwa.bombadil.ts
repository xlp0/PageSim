import { always, eventually } from '@antithesishq/bombadil';
import { extract } from '@antithesishq/bombadil/browser';
import {
  detachedNeverShowsConnected, document_has_body, dpRunConfig, dpWalkToOfflineDownload, indicatorActionIsNeverInert, longRunningHasCancel,
  shortBusySettles, witness_long_running_seen, witness_short_busy_seen,
} from './dpSharedProperties.ts';
export { dpClicks, dpInputs, dpNavigation, dpScroll, waitIsAlwaysPossible } from './dpSharedProperties.ts';

// DP-01 exploration of a Release build whose isolated host the runner kills at one third of the
// time budget (`scripts/bombadil/run.mjs with an isolated release host`). A static build is no use here:
// its host status never changes, and the property would hold vacuously.

export { detachedNeverShowsConnected, document_has_body, indicatorActionIsNeverInert };

// PROP-DP-03-B (DP-03): the two rules, and a witness for each that its state was reached.
export { longRunningHasCancel, shortBusySettles };

// A given specification replaces the default one, so DP-08 re-exports these two defaults.
// `noConsoleErrors` stays out, because the host kill logs console errors by design.
export { noUncaughtExceptions, noUnhandledPromiseRejections } from '@antithesishq/bombadil/browser/defaults/properties';

// The runner reads this cell from the trace by its name, the witness name plus `_seen`.
const witness_host_unreachable_seen = extract((state) => {
  const indicator = state.document.querySelector('[data-testid="offline-status-indicator"]');
  return indicator?.getAttribute('data-host-status') === 'unreachable';
});

/**
 * The exploration saw the shell notice the dead host. A run without it never left the attached
 * state, so `detachedNeverShowsConnected` was not exercised and the run is inconclusive.
 */
export const witness_host_unreachable = eventually(() => witness_host_unreachable_seen.current);

/** A control was `aria-busy` outside a long-running region, so `shortBusySettles` was exercised. */
export const witness_short_busy = eventually(() => witness_short_busy_seen.current);

/** The offline download was running, so `longRunningHasCancel` was exercised. */
export const witness_long_running = eventually(() => witness_long_running_seen.current);

let downloadSeen = false;
/** Walks to `Make Available Offline` until the download has been seen once. */
export const walkToOfflineDownload = dpWalkToOfflineDownload(() => (downloadSeen ||= witness_long_running_seen.current === true));

const planted = dpRunConfig().planted === true;

/** Holds unless the runner planted the violation, and then fails at the first unreachable state. */
export const planted_violation = always(() => !(planted && witness_host_unreachable_seen.current));
