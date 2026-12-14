import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { members, stopGroup } from './process-group.mjs';
import { StdioNode } from './stdio-node.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
export const REFERENCE_APP_PATH = join(
  REPO_ROOT,
  'clm',
  'tests',
  'python',
  'toolkit',
  'reticulum_reference_app.py',
);

export const PINNED_RNS_VERSION = '1.6.2';

export function hostInfo() {
  return {
    platform: process.platform,
    arch: process.arch,
    hostname: os.hostname(),
  };
}

export function verifyRnsdVersion(rnsdBin, expected = PINNED_RNS_VERSION) {
  const out = execFileSync(rnsdBin, ['--version'], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
  assert.ok(
    out.includes(`rnsd ${expected}`),
    `expected rnsd ${expected}, got: ${out}`,
  );
  return out;
}

export async function allocatePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

async function waitForTcpPort(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise((done) => {
      const sock = net.createConnection({ host: '127.0.0.1', port });
      sock.once('connect', () => {
        sock.destroy();
        done(true);
      });
      sock.once('error', () => {
        sock.destroy();
        done(false);
      });
    });
    if (ok) return;
    await delay(100);
  }
  throw new Error(`rnsd TCP port 127.0.0.1:${port} did not open within ${timeoutMs}ms`);
}

export function renderRelayConfig(port) {
  return [
    '[reticulum]',
    '  enable_transport = Yes',
    '  share_instance = No',
    '[logging]',
    '  loglevel = 2',
    '[interfaces]',
    '  [[Lab TCP Relay]]',
    '    type = TCPServerInterface',
    '    enabled = Yes',
    '    listen_ip = 127.0.0.1',
    `    listen_port = ${port}`,
    '',
  ].join('\n');
}

export function renderClientConfig(port) {
  return [
    '[reticulum]',
    '  enable_transport = No',
    '  share_instance = No',
    '[logging]',
    '  loglevel = 2',
    '[interfaces]',
    '  [[Lab TCP Client]]',
    '    type = TCPClientInterface',
    '    enabled = Yes',
    '    target_host = 127.0.0.1',
    `    target_port = ${port}`,
    '',
  ].join('\n');
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

async function killChildTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill('SIGTERM');
  } catch {}
  for (let i = 0; i < 30; i++) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await delay(100);
  }
  try {
    child.kill('SIGKILL');
  } catch {}
  if (child.pid) {
    await stopGroup(child.pid);
  }
}

export async function startRnsd({ rnsdBin, configDir, port }) {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await writeFile(join(configDir, 'config'), renderRelayConfig(port), { mode: 0o600 });
  const child = spawn(rnsdBin, ['--config', configDir], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-4096);
  });
  try {
    await waitForTcpPort(port, 15000);
  } catch (err) {
    await killChildTree(child);
    throw new Error(`${err.message}: ${stderr}`);
  }
  return {
    child,
    port,
    configDir,
    async stop() {
      await killChildTree(child);
    },
  };
}

class JsonlProcess {
  #rest = Buffer.alloc(0);
  #events = [];
  #waiters = [];
  #stderr = '';
  #closed = false;

