import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  groupTokens, placeReceiptRow, receiptRow, receiptRowFromFile, RECEIPT_ROW_SCHEMA,
} from '../../../tools/node-lab/lib/aft-receipts.mjs';
import { reference, result, windowObservation } from './aft-parity-fixtures.mjs';

test('a passing run becomes one platform row with digest, host, flavour and run id', () => {
  const row = receiptRow(result(reference()));
  assert.equal(row.schema, RECEIPT_ROW_SCHEMA);
  assert.equal(row.platform, 'desktop-macos-arm64');
  assert.equal(row.binary_sha256, 'b'.repeat(64));
  assert.deepEqual(row.host_platform, { platform: 'darwin', arch: 'arm64', release: '25.6.0' });
  assert.equal(row.flavour, 'test');
  assert.equal(row.run_id, '3f2b6c1e-9d4a-4f6b-8e2a-1c0d9e8f7a6b');
  assert.deepEqual(Object.keys(row.observations.windows), ['workbench', 'console']);
  const at = row.observations.windows.console.widths[358];
  assert.equal(at.census.length, 14);
  assert.ok(at.census.every((c) => c.present));
  assert.deepEqual(row.verdict, { checks: 63, passed: 63, failures: [] });
});

test('identical per-width token maps are stored once with the widths they cover', () => {
  const rows = reference();
  const observed = windowObservation('workbench', rows, { patch: {} });
  observed.widths[358].themes['light-clean'].values = { ...observed.widths[358].themes['light-clean'].values, '--mcard-rail-collapsed': '1' };
  const tokens = groupTokens(observed, 'workbench');
  assert.equal(Object.keys(tokens).length, 6);
  assert.deepEqual(tokens['dark-default/workbench'].map((g) => g.widths), [[1440, 768, 358]]);
  assert.deepEqual(tokens['light-clean/workbench'].map((g) => g.widths), [[1440, 768], [358]]);
  assert.deepEqual(tokens['dark-default/workbench'][0].values, rows['dark-default/workbench']);
});

test('the row refuses runs that cannot stand as an L5 platform receipt', () => {
  const rows = reference();
  const cases = [
    [{ ...result(rows), suite: 'native-workbench' }, /not a native-aft-web-desktop-parity/],
    [{ ...result(rows), error: 'Error: boom\n at x' }, /failed before observing: Error: boom$/],
    [{ ...result(rows), survivors: [123] }, /surviving processes/],
    [result(rows, { platform: 'desktop-linux-arm64' }), /does not match host/],
    [result(rows, { host_platform: { platform: 'win32', arch: 'x64' }, platform: 'desktop-windows-x64' }), /does not match host/],
    [result(rows, { flavour: 'release' }), /flavour release/],
    [result(rows, { binary_sha256: 'zz' }), /missing binary digest/],
    [result(rows, { run_id: 'run-1' }), /missing run id/],
    [result(rows, { lane: 'L4' }), /no L5 observation/],
    [result(rows, { windows: { workbench: {} } }), /missing window console/],
  ];
  for (const [input, pattern] of cases) assert.throws(() => receiptRow(input), pattern);
});

test('receiptRowFromFile reads a result.json written by run.mjs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aft-receipts-'));
  try {
    const file = join(dir, 'result.json');
    writeFileSync(file, JSON.stringify(result(reference()), null, 2) + '\n');
    assert.equal((await receiptRowFromFile(file)).platform, 'desktop-macos-arm64');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('placeReceiptRow keeps one run on one platform and never mutates its input', () => {
  const mac = receiptRow(result(reference()));
  const linux = { ...mac, platform: 'desktop-linux-arm64', run_id: '0b1c2d3e-4f50-4617-8829-3a4b5c6d7e8f' };
  const empty = {};
  const one = placeReceiptRow(empty, mac);
  assert.deepEqual(empty, {});
  const both = placeReceiptRow(one, linux);
  assert.deepEqual(Object.keys(both).sort(), ['desktop-linux-arm64', 'desktop-macos-arm64']);
  assert.throws(() => placeReceiptRow(one, { ...linux, run_id: mac.run_id }), /already sealed desktop-macos-arm64/);
  const rerun = { ...mac, run_id: '9a8b7c6d-5e4f-4321-8abc-def012345678' };
  assert.equal(placeReceiptRow(both, rerun)['desktop-macos-arm64'].run_id, rerun.run_id);
});
