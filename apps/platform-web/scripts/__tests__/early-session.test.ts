// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Rollup } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { earlySession } from '../early-session.ts';
import { startGraph } from '../start-graph.ts';

const TAKING_SIDE = fileURLToPath(new URL('../../src/real/early-session.ts', import.meta.url));

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'early-session-'));
  await writeFile(join(root, 'index.html'), '<html><head><meta charset="UTF-8" /></head><body><script type="module" src="/main.js"></script></body></html>');
});
afterAll(() => rm(root, { recursive: true, force: true }));

async function output(main: string, base = '/') {
  await writeFile(join(root, 'main.js'), main);
  const result = await build({ root, base, configFile: false, logLevel: 'silent', plugins: [earlySession()], build: { write: false } }) as Rollup.RollupOutput;
  const page = result.output.find(item => item.fileName === 'index.html');
  const html = page?.type === 'asset' ? String(page.source) : '';
  return { files: result.output, html, tags: html.match(/<script async[^>]*><\/script>/g) ?? [] };
}

describe('earlySession build plugin (#4550)', () => {
  it.each(['/', '/preview/'])('gives a build that takes the answer one hashed script and one tag under %s', async (base) => {
    const { files, html, tags } = await output(`import { takeEarlySession } from ${JSON.stringify(TAKING_SIDE)}; globalThis.taken = takeEarlySession();`, base);
    const scripts = files.filter(item => item.fileName.includes('early-session'));
    expect(scripts).toHaveLength(1);
    const script = scripts[0]!;
    expect(script.fileName).toMatch(/^assets\/early-session-[\w-]{8}\.js$/);
    expect(tags).toEqual([`<script async src="${base}${script.fileName}"></script>`]);
    expect(html.indexOf(tags[0]!)).toBeLessThan(html.indexOf('<script type="module"'));
    // Not a chunk: nothing is shared with the start file, which is still the one module script.
    expect(script.type).toBe('asset');
    expect(files.filter(item => item.type === 'chunk')).toHaveLength(1);
    expect(startGraph(Object.fromEntries(files.map(item => [item.fileName, item]))).file).toMatch(/^assets\/index-/);
    const code = script.type === 'asset' ? String(script.source) : '';
    expect(code).toContain('/api/v1/platform/bootstrap');
    expect(code).not.toMatch(/\b(?:import|export)\b/);
    expect(Buffer.byteLength(code)).toBeLessThan(2048);
  });

  it('leaves a build without the taking side alone', async () => {
    const { files, tags } = await output('globalThis.app = 1;');
    expect(tags).toEqual([]);
    expect(files.filter(item => item.fileName.includes('early-session'))).toEqual([]);
  });
});
