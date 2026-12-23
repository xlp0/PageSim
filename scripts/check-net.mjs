import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import {
  parsePetriNetYaml,
  IncidenceMatrix,
  ColoredPetriVM
} from 'clm-kernel/petri';
import { MCardCollection, MemoryBackend } from 'clm-kernel/store';
import { compileRegions, seedRegions, verifyInterleaving, withinBounds } from './net-regions.mjs';
import { findTraceFilesDeep, readFirings, toNetTraces } from './bombadil/trace-to-net.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(SCRIPT_DIR, '..');

export const NET_ENVELOPE_SCHEMA = 'urn:gqc:net-envelope:v1';
export const DEFAULT_NET_FILES = [
  'src/net/workbench-net.yaml',
  'src/net/composed-app-net.yaml',
  'tests/fixtures/spa-test-target.graph.json',
  'src/net/aft-spa-mpa-dynamics-net.yaml'
];

export const ALLOWED_PLACE_KINDS = new Set([
  'page',
  'view',
  'pending',
  'error',
  'external'
]);

export const SESSION_PLACE_KINDS = new Set([
  'page',
  'view',
  'pending',
  'error'
]);

export const ALLOWED_TRANSITION_KINDS = new Set([
  'link',
  'redirect',
  'client-route',
  'server-call-request',
  'server-call-ok',
  'server-call-fail',
  'recover',
  'open-external'
]);

export const ALLOWED_MIGRATION_STATES = new Set([
  'legacy-static',
  'astro-wrapped',
  'astro-islands'
]);

function parseSprintRank(sprintId) {
  const match = /^SPRINT-GQC-(\d+)([A-Z]?)$/.exec(String(sprintId || '').trim());
  if (!match) return null;
  const major = Number(match[1]);
  const suffix = match[2] ? match[2].charCodeAt(0) : 0;
  return major * 100 + suffix;
}

export function isExceptionActive(exception, currentSprint = 'SPRINT-GQC-07') {
  if (!exception || typeof exception !== 'object') return false;
  if (typeof exception.owner !== 'string' || !exception.owner.trim()) return false;
  if (typeof exception.reason !== 'string' || !exception.reason.trim()) return false;
  if (typeof exception.expiresSprint !== 'string' || !exception.expiresSprint.trim()) return false;
  const nowRank = parseSprintRank(currentSprint);
  const expRank = parseSprintRank(exception.expiresSprint);
  if (nowRank === null || expRank === null) return false;
  return nowRank < expRank;
}

export function loadNetEnvelope(filePath) {
  const fullPath = path.isAbsolute(filePath) ? filePath : path.join(ROOT_DIR, filePath);
  const raw = fs.readFileSync(fullPath, 'utf8');
  if (fullPath.endsWith('.yaml') || fullPath.endsWith('.yml')) {
    return yaml.load(raw);
  }
  return JSON.parse(raw);
}

function sortedJoin(arr) {
  return [...arr].sort().join('\u0000');
}

function buildSessionWeightMap(places, placeBindings) {
  const weights = {};
  for (const place of places) {
    const kind = placeBindings[place.id]?.kind;
    weights[place.id] = kind === 'external' || placeBindings[place.id]?.boundary ? 0 : 1;
  }
  return weights;
}

function computeReachability(parsedTopology, entryPlaceId, placeBindings, model, fail) {
  // Include the bounded channel marking in the visited key, even though it has weight zero.
  const sessionPlaceIds = parsedTopology.places
    .map((p) => p.id)
    .filter((id) => placeBindings[id]?.kind !== 'external');
  const sessionPlaceSet = new Set(sessionPlaceIds);

  const serializeMarking = (marking) =>
    sessionPlaceIds.map((id) => `${id}:${marking[id] || 0}`).join('|');

  const makeSeedMarking = (seedPlaceId) => {
    const m = {};
    const seeds = seedRegions(model, seedPlaceId);
    for (const id of sessionPlaceIds) {
      m[id] = Number(seeds.has(id));
    }
    return m;
  };

  const seedPlaceIds = new Set([entryPlaceId]);
  for (const [placeId, binding] of Object.entries(placeBindings)) {
    if (binding?.deepLinkEntry === true && sessionPlaceSet.has(placeId)) {
      seedPlaceIds.add(placeId);
    }
  }

  const visitedMarkings = new Map();
  const queue = [];
  const reachedPlaces = new Set();
  const enabledTransitions = new Set();

  for (const seedId of seedPlaceIds) {
    if (!sessionPlaceSet.has(seedId)) continue;
    const seedMarking = makeSeedMarking(seedId);
    const key = serializeMarking(seedMarking);
    if (!visitedMarkings.has(key)) {
      visitedMarkings.set(key, seedMarking);
      queue.push(seedMarking);
    }
  }

  const limit = model?.maxMarkings ?? Infinity;
  while (queue.length > 0) {
    if (visitedMarkings.size > limit) {
      fail(entryPlaceId, 'reachability-bound', 'Reachable marking limit exceeded');
      break;
    }
    const current = queue.shift();
    for (const id of sessionPlaceIds) {
      if ((current[id] || 0) > 0) reachedPlaces.add(id);
    }

    for (const transition of parsedTopology.transitions) {
      const inputCounts = {};
      for (const inId of transition.inputs) {
        if (!sessionPlaceSet.has(inId)) continue;
        inputCounts[inId] = (inputCounts[inId] || 0) + 1;
      }
      const isEnabled = Object.entries(inputCounts).every(
        ([inId, needed]) => (current[inId] || 0) >= needed
      );
      if (!isEnabled) continue;

      enabledTransitions.add(transition.id);
      const next = { ...current };
      for (const [inId, needed] of Object.entries(inputCounts)) {
        next[inId] -= needed;
      }
      for (const outId of transition.outputs) {
        if (sessionPlaceSet.has(outId)) {
          next[outId] = (next[outId] || 0) + 1;
        } else {
          reachedPlaces.add(outId);
        }
      }

      const totalSessionTokens = sessionPlaceIds.reduce((acc, id) =>
        acc + (placeBindings[id]?.boundary ? 0 : next[id] || 0), 0);
      if (model && !withinBounds(model, next)) {
        fail(transition.id, 'region-capacity', 'Regional session or effect capacity violated');
        continue;
      }
      if (totalSessionTokens <= (model?.entries.length ?? 1)) {
        const key = serializeMarking(next);
        if (!visitedMarkings.has(key)) {
          visitedMarkings.set(key, next);
          queue.push(next);
        }
      }
    }
  }

  return {
    reachedPlaces,
    enabledTransitions,
    reachableMarkingCount: visitedMarkings.size
  };
}

