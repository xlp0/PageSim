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

function readCommittedTrace(fileName, expectedLaw, expectedFault, expectedProperty) {
  const full = path.join(TRACES_DIR, fileName);
  expect(fs.existsSync(full), `Missing persisted shrunk trace ${fileName}`).toBe(true);
  const doc = JSON.parse(fs.readFileSync(full, 'utf8'));
  expect(doc.schema).toBe('tkn.shrunk_trace.v1');
  expect(doc.law).toBe(expectedLaw);
  expect(doc.fault).toBe(expectedFault);
  expect(doc.property).toBe(expectedProperty);
  expect(doc.state_count).toBeGreaterThan(0);
  expect(
    doc.states.some((st) => Array.isArray(st.violations) && st.violations.some((v) => v?.name === expectedProperty)),
    `Persisted shrunk trace ${fileName} must capture ${expectedProperty} violation`,
  ).toBe(true);
  return doc;
}

async function replayShrunkActions(page, doc) {
  for (const st of doc.states) {
    const custom = st.action?.Custom;
    if (!custom) continue;
    const { name, arguments: args = [] } = custom;
    if (name === 'toggleDragHandle') {
      await page.getByTestId('zx-drag-handle').click();
    } else if (name === 'previewTarget' && typeof args[0] === 'string') {
      await page.getByTestId(`zx-target-${args[0]}`).click();
    } else if (name === 'keyboardTraverse') {
      await page.evaluate(() => {
        for (const el of document.querySelectorAll('[data-target-id]')) {
          if (el.tabIndex >= 0) el.focus();
        }
        const handle = document.querySelector('[data-testid="zx-drag-handle"]');
        if (handle) {
          handle.focus();
          handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        }
      });
    } else if (name === 'escapeCancel') {
      await page.getByTestId('zx-drag-handle').press('Escape');
    } else if (name === 'loadVerifiedCard') {
      await page.getByTestId('load-fixture-card-btn').click();
    } else if (name === 'replacePanel') {
      await page.getByTestId('replace-panel-btn').click();
    }
  }
}

async function withComposedServer(fn) {
  const webDir = process.env.TKN_WEB_BUILD_DIR;
  expect(webDir, 'TKN_WEB_BUILD_DIR must be set (INV-TKN-10)').toBeTruthy();
  const nodeBin = process.env.TKN_NODE_BIN;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkn15-promoted-'));
  const profileDir = path.join(workDir, 'profile');
  fs.mkdirSync(profileDir, { recursive: true });
  const bridge = nodeBin ? await startHttpBridge({ nodeBin, profile: profileDir, role: 'console' }) : null;
  const server = await startComposedStaticServer({
    distDir: webDir,
    bridgeUrl: bridge?.baseUrl || 'http://127.0.0.1:1',
    bridgeToken: bridge?.bridgeToken || '',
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
    const trace = readCommittedTrace('d1b-broken-render.shrunk.json', 'D1b', 'd1b-broken-render', 'd1b_every_reachable_state_renders');
    await withComposedServer(async (baseUrl) => {
      await page.goto(`${baseUrl}/dp-drag-surface/`);
      await replayShrunkActions(page, trace);
      await expect(page.getByTestId('drag-state-badge')).toHaveAttribute('data-render-ok', 'true');
      expect((await page.getByTestId('drag-state-badge').textContent())?.trim().length).toBeGreaterThan(0);

      await page.goto(`${baseUrl}/dp-drag-surface/?fault=d1b-broken-render`);
      await replayShrunkActions(page, trace);
      await expect(page.getByTestId('drag-state-badge')).toHaveAttribute('data-render-ok', 'false');
    });
  });

  test('promoted D5: coincident drag previews at most one target', async ({ page }) => {
    const trace = readCommittedTrace('d5-double-preview.shrunk.json', 'D5', 'd5-double-preview', 'd5_single_preview_at_coincident_targets');
    await withComposedServer(async (baseUrl) => {
      await page.goto(`${baseUrl}/dp-drag-surface/`);
      await replayShrunkActions(page, trace);
      const cleanCount = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-target-id]')).filter((el) => el.getAttribute('data-previewed') === 'true').length,
      );
      expect(cleanCount).toBeLessThanOrEqual(1);

      await page.goto(`${baseUrl}/dp-drag-surface/?fault=d5-double-preview`);
      await replayShrunkActions(page, trace);
      const faultCount = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-target-id]')).filter((el) => el.getAttribute('data-previewed') === 'true').length,
      );
      expect(faultCount).toBeGreaterThan(1);
    });
  });

  test('promoted D6: target ids remain unique and stable during preview', async ({ page }) => {
    const trace = readCommittedTrace('d6-disappearing-target.shrunk.json', 'D6', 'd6-disappearing-target', 'd6_target_ids_unique_and_stable');
    await withComposedServer(async (baseUrl) => {
      await page.goto(`${baseUrl}/dp-drag-surface/`);
      await replayShrunkActions(page, trace);
      const cleanIds = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-target-id]')).map((el) => el.getAttribute('data-target-id')),
      );
      expect(cleanIds).toEqual(['t-alpha', 't-beta', 't-gamma']);

      await page.goto(`${baseUrl}/dp-drag-surface/?fault=d6-disappearing-target`);
      await replayShrunkActions(page, trace);
      const faultIds = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-target-id]')).map((el) => el.getAttribute('data-target-id')),
      );
      expect(faultIds).not.toContain('t-gamma');
    });
  });

  test('promoted D7: every drag target is keyboard reachable', async ({ page }) => {
    const trace = readCommittedTrace('d7-unreachable-target.shrunk.json', 'D7', 'd7-unreachable-target', 'd7_every_target_reachable_by_keyboard');
    await withComposedServer(async (baseUrl) => {
      await page.goto(`${baseUrl}/dp-drag-surface/`);
      await replayShrunkActions(page, trace);
      const cleanTabbable = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-target-id]')).every((el) => el.tabIndex >= 0),
      );
      expect(cleanTabbable).toBe(true);

      await page.goto(`${baseUrl}/dp-drag-surface/?fault=d7-unreachable-target`);
      await replayShrunkActions(page, trace);
      const faultTabbable = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-target-id]')).every((el) => el.tabIndex >= 0),
      );
      expect(faultTabbable).toBe(false);
    });
  });
});