  constructor(child) {
    this.child = child;
    child.stderr.on('data', (b) => {
      this.#stderr = (this.#stderr + b.toString('utf8')).slice(-4096);
    });
    child.stdout.on('data', (b) => {
      this.#rest = Buffer.concat([this.#rest, b]);
      for (let idx; (idx = this.#rest.indexOf(10)) >= 0;) {
        const raw = this.#rest.subarray(0, idx).toString('utf8').trim();
        this.#rest = this.#rest.subarray(idx + 1);
        if (!raw) continue;
        let frame;
        try {
          frame = JSON.parse(raw);
        } catch {
          continue;
        }
        this.#events.push(frame);
        for (let i = this.#waiters.length - 1; i >= 0; i--) {
          if (this.#waiters[i].pred(frame)) {
            const w = this.#waiters.splice(i, 1)[0];
            clearTimeout(w.timer);
            w.resolve(frame);
          }
        }
      }
    });
    child.once('close', () => {
      this.#closed = true;
      for (const w of this.#waiters.splice(0)) {
        clearTimeout(w.timer);
        w.reject(new Error(`process exited while waiting: ${this.#stderr}`));
      }
    });
  }

  get events() {
    return this.#events;
  }

  get stderr() {
    return this.#stderr;
  }

  writeRaw(line) {
    this.child.stdin.write(line + '\n');
  }

  sendJson(obj) {
    this.writeRaw(JSON.stringify(obj));
  }

  waitFor(pred, timeoutMs = 60000, fromIndex = 0, label = 'frame') {
    for (let i = fromIndex; i < this.#events.length; i++) {
      if (pred(this.#events[i])) return Promise.resolve(this.#events[i]);
    }
    if (this.#closed) {
      return Promise.reject(new Error(`process already closed while waiting for ${label}: ${this.#stderr}`));
    }
    return new Promise((resolveFrame, rejectFrame) => {
      const waiter = {
        pred,
        resolve: resolveFrame,
        reject: rejectFrame,
        timer: setTimeout(() => {
          const pos = this.#waiters.indexOf(waiter);
          if (pos >= 0) this.#waiters.splice(pos, 1);
          rejectFrame(new Error(`timed out after ${timeoutMs}ms waiting for ${label}; seen=${this.#events.length}; stderr=${this.#stderr}`));
        }, timeoutMs),
      };
      this.#waiters.push(waiter);
    });
  }

  async stop() {
    if (!this.child.stdin.destroyed) {
      try {
        this.child.stdin.end();
      } catch {}
    }
    await killChildTree(this.child);
  }
}

export async function startReferenceApp({ pythonBin, configDir, relayPort }) {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await writeFile(join(configDir, 'config'), renderClientConfig(relayPort), { mode: 0o600 });
  const child = spawn(pythonBin, [REFERENCE_APP_PATH, configDir], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  const proc = new JsonlProcess(child);
  const ready = await proc.waitFor((f) => f.kind === 'ready', 30000);
  return {
    child,
    destinationHash: ready.destination_hash,
    send: (cmd) => proc.sendJson(cmd),
    waitFor: (pred, timeoutMs, fromIndex, label) => proc.waitFor(pred, timeoutMs, fromIndex, label),
    events: () => proc.events,
    stop: () => proc.stop(),
  };
}

export async function startSidecarPeer({ sidecarBin, configDir, relayPort, seedHex }) {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  const seed = seedHex ?? randomBytes(32).toString('hex');
  const child = spawn(sidecarBin, ['--config-dir', configDir], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
  const proc = new JsonlProcess(child);
  proc.writeRaw(seed);
  const render = renderClientConfig(relayPort);
  const renderDigest = sha256Hex(render);
  let nextId = 1;
  const applyId = nextId++;
  proc.sendJson({
    id: applyId,
    kind: 'apply_config',
    render,
    render_digest: renderDigest,
    secrets: {},
  });
  const ready = await proc.waitFor((f) => f.id === applyId && f.kind === 'ready', 30000);

  async function call(cmd, { longOp = false, timeoutMs = 60000 } = {}) {
    const id = nextId++;
    const fromIdx = proc.events.length;
    proc.sendJson({ id, ...cmd });
    if (!longOp) {
      const reply = await proc.waitFor((f) => f.id === id, timeoutMs, fromIdx, `${cmd.kind}#${id} reply`);
      if (reply.kind === 'refused' || reply.kind === 'failed') {
        throw new Error(`sidecar command ${cmd.kind} failed: ${JSON.stringify(reply)}`);
      }
      return reply;
    }
    const ack = await proc.waitFor((f) => f.id === id, timeoutMs, fromIdx, `${cmd.kind}#${id} ack`);
    if (ack.kind === 'refused' || ack.kind === 'failed') {
      throw new Error(`sidecar command ${cmd.kind} refused: ${JSON.stringify(ack)}`);
    }
    if (ack.kind !== 'accepted') return ack;
    const ackIdx = proc.events.indexOf(ack, fromIdx);
    const done = await proc.waitFor(
      (f) => f.id === id && f.kind !== 'accepted',
      timeoutMs,
      ackIdx + 1,
      `${cmd.kind}#${id} completion`,
    );
    if (done.kind === 'refused' || done.kind === 'failed') {
      throw new Error(`sidecar long command ${cmd.kind} failed: ${JSON.stringify(done)}`);
    }
    return done;
  }

  return {
    child,
    seed,
    identityHash: ready.identity_hash,
    call,
    events: () => proc.events,
    waitForEvent: (pred, timeoutMs, fromIndex, label) => proc.waitFor(pred, timeoutMs, fromIndex, label),
    stop: () => proc.stop(),
  };
}

export function startLabNode({ nodeBin, profileDir, sidecarBin, role = 'console', vaultRoot }) {
  return new StdioNode(nodeBin, profileDir, role, vaultRoot, ['--rnsd', sidecarBin]);
}

export function countLeftoverProcesses(rootPids) {
  let count = 0;
  for (const pid of rootPids) {
    if (!pid) continue;
    count += members(pid).length;
  }
  return count;
}