export function validateNetEnvelope(
  envelope,
  { filePath = '<memory>', currentSprint = 'SPRINT-GQC-02A' } = {}
) {
  const violations = [];
  const fail = (id, rule, message) => {
    violations.push({ file: filePath, id, rule, message });
  };

  if (!envelope || typeof envelope !== 'object') {
    fail('envelope', 'envelope-schema-mismatch', 'Envelope must be a non-null object');
    return { valid: false, violations, parsedTopology: null, sessionInvariantHolds: false };
  }

  if (envelope.schema !== NET_ENVELOPE_SCHEMA) {
    fail(
      envelope.netId || 'envelope',
      'envelope-schema-mismatch',
      `Expected schema "${NET_ENVELOPE_SCHEMA}", got "${envelope.schema}"`
    );
  }

  const rawPlaces = Array.isArray(envelope.topology?.places) ? envelope.topology.places : [];
  const rawTransitions = Array.isArray(envelope.topology?.transitions)
    ? envelope.topology.transitions
    : [];
  const placeBindings = envelope.bindings?.places || {};
  const transitionBindings = envelope.bindings?.transitions || {};

  const seenPlaceIds = new Set();
  for (const place of rawPlaces) {
    if (seenPlaceIds.has(place.id)) {
      fail(place.id, 'duplicate-place-id', `Duplicate Place ID "${place.id}" in topology`);
    }
    seenPlaceIds.add(place.id);
  }

  const seenTransitionIds = new Set();
  for (const transition of rawTransitions) {
    if (seenTransitionIds.has(transition.id)) {
      fail(
        transition.id,
        'duplicate-transition-id',
        `Duplicate Transition ID "${transition.id}" in topology`
      );
    }
    seenTransitionIds.add(transition.id);

    if (transition.binding !== undefined) {
      fail(
        transition.id,
        'forbidden-transition-binding',
        `Transition "${transition.id}" must not set TransitionDef.binding inside topology`
      );
    }
  }

  let parsedTopology = null;
  try {
    parsedTopology = parsePetriNetYaml(yaml.dump(envelope.topology));
  } catch (err) {
    fail(
      envelope.netId || 'topology',
      'kernel-parse-error',
      err instanceof Error ? err.message : String(err)
    );
    return { valid: false, violations, parsedTopology: null, sessionInvariantHolds: false };
  }

  if (!seenPlaceIds.has(envelope.entryPlaceId)) {
    fail(
      String(envelope.entryPlaceId || 'entryPlaceId'),
      'dangling-binding',
      `entryPlaceId "${envelope.entryPlaceId}" is not declared in topology.places`
    );
  }

  for (const place of rawPlaces) {
    if (!Object.prototype.hasOwnProperty.call(placeBindings, place.id)) {
      fail(place.id, 'missing-binding', `Place "${place.id}" has no entry in bindings.places`);
    }
  }

  for (const boundPlaceId of Object.keys(placeBindings)) {
    if (!seenPlaceIds.has(boundPlaceId)) {
      fail(
        boundPlaceId,
        'dangling-binding',
        `bindings.places entry "${boundPlaceId}" is not declared in topology.places`
      );
    }
  }

  for (const transition of rawTransitions) {
    if (!Object.prototype.hasOwnProperty.call(transitionBindings, transition.id)) {
      fail(
        transition.id,
        'missing-binding',
        `Transition "${transition.id}" has no entry in bindings.transitions`
      );
    }
  }

  for (const boundTransitionId of Object.keys(transitionBindings)) {
    if (!seenTransitionIds.has(boundTransitionId)) {
      fail(
        boundTransitionId,
        'dangling-binding',
        `bindings.transitions entry "${boundTransitionId}" is not declared in topology.transitions`
      );
    }
  }

  // The page-state contract reports the binding's places at runtime, and replays fire the
  // topology, so the two must name the same arc (BPV-07 found one that drifted).
  for (const transition of rawTransitions) {
    const binding = transitionBindings[transition.id];
    if (!binding) continue;
    const inputs = Array.isArray(transition.inputs) ? transition.inputs : [];
    const outputs = Array.isArray(transition.outputs) ? transition.outputs : [];
    if (binding.fromPlaceId && !inputs.includes(binding.fromPlaceId)) {
      fail(
        transition.id,
        'binding-topology-mismatch',
        `Transition "${transition.id}" binding fromPlaceId "${binding.fromPlaceId}" is not a topology input (${inputs.join(', ')})`
      );
    }
    if (binding.toPlaceId && !outputs.includes(binding.toPlaceId)) {
      fail(
        transition.id,
        'binding-topology-mismatch',
        `Transition "${transition.id}" binding toPlaceId "${binding.toPlaceId}" is not a topology output (${outputs.join(', ')})`
      );
    }
  }

  const pageRoutes = new Map();
  for (const [placeId, binding] of Object.entries(placeBindings)) {
    if (!seenPlaceIds.has(placeId)) continue;
    if (!binding || !ALLOWED_PLACE_KINDS.has(binding.kind)) {
      fail(
        placeId,
        'missing-place-kind',
        `Place "${placeId}" must declare a valid kind in bindings.places`
      );
      continue;
    }

    if (typeof binding.route !== 'string' || !binding.route.trim()) {
      fail(placeId, 'conflated-place-identifiers', `Place "${placeId}" is missing route`);
    }
    if (typeof binding.routeHandle !== 'string' || !binding.routeHandle.trim()) {
      fail(placeId, 'conflated-place-identifiers', `Place "${placeId}" is missing routeHandle`);
    }
    if (binding.clmTypeUri !== undefined && binding.clmTypeUri !== null) {
      if (
        typeof binding.clmTypeUri !== 'string' ||
        !binding.clmTypeUri.startsWith('clm://type/') ||
        binding.clmTypeUri === placeId ||
        binding.clmTypeUri === binding.route ||
        binding.clmTypeUri === binding.routeHandle
      ) {
        fail(
          placeId,
          'conflated-place-identifiers',
          `Place "${placeId}" clmTypeUri "${binding.clmTypeUri}" must start with clm://type/ and stay separate from routeHandle and Place ID`
        );
      }
    }
    if (binding.mcardHash !== undefined && binding.mcardHash !== null) {
      if (
        binding.mcardHash === placeId ||
        binding.mcardHash === binding.route ||
        binding.mcardHash === binding.routeHandle ||
        binding.mcardHash === binding.clmTypeUri
      ) {
        fail(
          placeId,
          'conflated-place-identifiers',
          `Place "${placeId}" mcardHash must stay separate from Place ID, route, routeHandle, and clmTypeUri`
        );
      }
    }

    if (binding.kind === 'page') {
      if (!ALLOWED_MIGRATION_STATES.has(binding.migrationState)) {
        fail(
          placeId,
          'conflated-place-identifiers',
          `Page Place "${placeId}" must declare migrationState as legacy-static, astro-wrapped, or astro-islands`
        );
      }
      if (binding.route) {
        const prev = pageRoutes.get(binding.route);
        if (prev) {
          fail(
            placeId,
            'duplicate-page-route',
            `Page Place "${placeId}" duplicates route "${binding.route}" already owned by "${prev}"`
          );
        } else {
          pageRoutes.set(binding.route, placeId);
        }
      }
    }
  }

  for (const transition of parsedTopology.transitions) {
    const binding = transitionBindings[transition.id];
    if (!binding || !ALLOWED_TRANSITION_KINDS.has(binding.kind)) {
      fail(
        transition.id,
        'missing-transition-kind',
        `Transition "${transition.id}" must declare a valid kind in bindings.transitions`
      );
      continue;
    }

    if (
      transition.inputs.length > 0 &&
      transition.inputs.length === transition.outputs.length &&
      sortedJoin(transition.inputs) === sortedJoin(transition.outputs)
    ) {
      fail(
        transition.id,
        'self-loop-transition',
        `Transition "${transition.id}" is a self-loop whose incidence column vanishes`
      );
    }

    if (binding.kind === 'server-call-request') {
      const pendingId = transition.outputs[0];
      const pendingBinding = placeBindings[pendingId];
      if (!pendingId || pendingBinding?.kind !== 'pending' || transition.outputs.length !== 1) {
        fail(
          transition.id,
          'unmatched-server-call-pending',
          `server-call-request "${transition.id}" must target a single pending Place`
        );
      } else {
        const resultTransitions = parsedTopology.transitions.filter((candidate) => {
          const cKind = transitionBindings[candidate.id]?.kind;
          return (
            candidate.inputs.includes(pendingId) &&
            (cKind === 'server-call-ok' || cKind === 'server-call-fail')
          );
        });
        if (resultTransitions.length === 0) {
          fail(
            pendingId,
            'unmatched-server-call-pending',
            `Pending Place "${pendingId}" from "${transition.id}" has no server-call-ok or server-call-fail Transition`
          );
        }
      }
    }
  }

  let model;
  try {
    model = compileRegions(envelope);
  } catch (err) {
    fail(envelope.netId, 'invalid-regions', err.message);
    return { valid: false, violations, parsedTopology, sessionInvariantHolds: false };
  }
  const regionCount = model?.entries.length ?? 1;
  const sessionWeights = buildSessionWeightMap(parsedTopology.places, placeBindings);
  const initialMarking = {};
  let initialSessionTokens = 0;
  for (const place of parsedTopology.places) {
    const count = Number(place.initialTokens || 0);
    initialMarking[place.id] = count;
    if (sessionWeights[place.id] === 1) {
      initialSessionTokens += count;
    }
  }

  if (
    initialSessionTokens !== regionCount || !withinBounds(model, initialMarking) ||
    initialMarking[envelope.entryPlaceId] !== 1 ||
    placeBindings[envelope.entryPlaceId]?.entry !== true
  ) {
    fail(
      envelope.entryPlaceId || 'entryPlaceId',
      'invalid-entry-marking',
      `Entry marking must hold ${regionCount} session token in entryPlaceId "${envelope.entryPlaceId}" (found total=${initialSessionTokens})`
    );
  }

  const matrix = IncidenceMatrix.fromTopology(parsedTopology);
  let allColumnsConserveSession = true;
  for (let col = 0; col < matrix.transitions.length; col += 1) {
    let dot = 0;
    for (let row = 0; row < matrix.places.length; row += 1) {
      const placeId = matrix.places[row];
      dot += (sessionWeights[placeId] || 0) * matrix.d[row][col];
    }
    if (dot !== 0) {
      allColumnsConserveSession = false;
      fail(
        matrix.transitions[col],
        'broken-session-p-invariant',
        `Transition "${matrix.transitions[col]}" violates y^T * D = 0 with delta=${dot}`
      );
    }
  }

  const initialInvariantOk = matrix.verifyPInvariant(initialMarking, sessionWeights, regionCount);
  const sessionInvariantHolds = allColumnsConserveSession && initialInvariantOk;
  if (!initialInvariantOk && initialSessionTokens === regionCount) {
    fail(
      envelope.entryPlaceId || 'entryPlaceId',
      'broken-session-p-invariant',
      'Initial marking failed IncidenceMatrix.verifyPInvariant(..., ' + regionCount + ')'
    );
  }

  const reachability = computeReachability(parsedTopology, envelope.entryPlaceId, placeBindings, model, fail);
  for (const [id, { join }] of model?.channels ?? []) {
    if (!reachability.enabledTransitions.has(join)) fail(id, 'unreachable-boundary', 'Unreachable join ' + join);
  }

  for (const place of parsedTopology.places) {
    const binding = placeBindings[place.id];
    if (!binding) continue;
    if (binding.kind === 'page' && !reachability.reachedPlaces.has(place.id)) {
      if (!isExceptionActive(binding.exception, currentSprint)) {
        fail(
          place.id,
          'unreachable-page-place',
          `Page Place "${place.id}" is unreachable from entryPlaceId and all deepLinkEntry Places`
        );
      }
    }
  }

  const navLinkBindings = Object.values(transitionBindings).filter(
    (binding) => binding && (binding.kind === 'link' || binding.kind === 'redirect')
  );
  for (const place of parsedTopology.places) {
    const binding = placeBindings[place.id];
    if (!binding || binding.kind !== 'page') continue;
    const hasTerminalReason =
      typeof binding.terminalReason === 'string' && binding.terminalReason.trim().length > 0;
    if (hasTerminalReason || isExceptionActive(binding.exception, currentSprint)) continue;
    const hasIn = navLinkBindings.some((tb) => tb.toPlaceId === place.id);
    const hasOut = navLinkBindings.some((tb) => tb.fromPlaceId === place.id);
    if (!hasIn || !hasOut) {
      fail(
        place.id,
        'page-place-without-link',
        `Page Place "${place.id}" is missing a declared ${!hasIn ? 'inbound' : 'outbound'} link or redirect Transition`
      );
    }
  }

  for (const transition of parsedTopology.transitions) {
    const binding = transitionBindings[transition.id];
    if (!reachability.enabledTransitions.has(transition.id)) {
      if (!isExceptionActive(binding?.exception, currentSprint)) {
        fail(
          transition.id,
          'never-enabled-transition',
          `Transition "${transition.id}" is never enabled in any reachable ${regionCount}-safe session marking`
        );
      }
    }
  }

  return {
    valid: violations.length === 0,
    violations,
    parsedTopology,
    matrix,
    sessionWeights,
    sessionInvariantHolds,
    reachableMarkingCount: reachability.reachableMarkingCount,
    reachedPlaces: [...reachability.reachedPlaces],
    enabledTransitions: [...reachability.enabledTransitions]
  };
}

