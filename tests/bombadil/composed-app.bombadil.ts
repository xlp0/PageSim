import { always, eventually } from '@antithesishq/bombadil';
import {
  actions as makeActions,
  extract,
  registerCustomAction,
  weighted,
} from '@antithesishq/bombadil/browser';

const STRICT_HASH_RE = /^(?:sha256|blake3|sha3-256):[0-9a-f]{64}$/;

// --- Extractors (each reads `state.document` directly so trace snapshots are self-contained) ---
function readDragDom(doc: Document) {
  const handle = doc.querySelector('[data-testid="zx-drag-handle"]');
  const badge = doc.querySelector('[data-testid="drag-state-badge"]');
  const targets = Array.from(doc.querySelectorAll('[data-target-id]'));
  const targetIds = targets.map((el) => el.getAttribute('data-target-id') || '');
  const uniqueIds = new Set(targetIds);
  const previewedIds = targets
    .filter((el) => el.getAttribute('data-previewed') === 'true')
    .map((el) => el.getAttribute('data-target-id') || '');
  const allTabbable = targets.length > 0 && targets.every((el) => (el as HTMLElement).tabIndex >= 0);
  const keyboardReachedCount = targets.filter((el) => el.getAttribute('data-keyboard-reached') === 'true').length;

  const card = doc.querySelector('[data-testid="seam-card-element"]');
  const cardHash = card?.getAttribute('card-hash') ?? '';
  const errEl = doc.querySelector('[data-testid="digest-error-badge"]') as HTMLElement | null;

  return {
    mounted: Boolean(handle),
    dragging: handle?.getAttribute('data-dragging') === 'true',
    coincidentActive: handle?.getAttribute('data-coincident-active') === 'true',
    badgeText: (badge?.textContent ?? '').trim(),
    renderOk: badge?.getAttribute('data-render-ok') !== 'false',
    targetCount: targets.length,
    uniqueTargetCount: uniqueIds.size,
    alphaPreviewed: previewedIds.includes('t-alpha'),
    betaPreviewed: previewedIds.includes('t-beta'),
    previewCount: previewedIds.length,
    allTabbable,
    keyboardReachedCount,
    cardMounted: Boolean(card),
    cardHashValid: STRICT_HASH_RE.test(cardHash),
    cardBytesVerified: card?.getAttribute('data-verified-bytes') === 'true',
    cardEnvelopeVerified: card?.getAttribute('data-envelope-verified') === 'true',
    refused: errEl?.getAttribute('data-refused') === 'true',
    errorVisible: Boolean(errEl && !errEl.hidden && (errEl.textContent ?? '').trim().length > 0),
  };
}

const witness_surface_mounted_seen = extract((state) => {
  const w = state.document.querySelector('[data-testid="drag-surface-witness"]');
  const h = state.document.querySelector('[data-testid="zx-drag-handle"]');
  return Boolean(h && (w?.textContent ?? '').trim() === 'witness-surface-mounted');
});

const dragState = extract((state) => readDragDom(state.document));

const witness_d1b_render_seen = extract((state) => {
  const handle = state.document.querySelector('[data-testid="zx-drag-handle"]');
  const badge = state.document.querySelector('[data-testid="drag-state-badge"]');
  return Boolean(handle && (badge?.textContent ?? '').trim().length > 0);
});
const witness_d5_coincident_drag_seen = extract((state) => {
  const handle = state.document.querySelector('[data-testid="zx-drag-handle"]');
  return handle?.getAttribute('data-dragging') === 'true'
    && handle?.getAttribute('data-coincident-active') === 'true';
});
const witness_d6_preview_observed_seen = extract((state) => {
  const handle = state.document.querySelector('[data-testid="zx-drag-handle"]');
  const targets = Array.from(state.document.querySelectorAll('[data-target-id]'));
  const previewCount = targets.filter((el) => el.getAttribute('data-previewed') === 'true').length;
  return handle?.getAttribute('data-dragging') === 'true' && previewCount > 0 && targets.length === 3;
});
const witness_d7_keyboard_traversal_seen = extract((state) => {
  const handle = state.document.querySelector('[data-testid="zx-drag-handle"]');
  const reached = Array.from(state.document.querySelectorAll('[data-target-id]'))
    .filter((el) => el.getAttribute('data-keyboard-reached') === 'true').length;
  return Boolean(handle) && reached >= 3;
});

