// The observer supplies actual browser epochs. The Petri net counts documents
// from one in each region and advances only when a new document takes over.
const digest = /^blake3:[0-9a-f]{64}$/;
const same = (actual, expected) => Array.isArray(actual) && actual.length === expected.length &&
  actual.every((value, index) => value === expected[index]);

export function checkDocuments({ committed, restored, restarted, hidden, reloaded }) {
  const states = [committed, restored, restarted];
  if (states.some(row => !row || !Number.isFinite(row.epoch) || row.epoch <= 0 ||
      row.hydrated !== true || row.focused !== true || row.styled !== true ||
      !digest.test(row.layout) || row.layout !== committed.layout ||
      !row.active || row.active !== committed.active) ||
      !same(committed.shown, [false]) || !same(restored.shown, [false, true]) ||
      !same(restarted.shown, [false]) || !same(hidden, [true]) || !same(reloaded, [false]) ||
      committed.epoch !== restored.epoch || restarted.epoch <= restored.epoch ||
      restarted.navigation !== 'reload') {
    throw new Error('Document history did not recover the committed panel');
  }
  return committed.layout;
}

export function lifecycleTrace(net, documents, consoleEpoch, delivery) {
  const layout = checkDocuments(documents);
  if (!digest.test(delivery) || layout === delivery || !Number.isFinite(consoleEpoch) ||
      consoleEpoch <= documents.restored.epoch || consoleEpoch >= documents.restarted.epoch) throw new Error('Missing console handoff');
  const first = 'workbench/' + documents.committed.epoch;
  const next = 'workbench/' + documents.restarted.epoch;
  const events = [
    ['hydrate_workbench', 1, first],
    ['navigate_away', 1, first + '/leave'],
    ['restore_cache', 1, first + '/restore'],
    ['hydrate_console', 1, 'console/' + consoleEpoch],
    ['reload_workbench', 1, first + '/reload'],
    ['hydrate_workbench', 2, next],
    ['request_focus', 1, delivery],
    ['accept_focus', 2, delivery],
  ].map(([transitionId, epoch, operationId], index) => {
    const { region, fromPlaceId, toPlaceId } = net.bindings.transitions[transitionId];
    return { region, fromPlaceId, toPlaceId, transitionId, epoch, operationId, globalSeq: index + 1 };
  });
  return { traceId: net.netId + '/history', entryPlaceId: 'w_boot', events };
}
