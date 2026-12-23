// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { menuDeclarationSnapshotPlugin } from '@ap/contracts/build';
import { build, type Plugin, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { menuDeclarationSnapshot } from '../menu-declaration-snapshot.ts';

const load = vi.fn(async (_path: string) => ({ declarations: { spaces: [], groups: [], menus: [] as object[] } }));
const kitPlugin = () => menuDeclarationSnapshotPlugin({ registry: 'fixture', declarationModules: [], sdkVersion: '0.0.0-test', load });
const PAGES = {
  'index.html': '<!doctype html><html><head><meta charset="UTF-8" /><title>page</title></head><body><script type="module" src="/main.js"></script></body></html>',
  // The parser supplies the head this page leaves out.
  'bare.html': '<!doctype html><title>bare</title><p>text</p><script type="module" src="/main.js"></script>',
  'comment.html': '<!doctype html><html><head><!-- an example of </head> and <meta name="ap-declarations"> --><title>comment</title></head><body></body></html>',
  'script.html': '<!doctype html><html><head><script>globalThis.text = "</head>";</script><title>script</title></head><body></body></html>',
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
  }) as Rolldown.RolldownOutput;
  const text = (name: string) => {
    const file = result.output.find(item => item.fileName === name);
    return file?.type === 'asset' ? String(file.source) : '';
  };
  return { text, digest: (JSON.parse(text('menu-declarations.snapshot.json')) as { digest: string }).digest };
}
// The build needs the Node environment, and jsdom has no type package here.
const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (html: string) => { window: { document: Document } } };
const parsed = (html: string) => new JSDOM(html).window.document;

describe('declaration digest in the built page (#4459)', () => {
  // The app's own plugin loads the real Registry and declaration modules through Vite.
  it.each([
    { name: 'shared plugin', plugin: kitPlugin },
    { name: 'app plugin', plugin: menuDeclarationSnapshot },
  ])('$name: every page names the digest of the emitted file, in its head', { timeout: 60_000 }, async ({ plugin }) => {
    const { text, digest } = await output(plugin(), Object.keys(PAGES));
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    for (const page of Object.keys(PAGES)) {
      const document = parsed(text(page));
      expect([...document.head.querySelectorAll('meta[name="ap-declarations"]')].map(tag => tag.getAttribute('content')), page).toEqual([digest]);
      expect(document.compatMode, page).toBe('CSS1Compat');
      expect(document.title, page).toBe(page === 'index.html' ? 'page' : page.replace('.html', ''));
    }
    expect(parsed(text('script.html')).querySelector('script')?.textContent).toBe('globalThis.text = "</head>";');
  });

  it.each([
    '<meta name="ap-declarations" content="sha256:old">',
    "<META content=x name = 'ap-declarations'/>",
    '<meta name=ap-declarations>',
  ])('refuses a page that already has the tag: %s', async (tag) => {
    await writeFile(join(root, 'taken.html'), `<!doctype html><html><head>${tag}</head><body></body></html>`);
    await expect(output(kitPlugin(), ['taken.html'])).rejects.toThrow(/taken\.html already has a <meta name="ap-declarations">/);
  });

  it('still writes the file for a build without a page', async () => {
    expect((await output(kitPlugin(), ['main.js'])).digest).toMatch(/^sha256:/);
  });

  it('reads the declarations once per build, and again for the next build of a watch', { timeout: 30_000 }, async () => {
    const outDir = join(root, 'dist');
    const built = async () => ({
      file: (JSON.parse(await readFile(join(outDir, 'menu-declarations.snapshot.json'), 'utf8')) as { digest: string }).digest,
      page: parsed(await readFile(join(outDir, 'index.html'), 'utf8')).querySelector('meta[name="ap-declarations"]')?.getAttribute('content'),
    });
    load.mockClear();
    const watcher = await build({
      root, configFile: false, logLevel: 'silent', plugins: [kitPlugin()],
      build: { outDir, watch: {}, rolldownOptions: { input: join(root, 'index.html') } },
    }) as Rolldown.RolldownWatcher;
    let ends = 0;
    watcher.on('event', event => { if (event.code === 'END') ends++; });
    try {
      await vi.waitFor(() => expect(ends).toBe(1), 10_000);
      const first = await built();
      expect(first.page).toBe(first.file);
      expect(load).toHaveBeenCalledTimes(1);
      load.mockResolvedValue({ declarations: { spaces: [], groups: [{ id: 'g', space: null }], menus: [{ id: 'added', group: 'g', permission: 'platform:view', requiresScope: false, context: {} }] } } as never);
      await writeFile(join(root, 'main.js'), 'globalThis.app = 2;');
      await vi.waitFor(() => expect(ends).toBeGreaterThan(1), 10_000);
      const second = await built();
      expect(second.page).toBe(second.file);
      expect(second.file).not.toBe(first.file);
    } finally {
      await watcher.close();
    }
  });
});