// --- Non-vacuity witnesses ---
export const witness_surface_mounted = eventually(() => witness_surface_mounted_seen.current);
export const witness_d1b_render = eventually(() => witness_d1b_render_seen.current);
export const witness_d5_coincident_drag = eventually(() => witness_d5_coincident_drag_seen.current);
export const witness_d6_preview_observed = eventually(() => witness_d6_preview_observed_seen.current);
export const witness_d7_keyboard_traversal = eventually(() => witness_d7_keyboard_traversal_seen.current);

// --- Drag laws D1b, D5-temporal, D6, D7 ---
export const d1b_every_reachable_state_renders = always(
  () => !dragState.current.mounted || (dragState.current.badgeText.length > 0 && dragState.current.renderOk),
);

export const d5_single_preview_at_coincident_targets = always(
  () => !dragState.current.dragging || dragState.current.previewCount <= 1,
);

export const d6_target_ids_unique_and_stable = always(
  () => !dragState.current.mounted || (dragState.current.targetCount === 3 && dragState.current.uniqueTargetCount === 3),
);

export const d7_every_target_reachable_by_keyboard = always(
  () => !dragState.current.mounted || dragState.current.allTabbable,
);

// --- Card hash & gateway envelope integrity invariants ---
export const card_hash_and_envelope_integrity = always(
  () =>
    !dragState.current.cardMounted
    || (dragState.current.cardHashValid
      && dragState.current.cardBytesVerified
      && dragState.current.cardEnvelopeVerified),
);

export const refused_call_leaves_error_badge = always(
  () => !dragState.current.refused || (dragState.current.errorVisible && !dragState.current.cardMounted),
);

// --- Custom actions exploring drag, keyboard traversal, and verified card seam ---
const actToggleHandle = registerCustomAction('toggleDragHandle', async (doc) => {
  const handle = doc.querySelector('[data-testid="zx-drag-handle"]') as HTMLElement | null;
  handle?.click();
});

const actPreviewTarget = registerCustomAction('previewTarget', async (doc, _win, targetId: string) => {
  const btn = doc.querySelector(`[data-testid="zx-target-${targetId}"]`) as HTMLElement | null;
  btn?.click();
});

const actKeyboardTraverse = registerCustomAction('keyboardTraverse', async (doc) => {
  const targets = Array.from(doc.querySelectorAll('[data-target-id]')) as HTMLElement[];
  for (const el of targets) {
    if (el.tabIndex >= 0) el.focus();
  }
  const handle = doc.querySelector('[data-testid="zx-drag-handle"]') as HTMLElement | null;
  if (handle) {
    handle.focus();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  }
});

const actEscapeCancel = registerCustomAction('escapeCancel', async (doc) => {
  const handle = doc.querySelector('[data-testid="zx-drag-handle"]') as HTMLElement | null;
  handle?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
});

const actLoadCard = registerCustomAction('loadVerifiedCard', async (doc) => {
  const btn = doc.querySelector('[data-testid="load-fixture-card-btn"]') as HTMLElement | null;
  btn?.click();
});

const actReplacePanel = registerCustomAction('replacePanel', async (doc) => {
  const btn = doc.querySelector('[data-testid="replace-panel-btn"]') as HTMLElement | null;
  btn?.click();
});

export const waitIsAlwaysPossible = makeActions(() => ['Wait']);

export const composedSurfaceActions = weighted([
  [3, makeActions(() => [actToggleHandle()])],
  [2, makeActions(() => [actPreviewTarget('t-alpha')])],
  [2, makeActions(() => [actPreviewTarget('t-beta')])],
  [2, makeActions(() => [actPreviewTarget('t-gamma')])],
  [3, makeActions(() => [actKeyboardTraverse()])],
  [2, makeActions(() => [actEscapeCancel()])],
  [2, makeActions(() => [actLoadCard()])],
  [1, makeActions(() => [actReplacePanel()])],
]);
