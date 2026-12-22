import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('PageSim packages work together outside the workspace', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'pagesim-consumer-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true }));

  const root = join(import.meta.dirname, '..');
  const [command, ...prefix] = process.env.npm_execpath
    ? [process.execPath, process.env.npm_execpath] : ['npm'];
  const npm = (...args) => execFileSync(command, [...prefix, ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, npm_config_cache: join(cwd, 'cache') },
  });
  const archives = ['core', 'islands', 'markdown-renderer', 'p2p'].map(name => {
    const source = join(root, 'packages', name);
    const [packed] = JSON.parse(npm('pack', source, '--json', '--ignore-scripts'));
    assert.equal(packed.name, '@pkcjs/' + name);
    assert.equal(packed.version, '0.0.1');
    return join(cwd, packed.filename);
  });
  // Use the workspace's locked third-party dependencies even with an empty npm cache.
  const prerequisites = ['preact', 'katex'].map(name => join(root, 'node_modules', name));
  npm('install', '--offline', '--ignore-scripts', '--no-fund', '--no-audit', ...prerequisites, ...archives);
  execFileSync(process.execPath, ['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    import { registerPkcIslands } from '@pkcjs/islands';
    import markdown from '@pkcjs/markdown-renderer';
    import p2p, * as api from '@pkcjs/p2p';
    import { ConnectionManager } from '@pkcjs/p2p/connection';
    import { DiscoveryManager } from '@pkcjs/p2p/discovery';
    import { QRCodeGenerator, QRCodeScanner } from '@pkcjs/p2p/qr-code';
    import { resolveP2PConfig } from '@pkcjs/p2p/config';
    globalThis.document = { baseURI: 'https://example.invalid/' };
    const { PKC } = await import('@pkcjs/core');
    assert.equal(PKC.ctx.root, document.baseURI);
    assert.equal(typeof registerPkcIslands, 'function');
    assert.equal(markdown.id, 'markdown-renderer');
    assert.equal(p2p, api.P2PModule);
    assert.equal(api.Connection, ConnectionManager);
    assert.equal(api.Discovery, DiscoveryManager);
    assert.equal(api.QRCode, QRCodeGenerator);
    assert.equal(api.QRCodeScanner, QRCodeScanner);
    assert.equal(api.resolveP2PConfig, resolveP2PConfig);
  `], { cwd });
});
