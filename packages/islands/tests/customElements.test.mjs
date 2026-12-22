import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { PKC_ISLAND_BASE_TAGS } from '@pkcjs/islands/tags';
import {
  registerPkcIslands,
  validateCardHash,
} from '@pkcjs/islands';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const PKG_DIR = path.resolve(THIS_DIR, '..');
const LANDING_ROOT = path.resolve(PKG_DIR, '../..');

function createDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', {
    url: 'http://127.0.0.1/',
  });
  return dom;
}

test('registers all 4 Shadow-DOM Custom Elements with delegatesFocus and valid hash updates', () => {
  const dom = createDom();
  const { window } = dom;
  const tags = registerPkcIslands({
    registry: window.customElements,
    baseElement: window.HTMLElement,
  });

  assert.deepEqual(tags, PKC_ISLAND_BASE_TAGS);
  assert.equal(Object.keys(tags).length, 4);
  assert.equal(new Set(Object.values(tags)).size, 4);
  for (const tag of Object.values(tags)) {
    assert.ok(window.customElements.get(tag), `Expected ${tag} to be defined`);
  }

  const host = window.document.getElementById('host');
  const seenRequests = [];
  host.addEventListener('pkc-hash-request', (ev) => {
    seenRequests.push(ev.detail);
  });

  const validHash1 = 'sha256:' + 'a'.repeat(64);
  const validHash2 = 'blake3:' + 'b'.repeat(64);
  const el = window.document.createElement(tags.card);
  el.setAttribute('card-hash', validHash1);
  host.appendChild(el);

  assert.ok(el.shadowRoot, 'Element must attach open ShadowRoot');
  assert.equal(seenRequests.length, 1);
  assert.equal(seenRequests[0].hash, validHash1);
  assert.equal(el.shadowRoot.querySelector('[data-testid="pkc-island-hash"]').textContent, validHash1);

  // Panel sets verified label and state attributes after verifying bytes.
  el.setAttribute('label', 'Verified Card');
  el.setAttribute('state', 'accept');
  assert.equal(el.shadowRoot.querySelector('[data-testid="pkc-island-label"]').textContent, 'Verified Card');
  assert.equal(el.shadowRoot.querySelector('[data-testid="pkc-state-badge"]').textContent, 'accept');

  // Changing card-hash clears stale label/state and requests the new hash.
  el.setAttribute('card-hash', validHash2);
  assert.equal(el.hasAttribute('label'), false);
  assert.equal(el.hasAttribute('state'), false);
  assert.equal(seenRequests.length, 2);
  assert.equal(seenRequests[1].hash, validHash2);
  assert.equal(el.shadowRoot.querySelector('[data-testid="pkc-island-hash"]').textContent, validHash2);

  // Focusable label exists inside Shadow DOM for D7 keyboard traversal.
  const focusTarget = el.shadowRoot.querySelector('[tabindex="0"]');
  assert.ok(focusTarget, 'Expected tabbable focus target inside Shadow DOM');

  // Disconnecting clears shadow DOM cleanly.
  el.remove();
  assert.equal(el.shadowRoot.textContent, '');
});

test('rejects malformed hashes with error badge and zero pkc-hash-request events', () => {
  const dom = createDom();
  const { window } = dom;
  const tags = registerPkcIslands({
    registry: window.customElements,
    baseElement: window.HTMLElement,
  });

  const host = window.document.getElementById('host');
  let requests = 0;
  host.addEventListener('pkc-hash-request', () => {
    requests += 1;
  });

  for (const bad of [
    '',
    'not-a-hash',
    'md5:' + 'a'.repeat(32),
    'sha1:' + 'a'.repeat(40),
    'sha512:' + 'a'.repeat(128),
    'sha256:ZZZZ',
    'sha256:' + 'A'.repeat(64),
  ]) {
    assert.equal(validateCardHash(bad), false, `Expected ${bad} to fail strict 256-bit validation`);
    const el = window.document.createElement(tags.result);
    el.setAttribute('card-hash', bad);
    host.appendChild(el);
    const badge = el.shadowRoot.querySelector('[data-testid="pkc-error-badge"]');
    assert.ok(badge, `Expected error badge for malformed hash ${JSON.stringify(bad)}`);
    assert.equal(badge.textContent, 'InvalidHash');
    el.remove();
  }
  assert.equal(requests, 0, 'Malformed hashes must emit zero pkc-hash-request events');
});

test('supports revision-suffixed tags for hot replacement without redefining', () => {
  const dom = createDom();
  const { window } = dom;
  const r1 = registerPkcIslands({ registry: window.customElements, baseElement: window.HTMLElement, revision: 'v1' });
  const r2 = registerPkcIslands({ registry: window.customElements, baseElement: window.HTMLElement, revision: 'v2' });
  assert.equal(r1.card, 'pkc-card-element-rv1');
  assert.equal(r2.card, 'pkc-card-element-rv2');
  assert.ok(window.customElements.get(r1.card));
  assert.ok(window.customElements.get(r2.card));
});

test('forbids innerHTML and dangerouslySetInnerHTML in index.js and resolves zero react packages', () => {
  const src = fs.readFileSync(path.join(PKG_DIR, 'index.js'), 'utf8');
  assert.equal(/\binnerHTML\b/.test(src), false, 'index.js must forbid innerHTML');
  assert.equal(/\bdangerouslySetInnerHTML\b/.test(src), false, 'index.js must forbid dangerouslySetInnerHTML');
  assert.equal(/delegatesFocus\s*:\s*true/.test(src), true, 'index.js must enable delegatesFocus');

  const pkg = JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8'));
  for (const sec of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const dep of Object.keys(pkg[sec] ?? {})) {
      assert.notEqual(dep, 'react');
      assert.notEqual(dep, 'react-dom');
    }
  }
  assert.equal(pkg.dependencies.preact, '11.1.0');
  assert.equal(pkg.devDependencies.jsdom, '27.4.0');

  const lock = JSON.parse(fs.readFileSync(path.join(LANDING_ROOT, 'package-lock.json'), 'utf8'));
  const reactKeys = Object.keys(lock.packages ?? {}).filter((k) => {
    const name = k.replace(/^.*node_modules\//, '');
    return name === 'react' || name === 'react-dom';
  });
  assert.deepEqual(reactKeys, [], `Found react packages in PageSim lockfile: ${reactKeys.join(', ')}`);
});
