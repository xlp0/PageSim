// Turns one native-aft-web-desktop-parity result.json into the L5 receipt row the root gate seals
// into docs/sprints/_active/aft/evidence/aft-11-l4-l5-receipts.json. Pure: it never writes that file.
import { readFile } from 'node:fs/promises';
import { canonicalJson } from './canonical-json.mjs';
import {
  ABSORBED, censusSummary, PLATFORM_KEYS, referenceKey, SUITE_NAME, THEMES, viewSignatures, WIDTHS, WINDOWS,
} from './aft-parity.mjs';

export const RECEIPT_ROW_SCHEMA = 'aft.l5-parity-row.v1';
const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const refuse = (reason) => {
  throw new Error('cannot seal an AFT-11 L5 row: ' + reason);
};

/** Identical per-width token maps collapse into one entry, so each distinct map is stored once. */
export function groupTokens(observed, label) {
  const out = {};
  for (const theme of THEMES) {
    const groups = [];
    for (const width of WIDTHS) {
      const values = observed.widths?.[width]?.themes?.[theme]?.values;
      if (!values) continue;
      const key = canonicalJson(values);
      const same = groups.find((g) => g.key === key);
      if (same) same.widths.push(width);
      else groups.push({ key, widths: [width], values });
    }
    out[referenceKey(theme, label)] = groups.map(({ widths, values }) => ({ widths, values }));
  }
  return out;
}

function windowRow(label, observed) {
  const widths = {};
  for (const width of WIDTHS) {
    const at = observed.widths?.[width];
    widths[width] = at ? {
      viewport: at.viewport,
      host: at.topology?.host ?? null,
      signatures: Object.fromEntries(viewSignatures(at.census ?? {})),
      census: censusSummary(at.census ?? {}, ABSORBED[label]).map(({ id, present, views }) => ({ id, present, views })),
      themes_applied: Object.fromEntries(THEMES.map((t) => [t, Boolean(at.themes?.[t]?.applied)])),
    } : null;
  }
  return { widths, tokens: groupTokens(observed, label) };
}

function validate(result) {
  if (result?.suite !== SUITE_NAME) refuse('not a ' + SUITE_NAME + ' result');
  if (result.error) refuse('the run failed before observing: ' + String(result.error).split('\n')[0]);
  if (!Array.isArray(result.survivors) || result.survivors.length) refuse('surviving processes');
  const p = result.aft_parity;
  if (!p || p.lane !== 'L5') refuse('no L5 observation');
  const key = PLATFORM_KEYS[`${p.host_platform?.platform}-${p.host_platform?.arch}`];
  if (!key || key !== p.platform) refuse(`platform ${p.platform} does not match host ${JSON.stringify(p.host_platform)}`);
  if (p.flavour !== 'test') refuse(`flavour ${p.flavour}`);
  if (!HEX64.test(p.binary_sha256 ?? '')) refuse('missing binary digest');
  if (!UUID.test(p.run_id ?? '')) refuse('missing run id');
  if (Number.isNaN(Date.parse(p.observed_at))) refuse('missing observation time');
  for (const label of WINDOWS) if (!p.windows?.[label]) refuse('missing window ' + label);
  return p;
}

/** One receipt row per run; the row keeps the failures so the gate can reject it by name. */
export function receiptRow(result) {
  const p = validate(result);
  const local = result.local_verdict ?? { checks: 0, passed: 0, failures: [] };
  return {
    schema: RECEIPT_ROW_SCHEMA,
    platform: p.platform,
    run_id: p.run_id,
    binary_sha256: p.binary_sha256,
    host_platform: p.host_platform,
    flavour: p.flavour,
    observed_at: p.observed_at,
    suite: SUITE_NAME,
    log_sha256: result.log_sha256 ?? null,
    reference_sha256: p.reference?.sha256 ?? null,
    observations: {
      windows: Object.fromEntries(WINDOWS.map((label) => [label, windowRow(label, p.windows[label])])),
      frontend: p.frontend,
      isolation: p.isolation,
      handoff: p.handoff ?? null,
    },
    verdict: { checks: local.checks, passed: local.passed, failures: local.failures },
  };
}

export async function receiptRowFromFile(path) {
  return receiptRow(JSON.parse(await readFile(path, 'utf8')));
}

/** Return a new platform-keyed map with the row placed; one run never seals two platform rows. */
export function placeReceiptRow(rows, row) {
  const clash = Object.entries(rows).find(([key, other]) => key !== row.platform && other?.run_id === row.run_id);
  if (clash) refuse(`run ${row.run_id} already sealed ${clash[0]}`);
  return { ...rows, [row.platform]: row };
}
