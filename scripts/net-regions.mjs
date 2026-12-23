// A region retains its one session throughout a transfer. Only the declared
// in-flight effect crosses the boundary and its join consumes both sessions.
function requireNet(condition, detail) {
  if (!condition) throw new Error(detail);
}

export function compileRegions(envelope) {
  const { regions, boundaries = {}, bindings = {}, topology, entryPlaceId } = envelope;
  const places = bindings.places || {};
  const transitions = bindings.transitions || {};
  if (regions === undefined) {
    requireNet(!Object.keys(boundaries).length && !Object.values(places).some(p => p?.boundary || p?.region),
      'Missing region declarations');
    return null;
  }
  const entries = Object.entries(regions);
  const maxMarkings = envelope.maxMarkings ?? (entries.length === 1 ? topology.places.length : undefined);
  const ids = new Set(topology.places.map(p => p.id));
  const channels = Object.entries(boundaries);
  requireNet(entries.length && entries.some(([, id]) => id === entryPlaceId), 'Missing regional entry');
  requireNet(entries.length === 1 || channels.length, 'Missing boundary');
  requireNet(Number.isSafeInteger(maxMarkings) && maxMarkings > 0 && maxMarkings <= 100000, 'Invalid reachability bound');
  for (const [region, entry] of entries) {
    requireNet(ids.has(entry) && places[entry]?.region === region && places[entry].entry === true,
      'Invalid region ' + region);
  }
  for (const { id, initialTokens = 0, capacity } of topology.places) {
    const place = places[id];
    const edge = Object.hasOwn(boundaries, id);
    requireNet(place && place.kind !== 'external' && (edge
      ? place.kind === 'pending' && place.boundary === true && !place.region && !place.deepLinkEntry
      : !place.boundary && Object.hasOwn(regions, place.region)), 'Invalid regional place ' + id);
    const starts = !edge && regions[place.region] === id;
    requireNet(initialTokens === Number(starts) && Boolean(place.entry) === starts, 'Invalid region marking ' + id);
    if (place.kind === 'pending' || place.capacity !== undefined || capacity !== undefined) {
      requireNet(Number.isSafeInteger(place.capacity) && place.capacity > 0 &&
        (capacity === undefined || capacity === place.capacity), 'Invalid capacity ' + id);
    }
  }

  const transfer = new Map();
  const arcs = new Map(topology.transitions.map(t => [t.id, t]));
  for (const [id, { from, to, send, join }] of channels) {
    requireNet(ids.has(id) && from !== to && Object.hasOwn(regions, from) && Object.hasOwn(regions, to),
      'Invalid channel ' + id);
    for (const [name, role, owner, side] of [[send, 'send', from, 'outputs'], [join, 'join', to, 'inputs']]) {
      requireNet(arcs.get(name)?.[side].filter(p => p === id).length === 1 &&
        transitions[name]?.region === owner && !transfer.has(name), 'Missing or duplicate ' + role + ' for ' + id);
      transfer.set(name, { id, role, from, to });
    }
  }
  for (const { id, inputs, outputs } of topology.transitions) {
    const binding = transitions[id];
    const channel = transfer.get(id);
    const owner = binding?.region;
    requireNet(Object.hasOwn(regions, owner) && inputs.includes(binding.fromPlaceId) &&
      outputs.includes(binding.toPlaceId) && places[binding.fromPlaceId]?.region === owner &&
      places[binding.toPlaceId]?.region === owner, 'Misrouted transition ' + id);
    const participants = channel?.role === 'join' ? [channel.from, channel.to] : [owner];
    for (const [side, expected] of [[inputs, 'join'], [outputs, 'send']]) {
      const sessions = side.filter(key => !Object.hasOwn(boundaries, key));
      const effects = side.filter(key => Object.hasOwn(boundaries, key));
      requireNet(sessions.length === participants.length && participants.every(region =>
        sessions.some(key => places[key]?.region === region)), 'Undeclared region crossing ' + id);
      requireNet(channel?.role === expected ? effects.length === 1 && effects[0] === channel.id :
        effects.length === 0, 'Undeclared boundary ' + id);
    }
  }
  return { entries, places, transitions, transfer, channels, maxMarkings };
}

export function seedRegions(model, entry) {
  if (!model) return new Set([entry]);
  const selected = model.places[entry]?.region;
  return new Set(model.entries.map(([region, id]) => region === selected ? entry : id));
}

export function withinBounds(model, marking) {
  if (!model) return true;
  const counts = new Map(model.entries.map(([region]) => [region, 0]));
  for (const [id, value] of Object.entries(marking)) {
    const place = model.places[id];
    if (!place || !Number.isInteger(value) || value < 0 || value > (place.capacity ?? 1)) return false;
    if (!place.boundary) counts.set(place.region, counts.get(place.region) + value);
  }
  return [...counts.values()].every(value => value === 1);
}

// Process the recorded order. Sorting by sequence here could conceal a reordered transfer.
export function verifyInterleaving(model, events) {
  const epochs = new Map();
  const used = new Set();
  const pending = new Map();
  const joins = new Set();
  for (const [i, event] of events.entries()) {
    if (!event || typeof event !== 'object') return i;
    const { region, operationId, epoch, globalSeq, transitionId, fromPlaceId, toPlaceId } = event;
    const binding = model.transitions[transitionId];
    if (!binding || binding.region !== region || !fromPlaceId || !toPlaceId ||
        !Number.isSafeInteger(epoch) || epoch < 1 || globalSeq !== i + 1 ||
        typeof operationId !== 'string' || !operationId.trim()) return i;
    if ((epochs.get(region) ?? epoch) !== epoch) return i;
    epochs.set(region, epoch + Number(binding.newEpoch === true));
    const channel = model.transfer.get(transitionId);
    if (channel?.role === 'join') {
      if (pending.get(operationId) !== channel.id) return i;
      pending.delete(operationId);
      joins.add(channel.id);
    } else {
      if (used.has(operationId)) return i;
      used.add(operationId);
      if (channel) pending.set(operationId, channel.id);
    }
  }
  return pending.size || joins.size !== model.channels.length ? events.length : -1;
}
