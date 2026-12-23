import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fixtureBuild, fixtureIdentity } from '../fixtures/drag-build.js';

test('a detached build binds the HTML fixture and all other served assets separately', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aft-test-build-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const dir = path.join(root, 'dist-pwa-test');
  const env = { TKN_WEB_BUILD_DIR: dir };
  for (const name of ['cp03-harness', 'dp-drag-surface']) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, 'index.html'), name);
  }
  const pack = (outputRoot) => fs.writeFileSync(path.join(dir, 'offline-assets.json'),
    JSON.stringify({ outputRoot, packVersion: '12345678abcdef01' }));
  pack('dist-pwa');
  assert.throws(() => fixtureBuild(env), /dist-pwa-test/);
  assert.throws(() => fixtureBuild({}), /TKN_WEB_BUILD_DIR/);
  pack('dist-pwa-test');
  const initial = fixtureIdentity(fixtureBuild(env));
  assert.match(initial.build_ref, /^blake3:[a-f0-9]{64}$/);
  fs.writeFileSync(path.join(dir, 'extra.js'), 'changed');
  const change = fixtureIdentity(fixtureBuild(env));
  assert.notEqual(initial.build_ref, change.build_ref);
  assert.equal(initial.fixture_ref, change.fixture_ref);
  fs.writeFileSync(path.join(dir, 'dp-drag-surface/index.html'), 'different');
  assert.notEqual(initial.fixture_ref, fixtureIdentity(fixtureBuild(env)).fixture_ref);
  fs.symlinkSync('extra.js', path.join(dir, 'link.js'));
  assert.throws(() => fixtureIdentity(fixtureBuild(env)), /Unexpected link/);
});

test('native runners keep production observations and no fixture-only actions', () => {
  for (const name of ['workbench', 'studio-parity']) {
    const source = fs.readFileSync(new URL('../../tools/node-lab/native/' + name + '.native.mjs', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /dp-drag-surface|zx-|D[4567]\b|data-settled-target|d4_samples/);
    for (const [, route] of source.matchAll(/location\.href\s*=\s*['"]\/([^/]+)/g)) {
      assert.ok(['console', 'workbench'].includes(route));
    }
    assert.match(source, /gateway\(browser, 'card\.list'/);
    assert.match(source, /gateway\(browser, 'handle\.list'/);
    if (name === 'workbench') {
      assert.match(source, /assert.equal\(adversarialScripts, 0/);
      assert.match(source, /assert.equal\(adversarialDispatches, 0/);
    } else {
      assert.match(source, /await cardCount\(\), baseCards/);
      assert.match(source, /await handleCount\(\), baseHandles/);
    }
  }
});
