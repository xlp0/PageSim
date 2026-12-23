import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_NET_FILES, loadNetEnvelope, validateNetEnvelope, replayNetTrace } from '../../../scripts/check-net.mjs';
import { readFirings, toNetTraces } from '../../../scripts/bombadil/trace-to-net.mjs';

const file = 'src/net/aft-spa-mpa-dynamics-net.yaml';
const net = () => loadNetEnvelope(file);
const steps = [
  ['console', 'hydrate_console', 'c_boot', 'c_ready', 'boot-console'],
  ['workbench', 'hydrate_workbench', 'w_boot', 'w_ready', 'boot-workbench'],
  ['console', 'request_focus', 'c_ready', 'c_wait', 'focus-1'],
  ['workbench', 'accept_focus', 'w_ready', 'w_focused', 'focus-1'],
];
const events = () => steps.map(([region, transitionId, fromPlaceId, toPlaceId, operationId], i) =>
  ({ region, transitionId, fromPlaceId, toPlaceId, operationId, epoch: 1, globalSeq: i + 1 }));
const trace = () => ({ traceId: 'two-window', entryPlaceId: 'c_boot', events: events() });
const snapshot = (record, i) => ({
  timestamp: 1000, snapshots: [{ name: 'netReport', value: {
    netId: 'aft-spa-mpa-dynamics', nonce: record.region + '-session', path: '/' + record.region,
    records: [{ ...record, seq: Math.floor(i / 2) + 1 }],
  }}],
});
const rows = () => events().map(snapshot);
const read = lines => readFirings(lines.map(row => JSON.stringify(row)).join('\n'));

test('two regional tokens and the capacity-bounded join are reachable', async () => {
  assert.ok(DEFAULT_NET_FILES.includes(file));
  const model = net();
  const check = validateNetEnvelope(model);
  assert.deepEqual(check.violations, []);
  assert.equal(check.sessionWeights.focus_request, 0);
  assert.equal(check.sessionInvariantHolds, true);
  assert.ok(check.enabledTransitions.includes('accept_focus'));
  assert.ok(check.reachableMarkingCount > 2 && check.reachableMarkingCount <= model.maxMarkings);
  const replay = await replayNetTrace(model, trace());
  assert.equal(replay.ok, true, JSON.stringify(replay));
  assert.equal(replay.finalMarking.c_ready, 1);
  assert.equal(replay.finalMarking.w_focused, 1);
  assert.equal(replay.finalMarking.focus_request, 0);
  assert.equal(replay.sessionInvariantHolds, true);
});

test('workbench deep link seeds the other complete region', async () => {
  const model = net();
  const input = trace();
  input.entryPlaceId = 'w_ready';
  input.events.splice(1, 1);
  input.events.forEach((event, i) => { event.globalSeq = i + 1; });
  const replay = await replayNetTrace(model, input);
  assert.equal(replay.ok, true, JSON.stringify(replay));
  assert.equal(replay.finalMarking.c_ready, 1);
  assert.equal(replay.finalMarking.w_focused, 1);
});

const arc = (model, id) => model.topology.transitions.find(row => row.id === id);
for (const [name, breakIt] of Object.entries({
  'two in console, none in workbench': model => {
    model.topology.places.find(p => p.id === 'c_ready').initialTokens = 1;
    model.topology.places.find(p => p.id === 'w_boot').initialTokens = 0;
  },
  'misrouted second token': model => { arc(model, 'accept_focus').outputs[1] = 'c_ready'; },
  'missing capacity': model => { delete model.bindings.places.focus_request.capacity; },
  'exceeded capacity': model => { arc(model, 'request_focus').outputs.push('focus_request'); },
  'missing boundary': model => { delete model.boundaries.focus_request; },
  'missing boundary place': model => { model.topology.places = model.topology.places.filter(p => p.id !== 'focus_request'); },
  'missing receiver': model => { delete model.boundaries.focus_request.join; },
  'no regions': model => { delete model.regions; },
  'bound too small': model => { model.maxMarkings = 2; },
  'unreachable join': model => { arc(model, 'accept_focus').inputs.push('w_boot'); },
  'undeclared cross-window arc': model => {
    arc(model, 'hydrate_console').inputs.push('w_ready');
    arc(model, 'hydrate_console').outputs.push('w_ready');
  },
})) {
  test('reject region model with ' + name, () => {
    const model = net();
    breakIt(model);
    assert.equal(validateNetEnvelope(model).valid, false);
  });
}

for (const [name, mutate] of Object.entries({
  'out of order': list => { [list[0], list[1]] = [list[1], list[0]]; },
  'wrong source': list => { list[3].fromPlaceId = 'c_wait'; },
  'wrong destination': list => { list[3].toPlaceId = 'c_ready'; },
  'no source': list => { delete list[1].fromPlaceId; },
  'no destination': list => { delete list[1].toPlaceId; },
  'wrong region': list => { list[3].region = 'console'; },
  'different operation': list => { list[3].operationId = 'focus-2'; },
  'no epoch': list => { delete list[3].epoch; },
  'stale epoch': list => { list[1].epoch = 2; },
  'missing transfer': list => { list.splice(2); },
  'dangling transfer': list => { list.pop(); },
  'duplicate transfer': list => { list.push({ ...list[3], globalSeq: 5 }); },
})) {
  test('reject interleaving with ' + name, async () => {
    const input = trace();
    mutate(input.events);
    const replay = await replayNetTrace(net(), input);
    assert.equal(replay.ok, false);
    if (name === 'wrong source') assert.equal(replay.reason, 'disabled-transition');
    if (name === 'wrong destination') assert.equal(replay.reason, 'post-place-mismatch');
  });
}

test('nested reports preserve order and deduplicate only unchanged snapshot history', async () => {
  const input = rows();
  const [first, second] = input;
  const traces = toNetTraces(read([first, second, ...input]));
  assert.equal(traces.length, 1);
  assert.deepEqual(traces[0].events, events());
  assert.equal((await replayNetTrace(net(), traces[0])).ok, true);
  const swapped = toNetTraces(read([second, first, ...input.slice(2)]));
  assert.equal((await replayNetTrace(net(), swapped[0])).ok, false);
  const conflict = structuredClone(first);
  conflict.snapshots[0].value.records[0].operationId = 'changed';
  assert.throws(() => read([first, conflict]), /conflict/i);
});

test('a repeated firing inside one report or an inconsistent scope cannot be dropped', () => {
  const first = rows()[0];
  const value = first.snapshots[0].value;
  value.records.push({ ...value.records[0] });
  assert.throws(() => read([first]), /conflicting/);
  value.records.pop();
  value.region = 'workbench';
  assert.throws(() => read([first]), /conflicting/);
  delete value.region;
  value.records[0].netId = 'other';
  assert.throws(() => read([first]), /conflicting/);
});

test('a reachable overflow is rejected even when each individual arc is well formed', () => {
  const model = net();
  model.topology.transitions.push({ id: 'early_retry', inputs: ['c_wait'], outputs: ['c_ready'] });
  model.bindings.transitions.early_retry = { kind: 'recover', fromPlaceId: 'c_wait', toPlaceId: 'c_ready', region: 'console' };
  const result = validateNetEnvelope(model);
  assert.ok(result.violations.some(row => row.rule === 'region-capacity'));
});

test('a malformed event is refused even before firing', async () => {
  const data = trace();
  data.events[0] = null;
  assert.equal((await replayNetTrace(net(), data)).reason, 'invalid-interleaving');
});
