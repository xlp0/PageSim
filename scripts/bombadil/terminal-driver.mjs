#!/usr/bin/env node
/**
 * PageSim's Bombadil external driver (protocol 0): Bombadil explores a test page under simulated
 * terminal conditions, in any of the three engines, through Playwright.
 *
 *   bombadil external test --specification tests/bombadil/terminal.external.ts -- \
 *     node scripts/bombadil/terminal-driver.mjs --engine webkit --device iphone-16-pro
 *
 * The driver is a Moore machine over the page. Its update is one interpreter of declarative actions
 * (ACTIONS); its expose is `observe`, which reports an immutable state: the terminal as the page reads
 * it (the terminal lens's get), the change the last action asked for, the readings before it, and the
 * page's test ids, from which the specification derives the actions available next. Bombadil's
 * specification, not the driver, judges the lens laws.
 *
 * Messages are newline-delimited JSON: Bombadil writes to stdin, the driver writes protocol messages
 * to stdout and logs to stderr.
 */
import readline from 'node:readline';
import { chromium, firefox, webkit } from '@playwright/test';
import { fixtureBuild, fixtureIdentity } from '../../tests/fixtures/drag-build.js';
import { contextOptions, nativeTilt, terminalCondition } from '../../tests/fixtures/terminal-conditions.js';
import { get, put, SETTLE_MS } from '../../tests/fixtures/terminal-lens.js';
import { changeFromView } from '../../tests/fixtures/terminal-laws.js';
import { installInjectedProbe } from '../../tests/fixtures/terminal-probe.js';
import { startComposedStaticServer } from '../../tools/node-lab/lib/static-server.mjs';

const PROTOCOL = 0;
const NAME = 'pagesim-terminal';
// Launching a browser and loading the page can take longer than Bombadil's 30 s default.
const STALL_TIMEOUT_MS = 60_000;
const CLICK_TIMEOUT_MS = 2_000;
const COORDINATE_DECIMALS = 4;
const BROWSERS = Object.freeze({ chromium, firefox, webkit });
const DEFAULTS = Object.freeze({ engine: 'chromium', device: 'iphone-16-pro', orientation: 'portrait', route: '/aft-epoch-harness/', planted: '', probe: 'page' });
/** Where the terminal probe comes from: the page's own (a test page), or one PageSim injects (an app page). */
const PROBES = Object.freeze(['page', 'inject']);

/**
 * Planted defects, for the negative control: the driver puts a distorted change but reports the one
 * it was asked for, so a lawful specification must report PutGet as violated.
 */
export const PLANTED = Object.freeze({
  motion: Object.freeze({ kind: 'Motion', distort: (change) => ({ motion: { ...change.motion, x: change.motion.x + 1 } }) }),
});

/** `--name value` pairs over the defaults; an unknown option is refused. */
export function parseDriverArgs(argv) {
  const options = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, '');
    if (!Object.hasOwn(DEFAULTS, key) || argv[i + 1] === undefined) throw new Error(`Unknown or empty driver option "${argv[i]}"`);
    options[key] = argv[i + 1];
  }
  if (!Object.hasOwn(BROWSERS, options.engine)) throw new Error(`Unknown engine "${options.engine}"`);
  if (options.planted && !Object.hasOwn(PLANTED, options.planted)) throw new Error(`Unknown planted defect "${options.planted}"`);
  if (!PROBES.includes(options.probe)) throw new Error(`Unknown probe "${options.probe}"`);
  return Object.freeze(options);
}

const round = (value) => Number(value.toFixed(COORDINATE_DECIMALS));

/**
 * The directions of the page's polynomial interface: what each declarative action does. A terminal
 * action is a put through the terminal lens; it returns the change it asked for, which the next state
 * carries so the specification can hold PutGet. Click and Reload change the page, not the terminal.
 */
export const ACTIONS = Object.freeze({
  Click: async (page, { target }) => {
    await page.getByTestId(target).first().click({ timeout: CLICK_TIMEOUT_MS });
    return null;
  },
  Reload: async (page) => {
    await page.reload();
    return null;
  },
  Rotate: async (page, _action, lens) => {
    const { width, height } = page.viewportSize();
    return lens({ viewport: { width: height, height: width } });
  },
  SetPosition: (page, { latitude, longitude }, lens) => lens({ position: { latitude: round(latitude), longitude: round(longitude) } }),
  Motion: (page, motion, lens) => lens({ motion }),
  Tilt: (page, tilt, lens) => lens({ tilt }),
  // GetPut: put back exactly what the page reports.
  Reassert: async (page, _action, lens) => lens(changeFromView(await get(page))),
});

