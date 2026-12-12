import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test, expect, chromium } from '@playwright/test';
import { startHttpBridge } from '../../tools/node-lab/lib/http-bridge.mjs';
import { startComposedStaticServer } from '../../tools/node-lab/lib/static-server.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const LANDING_ROOT = path.resolve(THIS_DIR, '../..');
const SPEC_PATH = path.join(LANDING_ROOT, 'tests/bombadil/composed-app.bombadil.ts');
const TRACES_DIR = path.join(LANDING_ROOT, 'tests/features/traces');
const FIXTURE_CARD_PATH = path.join(LANDING_ROOT, 'tools/node-lab/fixtures/drag-surface/zx-card.json');
const BOMBADIL_BIN = path.join(LANDING_ROOT, 'node_modules/@antithesishq/bombadil/bin/bombadil.js');

const REQUIRED_WITNESSES = [
  'witness_surface_mounted',
  'witness_d1b_render',
  'witness_d5_coincident_drag',
  'witness_d6_preview_observed',
  'witness_d7_keyboard_traversal',
];

const FAULT_MATRIX = [
  {
    law: 'D1b',
    fault: 'd1b-broken-render',
    property: 'd1b_every_reachable_state_renders',
    traceFile: 'd1b-broken-render.shrunk.json',
    testTitle: 'promoted D1b: every reachable drag state renders non-empty badge',
  },
  {
    law: 'D5',
    fault: 'd5-double-preview',
    property: 'd5_single_preview_at_coincident_targets',
    traceFile: 'd5-double-preview.shrunk.json',
    testTitle: 'promoted D5: coincident drag previews at most one target',
  },
  {
    law: 'D6',
    fault: 'd6-disappearing-target',
    property: 'd6_target_ids_unique_and_stable',
    traceFile: 'd6-disappearing-target.shrunk.json',
    testTitle: 'promoted D6: target ids remain unique and stable during preview',
  },
  {
    law: 'D7',
    fault: 'd7-unreachable-target',
    property: 'd7_every_target_reachable_by_keyboard',
    traceFile: 'd7-unreachable-target.shrunk.json',
    testTitle: 'promoted D7: every drag target is keyboard reachable',
  },
];

function resolveBombadilBrowser() {
  if (process.env.CHROME && fs.existsSync(process.env.CHROME)) {
    const isShell = path.basename(process.env.CHROME).includes('headless-shell');
    return {
      chrome: process.env.CHROME,
      flags: isShell ? ['--chrome-variant', 'headless-shell', '--no-sandbox'] : ['--headless', '--no-sandbox'],
    };
  }
  const bases = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(os.homedir(), '.cache/ms-playwright'),
    '/ms-playwright',
  ].filter(Boolean);
  for (const base of bases) {
    if (!fs.existsSync(base)) continue;
    const dirs = fs.readdirSync(base).filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse();
    for (const dir of dirs) {
      for (const sub of [
        'chrome-headless-shell-linux-arm64/chrome-headless-shell',
        'chrome-headless-shell-linux64/chrome-headless-shell',
        'chrome-linux/headless_shell',
        'chrome-headless-shell-mac-arm64/chrome-headless-shell',
        'chrome-headless-shell-mac-x64/chrome-headless-shell',
      ]) {
        const candidate = path.join(base, dir, sub);
        if (fs.existsSync(candidate)) {
          return { chrome: candidate, flags: ['--chrome-variant', 'headless-shell', '--no-sandbox'] };
        }
      }
    }
  }
  return { chrome: chromium.executablePath(), flags: ['--headless', '--no-sandbox'] };
}

const BOMBADIL_BROWSER = resolveBombadilBrowser();

function bombadilEnv() {
  return { ...process.env, CHROME: BOMBADIL_BROWSER.chrome };
}

function runCmd(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: bombadilEnv(), ...opts });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.once('close', (code) => resolve({ code, stdout, stderr, output: stdout + '\n' + stderr }));
  });
}

async function readBombadilTraceJson(traceBinPath) {
  const res = await runCmd(process.execPath, [BOMBADIL_BIN, 'trace', '--json', traceBinPath]);
  const states = [];
  const witnesses = new Set();
  for (const line of res.stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    const obj = JSON.parse(trimmed);
    if (obj?.metadata) {
      states.push(obj);
      for (const snap of obj.metadata.snapshots ?? []) {
        if (snap?.value === true && typeof snap.name === 'string' && snap.name.endsWith('_seen')) {
          witnesses.add(snap.name.slice(0, -'_seen'.length));
        }
      }
    }
  }
  return { states, witnesses: [...witnesses].sort() };
}

function hashDirectory(dir) {
  const hash = crypto.createHash('sha256');
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        hash.update(path.relative(dir, full).replace(/\\/g, '/'));
        hash.update(fs.readFileSync(full));
      }
    }
  };
  walk(dir);
  return 'sha256:' + hash.digest('hex');
}