export function extractMountedExpressEndpoints(rootDir = ROOT_DIR) {
  const endpoints = [];
  const wsServerText = fs.readFileSync(path.join(rootDir, 'ws-server.js'), 'utf8');
  for (const match of wsServerText.matchAll(/app\.(get|post|put|delete)\(\s*['"]([^'"]+)['"]/g)) {
    endpoints.push({
      httpMethod: match[1].toUpperCase(),
      httpPath: match[2],
      source: 'ws-server.js'
    });
  }
  if (/new WebSocketServer/.test(wsServerText) && /\/ws\//.test(wsServerText)) {
    endpoints.push({
      httpMethod: 'WS',
      httpPath: '/ws/',
      source: 'ws-server.js'
    });
  }

  const routerMounts = [
    { prefix: '/api/test-runs', relFile: 'server/test-run-api.mjs' },
    { prefix: '/api/clm', relFile: 'routes/clm.js' },
    { prefix: '/api/mcard', relFile: 'server/mcard-api.mjs' }
  ];

  for (const mount of routerMounts) {
    const src = fs.readFileSync(path.join(rootDir, mount.relFile), 'utf8');
    for (const match of src.matchAll(/router\.(get|post|put|delete)\(\s*['"]([^'"]+)['"]/g)) {
      const sub = match[2];
      const fullPath = sub === '/' ? mount.prefix : `${mount.prefix}${sub}`;
      endpoints.push({
        httpMethod: match[1].toUpperCase(),
        httpPath: fullPath,
        source: mount.relFile
      });
    }
  }

  return endpoints;
}

export function validateExpressEndpointCoverage(envelope, rootDir = ROOT_DIR) {
  const violations = [];
  const mounted = extractMountedExpressEndpoints(rootDir);
  const boundKeys = new Set();
  for (const binding of Object.values(envelope.bindings?.transitions || {})) {
    if (binding?.kind === 'server-call-request' && binding.httpMethod && binding.httpPath) {
      boundKeys.add(`${binding.httpMethod.toUpperCase()} ${binding.httpPath}`);
    }
  }

  const nonUiKeys = new Set();
  for (const item of envelope.bindings?.nonUiEndpoints || []) {
    const key = `${String(item.httpMethod || '').toUpperCase()} ${item.httpPath}`;
    if (item.status !== 'not-ui-reachable' || !item.owner || !item.reason) {
      violations.push({
        file: 'src/net/workbench-net.yaml',
        id: key,
        rule: 'invalid-non-ui-endpoint',
        message: `nonUiEndpoints entry "${key}" must set status=not-ui-reachable, owner, and reason`
      });
    }
    if (boundKeys.has(key)) {
      violations.push({
        file: 'src/net/workbench-net.yaml',
        id: key,
        rule: 'conflicting-endpoint-classification',
        message: `Endpoint "${key}" is both bound to a Transition and marked not-ui-reachable`
      });
    }
    nonUiKeys.add(key);
  }

  for (const ep of mounted) {
    const key = `${ep.httpMethod} ${ep.httpPath}`;
    if (!boundKeys.has(key) && !nonUiKeys.has(key)) {
      violations.push({
        file: ep.source,
        id: key,
        rule: 'unaccounted-express-endpoint',
        message: `Mounted Express endpoint "${key}" is neither bound to a Transition nor marked not-ui-reachable`
      });
    }
  }

  return {
    valid: violations.length === 0,
    mountedCount: mounted.length,
    boundCount: boundKeys.size,
    nonUiCount: nonUiKeys.size,
    violations
  };
}

export async function replayNetTrace(envelope, trace) {
  const traceId = trace?.traceId || 'unnamed-trace';
  const entryPlaceId = trace?.entryPlaceId;
  const events = Array.isArray(trace?.events) ? trace.events : [];
  const placeBindings = envelope?.bindings?.places || {};
  const transitionBindings = envelope?.bindings?.transitions || {};

  if (!entryPlaceId && events.length > 0 && events[0]?.unmapped === true) {
    return {
      ok: false,
      traceId,
      failedEventIndex: 0,
      transitionId: null,
      unmappedUrl: events[0].url || null,
      reason: 'undeclared-transition',
      message: `Trace "${traceId}" event 0 references undeclared unmapped URL "${events[0].url}"`
    };
  }

  const entryBinding = placeBindings[entryPlaceId];
  const isValidEntry =
    Boolean(entryBinding) &&
    (entryPlaceId === envelope.entryPlaceId || entryBinding.deepLinkEntry === true ||
      Object.values(envelope.regions ?? {}).includes(entryPlaceId));

  if (!isValidEntry) {
    return {
      ok: false,
      traceId,
      failedEventIndex: -1,
      transitionId: null,
      reason: 'invalid-trace-entry-place',
      message: `Trace "${traceId}" entryPlaceId "${entryPlaceId}" is neither net entryPlaceId nor a declared deepLinkEntry Place`
    };
  }

  let model;
  try {
    model = compileRegions(envelope);
  } catch (error) {
    return { ok: false, traceId, failedEventIndex: -1, reason: 'invalid-regions', message: error.message };
  }
  const regionCount = model?.entries.length ?? 1;
  if (model) {
    const index = verifyInterleaving(model, events);
    if (index !== -1) {
      return { ok: false, traceId, failedEventIndex: index, transitionId: events[index]?.transitionId,
        reason: 'invalid-interleaving', message: 'Out of sequence or incomplete regional transfer' };
    }
  }
  const seeds = seedRegions(model, entryPlaceId);
  const seededRawTopology = structuredClone(envelope.topology);
  for (const place of seededRawTopology.places) {
    place.initialTokens = Number(seeds.has(place.id));
  }

  const seededTopology = parsePetriNetYaml(yaml.dump(seededRawTopology));
  const sessionWeights = buildSessionWeightMap(seededTopology.places, placeBindings);
  const vm = new ColoredPetriVM(seededTopology, new MCardCollection(new MemoryBackend()));

  const resolveActiveSessionPlace = (marking, region) => {
    const holders = Object.entries(marking)
      .filter(([placeId, count]) => sessionWeights[placeId] === 1 && count > 0 &&
        (!model || placeBindings[placeId].region === region))
      .map(([placeId]) => placeId);
    return holders.length === 1 ? holders[0] : null;
  };

  const firedTransitionIds = [];
  for (let idx = 0; idx < events.length; idx += 1) {
    const event = events[idx];
    const transitionId = event?.transitionId || null;

    if (event?.unmapped === true || !transitionId || !transitionBindings[transitionId]) {
      const detail = event?.url ? `unmapped URL "${event.url}"` : `Transition "${transitionId}"`;
      return {
        ok: false,
        traceId,
        failedEventIndex: idx,
        transitionId,
        unmappedUrl: event?.url || null,
        reason: 'undeclared-transition',
        message: `Trace "${traceId}" event ${idx} references undeclared ${detail}`
      };
    }

    const currentSessionPlace = resolveActiveSessionPlace(vm.getMarking(), event.region);
    if (event.fromPlaceId && (model || currentSessionPlace) && event.fromPlaceId !== currentSessionPlace) {
      return {
        ok: false,
        traceId,
        failedEventIndex: idx,
        transitionId,
        reason: 'disabled-transition',
        message: `Trace "${traceId}" event ${idx} expected fromPlaceId "${event.fromPlaceId}" while session token is in "${currentSessionPlace}" for "${transitionId}"`
      };
    }

    let firingRecord;
    try {
      firingRecord = await vm.fireTransition(transitionId);
    } catch (err) {
      return {
        ok: false,
        traceId,
        failedEventIndex: idx,
        transitionId,
        reason: 'disabled-transition',
        message: err instanceof Error ? err.message : String(err)
      };
    }

    firedTransitionIds.push(transitionId);
    const invariantOk = vm.matrix.verifyPInvariant(firingRecord.postMarking, sessionWeights, regionCount) &&
      withinBounds(model, firingRecord.postMarking);
    if (!invariantOk) {
      return {
        ok: false,
        traceId,
        failedEventIndex: idx,
        transitionId,
        reason: 'broken-session-p-invariant',
        message: `Trace "${traceId}" event ${idx} broke session P-invariant after firing "${transitionId}"`
      };
    }

    const nextSessionPlace = resolveActiveSessionPlace(firingRecord.postMarking, event.region);
    if (event.toPlaceId && (model || nextSessionPlace) && event.toPlaceId !== nextSessionPlace) {
      return {
        ok: false,
        traceId,
        failedEventIndex: idx,
        transitionId,
        reason: 'post-place-mismatch',
        message: `Trace "${traceId}" event ${idx} landed in "${nextSessionPlace}", expected "${event.toPlaceId}"`
      };
    }
  }

  const finalMarking = vm.getMarking();
  const finalPlaceId = resolveActiveSessionPlace(finalMarking, entryBinding.region);
  const sessionInvariantHolds = vm.matrix.verifyPInvariant(finalMarking, sessionWeights, regionCount) &&
    withinBounds(model, finalMarking);
  if (model && (!sessionInvariantHolds || model.channels.some(([id]) => finalMarking[id] !== 0))) {
    return { ok: false, traceId, failedEventIndex: events.length,
      reason: 'unsettled-boundary', message: 'Unsettled regional transfer' };
  }

  return {
    ok: true,
    traceId,
    entryPlaceId,
    finalPlaceId,
    finalMarking,
    firedTransitionIds,
    stepCount: firedTransitionIds.length,
    sessionInvariantHolds
  };
}

export function computeTransitionCoverage(
  envelope,
  { guiCoverage = null, replayedTraces = [] } = {}
) {
  const declaredIds = (envelope?.topology?.transitions || []).map((t) => t.id);
  const declaredSet = new Set(declaredIds);
  const firedSet = new Set();
  const assertedSet = new Set();

  if (guiCoverage && Array.isArray(guiCoverage.journeys)) {
    for (const journey of guiCoverage.journeys) {
      if (journey.status !== 'covered') continue;
      for (const tid of journey.firing_sequence || []) {
        if (declaredSet.has(tid)) {
          firedSet.add(tid);
          assertedSet.add(tid);
        }
      }
      for (const tid of journey.workbenchTransitionIds || []) {
        if (declaredSet.has(tid)) {
          firedSet.add(tid);
          assertedSet.add(tid);
        }
      }
    }
  }

  for (const trace of replayedTraces) {
    const ids = Array.isArray(trace?.firedTransitionIds)
      ? trace.firedTransitionIds
      : (trace?.events || []).map((e) => e.transitionId);
    for (const tid of ids) {
      if (declaredSet.has(tid)) {
        firedSet.add(tid);
        if (trace?.asserted !== false) {
          assertedSet.add(tid);
        }
      }
    }
  }

  const declared = declaredIds.length;
  const fired = firedSet.size;
  const asserted = assertedSet.size;
  const ratio = declared === 0 ? 1 : Number((asserted / declared).toFixed(4));
  // BPV-D11: explored coverage never counts as asserted. Asserted, explored-only and
  // never-fired partition the declared transitions.
  const exploredOnlyTransitionIds = declaredIds.filter((id) => firedSet.has(id) && !assertedSet.has(id)).sort();
  const neverFiredTransitionIds = declaredIds.filter((id) => !firedSet.has(id)).sort();

  return {
    netId: envelope.netId,
    declared,
    fired,
    asserted,
    exploredOnly: exploredOnlyTransitionIds.length,
    neverFired: neverFiredTransitionIds.length,
    coverageRatio: ratio,
    policy: 'ADVISORY',
    blocking: false,
    firedTransitionIds: [...firedSet].sort(),
    assertedTransitionIds: [...assertedSet].sort(),
    exploredOnlyTransitionIds,
    neverFiredTransitionIds,
    uncoveredTransitionIds: declaredIds.filter((id) => !assertedSet.has(id))
  };
}

// Replays Bombadil exploration traces (scripts/bombadil/trace-to-net.mjs) against one net.
// Every replay is marked `asserted: false` (BPV-D11). A trace the net rejects is reported
// and contributes nothing to coverage.
export async function replayBombadilTraces(envelope, traces) {
  const replayed = [];
  const failures = [];
  for (const trace of traces) {
    const result = await replayNetTrace(envelope, trace);
    if (result.ok) {
      replayed.push({ ...result, asserted: false });
    } else {
      failures.push({ traceId: trace.traceId, reason: result.reason, message: result.message });
    }
  }
  return { replayed, failures };
}

// Older traces carry no netId on their firings. Those go to the one net that declares
// the transition, so they can still be replayed.
function loadBombadilTraces(traceRoot, envelopes) {
  const files = findTraceFilesDeep(traceRoot, { excludeCanary: true });
  const resolveNetId = (firing) =>
    firing.netId ??
    envelopes.find((envelope) => envelope.bindings?.transitions?.[firing.transitionId])?.netId ??
    null;
  const traces = files.flatMap((file) =>
    toNetTraces(readFirings(fs.readFileSync(file, 'utf8'), { source: file }), { resolveNetId, source: file })
  );
  return { files, traces };
}

export function formatNetCoverageMarkdown(entries) {
  const lines = [
    '### Layer 1 site net and Transition coverage summary',
    '',
    '- Policy status is ADVISORY until TEA and Product Manager approve a blocking floor in SPRINT-GQC-06.',
    '',
    '- Explored only counts transitions that Bombadil exploration fired and no asserted spec covers (BPV-D11). They never count toward Coverage.',
    '',
    '| Net ID | File | Places | Declared | Fired | Asserted | Explored only | Never fired | Coverage | Policy |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
  ];

  for (const entry of entries) {
    const c = entry.coverage;
    const pct = `${(c.coverageRatio * 100).toFixed(1)}%`;
    lines.push(
      `| ${c.netId} | ${entry.filePath} | ${entry.placeCount} | ${c.declared} | ${c.fired} | ${c.asserted} | ${c.exploredOnly} | ${c.neverFired} | ${pct} | ${c.policy} |`
    );
  }

  return lines.join('\n');
}

function parseCliArgs(argv) {
  const at = argv.indexOf('--bombadil-traces');
  const traceRoot = at >= 0 ? argv[at + 1] : null;
  if (at >= 0 && (!traceRoot || traceRoot.startsWith('--'))) {
    throw new Error('--bombadil-traces needs a directory, such as bombadil-output');
  }
  const rest = at >= 0 ? [...argv.slice(0, at), ...argv.slice(at + 2)] : argv;
  const explicitFiles = rest.filter((arg) => !arg.startsWith('--'));
  return {
    writeStepSummary: rest.includes('--write-step-summary'),
    markdownOnly: rest.includes('--markdown'),
    traceRoot,
    targetFiles: explicitFiles.length > 0 ? explicitFiles : DEFAULT_NET_FILES
  };
}

const defaultIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text)
};

