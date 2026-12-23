import { eventually } from '@antithesishq/bombadil';
import { extract } from '@antithesishq/bombadil/browser';
import { document_has_body, dpWalkToOfflineDownload, longRunningHasCancel, shortBusySettles, witness_app_offline_sheet_seen } from './dpSharedProperties.ts';
export { dpClicks, dpInputs, dpNavigation, dpScroll, waitIsAlwaysPossible } from './dpSharedProperties.ts';

// DP-07 static target: no uncaught failure, no unhandled rejection, zero /api/* requests
// under the runner's --max-api-requests 0, one rendered card, and the App & Offline sheet of
// Settings. The two DP-03 properties are imported without their witnesses, which belong to
// the Release specification.

// A card presenter mounts `flux-panel` only for an opened card; panels that exist at boot do not count.
const witness_presenter_opened_seen = extract((state) => state.document.querySelector('[data-testid="flux-panel"]') !== null);

export { document_has_body, longRunningHasCancel, shortBusySettles };

// A given specification replaces the default one, so DP-08 re-exports these two defaults.
// `noHttpErrorCodes` stays out: it reports the intended `404` of a cold deep link under
// `/navigate/`, `/pcard/`, and `/vcard/` (DP-08 probe, recorded in `dp-final-certification.md`).
export { noUncaughtExceptions, noUnhandledPromiseRejections } from '@antithesishq/bombadil/browser/defaults/properties';

export const witness_presenter_opened = eventually(() => witness_presenter_opened_seen.current);
/** The exploration opened `Settings -> App & Offline`. Nothing opens the sheet by itself. */
export const witness_app_offline_sheet = eventually(() => witness_app_offline_sheet_seen.current);

let sheetSeen = false;
/** Walks to the sheet by the Settings button and its tab until it has been seen once. */
export const walkToAppOfflineSheet = dpWalkToOfflineDownload(() => (sheetSeen ||= witness_app_offline_sheet_seen.current === true));
