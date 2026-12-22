import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { registerPkcIslands } from '@pkcjs/islands';
import { PKC_TOKEN_FALLBACKS } from '@pkcjs/islands/token-interface';

test('the shadow sheet uses every exported fallback verbatim', () => {
  const { window } = new JSDOM('<!doctype html><body></body>');
  try {
    const tags = registerPkcIslands({ registry: window.customElements, baseElement: window.HTMLElement });
    const el = window.document.createElement(tags.card);
    window.document.body.append(el);
    const css = el.shadowRoot.querySelector('style').textContent;
    const pairs = [...css.matchAll(/var\((--pkc-[a-z-]+),([^)]+)\)/g)].map(([, key, value]) => [key, value]);
    assert.equal(pairs.length, 14);
    assert.deepEqual(Object.fromEntries(pairs), PKC_TOKEN_FALLBACKS);
    assert.equal(Object.isFrozen(PKC_TOKEN_FALLBACKS), true);
  } finally {
    window.close();
  }
});
