/**
 * AFT-11 live renderer grant (DoD-AFT-11-12): shared host checks and in-page readers for the two attended
 * recorders. A recorder observes; it never answers a review. The operator presses Activate and Use once and
 * takes every consent decision, on the packaged app's native dialog or on the Web host's trusted review page.
 */
import { execFileSync } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLUGIN = 'codec.json.tape';
export const DELEGATION = '/sys/fs/cgroup/clm-functions';
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
// The nine kernel checks behind the Linux memory controls (evidence/aft-05/sandbox-memory.json).
export const MEMORY_CASES = Object.freeze([
  'layer4::compiled_runner::pinned_budget::tests::requested_limits_can_only_tighten_the_host_ceiling',
  'layer4::compiled_runner::pinned_budget::tests::zero_never_restores_defaults',
  'layer4::node_exam_compiled::tests::a_closed_fiber_is_refused_the_binding',
  'layer4::node_exam_compiled::tests::a_live_fiber_gets_the_binding',
  'layer4::node_exam_compiled::tests::function_memory_budget_refuses_before_artifact_staging',
  'layer4::node_exam_compiled::tests::function_memory_controls_cover_the_tree_or_refuse_the_launch',
  'layer4::node_exam_compiled::tests::pinned_binary_honors_a_timeout_shorter_than_the_probe_floor',
  'layer4::node_exam_compiled::tests::pinned_binary_refusal_precedes_staging',
  'layer4::node_exam_compiled::tests::pinned_budget_counts_both_pipes_and_rejects_the_first_extra_byte',
]);
export const OPERATOR_WAIT_MS = 15 * 60 * 1000;

function hostId() {
  try { return readFileSync('/etc/machine-id', 'utf8').trim(); } catch { return os.hostname(); }
}

/** This process must sit in a delegated child group of /sys/fs/cgroup/clm-functions; nothing chooses that root. */
export function delegation() {
  const base = { host_id: hostId(), kernel_release: os.release(), platform: `${process.platform}-${process.arch}` };
  if (process.platform !== 'linux') return { ...base, ok: false, detail: 'memory_limit_unavailable' };
  let membership = '';
  try { membership = readFileSync('/proc/self/cgroup', 'utf8').trim(); } catch { /* no cgroup v2 */ }
  let writable = false;
  try { accessSync(path.join(DELEGATION, 'cgroup.procs'), constants.W_OK); writable = true; } catch { /* not delegated */ }
  const inside = membership.split('\n').some((line) => line.startsWith('0::/clm-functions/'));
  return { ...base, ok: inside && writable, detail: inside && writable ? 'delegated' : 'memory_limit_unavailable', membership };
}

/** Replay the nine Linux memory checks from the kernel crate; the outcome is recorded with the host. */
export function replayMemoryChecks(root = ROOT) {
  const cwd = path.join(root, 'clm/kernel/clm_rust_core');
  let output = '';
  try {
    output = execFileSync('cargo', ['test', '--locked', '-q', '--lib', '--features', 'test-flavour', '--', '--exact', ...MEMORY_CASES], {
      cwd, env: { ...process.env, CLM_TEST_FLAVOUR_HARNESS: '1' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    output = `${error.stdout ?? ''}${error.stderr ?? ''}`;
  }
  const result = /test result: (ok|FAILED)\. (\d+) passed; (\d+) failed/.exec(output);
  return {
    cases: MEMORY_CASES, passed: result ? Number(result[2]) : 0, failed: result ? Number(result[3]) : -1,
    summary: result ? result[0] : output.slice(-400),
  };
}

/** In-page: the launcher's inert evidence for the runtime entry (a build with PUBLIC_RENDERER_RUNTIME only). */
export function readEvidence() {
  const el = document.querySelector('[data-testid="renderer-launcher-evidence"]');
  if (!el) return null;
  const get = (name) => el.getAttribute(name) || '';
  return {
    plugin_id: get('data-plugin-id'), operation: get('data-operation'), request_ref: get('data-request-ref'),
    decision_ref: get('data-decision-ref'), receipt: get('data-receipt'), sandbox: get('data-sandbox'),
    use_decisions: get('data-use-decisions').split(/\s+/).filter(Boolean), outcome: get('data-outcome'),
  };
}

/** In-page: select the runtime entry's gallery row; selecting activates nothing. */
export function selectEntry(spec) {
  const row = document.querySelector(`[data-testid="extension-gallery-item-${spec.id}"]`);
  if (!row) return false;
  row.click();
  return true;
}

export const settledPublication = (e) => Boolean(e) && e.outcome !== 'pending' && e.outcome !== ''
  && (e.outcome === 'installed' ? Boolean(e.receipt) : true);
export const settledUse = (count) => (e) => Boolean(e) && (e.use_decisions.length > count || e.outcome.startsWith('refused:'));

/** Poll an in-page reader until it settles or the operator's window closes. */
export async function waitFor(read, settled, timeoutMs = OPERATOR_WAIT_MS, stepMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (settled(value)) return value;
    if (Date.now() > deadline) throw new Error('The operator did not complete the review in time.');
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}

/** The record a root sealer verifies: addresses, card bytes (base64) and the attended outcome. */
export function grantRecord({ host, surface, published, used, cards }) {
  return {
    schema: 'aft.11.live-grant.v1', surface, plugin_id: PLUGIN, attended: true,
    host: { host_id: host.host_id, kernel_release: host.kernel_release, platform: host.platform, delegation: host.detail },
    publication: { operation: published.operation, request_ref: published.request_ref, decision_ref: published.decision_ref,
      receipt: published.receipt, sandbox: published.sandbox, outcome: published.outcome },
    uses: used.use_decisions, profile_writes: [], cards,
  };
}
