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

/**
 * Test-only static server for `app/frontend/dist/` (`TKN-15`, lane L4).
 * Confines every file read inside `distDir`, injects `<script src="/__tkn_bridge__/invoke-shim.js">`
 * into served HTML pages, and proxies `/__tkn_bridge__/*` to the loopback HTTP bridge.
 */
export async function startComposedStaticServer({ distDir, bridgeUrl, port = 0, fixtureHash = null }) {
  const rootDir = path.resolve(distDir);
  const shimSource = fs.readFileSync(SHIM_PATH, 'utf8');

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (pathname === '/__tkn_bridge__/invoke-shim.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(shimSource);
      return;
    }

    if (pathname.startsWith('/__tkn_bridge__/')) {
      const target = new URL(reqUrl.pathname + reqUrl.search, bridgeUrl);
      const bodyChunks = [];
      for await (const c of req) bodyChunks.push(c);
      try {
        const upstream = await fetch(target, {
          method: req.method,
          headers: { 'content-type': req.headers['content-type'] || 'application/json' },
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

    // Strict canonical confinement inside rootDir (rejects `..` and escapes).
    const rel = pathname.replace(/^\/+/, '');
    let candidate = path.resolve(rootDir, rel);
    if (!candidate.startsWith(rootDir + path.sep) && candidate !== rootDir) {
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('Forbidden');
      return;
    }
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      candidate = path.join(candidate, 'index.html');
    }
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
      return;
    }

    const ext = path.extname(candidate).toLowerCase();
    const mime = MIME[ext] || 'application/octet-stream';
    if (ext === '.html') {
      let html = fs.readFileSync(candidate, 'utf8');
      const injectTag = '<script src="/__tkn_bridge__/invoke-shim.js"></script>';
      html = html.includes('<head>') ? html.replace('<head>', `<head>${injectTag}`) : `${injectTag}${html}`;
      if (fixtureHash && html.includes('id="dp-drag-surface-root"')) {
        html = html.replace(
          'id="dp-drag-surface-root"',
          `id="dp-drag-surface-root" data-fixture-hash="${fixtureHash}"`,
        );
      }
      res.writeHead(200, { 'content-type': mime, 'cache-control': 'no-store' });
      res.end(html);
      return;
    }

    res.writeHead(200, { 'content-type': mime });
    fs.createReadStream(candidate).pipe(res);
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
