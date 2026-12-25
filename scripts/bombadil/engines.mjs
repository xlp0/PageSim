import fs from 'node:fs';

/**
 * The browser engines Bombadil can explore a page in, described as data: the Bombadil command that
 * drives each one and the executable it needs. Bombadil's CDP driver covers Chromium; its WebDriver
 * BiDi driver (0.9.0) adds Firefox, the Gecko engine. WebKit has no Bombadil driver, so it stays with
 * PageSim's Playwright lane.
 */
export const ENGINES = Object.freeze({
  chromium: Object.freeze({ command: Object.freeze(['browser', 'test']), executable: null }),
  firefox: Object.freeze({
    command: Object.freeze(['bidi', 'test', '--browser', 'firefox']),
    // Bombadil does not download Firefox; it reads the executable from FIREFOX or PATH.
    executable: Object.freeze({ env: 'FIREFOX', darwin: '/Applications/Firefox.app/Contents/MacOS/firefox' }),
  }),
});

export const DEFAULT_ENGINE = 'chromium';

/** The engine's description, or an error naming the known engines. */
export function engine(name) {
  if (!Object.hasOwn(ENGINES, name)) {
    throw new Error(`Unknown engine "${name}". Known engines are ${Object.keys(ENGINES).join(', ')}.`);
  }
  return ENGINES[name];
}

/**
 * The environment Bombadil needs for an engine: an explicit setting wins, then the platform's usual
 * install location when it exists. Returns a new object; the given environment is not changed.
 */
export function engineEnv(name, env, { platform = process.platform, exists = fs.existsSync } = {}) {
  const { executable } = engine(name);
  if (!executable || env[executable.env]) return { ...env };
  const installed = executable[platform];
  return installed && exists(installed) ? { ...env, [executable.env]: installed } : { ...env };
}
