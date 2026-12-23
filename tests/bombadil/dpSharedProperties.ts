import { always, eventually, now } from '@antithesishq/bombadil';
import { actions, extract, registerCustomAction, type ActionTemplate } from '@antithesishq/bombadil/browser';
import { clicks, inputs, navigation, scroll } from '@antithesishq/bombadil/browser/defaults/actions';

/** Shared DP exploration properties and helpers. Imported by more than one specification. */

/** What `scripts/bombadil/run.mjs` hands a spec, which cannot read the environment itself. */
export interface DpBombadilConfig {
  /** True only when `DP_BOMBADIL_PLANTED=1` was in the runner's environment. */
  readonly planted?: boolean;
  /** The time budget of this run in seconds. */
  readonly seconds?: number;
}

/** The runner's config, or an empty object when the binary is started by hand. */
export function dpRunConfig(): DpBombadilConfig {
  return (globalThis as { __DP_BOMBADIL?: DpBombadilConfig }).__DP_BOMBADIL ?? {};
}

const hasBody = extract((state) => state.document.body !== null);

/** A rendered document body always exists. */
export const document_has_body = always(() => hasBody.current);

/**
 * Waiting is always possible. The default actions offer nothing while the boot frame shows,
 * and the binary stops with `no actions available` when no generator offers an action.
 */
export const waitIsAlwaysPossible = actions(() => ['Wait']);

/**
 * The default exploration with typed text limited to printable ASCII. The default text
 * generator of `0.8.0` emits lone surrogates, and the binary then stops with `driver error ...
 * lone leading surrogate in hex escape` when it reads its own CDP events back, about `100` s
 * into a `180` s run on the static skeleton. A spec exports these in place of `defaultActions`.
 */
export const dpClicks = clicks;
export const dpScroll = scroll;
export const dpNavigation = navigation;
export const dpInputs = inputs.map((action: ActionTemplate): ActionTemplate =>
  typeof action === 'object' && 'TypeText' in action ? { TypeText: { text: { Regexp: '[A-Za-z0-9 ._/-]{1,24}' } } } : action
);

const INDICATOR = '[data-testid="offline-status-indicator"]';

// The `data-*` observables of the offline status indicator, one scalar cell each, and the empty
// string where the indicator is not rendered. All cells of a state come from one DOM snapshot.
const indicatorTag = extract((state) => state.document.querySelector(INDICATOR)?.tagName.toLowerCase() ?? '');
const indicatorPhase = extract((state) => state.document.querySelector(INDICATOR)?.getAttribute('data-phase') ?? '');
const indicatorHostStatus = extract((state) => state.document.querySelector(INDICATOR)?.getAttribute('data-host-status') ?? '');
const indicatorAction = extract((state) => state.document.querySelector(INDICATOR)?.getAttribute('data-action') ?? '');

/**
 * PROP-DP-01-E, the browser twin of PROP-DP-01-B. The shell never shows the connected phase
 * while the host is not reachable. It holds on a state with no indicator.
 */
export const detachedNeverShowsConnected = always(() => !(indicatorPhase.current === 'online-ready' && indicatorHostStatus.current !== 'reachable'));

/** INV-DP-12, no inert control. The indicator is a button exactly when its action is not `none`. */
export const indicatorActionIsNeverInert = always(
  () => indicatorAction.current === '' || (indicatorAction.current === 'none') === (indicatorTag.current !== 'button'),
);

// PROP-DP-03-B (DP-03, INV-DP-12). A control is a button, a link, a form field, or an element with
// a widget role; a busy region such as a loading pane is not one. The same two rules run on every
// scripted trace through `expectDpBusyRules` of `tests/mcard-studio/e2e/helpers/dpInvariants.ts`.
const CONTROL = 'button, a[href], input, select, textarea, [role="button"], [role="switch"], [role="tab"], [role="menuitem"]';

const shortBusyCount = extract((state) =>
  Array.from(state.document.querySelectorAll('[aria-busy="true"]')).filter((el) => el.matches(CONTROL) && el.closest('[data-long-running]') === null).length);
const longRunningWithoutCancel = extract((state) =>
  Array.from(state.document.querySelectorAll('[data-long-running]')).filter((region) =>
    !Array.from(region.querySelectorAll('button')).some((button) => !button.disabled && (button.textContent ?? '').trim() === 'Cancel')).length);

/** Every `aria-busy` control without `data-long-running` settles within `5` s. */
export const shortBusySettles = always(now(() => shortBusyCount.current > 0).implies(eventually(() => shortBusyCount.current === 0).within(5, 'seconds')));

/** Every `data-long-running` control has an enabled `Cancel`. */
export const longRunningHasCancel = always(() => longRunningWithoutCancel.current === 0);

// The cells behind the two witnesses. A specification that needs the witnesses declares them over
// these cells under the same names without `_seen`, which is where the runner looks for them.
export const witness_short_busy_seen = extract((state) =>
  Array.from(state.document.querySelectorAll('[aria-busy="true"]')).some((el) => el.matches(CONTROL) && el.closest('[data-long-running]') === null));
export const witness_long_running_seen = extract((state) => state.document.querySelector('[data-long-running]') !== null);

/** The App & Offline sheet of `Settings` is on screen. */
export const witness_app_offline_sheet_seen = extract((state) => state.document.querySelector('[data-testid="settings-dialog"] [data-testid="pwa-install-sheet"]') !== null);

/**
 * What is on screen, for the certification evidence ("the panels reached", DP-08). No property
 * reads it. The trace keeps every cell of every state, so a kept trace lists the panels reached:
 * the selected sidebar view, each DockView tab, each open dialog, the selected Settings tab, and
 * an opened card presenter.
 */
export const dp_panels_now = extract((state) => {
  const label = (el: Element) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 48);
  const doc = state.document;
  const view = doc.querySelector('#activity-bar [role="tab"][aria-selected="true"]');
  const settingsTab = doc.querySelector('[id^="settings-tab-"][aria-selected="true"]');
  return [
    ...(view ? [`view:${label(view)}`] : []),
    ...Array.from(doc.querySelectorAll('.dv-tab'), (tab) => `tab:${label(tab)}`),
    ...Array.from(doc.querySelectorAll('[role="dialog"]'), (dialog) => `dialog:${dialog.getAttribute('data-testid') ?? label(dialog)}`),
    ...(settingsTab ? [`settings:${settingsTab.id.slice('settings-tab-'.length)}`] : []),
    ...(doc.querySelector('[data-testid="flux-panel"]') ? ['presenter:flux-panel'] : []),
  ];
});

const clickControl = registerCustomAction('dp_click_control', async (document: Document, _window: Window, selector: string) => {
  (document.querySelector(selector) as HTMLElement | null)?.click();
});

// The next control on the way to the offline download: the download button, else the App &
// Offline tab of an open Settings dialog, else the Settings button of the activity bar.
const offlineDownloadStep = extract((state) => {
  const steps = ['[data-testid="pwa-make-offline"]', '#settings-tab-app', 'button[aria-label="Settings"]'];
  return steps.find((selector) => state.document.querySelector(selector) !== null) ?? '';
});

/**
 * Walks to `Make Available Offline` by clicking the real controls a user clicks. The random
 * exploration seldom finds the three clicks in a row, and without them neither the sheet nor the
 * long-running state is reached. `until` stops the walk, so the rest of the run explores freely.
 */
export function dpWalkToOfflineDownload(until: () => boolean) {
  return actions(() => (until() || offlineDownloadStep.current === '' ? [] : [clickControl(offlineDownloadStep.current)]));
}
