#!/usr/bin/env node
/**
 * Runs Bombadil over a test page under simulated terminal conditions through PageSim's external
 * driver, in any of the three engines:
 *
 *   TKN_WEB_BUILD_DIR=…/dist-pwa-test node scripts/bombadil/terminal.mjs --engine webkit [--time-limit 60s]
 *   TKN_WEB_BUILD_DIR=…/dist-pwa-test node scripts/bombadil/terminal.mjs --planted motion
 *
 * A clean run passes when every lens law held. A planted run is the negative control: it passes only
 * when Bombadil reports the planted defect as a violation.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareOutputDir, resolveBombadilBin } from './run.mjs';
import { parseDriverArgs } from './terminal-driver.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SPEC = 'tests/bombadil/terminal.external.ts';
const DRIVER = 'scripts/bombadil/terminal-driver.mjs';
const DEFAULT_TIME_LIMIT = '60s';
// Bombadil's exit codes for a finished run.
const BOMBADIL = Object.freeze({ HELD: 0, VIOLATED: 2 });

/** The Bombadil command line for a run; driver options pass through to the driver. */
export function terminalPlan(argv, { env = process.env, repoRoot = REPO_ROOT, now } = {}) {
  const driverArgs = [];
  let timeLimit = DEFAULT_TIME_LIMIT;
  let outputPath = null;
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--time-limit') timeLimit = argv[i + 1];
    else if (argv[i] === '--output-path') outputPath = argv[i + 1];
    else driverArgs.push(argv[i], argv[i + 1]);
  }
  const driver = parseDriverArgs(driverArgs);
  if (!env.TKN_WEB_BUILD_DIR) throw new Error('Set TKN_WEB_BUILD_DIR to the detached dist-pwa-test build');
  const outputDir = prepareOutputDir(outputPath, { repoRoot, target: `terminal-${driver.engine}`, now });
  return {
    bin: resolveBombadilBin(repoRoot, env),
    planted: driver.planted,
    outputDir,
    args: [
      'external', 'test', '--specification', path.join(repoRoot, SPEC), '--exit-on-violation',
      '--time-limit', timeLimit, '--output-path', path.join(outputDir, 'trace.bin'),
      '--', process.execPath, path.join(repoRoot, DRIVER), ...driverArgs,
    ],
  };
}

/** The runner's verdict from Bombadil's exit code: a planted run must be caught, a clean run must hold. */
export function verdict(status, planted) {
  if (planted) {
    return status === BOMBADIL.VIOLATED
      ? { code: 0, reason: `Observed the planted ${planted} violation` }
      : { code: 1, reason: `The planted ${planted} defect went unreported (exit ${status})` };
  }
  if (status === BOMBADIL.HELD) return { code: 0, reason: 'Every terminal lens law held' };
  if (status === BOMBADIL.VIOLATED) return { code: 1, reason: 'A terminal lens law was violated' };
  return { code: 3, reason: `Bombadil did not finish the run (exit ${status})` };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const plan = terminalPlan(process.argv.slice(2));
    const result = spawnSync(plan.bin, plan.args, { stdio: 'inherit', cwd: REPO_ROOT });
    const { code, reason } = verdict(result.status, plan.planted);
    process.stderr.write(`[bombadil] terminal ${reason}; output ${plan.outputDir}\n`);
    process.exitCode = code;
  } catch (error) {
    process.stderr.write(`[bombadil] ${error.message}\n`);
    process.exitCode = 3;
  }
}
