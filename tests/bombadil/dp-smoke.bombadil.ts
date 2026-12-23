import { always, eventually } from '@antithesishq/bombadil';
import { extract } from '@antithesishq/bombadil/browser';
import { document_has_body, dpRunConfig } from './dpSharedProperties.ts';
export { dpClicks, dpInputs, dpNavigation, dpScroll, waitIsAlwaysPossible } from './dpSharedProperties.ts';

// DP-00 smoke. One holding property, one witness, and one planted violation behind the
// DP_BOMBADIL_PLANTED flag of scripts/bombadil/run.mjs.

export { document_has_body };

// The runner reads this cell from the trace by its name, the witness name plus `_seen`.
const witness_offline_status_indicator_seen = extract((state) => {
  const indicator = state.document.querySelector('[data-testid="offline-status-indicator"]');
  return (indicator?.getAttribute('data-phase') ?? '').length > 0;
});

/** The hydrated workbench shows the offline status indicator with a phase. */
export const witness_offline_status_indicator = eventually(() => witness_offline_status_indicator_seen.current);

const documentLoaded = extract((state) => state.document.body !== null);
const planted = dpRunConfig().planted === true;

/** Holds unless the runner planted the violation, and then fails on the first state. */
export const planted_violation = always(() => !(planted && documentLoaded.current));
