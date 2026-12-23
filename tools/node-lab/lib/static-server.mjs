import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SHIM_PATH = path.join(THIS_DIR, 'invoke-shim.js');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const MAX_PROXY_BODY_BYTES = 16 * 1024 * 1024;
const STRICT_HASH_RE = /^(?:sha256|blake3|sha3-256):[0-9a-f]{64}$/;

/**
 * Test-only static server for `app/frontend/dist/` (`TKN-15`, lane L4).
 * Confines every file read inside canonical `distDir` (rejecting `..` and symlink escapes),
 * injects `<script src="/__tkn_bridge__/invoke-shim.js">` into served HTML pages,
 * and proxies authenticated `/__tkn_bridge__/*` calls to the loopback HTTP bridge.
 */
export async function startComposedStaticServer({
  distDir,
  bridgeUrl,
  bridgeToken = '',
  port = 0,
  fixtureHash = null,
  staticOnly = false,
}) {
  if (staticOnly && (bridgeUrl || bridgeToken || fixtureHash)) throw new Error('Static-only builds cannot use a bridge');
  const rootDir = fs.realpathSync(path.resolve(distDir));
  const rawShimSource = fs.readFileSync(SHIM_PATH, 'utf8');
  const shimSource = `window.__TKN_BRIDGE_TOKEN__ = ${JSON.stringify(bridgeToken)};\n${rawShimSource}`;
  const safeFixtureHash = fixtureHash && STRICT_HASH_RE.test(fixtureHash) ? fixtureHash : null;

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    let pathname;
    try {
      pathname = decodeURIComponent(reqUrl.pathname);
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain' });
      res.end('Bad Request');
      return;
    }

    if (staticOnly && pathname.startsWith('/__tkn_bridge__/')) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (pathname === '/__tkn_bridge__/invoke-shim.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(shimSource);
      return;
    }

    if (pathname.startsWith('/__tkn_bridge__/')) {
      if (bridgeToken && req.headers['x-tkn-bridge-token'] !== bridgeToken) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Forbidden' }));
        return;
      }
      const target = new URL(reqUrl.pathname + reqUrl.search, bridgeUrl);
      const bodyChunks = [];
      let bodyBytes = 0;
      for await (const c of req) {
        bodyBytes += c.length;
        if (bodyBytes > MAX_PROXY_BODY_BYTES) {
          res.writeHead(413, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Payload too large' }));
          return;
        }
        bodyChunks.push(c);
      }
      try {
        const upstream = await fetch(target, {
          method: req.method,
          headers: {
            'content-type': req.headers['content-type'] || 'application/json',
            ...(bridgeToken ? { 'x-tkn-bridge-token': bridgeToken } : {}),
          },
          body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(bodyChunks),
        });
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(upstream.status, {
          'content-type': upstream.headers.get('content-type') || 'application/json',
          'cache-control': 'no-store',
        });
        res.end(buf);
      } catch (err) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: String(err?.message ?? err) }));
      }
      return;
    }

    const rel = pathname.replace(/^\/+/, '');
    let candidate = path.resolve(rootDir, rel);
    if (!candidate.startsWith(rootDir + path.sep) && candidate !== rootDir) {
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('Forbidden');
      return;
    }
    const stat = fs.statSync(candidate, { throwIfNoEntry: false });
    if (stat?.isDirectory()) {
      candidate = path.join(candidate, 'index.html');
    }
    let realCandidate;
    try {
      realCandidate = fs.realpathSync(candidate);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
      return;
    }
    if (!realCandidate.startsWith(rootDir + path.sep) && realCandidate !== rootDir) {
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('Forbidden');
      return;
    }
    const realStat = fs.statSync(realCandidate, { throwIfNoEntry: false });
    if (!realStat?.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
      return;
    }

    const ext = path.extname(realCandidate).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';
    // Detached Studio uses the exact file body and browser cache semantics.
    if (ext === '.html' && !staticOnly) {
      let html = fs.readFileSync(realCandidate, 'utf8');
      const injectTag = '<script src="/__tkn_bridge__/invoke-shim.js"></script>';
      html = html.includes('<head>')
        ? html.replace('<head>', () => `<head>${injectTag}`)
        : `${injectTag}${html}`;
      if (safeFixtureHash && html.includes('id="dp-drag-surface-root"')) {
        html = html.replace(
          'id="dp-drag-surface-root"',
          () => `id="dp-drag-surface-root" data-fixture-hash="${safeFixtureHash}"`,
        );
      }
      res.writeHead(200, { 'content-type': mime, 'cache-control': 'no-store' });
      res.end(html);
      return;
    }

    res.writeHead(200, { 'content-type': mime, 'content-length': realStat.size });
    fs.createReadStream(realCandidate).pipe(res);
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
