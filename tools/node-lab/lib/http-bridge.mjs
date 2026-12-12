import crypto from 'node:crypto';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { canonicalJson, sha256 } from './canonical-json.mjs';
import { appEnvironment } from './environment.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA = JSON.parse(readFileSync(path.resolve(THIS_DIR, '../contracts/gateway-schema.json'), 'utf8'));
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_STDERR_BYTES = 8 * 1024;

const CMD_TO_METHOD = new Map([['stream_cancel', 'stream.cancel']]);
for (const m of SCHEMA['x-node'].methods) {
  CMD_TO_METHOD.set(m.name.replaceAll('.', '_'), m.name);
}

class RawStdioBridge {
  #pending = new Map();
  #rest = Buffer.alloc(0);
  #stderrTail = '';
  #failed = null;
  #seq = 0;

  constructor(bin, profile, role = 'console') {
    this.role = role;
    this.child = spawn(
      bin,
      ['serve', '--stdio', '--role', role, '--profile-dir', profile, '--keystore', 'file'],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: appEnvironment() },
    );
    this.child.stderr.on('data', (chunk) => {
      this.#stderrTail = (this.#stderrTail + chunk.toString('utf8')).slice(-MAX_STDERR_BYTES);
    });
    this.child.stdout.on('data', (chunk) => {
      try {
        this.#rest = Buffer.concat([this.#rest, chunk]);
        for (let end; (end = this.#rest.indexOf(10)) >= 0;) {
          const line = this.#rest.subarray(0, end).toString('utf8');
          this.#rest = this.#rest.subarray(end + 1);
          if (!line.trim()) continue;
          this.#onFrame(JSON.parse(line));
        }
      } catch (err) {
        this.#failAll(err);
      }
    });
    this.child.once('error', (err) => this.#failAll(err));
    this.child.once('close', (code) => {
      if (this.#pending.size > 0) this.#failAll(new Error(`stdio node exited (${code}): ${this.#stderrTail}`));
    });
  }

  #failAll(err) {
    this.#failed ??= err;
    for (const p of this.#pending.values()) p.reject(err);
    this.#pending.clear();
  }

  #onFrame(frame) {
    if (frame.method === 'stream.event') {
      const item = this.#pending.get(frame.params?.id);
      if (item) {
        const mapped = item.clientId !== undefined
          ? { ...frame, params: { ...frame.params, id: item.clientId } }
          : frame;
        item.events.push(mapped);
      }
      return;
    }
    const item = this.#pending.get(frame.id);
    if (!item) return;
    this.#pending.delete(frame.id);
    const outFrame = item.clientId !== undefined ? { ...frame, id: item.clientId } : frame;
    item.resolve({ frame: outFrame, events: item.events });
  }

  sendRaw(method, params, clientId) {
    if (this.#failed) return Promise.reject(this.#failed);
    const wireId = ++this.#seq;
    const payload = JSON.stringify({ jsonrpc: '2.0', id: wireId, method, params: params ?? {} }) + '\n';
    return new Promise((resolve, reject) => {
      this.#pending.set(wireId, { resolve, reject, events: [], clientId });
      this.child.stdin.write(payload);
    });
  }

  async close() {
    try {
      if (!this.child.stdin.destroyed) this.child.stdin.end();
    } catch {}
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try { this.child.kill('SIGKILL'); } catch {}
        resolve();
      }, 3000);
      this.child.once('close', () => { clearTimeout(t); resolve(); });
    });
  }
}

function applyFaultInjection(method, frame, injectMode) {
  if (!injectMode || !frame || !frame.result) return frame;
  if (injectMode === 'invalid-digest') {
    const orig = String(frame.result.digest || 'sha256:' + '0'.repeat(64));
    const flipped = orig.endsWith('0') ? orig.slice(0, -1) + '1' : orig.slice(0, -1) + '0';
    return { ...frame, result: { ...frame.result, digest: flipped } };
  }
  if (injectMode === 'substituted-bytes' && method === 'card.get' && frame.result.value) {
    const tamperedVal = {
      ...frame.result.value,
      content: Buffer.from('TKN15-SUBSTITUTED-UNVERIFIED-BYTES', 'utf8').toString('base64'),
    };
    const validTamperedDigest = 'sha256:' + sha256(canonicalJson(tamperedVal));
    return { ...frame, result: { value: tamperedVal, digest: validTamperedDigest } };
  }
  return frame;
}

