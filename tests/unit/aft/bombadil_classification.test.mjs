import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyBombadilRun, EXIT, violatedProperties, witnessNames } from '../../../scripts/bombadil/classify.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = file => fs.readFileSync(path.join(root, 'tests/bombadil', file), 'utf8');
const witness = 'witness_offline_status_indicator';
const finished = 'Test finished after time limit!';
const violated = 'planted_violation was violated:\nTest finished, finding 1 violation!';
const base = { output: finished, status: 0, witnesses: [witness], observed: [witness] };

test('the four DP verdicts distinguish missing evidence, binary failure and a true violation', () => {
  assert.deepEqual(EXIT, { PASS: 0, VIOLATION: 1, INCONCLUSIVE: 2, UNAVAILABLE: 3 });
  assert.deepEqual(witnessNames(read('dp-smoke.bombadil.ts')), [witness]);
  assert.deepEqual(violatedProperties(violated), ['planted_violation']);
  assert.equal(classifyBombadilRun(base).code, 0);
  assert.equal(classifyBombadilRun({ ...base, observed: [] }).code, 2);
  assert.equal(classifyBombadilRun({ ...base, status: 2, output: violated, observed: [] }).code, 1);
  for (const override of [{ status: null, spawnError: true }, { output: '' },
    { status: 1, output: 'Error: no actions available' },
    { status: 1, output: 'Error: failed to locate chromium/chrome executable' }]) {
    assert.equal(classifyBombadilRun({ ...base, ...override }).code, 3);
  }
});

test('the two specifications share busy controls with release-only witnesses', () => {
  const shared = read('dpSharedProperties.ts');
  assert.match(shared, /export const shortBusySettles = always\(now\(.*\)\.implies\(eventually\(.*\)\.within\(5, 'seconds'\)\)\);/);
  assert.match(shared, /export const longRunningHasCancel = always\(/);
  const release = read('dp-detached-pwa.bombadil.ts');
  const fixed = read('dp-static-pwa.bombadil.ts');
  for (const spec of [release, fixed]) assert.match(spec, /export \{[^}]*longRunningHasCancel[^}]*shortBusySettles[^}]*\}/);
  for (const cell of ['witness_short_busy', 'witness_long_running']) {
    assert.ok(witnessNames(release).includes(cell));
    assert.ok(!fixed.includes(cell));
  }
});

const stub = `#!/usr/bin/env node
const fs = require('node:fs');
const arg = name => process.argv[process.argv.indexOf(name) + 1];
const { MODE, CALLS, DP_BOMBADIL_PLANTED } = process.env;
const runs = () => fs.readFileSync(CALLS, 'utf8').trim().split('\\n').length;
if (process.argv[2] === 'trace') {
  const seen = MODE !== 'missing' && (MODE !== 'retry' || runs() === 2);
  console.log(JSON.stringify({ metadata: { timestamp: 0, snapshots: [{ name: '${witness}_seen', value: seen }] }}));
  process.exit(MODE === 'broken' ? 1 : 0);
}
(async () => {
  const origin = process.argv.at(-2);
  if (!/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/?$/.test(origin)) throw Error('unexpected origin');
  const first = await fetch(origin);
  if ((await first.text()) !== 'offline fixture') throw Error('wrong build');
  if (MODE !== 'cold') await fetch(origin);
  if (MODE === 'api') await fetch(origin + '/api/probe');
  fs.appendFileSync(CALLS, arg('--time-limit') + ':' + DP_BOMBADIL_PLANTED + '\\n');
  fs.writeFileSync(arg('--output-path'), 'trace');
  if (MODE === 'unavailable') process.exit(1);
  if (['violation', 'other', 'additional', 'crash'].includes(MODE)) {
    console.log((MODE === 'other' ? 'unexpected' : 'planted_violation') + ' was violated:');
    if (MODE === 'crash') process.exit(1);
    console.log(MODE === 'additional' ? 'Test finished, finding 2 violations!' : 'Test finished, finding 1 violation!');
    process.exit(2);
  }
  console.log('${finished}');
})();
`;

for (const [mode, planted, code, attempts] of [
  ['pass', false, 0, 1], ['violation', false, 1, 1], ['missing', false, 2, 2],
  ['retry', false, 0, 2], ['unavailable', false, 3, 1], ['broken', false, 3, 1],
  ['cold', false, 2, 2], ['additional', true, 1, 1], ['crash', true, 1, 1],
  ['api', false, 1, 1], ['violation', true, 0, 1], ['other', true, 1, 1],
  ['pass', true, 1, 1], ['missing', true, 2, 2], ['unavailable', true, 3, 1],
  ['absent', false, 3, 0], ['symlink', false, 3, 0],
]) {
  const target = planted ? 'dp-planted' : 'dp-static';
  test(target + ' dispatches ' + mode + ' and preserves verdict ' + code, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-probe-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const build = path.join(dir, 'dist-pwa');
    fs.mkdirSync(build);
    fs.writeFileSync(path.join(build, 'index.html'), 'offline fixture');
    fs.writeFileSync(path.join(build, 'offline-assets.json'), JSON.stringify({ outputRoot: 'dist-pwa', packVersion: 'f'.repeat(16) }));
    const binary = path.join(dir, 'stub.cjs');
    fs.writeFileSync(binary, stub, { mode: 0o700 });
    if (mode === 'symlink') fs.symlinkSync(binary, path.join(build, 'link'));
    const calls = path.join(dir, 'calls');
    const output = path.join(dir, 'out');
    const run = spawnSync(process.execPath, ['scripts/bombadil/run.mjs', target,
      '--time-limit', '7s', '--output-path', output], {
      cwd: root, encoding: 'utf8', timeout: 15000, env: {
        ...process.env, MODE: mode, CALLS: calls, BOMBADIL_BIN: binary, BOMBADIL_EXTRA_ARGS: '',
        TKN_WEB_BUILD_DIR: mode === 'absent' ? '' : build, DP_BOMBADIL_PLANTED: planted ? '0' : '1',
      },
    });
    assert.equal(run.status, code, run.stderr + run.stdout);
    assert.equal(fs.existsSync(calls), attempts > 0);
    if (!attempts) return;
    assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'),
      [7, 14].slice(0, attempts).map(n => n + 's:' + Number(planted)));
    const result = JSON.parse(fs.readFileSync(path.join(output, 'verdict.json'), 'utf8'));
    assert.equal(result.code, code);
    assert.equal(result.attempts.length, attempts);
    for (const ref of [result.build_ref, result.fixture_ref, result.spec_ref, result.attempts[0].trace_ref]) {
      assert.match(ref, /^blake3:[0-9a-f]{64}$/);
    }
  });
}