export async function runCli(argv = process.argv.slice(2), io = defaultIo) {
  let options;
  try {
    options = parseCliArgs(argv);
  } catch (err) {
    io.stderr(`${err.message}\n`);
    return 2;
  }
  const { writeStepSummary, markdownOnly, traceRoot, targetFiles } = options;

  const guiCoveragePath = path.join(ROOT_DIR, 'tests/gui-coverage.json');
  const guiCoverage = fs.existsSync(guiCoveragePath)
    ? JSON.parse(fs.readFileSync(guiCoveragePath, 'utf8'))
    : null;

  const envelopes = targetFiles.map((relPath) => loadNetEnvelope(relPath));
  let bombadil = null;
  if (traceRoot) {
    try {
      bombadil = loadBombadilTraces(traceRoot, envelopes);
    } catch (err) {
      io.stderr(`[bombadil-traces] ${err.message}\n`);
      return 2;
    }
  }

  const allViolations = [];
  const summaryEntries = [];
  const replayFailures = [];
  let replayedCount = 0;

  for (const [index, relPath] of targetFiles.entries()) {
    const envelope = envelopes[index];
    const result = validateNetEnvelope(envelope, {
      filePath: relPath,
      currentSprint: 'SPRINT-GQC-07'
    });
    allViolations.push(...result.violations);

    if (Array.isArray(envelope.bindings?.nonUiEndpoints)) {
      const endpointAudit = validateExpressEndpointCoverage(envelope, ROOT_DIR);
      allViolations.push(...endpointAudit.violations);
    }

    let replayedTraces = [];
    if (bombadil) {
      const own = bombadil.traces.filter((trace) => trace.netId === envelope.netId);
      const { replayed, failures } = await replayBombadilTraces(envelope, own);
      replayedTraces = replayed;
      replayedCount += replayed.length;
      replayFailures.push(...failures.map((failure) => ({ ...failure, netId: envelope.netId })));
    }

    const coverage = computeTransitionCoverage(envelope, { guiCoverage, replayedTraces });
    summaryEntries.push({
      filePath: relPath,
      placeCount: result.parsedTopology ? result.parsedTopology.places.length : 0,
      reachableMarkingCount: result.reachableMarkingCount || 0,
      coverage
    });
  }

  if (bombadil) {
    const checkedNetIds = new Set(envelopes.map((envelope) => envelope.netId).filter(Boolean));
    for (const trace of bombadil.traces) {
      if (!checkedNetIds.has(trace.netId)) {
        replayFailures.push({
          netId: trace.netId || 'unresolved',
          traceId: trace.traceId,
          reason: 'unresolved-trace-net',
          message: `Trace "${trace.traceId}" could not be attributed to any checked net`
        });
      }
    }
  }

  if (allViolations.length > 0) {
    for (const v of allViolations) {
      io.stderr(`[${v.file}] id=${v.id} rule=${v.rule} ${v.message}\n`);
    }
    return 1;
  }

  let markdown = formatNetCoverageMarkdown(summaryEntries);
  if (bombadil) {
    markdown += `\n\nBombadil traces: ${bombadil.files.length} runs, ${bombadil.traces.length} traces, ${replayedCount} replayed, ${replayFailures.length} rejected by the net.`;
  }
  if (writeStepSummary && process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, 'utf8');
  }

  if (markdownOnly) {
    io.stdout(`${markdown}\n`);
  } else {
    for (const entry of summaryEntries) {
      const c = entry.coverage;
      io.stdout(
        `PASS ${entry.filePath} net=${c.netId} places=${entry.placeCount} transitions=${c.declared} reachableMarkings=${entry.reachableMarkingCount} sessionPInvariant=true coverage=${c.asserted}/${c.declared} fired=${c.fired} explored=${c.exploredOnly} neverFired=${c.neverFired} policy=${c.policy}\n`
      );
    }
    if (bombadil) {
      io.stdout(`BOMBADIL runs=${bombadil.files.length} bombadilTraces=${bombadil.traces.length} replayed=${replayedCount} failed=${replayFailures.length}\n`);
    }
  }
  // A rejected exploration trace is reported for triage, not failed: exploration asserts nothing (BPV-D11).
  for (const failure of replayFailures) {
    io.stderr(`[bombadil-traces] ${failure.netId} ${failure.traceId} ${failure.reason}: ${failure.message}\n`);
  }

  return 0;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  process.exitCode = await runCli();
}