/** One action, as `{ Kind: payload }`, applied through ACTIONS; returns what to report about it. */
export async function apply(page, action, { engine, planted = '' }) {
  const [kind, payload] = Object.entries(action ?? {})[0] ?? [];
  if (!Object.hasOwn(ACTIONS, kind)) return { kind: kind ?? null, change: null, notApplied: `unknown action ${kind}` };
  const defect = PLANTED[planted]?.kind === kind ? PLANTED[planted] : null;
  const lens = async (change) => {
    await put(page, defect ? defect.distort(change) : change, { nativeTilt: nativeTilt(engine) });
    return change;
  };
  try {
    const change = await ACTIONS[kind](page, payload ?? {}, lens);
    if (!change) await page.waitForTimeout(SETTLE_MS);
    return { kind, change, notApplied: null };
  } catch (error) {
    return { kind, change: null, notApplied: String(error.message ?? error).split('\n')[0] };
  }
}

/**
 * The page's test ids that can be clicked now: the Click directions available from this state. Links
 * are left out: following one leaves the test page, and navigation is the browser driver's work.
 */
async function targets(page) {
  return page.evaluate(() => [...document.querySelectorAll('button[data-testid], [role="button"][data-testid]')]
    .filter((element) => !element.disabled && element.getClientRects().length > 0)
    .map((element) => element.getAttribute('data-testid')));
}

/** expose: the state Bombadil checks, one immutable object per position. */
async function observe(page, applied, before, { errors, teardown }) {
  return Object.freeze({
    url: new URL(page.url()).pathname,
    applied: applied ? { kind: applied.kind, change: applied.change } : null,
    before,
    terminal: await get(page),
    targets: await targets(page),
    errors: [...errors],
    teardownErrors: teardown.length,
  });
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

async function session(options) {
  const build = fixtureBuild();
  const { fixture_ref } = fixtureIdentity(build);
  const server = await startComposedStaticServer({ distDir: build.dir, fixtureHash: fixture_ref, bridgeUrl: 'http://127.0.0.1:1', bridgeToken: '' });
  const condition = terminalCondition({ engine: options.engine, deviceId: options.device, orientation: options.orientation });
  const browser = await BROWSERS[options.engine].launch();
  const context = await browser.newContext(contextOptions(condition));
  if (options.probe === 'inject') await context.addInitScript(installInjectedProbe);
  const page = await context.newPage();
  // Errors belong to the document that raised them. Between a main-frame navigation request and the
  // next document's commit, the old document is being torn down: WebKit rejects its in-flight fetches
  // then, and nobody sees that document again, so those errors are reported apart from the page's own.
  const record = { errors: [], teardown: [] };
  let navigating = false;
  page.on('request', (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigating = true; });
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) navigating = false; });
  page.on('pageerror', (error) => {
    const message = String(error.message ?? error);
    if (!navigating) return record.errors.push(message);
    record.teardown.push(message);
    process.stderr.write(`[terminal-driver] teardown error: ${message.slice(0, 160)}\n`);
  });
  const close = async () => {
    await browser.close();
    await server.close();
  };
  return { page, record, close, url: server.baseUrl + options.route };
}

async function main() {
  const options = parseDriverArgs(process.argv.slice(2));
  send({ type: 'initialized', protocol: PROTOCOL, name: NAME, stall_timeout_ms: STALL_TIMEOUT_MS });
  const run = await session(options);
  await run.page.goto(run.url);
  await run.page.waitForTimeout(SETTLE_MS);
  send({ type: 'state', state: await observe(run.page, null, null, run.record) });
  for await (const line of readline.createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.type === 'terminate') break;
    if (message.type !== 'apply_action') throw new Error(`Unexpected message ${message.type}`);
    const before = await get(run.page);
    const applied = await apply(run.page, message.action, options);
    const state = await observe(run.page, applied, before, run.record);
    send({ type: 'state', state, ...(applied.notApplied ? { not_applied: applied.notApplied } : {}) });
  }
  await run.close();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    process.stderr.write(`${error.stack ?? error}\n`);
    send({ type: 'error', message: String(error.message ?? error) });
    process.exitCode = 1;
  });
}
