import { h, render } from 'preact';

/**
 * Strict 256-bit content-addressed hash pattern (subset of gateway_schema NodeCardHash).
 */
export const STRICT_CARD_HASH_RE = /^(?:sha256|blake3|sha3-256):[0-9a-f]{64}$/;

export const PKC_ISLAND_BASE_TAGS = Object.freeze({
  card: 'pkc-card-element',
  conformance: 'pkc-conformance-panel',
  result: 'pkc-result-view',
  bombadil: 'pkc-bombadil-summary',
});

export function validateCardHash(value) {
  return typeof value === 'string' && STRICT_CARD_HASH_RE.test(value);
}

const SHADOW_CSS = [
  ':host{display:block;font-family:var(--pkc-font,system-ui,sans-serif);color:var(--pkc-ink,#182026);}',
  '.pkc-island{border:1px solid var(--pkc-border,#d0d7de);border-radius:var(--pkc-radius,8px);padding:10px 12px;background:var(--pkc-surface,#fff);}',
  '.pkc-island:focus-visible,.pkc-island__focus:focus-visible{outline:2px solid var(--pkc-accent,#0969da);outline-offset:2px;}',
  '.pkc-island__header{display:flex;align-items:center;gap:8px;justify-content:space-between;margin-bottom:6px;}',
  '.pkc-island__title{font-weight:600;font-size:13px;}',
  '.pkc-island__badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;background:var(--pkc-badge-bg,#eaeef2);}',
  '.pkc-island__badge[data-tone="danger"]{background:var(--pkc-danger-bg,#ffebe9);color:var(--pkc-danger,#cf222e);}',
  '.pkc-island__badge[data-tone="warning"]{background:var(--pkc-warn-bg,#fff8c5);color:var(--pkc-warn,#9a6700);}',
  '.pkc-island__badge[data-tone="success"]{background:var(--pkc-ok-bg,#dafbe1);color:var(--pkc-ok,#1a7f37);}',
  '.pkc-island__hash{font-family:var(--pkc-mono,ui-monospace,monospace);font-size:12px;word-break:break-all;}',
].join('\n');

function toneForState(state, invalid) {
  if (invalid) return 'danger';
  const s = String(state || '').toLowerCase();
  if (s === 'pass' || s === 'accept' || s === 'ok' || s === 'verified') return 'success';
  if (s === 'fail' || s === 'refuse' || s === 'error' || s === 'denied') return 'danger';
  if (s === 'partial' || s === 'skippedunavailable' || s === 'unresolved' || s === 'stale') return 'warning';
  return 'neutral';
}

function IslandView({ roleLabel, tagName, hash, label, state, validHash }) {
  const hasHash = typeof hash === 'string' && hash.length > 0;
  const invalid = !hasHash || !validHash;
  const displayState = invalid ? 'InvalidHash' : (state || 'pending');
  const displayLabel = invalid
    ? 'Malformed or missing card hash'
    : (label || roleLabel);

  return h(
    'div',
    {
      className: 'pkc-island pkc-island__focus',
      role: 'region',
      'aria-label': displayLabel,
      tabIndex: 0,
      'data-pkc-role': tagName,
    },
    [
      h('style', null, SHADOW_CSS),
      h('div', { className: 'pkc-island__header' }, [
        h('span', { className: 'pkc-island__title', 'data-testid': 'pkc-island-label' }, displayLabel),
        invalid
          ? h(
              'span',
              {
                key: 'invalid-badge',
                className: 'pkc-island__badge',
                role: 'alert',
                'data-tone': 'danger',
                'data-testid': 'pkc-error-badge',
              },
              displayState,
            )
          : h(
              'span',
              {
                key: 'state-badge',
                className: 'pkc-island__badge',
                role: 'status',
                'data-tone': toneForState(displayState, false),
                'data-testid': 'pkc-state-badge',
              },
              displayState,
            ),
      ]),
      h(
        'code',
        { className: 'pkc-island__hash', 'data-testid': 'pkc-island-hash' },
        validHash ? hash : 'none',
      ),
    ],
  );
}

function createIslandClass(baseClass, baseTag, roleLabel) {
  return class PkcIslandElement extends baseClass {
    static get observedAttributes() {
      return ['card-hash', 'label', 'state'];
    }

    constructor() {
      super();
      this._shadow = this.attachShadow({ mode: 'open', delegatesFocus: true });
      this._lastRequestedHash = null;
      this._connected = false;
      this._suppressSync = false;
    }

    connectedCallback() {
      this._connected = true;
      this._sync(true);
    }

    disconnectedCallback() {
      this._connected = false;
      this._lastRequestedHash = null;
      render(null, this._shadow);
    }

    attributeChangedCallback(name, oldVal, newVal) {
      if (oldVal === newVal) return;
      if (name === 'card-hash') {
        this._lastRequestedHash = null;
        if (oldVal !== null) {
          this._suppressSync = true;
          try {
            if (this.hasAttribute('label')) this.removeAttribute('label');
            if (this.hasAttribute('state')) this.removeAttribute('state');
          } finally {
            this._suppressSync = false;
          }
        }
      }
      if (this._connected && !this._suppressSync) {
        this._sync(name === 'card-hash');
      }
    }

    _sync(shouldEmit) {
      const hash = this.getAttribute('card-hash') || '';
      const valid = validateCardHash(hash);
      const label = valid ? (this.getAttribute('label') || '') : '';
      const state = valid ? (this.getAttribute('state') || '') : '';
      render(
        h(IslandView, {
          roleLabel,
          tagName: baseTag,
          hash,
          label,
          state,
          validHash: valid,
        }),
        this._shadow,
      );
      if (shouldEmit && valid && this._lastRequestedHash !== hash) {
        this._lastRequestedHash = hash;
        const EventCtor = this.ownerDocument?.defaultView?.CustomEvent ?? globalThis.CustomEvent;
        if (EventCtor) {
          this.dispatchEvent(
            new EventCtor('pkc-hash-request', {
              bubbles: true,
              composed: true,
              detail: { hash, tag: this.tagName.toLowerCase(), role: baseTag },
            }),
          );
        }
      }
    }
  };
}

export function revisionTagName(baseTag, revision) {
  if (!revision) return baseTag;
  const clean = String(revision).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return clean ? `${baseTag}-r${clean}` : baseTag;
}

/**
 * Registers the four hash-driven Shadow-DOM Custom Elements.
 * Pass `revision` on hot replacement to define distinct tag names without redefining.
 */
export function registerPkcIslands({
  registry = globalThis.customElements,
  baseElement = globalThis.HTMLElement,
  revision = null,
} = {}) {
  if (!registry || !baseElement) {
    throw new Error('CustomElementsRegistry and HTMLElement are required to register @pkcjs/islands');
  }
  const defs = [
    ['card', PKC_ISLAND_BASE_TAGS.card, 'Card Element'],
    ['conformance', PKC_ISLAND_BASE_TAGS.conformance, 'Conformance Panel'],
    ['result', PKC_ISLAND_BASE_TAGS.result, 'Result View'],
    ['bombadil', PKC_ISLAND_BASE_TAGS.bombadil, 'Bombadil Summary'],
  ];
  const tags = {};
  for (const [key, baseTag, roleLabel] of defs) {
    const tag = revisionTagName(baseTag, revision);
    tags[key] = tag;
    if (!registry.get(tag)) {
      registry.define(tag, createIslandClass(baseElement, baseTag, roleLabel));
    }
  }
  return Object.freeze(tags);
}