async function readBoundedBody(req) {
  const chunks = [];
  let total = 0;
  for await (const c of req) {
    total += c.length;
    if (total > MAX_BODY_BYTES) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function startHttpBridge({ nodeBin, profile, role = 'console', inject = null, port = 0 }) {
  const node = new RawStdioBridge(nodeBin, profile, role);
  const bridgeToken = crypto.randomBytes(24).toString('hex');
  const callsByMethod = {};
  let currentInject = inject;
  let currentDelayMs = 0;
  let sessionOpened = false;
  let sessionPromise = null;

  async function ensureSession() {
    if (sessionOpened) return;
    if (!sessionPromise) {
      sessionPromise = (async () => {
        const status = await node.sendRaw('identity.first_run_status', {});
        const val = status.frame?.result?.value ?? {};
        const step = val.step ?? val.state ?? 'uninitialized';
        if (step === 'none' || step === 'uninitialized' || step === 'empty' || val.initialized === false) {
          await node.sendRaw('identity.create', { node_name: 'l4-composed-node' });
          const exp = await node.sendRaw('identity.export_recovery', { passphrase: 'l4-test-passphrase-123' });
          await node.sendRaw('identity.verify_recovery', {
            bundle: exp.frame.result.value.bundle,
            passphrase: 'l4-test-passphrase-123',
          });
        }
        const opened = await node.sendRaw('session.open', { window: role });
        if (opened.frame?.error) {
          throw new Error(`session.open failed (step=${JSON.stringify(val)}): ${JSON.stringify(opened.frame)}`);
        }
        sessionOpened = true;
      })().catch((err) => {
        sessionPromise = null;
        throw err;
      });
    }
    return sessionPromise;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.headers['x-tkn-bridge-token'] !== bridgeToken) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid bridge token' }));
      return;
    }

    try {
      const bodyText = req.method === 'GET' || req.method === 'HEAD' ? '' : await readBoundedBody(req);
      if (req.method === 'GET' && url.pathname === '/__tkn_bridge__/stats') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ callsByMethod, inject: currentInject, role }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/__tkn_bridge__/set-inject') {
        const parsed = bodyText ? JSON.parse(bodyText) : {};
        currentInject = parsed.inject ?? null;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ inject: currentInject }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/__tkn_bridge__/invoke') {
        const { command, args } = JSON.parse(bodyText || '{}');
        const suffix = String(command || '').replace(/^plugin:clm\|/, '');
        const method = CMD_TO_METHOD.get(suffix);
        if (!method) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: `Unknown command: ${command}` }));
          return;
        }
        if (method !== 'session.open' && method !== 'identity.first_run_status' && method !== 'node.methods') {
          await ensureSession();
        }
        callsByMethod[method] = (callsByMethod[method] || 0) + 1;
        const { frame, events } = await node.sendRaw(method, args?.params ?? {}, args?.id);
        if (currentDelayMs > 0 && method === 'card.get') {
          await new Promise((r) => setTimeout(r, currentDelayMs));
        }
        const outFrame = applyFaultInjection(method, frame, currentInject);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ frame: outFrame, events }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    } catch (err) {
      const code = Number(err?.status) || 500;
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: String(err?.message ?? err) }));
    }
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    port: addr.port,
    bridgeToken,
    ensureSession,
    callRaw: (method, params) => node.sendRaw(method, params),
    setInject: (mode) => { currentInject = mode; },
    setDelayMs: (ms) => { currentDelayMs = Math.max(0, Number(ms) || 0); },
    getStats: () => ({ callsByMethod: { ...callsByMethod }, inject: currentInject }),
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
      await node.close();
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const get = (flag, fb = null) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : fb;
  };
  const nodeBin = get('--node-bin') || process.env.TKN_NODE_BIN;
  const profile = get('--profile');
  const inject = get('--inject');
  const port = Number(get('--port', '0'));
  if (!nodeBin || !profile) {
    console.error('Usage: node http-bridge.mjs --node-bin <path> --profile <dir> [--inject invalid-digest]');
    process.exit(2);
  }
  const bridge = await startHttpBridge({ nodeBin, profile, inject, port });
  console.log(JSON.stringify({ baseUrl: bridge.baseUrl, inject }));
}
