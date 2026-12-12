import http from 'node:http';

/**
 * Loopback fake OpenAI-compatible & Ollama `/api/tags` server for `TKN-13` tests.
 * Supports scripted fault schedules: `ok`, `fail_before_delta`, `drop_after_first_delta`,
 * `slow_stream`, and `redirect`.
 */
export async function startFakeProvider(initialConfig = {}) {
  let config = {
    mode: 'ok',
    models: ['llama3.2:latest', 'nomic-embed-text'],
    deltas: ['Hello ', 'from ', 'fake!'],
    delayMs: 0,
    redirectTarget: null,
    ...initialConfig,
  };
  const requests = [];

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        body: bodyText,
      });

      if (config.mode === 'redirect' && config.redirectTarget) {
        res.writeHead(302, { Location: config.redirectTarget });
        res.end();
        return;
      }

      if (req.url && req.url.startsWith('/api/tags')) {
        if (config.mode === 'fail_before_delta') {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('unavailable');
          return;
        }
        const payload = JSON.stringify({ models: config.models.map((name) => ({ name })) });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(payload);
        return;
      }

      if (config.mode === 'fail_before_delta') {
        res.writeHead(503, { 'Content-Type': 'text/plain' });
        res.end('upstream unavailable');
        return;
      }

      if (config.mode === 'drop_after_first_delta') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        const first = config.deltas[0] ?? 'partial';
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: first } }] })}\n\n`);
        setTimeout(() => {
          req.socket?.destroy();
        }, 15);
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      const deltas = config.deltas.length > 0 ? config.deltas : ['ok'];
      let idx = 0;
      const sendNext = () => {
        if (res.writableEnded || res.destroyed) return;
        if (idx < deltas.length) {
          const content = deltas[idx++];
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
          if (config.delayMs > 0) setTimeout(sendNext, config.delayMs);
          else setImmediate(sendNext);
        } else {
          res.write('data: [DONE]\n\n');
          res.end();
        }
      };
      if (config.delayMs > 0) setTimeout(sendNext, config.delayMs);
      else sendNext();
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}`;

  return {
    url,
    port,
    setConfig(next) {
      config = { ...config, ...next };
    },
    resetRequests() {
      requests.length = 0;
    },
    getRequests() {
      return [...requests];
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
