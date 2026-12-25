// AFT-11 attended recorder, packaged L5 half of DoD-AFT-11-12. Run on the linux-arm64 host that carries the
// /sys/fs/cgroup/clm-functions delegation, from a shell placed in that group, with the operator at the desktop:
//   TKN_APP_BINARY=<test-flavour binary> node PageSim/tools/node-lab/run.mjs --suite native-aft-live-grant
// Without the delegation it reports toolchain_absent (memory_limit_unavailable), exits 3 and seals nothing.
// The operator presses Activate and Use once and decides on the native dialog; this suite only observes.
import { randomBytes } from 'node:crypto';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, selectWindow, withApp } from './wdio.conf.mjs';
import { selectView } from '../lib/aft-parity-probe.mjs';
import {
  PLUGIN, delegation, grantRecord, readEvidence, replayMemoryChecks, selectEntry, settledPublication, settledUse, waitFor,
} from '../lib/aft-live-grant.mjs';

export const meta = {
  name: 'native-aft-live-grant',
  requires: ['TKN_APP_BINARY'],
  min_tests: 4,
};

function tell(operator) {
  process.send?.({ type: 'phase_result', payload: { operator } });
}

async function card(browser, hash) {
  const value = await gateway(browser, 'card.get', { hash });
  if (value?.hash !== hash || typeof value.content !== 'string') throw new Error(`card ${hash} unreadable`);
  return value.content;
}

export async function run({ paths, profile, output }) {
  const host = delegation();
  if (!host.ok) return { toolchain_absent: 'memory_limit_unavailable', tests: 0, skips: 0, host };
  const memory = replayMemoryChecks();
  if (memory.passed !== memory.cases.length || memory.failed !== 0) {
    throw new Error(`Linux memory checks did not all pass: ${memory.summary}`);
  }
  const passphrase = randomBytes(24).toString('base64url');
  return withApp({ binary: paths.TKN_APP_BINARY, profile, output }, async ({ browser }) => {
    await selectWindow(browser, 'console');
    await restoreOrCreate(browser, undefined, passphrase);
    await selectWindow(browser, 'workbench');
    const read = () => browser.execute(readEvidence);
    await waitFor(() => browser.execute(selectView, { view: 'extensions' }), (r) => r?.found, 60000);
    await waitFor(() => browser.execute(selectEntry, { id: PLUGIN }), Boolean, 60000);
    tell(`Select ${PLUGIN} in the extension gallery, press Activate, then decide in the native review dialog.`);
    const published = await waitFor(read, settledPublication);
    if (published.outcome !== 'installed') throw new Error(`publication ended ${published.outcome}`);
    tell('Press Use once next to the launcher evidence, then decide in the native review dialog.');
    const used = await waitFor(read, settledUse(published.use_decisions.length));
    if (used.use_decisions.length <= published.use_decisions.length) throw new Error(`use ended ${used.outcome}`);
    const cards = {
      receipt: await card(browser, published.receipt),
      decision: await card(browser, published.decision_ref),
      request: await card(browser, published.request_ref),
      uses: await Promise.all(used.use_decisions.map((hash) => card(browser, hash))),
    };
    const live_grant = grantRecord({ host, surface: 'desktop', published, used, cards });
    console.log(JSON.stringify({ suite: meta.name, receipt: published.receipt, uses: used.use_decisions.length }));
    return { tests: 4, skips: 0, steps: ['delegation', 'memory_checks', 'publication', 'use'], memory, live_grant };
  });
}
