import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as runner from '../../scripts/stageshow/run.mjs';

const unresolved = { outcome: 'unresolved', origin: 'toolchain', retryable: true, exitCode: 2 };

for (const strict of [false, true]) {
  test(`incomplete StageShow sweep retains exit 2 (strict=${strict})`, async (t) => {
    const server = createServer((_, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><body data-page-state="ready"></body>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const outputDir = mkdtempSync(join(tmpdir(), 'aft-stage-'));
    t.after(() => { server.close(); rmSync(outputDir, { recursive: true, force: true }); });
    const baseURL = 'http://127.0.0.1:' + server.address().port;
    const result = await runner.runSweep({ strict, routes: ['/empty'], widths: [390], delay: 30, baseURL, outputDir });
    const summary = JSON.parse(readFileSync(join(outputDir, 'summary.json'), 'utf8'));
    assert.equal(summary.results[0].status, 'inconclusive');
    assert.equal(result, 2);
    assert.deepEqual(summary.result, unresolved);
  });
}

test('an incomplete visit takes precedence over findings without hiding strict failures', () => {
  const findings = { status: 'issues', findingsCount: 1, exitCode: 1 };
  const incomplete = { status: 'inconclusive', errorsCount: 1, controlsChecked: 2, exitCode: 2 };
  assert.deepEqual(runner.sweepResult([findings, incomplete], true), unresolved);
  assert.equal(runner.sweepResult([findings], true).exitCode, 1);
  assert.equal(runner.sweepResult([findings], false).exitCode, 0);
  assert.equal(runner.sweepResult([findings], false).outcome, 'failed');
  assert.deepEqual(runner.sweepResult([], false), unresolved);
});
