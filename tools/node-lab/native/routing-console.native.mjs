import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { allocatePort, startRnsd, verifyRnsdVersion } from '../lib/mesh-lab.mjs';
import { checkMethodTable } from '../lib/preflight.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, gatewayStream, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-routing-console',
  requires: ['TKN_APP_BINARY', 'TKN_RNSD_BIN', 'TKN_RETICULUM_SIDECAR'],
  min_tests: 4,
};

export async function run({ paths, profile, output, baseline }) {
  const { TKN_APP_BINARY: binary, TKN_RNSD_BIN: rnsdBin, TKN_RETICULUM_SIDECAR: sidecar } = paths;
  verifyRnsdVersion(rnsdBin);
  const relayPort = await allocatePort();
  const relay = await startRnsd({
    rnsdBin,
    configDir: join(output, 'rnsd-relay'),
    port: relayPort,
  });

  try {
    return await withApp(
      {
        binary,
        profile,
        output,
        args: [`--rnsd=${sidecar}`],
      },
      async ({ browser }) => {
        let tests = 0;

        // 1. Verify console window gateway method table and first-run identity unlock.
        await selectWindow(browser, 'console');
        checkMethodTable(await gateway(browser, 'node.methods'), baseline);
        tests++;

        await restoreOrCreate(browser, undefined, randomBytes(24).toString('base64url'));
        await selectWindow(browser, 'console');

        // 2. Verify RoutingConsolePresenter renders both planes and the open-links warning.
        await browser.waitUntil(
          async () => await browser.$('[data-testid="routing-console-presenter"]').isExisting(),
          { timeout: 20000, timeoutMsg: 'RoutingConsolePresenter did not mount in console window' },
        );
        const consoleText = await browser.$('[data-testid="routing-console-presenter"]').getText();
        assert.match(consoleText, /Which links are open/);
        assert.match(consoleText, /Who may fetch or store/);
        const warnText = await browser.$('[data-testid="routing-apply-drops-links-warning"]').getText();
        assert.match(warnText, /drops all open links/i);
        tests++;

        // 3. Preview, apply a TCPClientInterface policy from console, start sidecar, and reach listening.
        const initialPolicy = await gateway(browser, 'routing.policy.get', {});
        const curSeq = initialPolicy.body?.sequence ?? 0;
        const nextBody = {
          version: 1,
          sequence: curSeq + 1,
          presence: 'listening',
          transport: false,
          interfaces: [
            {
              name: 'RelayLink',
              kind: 'TCPClientInterface',
              enabled: true,
              target_host: '127.0.0.1',
              target_port: relay.port,
            },
          ],
          issued_at: new Date().toISOString(),
        };
        const preview = await gateway(browser, 'routing.policy.preview', { body: nextBody });
        assert.equal(preview.resets_open_links, true);
        assert.match(String(preview.render_digest), /^(?:sha256:)?[0-9a-f]{64}$/);

        const applied = await gateway(browser, 'routing.policy.apply', {
          body: nextBody,
          expected_sequence: curSeq,
        });
        assert.equal(applied.sealed_sequence, curSeq + 1);

        const started = await gateway(browser, 'reticulum.start', {});
        assert.equal(started.state, 'listening');

        const snapStream = await gatewayStream(browser, 'routing.interfaces', { watch: false });
        assert.ok(snapStream.frame.result, 'routing.interfaces snapshot failed: ' + JSON.stringify(snapStream.frame));
        assert.ok(snapStream.events.length >= 1, 'Expected at least one snapshot frame');
        const snapPayload = snapStream.events[0]?.params?.payload;
        assert.equal(snapPayload?.available, true);
        assert.equal(snapPayload?.state, 'listening');
        assert.equal(snapPayload?.interface_count, 1);
        tests++;

        // 4. Workbench must receive capability error on routing.policy.apply, leaving sealed sequence unchanged.
        await selectWindow(browser, 'workbench');
        const deniedBody = { ...nextBody, sequence: curSeq + 2, presence: 'offline' };
        await assert.rejects(
          gateway(browser, 'routing.policy.apply', {
            body: deniedBody,
            expected_sequence: curSeq + 1,
          }),
          /not allowed|CapabilityDenied|denied|unauthorized/i,
          'workbench must be denied routing.policy.apply',
        );

        await selectWindow(browser, 'console');
        const afterPolicy = await gateway(browser, 'routing.policy.get', {});
        assert.equal(afterPolicy.body?.sequence, curSeq + 1);
        assert.equal(afterPolicy.sealed_sequence, curSeq + 1);
        const afterStatus = await gateway(browser, 'reticulum.status', {});
        assert.equal(afterStatus.sealed_sequence, curSeq + 1);
        assert.equal(afterStatus.state, 'listening');
        await gateway(browser, 'reticulum.stop', {});
        tests++;

        return { tests, skips: 0 };
      },
    );
  } finally {
    await relay.stop();
  }
}
