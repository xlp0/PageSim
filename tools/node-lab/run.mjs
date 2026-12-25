import { fork } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { finished } from 'node:stream/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { sha256 } from './lib/canonical-json.mjs';
import { checkOutcome, preflight } from './lib/preflight.mjs';
import { stopGroup } from './lib/process-group.mjs';

const root = new URL('./', import.meta.url);
async function execute(suite, settings) {
  const dir = await mkdtemp(join(settings.out, suite.meta.name + '-'));
  const profile = join(dir, 'profile');
  await mkdir(profile, { mode: 0o700 });
  const log = createWriteStream(join(dir, 'suite.log'));
  const workerEnv = settings.seed === undefined
    ? process.env
    : { ...process.env, FC_SEED: String(settings.seed) };
  const worker = fork(new URL('lib/suite-worker.mjs', root), [], {
    detached: process.platform !== 'win32',
    silent: true,
    windowsHide: true,
    env: workerEnv,
  });
  worker.stdout.pipe(log, { end: false });
  worker.stderr.pipe(log, { end: false });
  let stdinRl = null;
  if (!process.stdin.isTTY) {
    stdinRl = createInterface({ input: process.stdin });
    stdinRl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed || !worker.connected) return;
      try {
        worker.send({ type: 'phase', message: JSON.parse(trimmed) });
      } catch (err) {
        log.write(`invalid stdin phase JSON: ${err.message}\n`);
      }
    });
  }
  const result = new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('exit', (code, signal) => reject(new Error('suite worker exited: ' + (code ?? signal))));
    worker.on('message', (message) => {
      if (message && message.type === 'phase_result') {
        process.stdout.write(JSON.stringify(message.payload) + '\n');
        return;
      }
      if (message && 'error' in message) {
        reject(new Error(message.error));
      } else {
        resolve(message?.result);
      }
    });
  });
  const interrupted = () => worker.kill();
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  let outcome, failure;
  try {
    worker.send({ ...settings, moduleUrl: suite.url, profile, output: dir });
    outcome = await result;
  } catch (e) {
    failure = e;
  } finally {
    stdinRl?.close();
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', interrupted);
    const survivors = await stopGroup(worker.pid);
    log.end();
    await finished(log);
    const evidence = {
      ...outcome,
      suite: suite.meta.name,
      survivors,
      error: failure?.message,
      log_sha256: sha256(await readFile(join(dir, 'suite.log'))),
    };
    await writeFile(join(dir, 'result.json'), JSON.stringify(evidence, null, 2) + '\n');
    if (failure) throw failure;
    // A suite that cannot run on this host reports why and seals nothing; the run exits 3.
    if (typeof outcome?.toolchain_absent === 'string') {
      console.log(JSON.stringify({ directory: dir, status: 'toolchain_absent', detail: outcome.toolchain_absent }));
      process.exitCode = 3;
      return;
    }
    checkOutcome(suite.meta, evidence);
    console.log(JSON.stringify({ directory: dir, ...evidence }));
  }
}

try {
  const { values } = parseArgs({
    options: {
      suite: { type: 'string', multiple: true },
      repeat: { type: 'string', default: '1' },
      out: { type: 'string' },
      seed: { type: 'string' },
    },
  });
  let seed;
  if (values.seed !== undefined) {
    seed = Number(values.seed);
    if (!Number.isSafeInteger(seed) || seed < 0) {
      throw new Error('invalid --seed');
    }
  }
  const repeat = Number(values.repeat);
  if (!values.suite?.length || !Number.isSafeInteger(repeat) || repeat < 1)
    throw new Error('supply --suite <name> and a positive repeat count');
  const suites = [];
  for (const name of values.suite) {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error('invalid suite name');
    const url = new URL(
      name.startsWith('native-')
        ? 'native/' + name.slice(7) + '.native.mjs'
        : name.startsWith('mesh-')
          ? 'suites/' + name.slice(5) + '.mesh.mjs'
          : 'suites/' + name + '.props.mjs',
      root,
    ).href;
    const { meta } = await import(url);
    if (meta.name !== name) throw new Error('suite name mismatch');
    suites.push({ url, meta });
  }
  const paths = preflight(
    suites.map((s) => s.meta),
    process.env,
  );
  const baseline = JSON.parse(await readFile(new URL('baselines/gateway-method-table.json', root)));
  if (sha256(await readFile(new URL('contracts/gateway-schema.json', root))) !== baseline.schema_sha256)
    throw new Error('schema digest differs from baseline');
  const out = resolve(values.out ?? fileURLToPath(new URL('.out/', root)));
  await mkdir(out, { recursive: true });
  for (let i = 0; i < repeat; i++) for (const suite of suites) await execute(suite, { out, baseline, paths, seed });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
