import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import { join } from 'node:path';
import { startFakeProvider } from '../lib/fake-provider.mjs';
import { checkMethodTable } from '../lib/preflight.mjs';
import { restoreOrCreate } from './first-run.native.mjs';
import { gateway, gatewayStream, selectWindow, withApp } from './wdio.conf.mjs';

export const meta = {
  name: 'native-llm-console',
  requires: ['TKN_APP_BINARY'],
  min_tests: 8,
};

async function reserveClosedPort() {
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  await new Promise((resolve) => srv.close(() => resolve()));
  return port;
}

export async function run({ paths, profile, output, baseline }) {
  const { TKN_APP_BINARY: binary } = paths;
  const closedPort = await reserveClosedPort();
  const closedUrl = `http://127.0.0.1:${closedPort}`;
  const fake = await startFakeProvider({
    mode: 'ok',
    models: ['llama3.2:latest', 'nomic-embed-text'],
    deltas: ['Hello ', 'desktop ', 'LLM!'],
    delayMs: 0,
  });

  try {
    let tests = 0;

    // Launch packaged test-flavour app with TKN_OLLAMA_URL pointing at a closed port AND
    // --ollama-url pointing at fake.url so node-config.json records --ollama-url while
    // test-flavour TKN_OLLAMA_URL overrides local discovery to test SkippedUnavailable.
    return await withApp(
      {
        binary,
        profile,
        output,
        extraEnv: { TKN_OLLAMA_URL: closedUrl },
        args: [`--ollama-url=${fake.url}`],
      },
      async ({ browser }) => {
        await selectWindow(browser, 'console');
        checkMethodTable(await gateway(browser, 'node.methods'), baseline);
        tests++;

        await restoreOrCreate(browser, undefined, randomBytes(24).toString('base64url'));
        await selectWindow(browser, 'console');

        // 1. Verify --ollama-url was persisted into <app data>/node-config.json.
        const cfg = JSON.parse(await readFile(join(profile, 'node-config.json'), 'utf8'));
        assert.equal(cfg.ollama_url, fake.url);
        tests++;

        // 2. Verify LlmProviderConsolePresenter shows SkippedUnavailable + install guide when
        //    TKN_OLLAMA_URL points at a closed port, plus the retired image notice.
        await browser.waitUntil(
          async () => {
            const text = await browser.execute(
              () => document.querySelector('[data-testid="llm-discovery-badge"]')?.textContent ?? '',
            );
            return /SkippedUnavailable/i.test(text);
          },
          { timeout: 20000, timeoutMsg: 'Expected SkippedUnavailable in LlmProviderConsolePresenter' },
        );
        const guideText = await browser.execute(
          () => document.querySelector('[data-testid="llm-discovery-guide"]')?.textContent ?? '',
        );
        assert.match(guideText, /Ollama|provisioned/i);
        const retiredText = await browser.execute(
          () => document.querySelector('[data-testid="llm-image-retired"]')?.textContent ?? '',
        );
        assert.match(retiredText, /unavailable on the desktop node/i);
        tests++;

        // 3. Upsert local profile targeting the fake provider; unconsented chat must fail with 0 hits.
        await gateway(browser, 'llm.providers.upsert', {
          name: 'lab-local',
          class: 'local',
          base_url: fake.url,
          model: 'llama3.2:latest',
          no_training: true,
        });
        await selectWindow(browser, 'workbench');
        try {
          await gateway(browser, 'session.open', { window: 'workbench' });
        } catch (err) {
          if (!/InvalidParams/i.test(String(err))) throw err;
        }
        const denied = await gatewayStream(browser, 'llm.chat', {
          provider: 'lab-local',
          messages: [{ role: 'user', content: 'blocked before consent' }],
        });
        assert.ok(denied.frame.error, 'unconsented chat must fail');
        assert.equal(fake.getRequests().length, 0);
        tests++;

        // 4. Grant consent in console with probe=true.
        await selectWindow(browser, 'console');
        const granted = await gateway(browser, 'llm.consent.grant', {
          name: 'lab-local',
          probe: true,
        });
        assert.equal(granted.consented, true);
        assert.equal(granted.probe, 'ok');
        tests++;

        // 5. Stream chat from workbench against the consented fake provider and verify seq,
        //    event_count, acknowledged feedback_ref, and live provider class badge!
        await selectWindow(browser, 'workbench');
        const streamed = await gatewayStream(browser, 'llm.chat', {
          provider: 'lab-local',
          messages: [{ role: 'user', content: 'Hello desktop' }],
        });
        assert.ok(streamed.frame.result, 'consented chat failed: ' + JSON.stringify(streamed.frame));
        const val = streamed.frame.result.value;
        assert.equal(val.provider, 'lab-local');
        assert.equal(val.class, 'local');
        assert.equal(val.event_count, streamed.events.length);
        for (let i = 0; i < streamed.events.length; i += 1) {
          assert.equal(streamed.events[i].params.seq, i);
        }
        assert.ok(typeof val.feedback_ref === 'string' && val.feedback_ref.startsWith('sha256:'));
        tests++;

        // 6. Verify provider class badge renders in Console/Workbench presenter.
        await selectWindow(browser, 'console');
        await gateway(browser, 'llm.providers.list', {});
        const refreshBtn = await browser.$('[data-testid="llm-refresh-providers-btn"]');
        await refreshBtn.click();
        await browser.waitUntil(
          async () => {
            const text = await browser.execute(
              () => document.querySelector('[data-testid="llm-class-lab-local"]')?.textContent ?? '',
            );
            return text.trim() === 'Local runtime';
          },
          { timeout: 15000, timeoutMsg: 'Expected Local runtime class badge for lab-local' },
        );
        const classBadge = await browser.execute(
          () => (document.querySelector('[data-testid="llm-class-lab-local"]')?.textContent ?? '').trim(),
        );
        assert.equal(classBadge, 'Local runtime');
        tests++;

        // 7. Read back committed feedback_ref offline with zero extra fake provider calls.
        const hitsBefore = fake.getRequests().length;
        const fbCard = await gateway(browser, 'card.get', { hash: val.feedback_ref });
        assert.equal(fbCard.hash, val.feedback_ref);
        assert.equal(fake.getRequests().length, hitsBefore);
        tests++;

        return { tests, skips: 0 };
      },
    );
  } finally {
    await fake.close();
  }
}
