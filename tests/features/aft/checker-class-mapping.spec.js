import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { join } from 'node:path';

test('AFT-07 distinguishes model bounds, guarded properties and browser transitions', async ({ page, browser }, info) => {
  const output = process.env.AFT_07_DIR || info.outputPath();
  mkdirSync(output, { recursive: true });
  const run = (args) => execFileSync(process.execPath, args, {
    encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, TEST_SERVER_COMMAND: 'node ws-server.js', BOMBADIL_PORT: process.env.AFT_07_PORT || '38907' },
  });
  const model = run(['scripts/check-net.mjs']);
  const bounds = [...model.matchAll(/^PASS (\S+) net=(\S+) places=(\d+) transitions=(\d+) reachableMarkings=(\d+) sessionPInvariant=true/gm)]
    .map(([, file, net, places, transitions, markings]) => ({ file, net, places: +places, transitions: +transitions, markings: +markings }));
  expect(bounds.find(row => row.net === 'spa-test-target-net')).toMatchObject({ places: 3, transitions: 4, markings: 3 });
  expect(bounds.length).toBe(model.trim().split('\n').length);

  const folder = join(output, 'bombadil');
  expect(existsSync(folder)).toBe(false);
  const log = stripVTControlCharacters(run(['scripts/bombadil/run.mjs', 'spa', '--time-limit', '8s', '--output-path', folder]));
  writeFileSync(join(output, 'bombadil.log'), log);
  expect(log).toContain('Test finished after time limit!');
  expect(statSync(join(folder, 'trace.bin')).size).toBeGreaterThan(0);
  const samples = [...log.matchAll(/^\d+:\d+\.\d+ (Trigger\w+)\(\)/gm)].map(match => match[1]);
  expect(samples.length).toBeGreaterThanOrEqual(4);
  expect(new Set(samples).size).toBeGreaterThanOrEqual(2);
  expect(samples).toEqual(expect.arrayContaining(['TriggerOpenDetails', 'TriggerBackOverview']));

  await page.goto('/tests/fixtures/spa-test-target.html');
  const place = page.getByTestId('spa-active-place');
  const transition = page.getByTestId('spa-last-transition');
  await expect(place).toHaveText('p_spa_overview');
  const boot = await page.locator('#spa-boot-nonce').textContent();
  const steps = [];
  for (const [button, target, firing] of [
    ['btn-open-details', 'p_spa_details', 't_spa_open_details'],
    ['btn-back-overview', 'p_spa_overview', 't_spa_back_overview'],
  ]) {
    await page.getByTestId(button).click();
    await expect(place).toHaveText(target);
    await expect(transition).toHaveText(firing);
    await expect(page.locator('#spa-boot-nonce')).toHaveText(boot);
    steps.push({ place: await place.textContent(), firing: await transition.textContent() });
  }

  const observations = {
    'check-net': { source: 'model_check', class: 'proof', tier: 'model', bounds },
    bombadil: { source: 'pbt', class: 'property', tier: 'sample', samples },
    playwright: { source: 'test', class: 'runtime', tier: 'runtime', browser: browser.version(), steps },
  };
  expect(observations['check-net'].tier).not.toBe(observations.playwright.tier);
  writeFileSync(join(output, 'net.log'), model);
  writeFileSync(join(output, 'observations.json'), JSON.stringify(observations));
});
