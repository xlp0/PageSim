import test from 'node:test';
import assert from 'node:assert/strict';
import { loadNetEnvelope, replayNetTrace } from '../../../scripts/check-net.mjs';
import { checkDocuments, lifecycleTrace } from '../../../js/harness/mpa-history.js';

const net = loadNetEnvelope('src/net/aft-spa-mpa-dynamics-net.yaml');
const key = 'blake3:' + '1'.repeat(64);
const active = 'file';
const document = (epoch, layout, shown = [false]) => ({
  epoch, layout, active, hydrated: true, styled: true, shown, focused: true,
});
const input = () => ({
  committed: document(1, key),
  restored: document(1, key, [false, true]),
  restarted: { ...document(2, key), navigation: 'reload' },
  hidden: [true], reloaded: [false],
});
test('reconciles the restored and reconstructed documents with the committed layout', () => {
  assert.equal(checkDocuments(input()), key);
});
for (const [name, mutate] of Object.entries({
  'no pageshow': x => { x.restored.shown = []; },
  'uncached travel': x => { x.restored.shown[1] = false; },
  'eviction': x => { x.hidden = [false]; },
  'duplicate restore': x => { x.restored.shown.push(true); },
  'new epoch on back': x => { x.restored.epoch++; },
  'reused epoch after reload': x => { x.restarted.epoch = 1; },
  'new document not reloaded': x => { x.restarted.navigation = 'navigate'; },
  'unhydrated content': x => { x.restarted.hydrated = false; },
  'unstyled first frame': x => { x.committed.styled = false; },
  'wrong focused panel': x => { x.restarted.focused = false; },
  'inactive panel': x => { x.restored.active = 'elsewhere'; },
  'missing layout': x => { x.committed.layout = ''; },
  'lost layout': x => { x.restarted.layout = 'blake3:' + '2'.repeat(64); },
  'no unload': x => { x.reloaded = []; },
})) {
  test('rejects ' + name, () => {
    const evidence = input();
    mutate(evidence);
    assert.throws(() => checkDocuments(evidence), /document/i);
  });
}

test('replays both regions and refuses an old document event at the new hydration', async () => {
  const records = lifecycleTrace(net, input(), 1.5, 'blake3:' + '2'.repeat(64));
  assert.equal(records.events.length, 8);
  const result = await replayNetTrace(net, records);
  assert.equal(result.ok, true, result.message);
  assert.equal(result.finalMarking.w_focused, 1);
  records.events[5].epoch = 1;
  const stale = await replayNetTrace(net, records);
  assert.equal(stale.ok, false);
  assert.equal(stale.failedEventIndex, 5);
});
