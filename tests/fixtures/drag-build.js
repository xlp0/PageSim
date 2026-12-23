import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { createRecord, qualify } from 'clm-kernel/primitives';
import { canonicalJson } from '../../js/harness/test-run-schema.js';

const net = yaml.load(fs.readFileSync(new URL('../../src/net/composed-app-net.yaml', import.meta.url), 'utf8'));

export function fixtureBuild(env = process.env) {
  const { variable, output } = net.fixtureBuild;
  if (variable !== 'TKN_WEB_BUILD_DIR' || output !== 'dist-pwa-test' || !env[variable]) {
    throw new Error('Set TKN_WEB_BUILD_DIR to the detached dist-pwa-test build');
  }
  const dir = fs.realpathSync(env[variable]);
  const pack = JSON.parse(fs.readFileSync(path.join(dir, 'offline-assets.json'), 'utf8'));
  if (path.basename(dir) !== output || pack.outputRoot !== output || !/^[0-9a-f]{16}$/.test(pack.packVersion)) {
    throw new Error('Expected a detached dist-pwa-test pack');
  }
  for (const page of ['cp03-harness', 'dp-drag-surface']) {
    const file = path.join(dir, page, 'index.html');
    if (fs.realpathSync(file) !== file || !fs.statSync(file).isFile()) throw new Error('Invalid test route');
  }
  return { dir, packVersion: pack.packVersion };
}

export function address(bytes) {
  return qualify(createRecord(bytes, { algorithm: 'blake3' })).asPrefixed();
}

// Hash the bytes served by the selected build, including the offline manifest.
// The pack version is only a display label and cannot stand in for build_ref.
export function treeIdentity(directory) {
  if (!fs.lstatSync(directory).isDirectory()) throw Error("Expected build directory");
  const files = [];
  for (const name of fs.readdirSync(directory, { recursive: true }).sort()) {
    const file = path.join(directory, name);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) continue;
    if (!stat.isFile()) throw new Error('Unexpected link or special file in test build');
    const raw = fs.readFileSync(file);
    files.push({ path: '/' + name.split(path.sep).join('/'), length: raw.byteLength, ref: address(raw) });
  }
  files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  const manifest = Buffer.from(canonicalJson({ schema: 'aft.web-build.v1', files }));
  return { files, manifest };
}

export function fixtureIdentity(build) {
  const { files, manifest } = treeIdentity(build.dir);
  return {
    manifest,
    build_ref: address(manifest),
    fixture_ref: files.find(row => row.path === '/dp-drag-surface/index.html').ref,
    packVersion: build.packVersion,
  };
}
