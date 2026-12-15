import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sha256 } from '../lib/canonical-json.mjs';
import { appEnvironment } from '../lib/environment.mjs';
import { stopGroup } from '../lib/process-group.mjs';
import { digestFile } from '../lib/receipt.mjs';

export const meta = {
  name: 'native-release-smoke',
  requires: ['TKN_APP_BINARY'],
  min_tests: 3,
};

function defaultAppDataDir() {
  if (process.platform === 'linux') {
    return join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'gov.tech.mcard.node');
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'gov.tech.mcard.node');
  }
  if (process.platform === 'win32') {
    return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'gov.tech.mcard.node');
  }
  throw new Error('unsupported platform for release-smoke: ' + process.platform);
}

async function waitForFile(path, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      const text = await readFile(path, 'utf8').catch(() => '');
      if (text.trim()) return Buffer.from(text, 'utf8');
    }
    await delay(250);
  }
  throw new Error('timed out waiting for release ready.json at ' + path);
}

export async function run({ paths, output }) {
  const binary = paths.TKN_APP_BINARY;
  const defaultDir = defaultAppDataDir();

  // 1. Refuse to run if default app data directory already exists.
  assert.equal(
    existsSync(defaultDir),
    false,
    'refusing release smoke: default app data directory already exists: ' + defaultDir,
  );
  let tests = 1;

  const ignoredProfile = join(output, 'ignored-profile');
  const ignoredPick = join(output, 'ignored-pick');
  await mkdir(ignoredProfile, { recursive: true, mode: 0o700 });
  await mkdir(ignoredPick, { recursive: true, mode: 0o700 });

  const env = appEnvironment(ignoredProfile, {
    TKN_TEST_PICK_PATH: ignoredPick,
  });

  const useXvfb = process.platform === 'linux' && !process.env.DISPLAY;
  const cmd = useXvfb ? 'xvfb-run' : binary;
  const cmdArgs = useXvfb ? ['-a', binary] : [];
  const child = spawn(cmd, cmdArgs, {
    env,
    detached: process.platform !== 'win32',
    stdio: 'ignore',
    windowsHide: true,
  });

  let readyBytes;
  let ready;
  try {
    child.once('error', (err) => {
      throw err;
    });
    // 2. Launch release binary with test overrides set; verify ready.json lands in defaultDir with overrides ignored.
    const readyPath = join(defaultDir, 'ready.json');
    readyBytes = await waitForFile(readyPath, 30_000);
    ready = JSON.parse(readyBytes.toString('utf8'));
    assert.equal(ready.flavour, 'release', `expected ready.flavour === 'release', got ${ready.flavour}`);
    assert.equal(ready.profile_dir_overridden, false, 'release build must ignore TKN_PROFILE_DIR');
    assert.equal(ready.mount_count, 0, 'fresh release smoke directory must have mount_count === 0');
    assert.equal(
      existsSync(join(ignoredProfile, 'ready.json')),
      false,
      'release build must not write ready.json to ignored TKN_PROFILE_DIR',
    );
    tests++;
  } finally {
    await stopGroup(child.pid).catch(() => {});
    await rm(defaultDir, { recursive: true, force: true });
  }

  // 3. Verify clean removal of disposable default directory and bind release-ready.json to artifact digest.
  assert.equal(existsSync(defaultDir), false, 'failed to remove disposable default app data directory');
  const binary_sha256 = await digestFile(binary);
  const observation = {
    schema: 'tkn.release_ready.v1',
    binary_sha256,
    os: process.platform,
    arch: process.arch,
    ready,
    ready_sha256: sha256(readyBytes),
    overrides_ignored: true,
  };
  await writeFile(join(output, 'release-ready.json'), JSON.stringify(observation, null, 2) + '\n');
  tests++;
  console.log(JSON.stringify(observation));
  return { tests, skips: 0, binary_sha256, ready };
}
