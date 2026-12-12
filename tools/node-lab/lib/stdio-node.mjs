import { appEnvironment } from './environment.mjs';
import { spawn } from 'node:child_process';
import { canonicalJson, sha256 } from './canonical-json.mjs';

const MAX_FRAME = 1048576;
export class RpcError extends Error {
  constructor(frame, method) {
    super(method + ': ' + frame.error.message);
    this.kind = frame.error.data.kind;
    this.code = frame.error.code;
  }
}

export class StdioNode {
  #pending = new Map();
  #seq = 0;
  #rest = Buffer.alloc(0);
  #failed;
  #stderr = '';
  #exit;

  constructor(bin, profile, role = 'console', vaultRoot, extraArgs = []) {
    this.role = role;
    this.child = spawn(
      bin,
      [
        'serve',
        '--stdio',
        '--role',
        role,
        '--profile-dir',
        profile,
        '--keystore',
        'file',
        ...(vaultRoot ? ['--vault-root', vaultRoot] : []),
        ...extraArgs,
      ],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: appEnvironment(),
      },
    );
    this.#exit = new Promise((resolve) => {
      this.child.once('error', (error) => {
        this.#fail(error);
        resolve({ code: null, error });
      });
      this.child.once('close', (code, signal) => {
        if (this.#pending.size || this.#rest.length || code !== 0)
          this.#fail(new Error(`node closed (${code ?? signal}): ${this.#stderr}`));
        resolve({ code, signal });
      });
    });
    this.child.stderr.on('data', (bytes) => {
      this.#stderr = (this.#stderr + bytes.toString('utf8')).slice(-4096);
    });
    // A rejected second writer may close stdin before stderr flushes its typed reason.
    this.child.stdin.on('error', (error) => {
      if (error.code !== 'EPIPE') this.#fail(error);
    });
    this.child.stdout.on('data', (bytes) => {
      try {
        this.#rest = Buffer.concat([this.#rest, bytes]);
        for (let end; (end = this.#rest.indexOf(10)) >= 0;) {
          if (end + 1 > MAX_FRAME) throw new Error('oversized reply');
          const line = this.#rest.subarray(0, end);
          this.#rest = this.#rest.subarray(end + 1);
          this.#receive(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line)));
        }
        if (this.#rest.length >= MAX_FRAME) throw new Error('oversized unterminated reply');
      } catch (error) {
        this.#fail(error);
      }
    });
  }

  #fail(error) {
    this.#failed ??= error;
    for (const item of this.#pending.values()) item.reject(error);
    this.#pending.clear();
  }
  #receive(frame) {
    if (frame.jsonrpc !== '2.0') throw new Error('invalid JSON-RPC version');
    if (frame.method === 'stream.event') {
      const event = frame.params;
      const item = this.#pending.get(event.id);
      if (!item || !item.onEvent || event.seq !== item.next++ || !['data', 'progress'].includes(event.kind)) {
        throw new Error('unexpected stream event or sequence');
      }
      item.onEvent(event);
      return;
    }
    const item = this.#pending.get(frame.id);
    if (!item || 'result' in frame === 'error' in frame)
      throw new Error('unknown, repeated, or malformed terminal response');
    if ('error' in frame) {
      if (typeof frame.error?.data?.kind !== 'string') throw new Error('untyped error response');
      const expected = { UnknownMethod: -32601, InvalidParams: -32602 }[frame.error.data.kind] ?? -32000;
      if (frame.error.code !== expected) throw new Error('error code differs from declared kind');
      this.#pending.delete(frame.id);
      item.reject(new RpcError(frame, item.method));
      return;
    }
    if (frame.result.digest !== 'sha256:' + sha256(canonicalJson(frame.result.value)))
      throw new Error('reply digest mismatch');
    this.#pending.delete(frame.id);
    item.resolve(frame.result.value);
  }

  start(method, params = {}, onEvent) {
    if (this.#failed) throw this.#failed;
    const id = ++this.#seq;
    const bytes = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    if (bytes.length > MAX_FRAME) throw new Error('request exceeds frame limit');
    let timer;
    const reply = new Promise((resolve, reject) => {
      this.#pending.set(id, { method, resolve, reject, onEvent, next: 0 });
      timer = setTimeout(() => this.#fail(new Error('request timed out: ' + method)), 90000);
      this.child.stdin.write(bytes);
    }).finally(() => clearTimeout(timer));
    // A start caller may attach its terminal assertion after observing stream events.
    reply.catch(() => {});
    return { id, reply };
  }
  call(method, params) {
    return this.start(method, params).reply;
  }
  get stderr() {
    return this.#stderr;
  }

  open() {
    return this.call('session.open', { window: this.role });
  }
  async close() {
    if (!this.child.stdin.destroyed) this.child.stdin.end();
    const timer = setTimeout(() => {
      this.child.kill();
    }, 5000);
    try {
      await this.#exit;
    } finally {
      clearTimeout(timer);
    }
    if (this.#failed) throw this.#failed;
  }
}

export async function withNode(bin, profile, role, operation, vaultRoot, extraArgs = []) {
  const node = new StdioNode(bin, profile, role, vaultRoot, extraArgs);
  try {
    return await operation(node);
  } finally {
    await node.close();
  }
}
