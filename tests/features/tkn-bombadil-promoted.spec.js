import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { startHttpBridge } from '../../tools/node-lab/lib/http-bridge.mjs';
import { startComposedStaticServer } from '../../tools/node-lab/lib/static-server.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const LANDING_ROOT = path.resolve(THIS_DIR, '../..');
const TRACES_DIR = path.join(LANDING_ROOT, 'tests/features/traces');

function readCommittedTrace(fileName, expectedLaw, expectedFault) {
  const full = path.join(TRACES_DIR, fileName);
  expect(fs.existsSync(full), `Missing persisted shrunk trace ${fileName}`).toBe(true);
  const doc = JSON.parse(fs.readFileSync(full, 'utf8'));
  expect(doc.schema).toBe('tkn.shrunk_trace.v1');
  expect(doc.law).toBe(expectedLaw);
  expect(doc.fault).toBe(expectedFault);
  expect(doc.state_count).toBeGreaterThan(0);
  return doc;
}

async function withComposedServer(fn) {
  const webDir = process.env.TKN_WEB_BUILD_DIR || path.resolve(LANDING_ROOT, '../app/frontend/dist');
  const nodeBin = process.env.TKN_NODE_BIN;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkn15-promoted-'));
  const profileDir = path.join(workDir, 'profile');
  fs.mkdirSync(profileDir, { recursive: true });
  const bridge = nodeBin ? await startHttpBridge({ nodeBin, profile: profileDir, role: 'console' }) : null;
  const server = await startComposedStaticServer({
    distDir: webDir,
    bridgeUrl: bridge?.baseUrl || 'http://127.0.0.1:1',
  });
  try {
    return await fn(server.baseUrl);
  } finally {
    await server.close();
    if (bridge) await bridge.close();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

test.describe('TKN-15 promoted Bombadil drag-law regressions (TKN-D04 traces)', () => {
  test('promoted D1b: every reachable drag state renders non-empty badge', async ({ page }) => {
    readCommittedTrace('d1b-broken-render.shrunk.json', 'D1b', 'd1b-broken-render');
    await withComposedServer(async (baseUrl) => {
      await page.goto(`${baseUrl}/dp-drag-surface/`);
      await page.getByTestId('zx-drag-handle').click();
      await expect(page.getByTestId('drag-state-badge')).toHaveText('preview');
      await expect(page.getByTestId('drag-state-badge')).toHaveAttribute('data-render-ok', 'true');

      // Negative control: planted fault reproduces the broken render.
      await page.goto(`${baseUrl}/dp-drag-surface/?fault=d1b-broken-render`);
      await page.getByTestId('zx-drag-handle').click();
      await expect(page.getByTestId('drag-state-badge')).toHaveAttribute('data-render-ok', 'false');
    });
  });

  test('promoted D5: coincident drag previews at most one target', async ({ page }) => {
    readCommittedTrace('d5-double-preview.shrunk.json', 'D5', 'd5-double-preview');
    await withComposedServer(async (baseUrl) => {
      await page.goto(`${baseUrl}/dp-drag-surface/`);
      await page.getByTestId('zx-target-t-alpha').click();
      const cleanBoth = await page.evaluate(() => {
        const a = document.querySelector('[data-testid="zx-target-t-alpha"]')?.getAttribute('data-previewed') === 'true';
        const b = document.querySelector('[data-testid="zx-target-t-beta"]')?.getAttribute('data-previewed') === 'true';
        return a && b;
      });
      expect(cleanBoth).toBe(false);

      // Negative control: planted fault previews both coincident targets.
      await page.goto(`${baseUrl}/dp-drag-surface/?fault=d5-double-preview`);
      await page.getByTestId('zx-target-t-alpha').click();
      const faultBoth = await page.evaluate(() => {
        const a = document.querySelector('[data-testid="zx-target-t-alpha"]')?.getAttribute('data-previewed') === 'true';
        const b = document.querySelector('[data-testid="zx-target-t-beta"]')?.getAttribute('data-previewed') === 'true';
        return a && b;
      });
      expect(faultBoth).toBe(true);
    });
  });

  test('promoted D6: target ids remain unique and stable during preview', async ({ page }) => {
    readCommittedTrace('d6-disappearing-target.shrunk.json', 'D6', 'd6-disappearing-target');
    await withComposedServer(async (baseUrl) => {
      await page.goto(`${baseUrl}/dp-drag-surface/`);
      await page.getByTestId('zx-drag-handle').click();
      const cleanIds = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-target-id]')).map((el) => el.getAttribute('data-target-id')),
      );
      expect(cleanIds).toEqual(['t-alpha', 't-beta', 't-gamma']);

      // Negative control: planted fault drops t-gamma during preview.
      await page.goto(`${baseUrl}/dp-drag-surface/?fault=d6-disappearing-target`);
      await page.getByTestId('zx-drag-handle').click();
      const faultIds = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-target-id]')).map((el) => el.getAttribute('data-target-id')),
      );
      expect(faultIds).not.toContain('t-gamma');
    });
  });

  test('promoted D7: every drag target is keyboard reachable', async ({ page }) => {
    readCommittedTrace('d7-unreachable-target.shrunk.json', 'D7', 'd7-unreachable-target');
    await withComposedServer(async (baseUrl) => {
      await page.goto(`${baseUrl}/dp-drag-surface/`);
      const cleanTabbable = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-target-id]')).every((el) => el.tabIndex >= 0),
      );
      expect(cleanTabbable).toBe(true);

      // Negative control: planted fault makes t-beta unreachable by keyboard.
      await page.goto(`${baseUrl}/dp-drag-surface/?fault=d7-unreachable-target`);
      const faultTabbable = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-target-id]')).every((el) => el.tabIndex >= 0),
      );
      expect(faultTabbable).toBe(false);
    });
  });
});
