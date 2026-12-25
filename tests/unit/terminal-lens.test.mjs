import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { changeFromView, expectedView, putGetViolations, sameView, TERMINAL_FIELDS } from '../fixtures/terminal-laws.js';
import { ACTIONS, PLANTED, parseDriverArgs } from '../../scripts/bombadil/terminal-driver.mjs';
import { terminalPlan, verdict } from '../../scripts/bombadil/terminal.mjs';

const VIEW = Object.freeze({
  viewport: '852x393', orientation: 'landscape', pointer: 'coarse',
  position: '1.3521,103.8198', motion: '0.5,-1.25,9.6', tilt: '30,15,-10',
});

test('PutGet compares exactly the fields a change sets, orientation following the viewport', () => {
  assert.deepEqual(expectedView({ viewport: { width: 852, height: 393 } }), { viewport: '852x393', orientation: 'landscape' });
  assert.deepEqual(putGetViolations({ motion: { x: 0.5, y: -1.25, z: 9.6 } }, VIEW), []);
  assert.deepEqual(putGetViolations({ motion: { x: 1.5, y: -1.25, z: 9.6 } }, VIEW), ['motion']);
  assert.deepEqual(putGetViolations({ tilt: { alpha: 30, beta: 15, gamma: -10 } }, null), ['tilt']);
});

test('GetPut: re-asserting a view asks for exactly that view', () => {
  const change = changeFromView(VIEW);
  assert.deepEqual(putGetViolations(change, VIEW), []);
  assert.deepEqual(Object.keys(expectedView(change)).sort(), TERMINAL_FIELDS.filter((f) => f !== 'pointer').sort());
  assert.ok(sameView(VIEW, { ...VIEW }));
  assert.ok(!sameView(VIEW, { ...VIEW, tilt: '0,0,0' }));
  assert.ok(sameView(null, null) && !sameView(VIEW, null));
});

test('the driver interprets a closed set of declarative actions and refuses unknown options', () => {
  assert.deepEqual(Object.keys(ACTIONS).sort(), ['Click', 'Motion', 'Reassert', 'Reload', 'Rotate', 'SetPosition', 'Tilt']);
  assert.equal(parseDriverArgs(['--engine', 'webkit']).engine, 'webkit');
  assert.throws(() => parseDriverArgs(['--engine', 'trident']), /Unknown engine/);
  assert.throws(() => parseDriverArgs(['--speed', 'fast']), /Unknown or empty driver option/);
  assert.throws(() => parseDriverArgs(['--planted', 'tilt']), /Unknown planted defect/);
  assert.equal(parseDriverArgs(['--probe', 'inject']).probe, 'inject');
  assert.throws(() => parseDriverArgs(['--probe', 'both']), /Unknown probe/);
  const distorted = PLANTED.motion.distort({ motion: { x: 1, y: 2, z: 3 } });
  assert.deepEqual(putGetViolations({ motion: { x: 1, y: 2, z: 3 } }, expectedView(distorted)), ['motion']);
});

test('the runner passes driver options through and judges planted and clean runs', () => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-runner-'));
  const env = { TKN_WEB_BUILD_DIR: '/build', BOMBADIL_BIN: '/bin/bombadil' };
  const plan = terminalPlan(['--engine', 'firefox', '--time-limit', '30s'], { env, repoRoot });
  assert.deepEqual(plan.args.slice(0, 2), ['external', 'test']);
  assert.ok(plan.args.includes('30s'));
  assert.deepEqual(plan.args.slice(-2), ['--engine', 'firefox']);
  assert.throws(() => terminalPlan([], { env: {}, repoRoot }), /TKN_WEB_BUILD_DIR/);
  assert.equal(verdict(0, '').code, 0);
  assert.equal(verdict(2, '').code, 1);
  assert.equal(verdict(2, 'motion').code, 0);
  assert.equal(verdict(0, 'motion').code, 1);
  assert.equal(verdict(null, '').code, 3);
});
