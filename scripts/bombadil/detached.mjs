import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { address, treeIdentity } from '../../tests/fixtures/drag-build.js';
import { canonicalJson } from '../../js/harness/test-run-schema.js';
import { classifyBombadilRun, EXIT, explore, readTrace, violatedProperties, witnessNames } from './classify.mjs';

const write = (file, data) => fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 });

// Freeze the caller's pack before accepting connections. The server never
// resolves request paths against disk or consults a user profile.
function snapshot(plan) {
  const root = fs.realpathSync(plan.build);
  const { files, manifest } = treeIdentity(root);
  const content = new Map();
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(root, file.path));
    if (address(bytes) !== file.ref) throw Error('Pack changed during snapshot');
    content.set(file.path, bytes);
  }
  const pack = JSON.parse(content.get('/offline-assets.json'));
  if (pack.outputRoot !== 'dist-pwa' || !/^[0-9a-f]{16}$/.test(pack.packVersion) ||
      !content.has('/index.html')) throw Error('Expected a detached production PWA');
  write(path.join(plan.outputDir, 'build.json'), manifest);
  return { content, build_ref: address(manifest), fixture_ref: address(content.get('/index.html')),
    seed_ref: address(content.get('/offline-assets.json')) };
}

async function serve(content) {
  const app = express();
  const counts = { documents: 0, api: 0 };
  app.disable('x-powered-by');
  app.use((req, res) => {
    let name;
    try { name = decodeURIComponent(req.path); } catch { return res.sendStatus(400); }
    if (name.startsWith('/api/')) {
      if (counts.documents >= 2) counts.api++;
      return res.sendStatus(404);
    }
    if (name.endsWith('/')) name += 'index.html';
    if (!content.has(name) && content.has(name + '.html')) name += '.html';
    if (!content.has(name)) return res.sendStatus(404);
    if (name === '/index.html') counts.documents++;
    res.type(path.extname(name)).send(content.get(name));
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, counts, origin: 'http://127.0.0.1:' + server.address().port };
}

function execute(plan, args, signal, seconds) {
  const child = spawn(plan.bombadilBin, args, { cwd: plan.repoRoot, env: plan.bombadilEnv,
    stdio: ['ignore', 'pipe', 'pipe'], signal, timeout: (seconds + 90) * 1000 });
  return new Promise(resolve => {
    let output = '';
    const collect = bytes => { output += bytes.toString(); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.once('error', () => resolve({ status: null, spawnError: true, output }));
    child.once('close', status => resolve({ status, output }));
  });
}

async function attempt(plan, content, spec, witnesses, seconds, ordinal, signal) {
  const dir = path.join(plan.outputDir, 'attempt-' + ordinal);
  fs.mkdirSync(dir);
  const wrapper = path.join(dir, 'run.bombadil.ts');
  const config = JSON.stringify({ seconds, planted: plan.planted });
  write(path.join(dir, 'config.ts'), '(globalThis as any).__DP_BOMBADIL = ' + config + ';\n');
  write(wrapper, "import './config.ts';\nexport * from " + JSON.stringify(spec) + ';\n');
  const trace = path.join(dir, 'trace.bin');
  const { server, origin, counts } = await serve(content);
  const start = Date.now();
  try {
    const result = await execute(plan, [...(plan.command ?? ['browser', 'test']), '--headless', '--exit-on-violation',
      '--time-limit', seconds + 's', '--output-path', trace, ...plan.extra, origin, wrapper], signal, seconds);
    write(path.join(dir, 'output.log'), result.output);
    const { observed, states, decoded } = await readTrace(plan.bombadilBin, trace, witnesses, plan.bombadilEnv, signal);
    const violations = violatedProperties(result.output);
    let verdict = classifyBombadilRun({ ...result, witnesses, observed });
    if (!decoded || !states || !counts.documents) {
      verdict = { code: EXIT.UNAVAILABLE, reason: 'Missing document or unreadable trace' };
    } else if (verdict.code === EXIT.PASS && counts.documents < 2) {
      verdict = { code: EXIT.INCONCLUSIVE, reason: 'No document after warm-up' };
    } else if (counts.api) {
      verdict = { code: EXIT.VIOLATION, reason: 'API request after warm-up' };
    } else if (plan.planted && verdict.code === EXIT.VIOLATION &&
        result.status === 2 && violations.length === 1 && violations[0] === 'planted_violation' &&
        /Test finished, finding 1 violation!/.test(result.output)) {
      verdict = { code: EXIT.PASS, reason: 'Observed the planted violation' };
    } else if (plan.planted && verdict.code === EXIT.PASS) {
      verdict = { code: EXIT.VIOLATION, reason: 'The planted control did not fire' };
    }
    return { ...verdict, seconds, elapsed_ms: Date.now() - start, status: result.status,
      ...counts, states, decoded, violations, observed: [...observed], output_ref: address(Buffer.from(result.output)),
      trace_ref: fs.existsSync(trace) ? address(fs.readFileSync(trace)) : null };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

export async function runDetached(plan, { log = console.error, handleSignals = false } = {}) {
  const budget = /^([1-9]\d*)(s|m)$/.exec(plan.timeLimit);
  const seconds = budget && Number(budget[1]) * (budget[2] === 'm' ? 60 : 1);
  if (!Number.isSafeInteger(seconds) || seconds > 86400) throw Error('Expected a budget in seconds or minutes');
  const spec = path.join(plan.repoRoot, plan.spec);
  const source = fs.readFileSync(spec);
  const witnesses = witnessNames(source.toString());
  if (!witnesses.includes('witness_offline_status_indicator')) throw Error('No DP witness declared');
  const { content, ...refs } = snapshot(plan);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (handleSignals) for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, cancel);
  try {
    const attempts = await explore(seconds, (n, i) => attempt(plan, content, spec, witnesses, n, i, controller.signal));
    const last = attempts.at(-1);
    const report = { schema: 'aft.dp-run.v1', target: plan.target, ...refs,
      spec_ref: address(source), properties_ref: address(fs.readFileSync(path.join(path.dirname(spec), 'dpSharedProperties.ts'))),
      witnesses, attempts, code: last.code };
    const raw = Buffer.from(canonicalJson(report));
    write(path.join(plan.outputDir, 'verdict.json'), raw);
    log('[bombadil] ' + plan.target + ' ' + address(raw) + ' ' + last.reason);
    return last.code;
  } finally {
    if (handleSignals) for (const sig of ['SIGINT', 'SIGTERM']) process.off(sig, cancel);
  }
}
