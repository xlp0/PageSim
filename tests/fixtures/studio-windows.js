import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { address, fixtureBuild, fixtureIdentity } from './drag-build.js';
import { startComposedStaticServer } from '../../tools/node-lab/lib/static-server.mjs';

export async function serveWindows(info) {
  const output = process.env.TKN_EVIDENCE_DIR || info.outputPath('evidence');
  const build = fixtureBuild();
  const { manifest, build_ref, packVersion } = fixtureIdentity(build);
  const assets = JSON.parse(manifest).files;
  const fixture = Object.fromEntries(['console', 'workbench'].map(role => [
    role, assets.find(row => row.path === '/' + role + '/index.html').ref,
  ]));
  const body = Buffer.from(JSON.stringify(fixture));
  const save = (name, bytes) => {
    const file = path.join(output, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  };
  save('windows.json', body);
  save('build.json', manifest);
  const server = await startComposedStaticServer({ distDir: build.dir, staticOnly: true });
  async function open(page, role) {
    const response = await page.goto(server.baseUrl + '/' + role + '/');
    expect(response.ok()).toBe(true);
    expect(address(await response.body())).toBe(fixture[role]);
    await expect(page.locator('#kenotic-shell[data-workbench-state="ready"][data-host="web_detached"]')).toBeVisible();
    return role + '/' + await page.evaluate(() => performance.timeOrigin);
  }
  return { open, server, save, identity: { build_ref, fixture_ref: address(body), packVersion } };
}

export async function layout(page) {
  const result = await page.evaluate(() => {
    const head = JSON.parse(localStorage.getItem('clm:workbench:v2'));
    const ref = head?.layout_ref;
    return { ref, body: ref && localStorage.getItem('clm:workbench:record:' + ref) };
  });
  if (result.ref) expect(address(Buffer.from(result.body))).toBe(result.ref);
  return result;
}
