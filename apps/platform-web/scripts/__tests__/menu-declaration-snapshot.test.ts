// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { menuDeclarationSnapshotPlugin } from '@ap/contracts/build';
import { build, type Plugin, type Rollup } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { menuDeclarationSnapshot } from '../menu-declaration-snapshot.ts';

const kitPlugin = () => menuDeclarationSnapshotPlugin({
  registry: 'fixture', declarationModules: [], sdkVersion: '0.0.0-test',
  load: async () => ({ declarations: { spaces: [], groups: [], menus: [] } }),
});
const PAGES = {
  'index.html': '<!doctype html><html><head><meta charset="UTF-8" /><title>page</title></head><body><script type="module" src="/main.js"></script></body></html>',
  // The parser supplies the head this page leaves out.
  'bare.html': '<!doctype html><title>bare</title><p>text</p><script type="module" src="/main.js"></script>',
};

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'declaration-digest-'));
  for (const [name, source] of Object.entries({ ...PAGES, 'main.js': 'globalThis.app = 1;' })) await writeFile(join(root, name), source);
});
afterAll(() => rm(root, { recursive: true, force: true }));

async function output(plugin: Plugin, input: string[]) {
  const result = await build({
    root, configFile: false, logLevel: 'silent', plugins: [plugin],
    build: { write: false, rolldownOptions: { input: input.map(name => join(root, name)) } },
  }) as Rollup.RollupOutput;
  const text = (name: string) => {
    const file = result.output.find(item => item.fileName === name);
    return file?.type === 'asset' ? String(file.source) : '';
  };
  return { text, digest: (JSON.parse(text('menu-declarations.snapshot.json')) as { digest: string }).digest };
}

describe('declaration digest in the built page (#4459)', () => {
  // The app's own plugin loads the real Registry and declaration modules through Vite.
  it.each([
    { name: 'shared plugin', plugin: kitPlugin },
    { name: 'app plugin', plugin: menuDeclarationSnapshot },
  ])('$name: every page names the digest of the emitted file, in its head', { timeout: 60_000 }, async ({ plugin }) => {
    const { text, digest } = await output(plugin(), Object.keys(PAGES));
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    for (const page of Object.keys(PAGES)) {
      expect(text(page).match(/<meta name="ap-declarations"[^>]*>/g), page).toEqual([`<meta name="ap-declarations" content="${digest}">`]);
    }
    expect(text('index.html')).toMatch(/<title>page<\/title>[\s\S]*<meta name="ap-declarations"[^>]*><\/head>/);
    // The doctype stays first, and nothing before the tag closes the head the parser opens for it.
    expect(text('bare.html')).toMatch(/^<!doctype html>(?:\s|<head>|<script[^>]*><\/script>)*<meta name="ap-declarations"/);
  });

  it('still writes the file for a build without a page', async () => {
    expect((await output(kitPlugin(), ['main.js'])).digest).toMatch(/^sha256:/);
  });
});