async function seedFixtureCard(bridge) {
  await bridge.ensureSession();
  const raw = fs.readFileSync(FIXTURE_CARD_PATH);
  const put = await bridge.callRaw('card.put', { content: raw.toString('base64') });
  const hash = put.frame?.result?.value?.hash;
  if (!hash || !hash.startsWith('sha256:')) throw new Error('Failed to seed zx-card fixture: ' + JSON.stringify(put));
  return hash;
}

test.describe('TKN-15 Bombadil L4 composed web exploration, faults, and digest integrity', () => {
  test('180s clean L4 run, 4 shrunk planted drag faults (TKN-D04), and web-property-receipt', async () => {
    test.setTimeout(600_000);
    const webDir = process.env.TKN_WEB_BUILD_DIR;
    const nodeBin = process.env.TKN_NODE_BIN;
    const evidenceOut = process.env.TKN_EVIDENCE_OUT;
    expect(webDir, 'TKN_WEB_BUILD_DIR must be set').toBeTruthy();
    expect(nodeBin, 'TKN_NODE_BIN must be set').toBeTruthy();
    expect(evidenceOut, 'TKN_EVIDENCE_OUT must be set').toBeTruthy();
    expect(fs.existsSync(BOMBADIL_BIN), 'Bombadil 0.8.0 launcher must exist').toBe(true);

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkn15-l4-'));
    const profileDir = path.join(workDir, 'profile');
    fs.mkdirSync(profileDir, { recursive: true });
    fs.mkdirSync(TRACES_DIR, { recursive: true });

    const bridge = await startHttpBridge({ nodeBin, profile: profileDir, role: 'console' });
    const fixtureHash = await seedFixtureCard(bridge);
    const server = await startComposedStaticServer({
      distDir: webDir,
      bridgeUrl: bridge.baseUrl,
      bridgeToken: bridge.bridgeToken,
      fixtureHash,
    });

    try {
      const cleanTraceBin = path.join(workDir, 'clean.bin');
      const cleanStartMs = Date.now();
      const cleanRun = await runCmd(process.execPath, [
        BOMBADIL_BIN, 'browser', 'test', ...BOMBADIL_BROWSER.flags,
        '--exit-on-violation', '--time-limit', '180s',
        '--output-path', cleanTraceBin, '--output-path-overwrite',
        `${server.baseUrl}/dp-drag-surface/`, SPEC_PATH,
      ]);
      const cleanDurationSeconds = Math.max(1, Math.round((Date.now() - cleanStartMs) / 1000));
      expect(cleanRun.code, `Clean Bombadil run failed:\n${cleanRun.output}`).toBe(0);
      const cleanTrace = await readBombadilTraceJson(cleanTraceBin);
      expect(cleanTrace.states.length, 'Clean L4 run must explore at least 40 states').toBeGreaterThanOrEqual(40);
      for (const w of REQUIRED_WITNESSES) {
        expect(cleanTrace.witnesses, `Missing witness ${w}`).toContain(w);
      }

      const promoted = [];
      for (const item of FAULT_MATRIX) {
        const rawBin = path.join(workDir, `${item.fault}.raw.bin`);
        const shrunkBin = path.join(workDir, `${item.fault}.shrunk.bin`);
        const faultUrl = `${server.baseUrl}/dp-drag-surface/?fault=${item.fault}`;

        const faultRun = await runCmd(process.execPath, [
          BOMBADIL_BIN, 'browser', 'test', ...BOMBADIL_BROWSER.flags,
          '--exit-on-violation', '--time-limit', '30s',
          '--output-path', rawBin, '--output-path-overwrite',
          faultUrl, SPEC_PATH,
        ]);
        expect(faultRun.code, `Planted fault ${item.fault} must exit non-zero`).not.toBe(0);
        expect(faultRun.output, `Expected ${item.property} violation for ${item.fault}`).toContain(item.property);

        const shrinkRun = await runCmd(process.execPath, [
          BOMBADIL_BIN, 'browser', 'shrink', ...BOMBADIL_BROWSER.flags,
          '--trace', rawBin, '--property', item.property,
          '--output-path', shrunkBin, '--output-path-overwrite',
          '--time-limit', '25s', '--calibration-runs', '1', '--confirmation-runs-max', '2',
          faultUrl, SPEC_PATH,
        ]);
        expect(shrinkRun.code, `Bombadil shrink failed for ${item.fault}:\n${shrinkRun.output}`).toBe(0);
        expect(fs.existsSync(shrunkBin), `Shrunk trace missing for ${item.fault}`).toBe(true);
        const shrunk = await readBombadilTraceJson(shrunkBin);
        expect(shrunk.states.length).toBeGreaterThan(0);

        const states = shrunk.states.map((s, idx) => ({
          step: idx,
          timestamp: s.metadata?.timestamp ?? null,
          action: s.metadata?.action ?? null,
          violations: (s.metadata?.violations ?? []).map((v) => ({
            name: v?.name ?? null,
            detail: v?.violation ?? null,
          })),
        }));
        expect(
          states.some((st) => st.violations.some((v) => v.name === item.property)),
          `Shrunk trace for ${item.fault} must record ${item.property} violation`,
        ).toBe(true);

        const traceRecord = {
          schema: 'tkn.shrunk_trace.v1',
          law: item.law,
          fault: item.fault,
          property: item.property,
          shrunk_exit_code: shrinkRun.code,
          state_count: states.length,
          states,
        };
        const outTracePath = path.join(TRACES_DIR, item.traceFile);
        const tmpTracePath = `${outTracePath}.${process.pid}.tmp`;
        const serialized = JSON.stringify(traceRecord, null, 2) + '\n';
        fs.writeFileSync(tmpTracePath, serialized, 'utf8');
        fs.renameSync(tmpTracePath, outTracePath);
        const shrunkDigest = 'sha256:' + crypto.createHash('sha256').update(serialized).digest('hex');

        promoted.push({
          law: item.law,
          fault: item.fault,
          shrunk_trace_digest: shrunkDigest,
          spec_path: 'LandingPage/tests/features/tkn-bombadil-promoted.spec.js',
          test_title: item.testTitle,
        });
      }

      const receipt = {
        schema: 'tkn.web_property_receipt.v1',
        evidence_class: 'test',
        build_digest: hashDirectory(webDir),
        explored_states: cleanTrace.states.length,
        duration_seconds: cleanDurationSeconds,
        violations: 0,
        witnesses: cleanTrace.witnesses,
        promoted,
      };
      fs.mkdirSync(path.dirname(evidenceOut), { recursive: true });
      fs.writeFileSync(evidenceOut, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
    } finally {
      await server.close();
      await bridge.close();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('intact client refuses invalid-digest & substituted-bytes, defective verifier trips Bombadil, and reopen uses zero exam.run', async ({ page }) => {
    test.setTimeout(120_000);
    const webDir = process.env.TKN_WEB_BUILD_DIR;
    const nodeBin = process.env.TKN_NODE_BIN;
    expect(webDir).toBeTruthy();
    expect(nodeBin).toBeTruthy();

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tkn15-integrity-'));
    const profileDir = path.join(workDir, 'profile');
    fs.mkdirSync(profileDir, { recursive: true });

    const bridge = await startHttpBridge({ nodeBin, profile: profileDir, role: 'console' });
    const fixtureHash = await seedFixtureCard(bridge);
    const server = await startComposedStaticServer({
      distDir: webDir,
      bridgeUrl: bridge.baseUrl,
      bridgeToken: bridge.bridgeToken,
      fixtureHash,
    });

    try {
      await page.goto(`${server.baseUrl}/dp-drag-surface/`);
      await expect(page.getByTestId('drag-surface-witness')).toHaveText('witness-surface-mounted');
      await page.getByTestId('load-fixture-card-btn').click();
      await expect(page.getByTestId('seam-card-element')).toHaveAttribute('data-verified-bytes', 'true');
      await expect(page.getByTestId('seam-card-element')).toHaveAttribute('data-envelope-verified', 'true');

      bridge.setInject('invalid-digest');
      await page.getByTestId('load-fixture-card-btn').click();
      await expect(page.getByTestId('digest-error-badge')).toHaveText('EnvelopeDigestMismatch');
      await expect(page.getByTestId('seam-card-element')).toHaveCount(0);

      bridge.setInject('substituted-bytes');
      await page.getByTestId('load-fixture-card-btn').click();
      await expect(page.getByTestId('digest-error-badge')).toHaveText('CardHashMismatch');
      await expect(page.getByTestId('seam-card-element')).toHaveCount(0);

      bridge.setInject('invalid-digest');
      const defectTraceBin = path.join(workDir, 'defective-verifier.bin');
      const defectRun = await runCmd(process.execPath, [
        BOMBADIL_BIN, 'browser', 'test', ...BOMBADIL_BROWSER.flags,
        '--exit-on-violation', '--time-limit', '20s',
        '--output-path', defectTraceBin, '--output-path-overwrite',
        `${server.baseUrl}/dp-drag-surface/?fault=defective-verifier`, SPEC_PATH,
      ]);
      expect(defectRun.code, 'Defective verifier control must trip Bombadil integrity property').not.toBe(0);
      expect(defectRun.output).toContain('card_hash_and_envelope_integrity');

      // Start an in-flight rev-1 load, hot-replace to rev-2 before it completes, and verify stale callback drops.
      bridge.setInject(null);
      await page.goto(`${server.baseUrl}/dp-drag-surface/`);
      bridge.setDelayMs(250);
      await page.getByTestId('load-fixture-card-btn').click();
      await page.getByTestId('replace-panel-btn').click();
      await expect(page.getByTestId('composed-panel-rev')).toHaveText('rev-2');
      await page.waitForTimeout(350);
      await expect(page.getByTestId('seam-card-element')).toHaveCount(0);

      bridge.setDelayMs(0);
      await page.getByTestId('load-fixture-card-btn').click();
      await expect(page.getByTestId('seam-card-element')).toHaveAttribute('card-hash', fixtureHash);
      const mountedTag = await page.getByTestId('seam-card-element').evaluate((el) => el.tagName.toLowerCase());
      expect(mountedTag).toContain('rrev2');
      const stats = bridge.getStats();
      expect(stats.callsByMethod['exam.run'] ?? 0).toBe(0);
    } finally {
      await server.close();
      await bridge.close();
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
});
