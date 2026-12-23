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
const TAG_TEXT = '<meta name="ap-declarations">';
const TAG_SCRIPT = `globalThis.text = '${TAG_TEXT}';`;
const HEAD_SCRIPT = 'globalThis.text = "<head>";';
const PAGES = {
  'index.html': '<!doctype html><html><head><meta charset="UTF-8" /><title>page</title></head><body><script type="module" src="/main.js"></script></body></html>',
  // The parser supplies the head this page leaves out.
  'bare.html': '<!doctype html><title>bare</title><p>text</p><script type="module" src="/main.js"></script>',
  'comment.html': '<!doctype html><html><head><!-- an example of </head> and <meta name="ap-declarations"> --><title>comment</title></head><body></body></html>',
  'script.html': '<!doctype html><html><head><script>globalThis.text = "</head>";</script><title>script</title></head><body></body></html>',
  // The tag's own text, where the parser sees no element.
  'text-script.html': `<!doctype html><html><head><script>${TAG_SCRIPT}</script><title>text-script</title></head><body></body></html>`,
  'text-attribute.html': `<!doctype html><html><head><meta name="description" content='${TAG_TEXT}'><title>text-attribute</title></head><body></body></html>`,
  // No head element: a later "<head>" or "<header>" is not one.
  'bare-script.html': `<!doctype html><title>bare-script</title><script>${HEAD_SCRIPT}</script><p>text</p>`,
  'bare-header.html': '<!doctype html><title>bare-header</title><header>text</header>',
  'header-first.html': '<!doctype html><html lang="ko"><header>text</header><script>document.title = "";</script></html>',
  // What may stand before the head's content.
  'comments.html': '<!-- <head> --><!doctype html><!--><!---><!-- <html><head> --><html lang="ko"><!-- <head> -->\n<head data-y="1"><title>comments</title></head><body></body></html>',
  'attributes.html': `<!doctype html><html data-x="a>b" data-z='<head>' lang=ko><head data-y="c>d" data-w = 'e>f'><title>attributes</title></head><body></body></html>`,
  'bom.html': '\uFEFF<!doctype html>\n<html lang="ko">\n  <head>\n<title>bom</title></head><body></body></html>',
  'upper.html': '<!DOCTYPE HTML><HTML LANG="ko"><HEAD DATA-Y="1"><TITLE>upper</TITLE></HEAD><BODY></BODY></HTML>',
};
/** Pages with a tag of an older build. */
const OLD_PAGES = {
  'old.html': '<!doctype html><html><head><meta name="ap-declarations" content="sha256:old"><title>old</title></head><body></body></html>',
  'old-reference.html': '<!doctype html><html><head><meta name="ap&#45;declarations" content="sha256:old"><title>old</title></head><body></body></html>',
};
const PLUGINS = [
  { name: 'shared plugin', plugin: kitPlugin },
  { name: 'app plugin', plugin: menuDeclarationSnapshot },
];

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'declaration-digest-'));
  for (const [name, source] of Object.entries({ ...PAGES, ...OLD_PAGES, 'main.js': 'globalThis.app = 1;' })) await writeFile(join(root, name), source);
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
// A browser drops a leading BOM when it decodes the page; jsdom does that for bytes only.
const parsed = (html: string) => new JSDOM(html.replace(/^\uFEFF/, '')).window.document;

describe('declaration digest in the built page (#4459)', () => {
  // The app's own plugin loads the real Registry and declaration modules through Vite.
  it.each(PLUGINS)('$name: every page names the digest of the emitted file, in its head', { timeout: 60_000 }, async ({ plugin }) => {
    const { text, digest } = await output(plugin(), Object.keys(PAGES));
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    for (const page of Object.keys(PAGES)) {
      const document = parsed(text(page));
      expect.soft([...document.head.querySelectorAll('meta[name="ap-declarations"]')].map(tag => tag.getAttribute('content')), page).toEqual([digest]);
      expect.soft(document.compatMode, page).toBe('CSS1Compat');
      expect.soft(document.querySelectorAll('meta[name="ap-declarations"]'), page).toHaveLength(1);
      expect.soft(document.title, page).toBe(page === 'index.html' ? 'page' : page === 'header-first.html' ? '' : page.replace('.html', ''));
    }
    expect(parsed(text('script.html')).querySelector('script')?.textContent).toBe('globalThis.text = "</head>";');
    expect(parsed(text('text-script.html')).querySelector('script')?.textContent).toBe(TAG_SCRIPT);
    expect(parsed(text('text-attribute.html')).querySelector('meta[name="description"]')?.getAttribute('content')).toBe(TAG_TEXT);
    expect(parsed(text('bare-script.html')).querySelector('script')?.textContent).toBe(HEAD_SCRIPT);
    const attributes = (page: string) => {
      const { documentElement, head } = parsed(text(page));
      return [documentElement, head].map(element => Object.fromEntries([...element.attributes].map(({ name, value }) => [name, value])));
    };
    expect(attributes('comments.html')).toEqual([{ lang: 'ko' }, { 'data-y': '1' }]);
    expect(attributes('attributes.html')).toEqual([{ 'data-x': 'a>b', 'data-z': '<head>', lang: 'ko' }, { 'data-y': 'c>d', 'data-w': 'e>f' }]);
    expect(attributes('bom.html')).toEqual([{ lang: 'ko' }, {}]);
    expect(attributes('upper.html')).toEqual([{ lang: 'ko' }, { 'data-y': '1' }]);
  });

  it.each(PLUGINS)('$name: the tag comes before one the page already has', { timeout: 60_000 }, async ({ plugin }) => {
    const { text, digest } = await output(plugin(), Object.keys(OLD_PAGES));
    for (const page of Object.keys(OLD_PAGES)) {
      // As `@ap/http-adapter` reads it.
      expect(parsed(text(page)).querySelector('meta[name="ap-declarations"]')?.getAttribute('content'), page).toBe(digest);
    }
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
