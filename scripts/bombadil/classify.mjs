import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';

export const EXIT = Object.freeze({ PASS: 0, VIOLATION: 1, INCONCLUSIVE: 2, UNAVAILABLE: 3 });

/** Names of the exported `eventually` properties of a spec text that start with `witness`. */
export function witnessNames(specText) {
  return [...specText.matchAll(/^export\s+const\s+(witness\w*)\s*=\s*eventually\s*\(/gm)].map((m) => m[1]);
}

/** Property names that the binary's output reports as violated. */
export function violatedProperties(output) {
  return [...output.matchAll(/^(\S+) was violated:/gm)].map((m) => m[1]);
}

/**
 * Classify one finished run of the binary.
 * @param {{ status: number | null, spawnError?: boolean, output: string, witnesses: string[], observed: Set<string> | string[] }} run
 * @returns {{ code: number, reason: string }}
 */
export function classifyBombadilRun({ status, spawnError = false, output, witnesses, observed }) {
  if (spawnError || status === null) return { code: EXIT.UNAVAILABLE, reason: 'the binary could not be started' };
  const violated = violatedProperties(output);
  const summary = output.match(/Test finished, finding (\d+) violations?!/);
  if (violated.length > 0 || (summary && Number(summary[1]) > 0)) {
    return { code: EXIT.VIOLATION, reason: `violated ${violated.join(', ') || `${summary[1]} property`}` };
  }
  if (status !== 0) {
    const error = output.match(/^Error: .*$/m)?.[0] ?? `exit status ${status}`;
    return { code: EXIT.UNAVAILABLE, reason: `the binary could not run the test (${error})` };
  }
  if (!/Test finished/.test(output)) {
    return { code: EXIT.UNAVAILABLE, reason: 'the binary exited 0 without reporting a finished test' };
  }
  const seen = new Set(observed);
  const missing = witnesses.filter((name) => !seen.has(name));
  if (missing.length > 0) return { code: EXIT.INCONCLUSIVE, reason: `witness not observed, ${missing.join(', ')}` };
  return { code: EXIT.PASS, reason: `every property held and ${witnesses.length} witness(es) were observed` };
}

/** A failed decoder cannot attest a witness, even if it wrote a valid prefix. */
export async function readTrace(bin, trace, witnesses, env, signal) {
  const observed = new Set();
  let states = 0;
  if (!fs.existsSync(trace)) return { observed, states, decoded: false };
  const child = spawn(bin, ['trace', '--json', trace], {
    env, signal, stdio: ['ignore', 'pipe', 'ignore'], timeout: 120000,
  });
  const done = new Promise(resolve => {
    child.on('error', () => resolve(false));
    child.on('close', code => resolve(code === 0));
  });
  let malformed = false;
  for await (const line of readline.createInterface({ input: child.stdout })) {
    if (!line.trim()) continue;
    try {
      const meta = JSON.parse(line)?.metadata;
      if (!meta) continue;
      states++;
      for (const cell of meta.snapshots ?? []) {
        if (cell.value !== true || !cell.name?.endsWith('_seen')) continue;
        const name = cell.name.slice(0, -5);
        if (witnesses.includes(name)) observed.add(name);
      }
    } catch { malformed = true; }
  }
  return { observed, states, decoded: await done && !malformed };
}

export async function explore(seconds, run) {
  const attempts = [await run(seconds, 1)];
  if (attempts[0].code === EXIT.INCONCLUSIVE) attempts.push(await run(2 * seconds, 2));
  return attempts;
}
