import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { resolveVerifyPath, runCli } from '../src/cli.ts';

const fixture = (name: string) => fileURLToPath(new URL('./fixtures/' + name, import.meta.url));
const model = fixture('ui-model.spa-target.json');
const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

it('keeps caller paths and rejects parent traversal', () => {
  const filename = 'evidence/bmb-01/output.json';
  expect(resolveVerifyPath(filename)).toBe(path.resolve(filename));
  for (const bad of ['../out', 'tmp/../../archive', '..\\out']) {
    expect(() => resolveVerifyPath(bad)).toThrow(/parent traversal/);
  }
});

it('emits the golden Bombadil spec and trace only to the named files', () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-verify-'));
  dirs.push(dir);
  const out = path.join(dir, 'out.ts');
  const trace = path.join(dir, 'trace.json');
  fs.writeFileSync(trace, 'preserve');
  fs.symlinkSync(trace, out);
  expect(runCli(['emit', '--model', model, '--out', out])).toBe(0);
  expect(fs.readFileSync(trace, 'utf8')).toBe('preserve');
  const golden = new URL('./golden/spa-target.bombadil.ts', import.meta.url);
  expect(fs.readFileSync(out, 'utf8')).toBe(fs.readFileSync(golden, 'utf8'));
  expect(runCli(['trace', '--trace', fixture('spa-target.trace.jsonl'),
    '--model', model, '--out', trace])).toBe(0);
  expect(JSON.parse(fs.readFileSync(trace, 'utf8')).observations.length).toBeGreaterThan(0);
  expect(fs.readdirSync(dir).sort()).toEqual(['out.ts', 'trace.json']);
});
