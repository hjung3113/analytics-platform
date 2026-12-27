// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, type Rollup } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThemePreference } from '@ap/contracts';
import { applyTheme, rememberTheme } from '@ap/ui/theme';
import { lastTheme } from '../last-theme.ts';

const PAGE = readFileSync(join(process.cwd(), 'index.html'), 'utf8').replace('/src/main.tsx', '/main.js');
// The build needs Node, the script a page. jsdom ships no types.
const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (html: string, options?: { url: string }) => { window: Window & typeof globalThis } };
const { window } = new JSDOM('', { url: 'https://app.example/' });
const root = window.document.documentElement;
const accent = { base: '#635bce', hover: '#554dbf', soft: '#f0effb', row: '#f0effb' };
let folder: string;

async function output(base = '/') {
  const result = await build({ root: folder, base, configFile: false, logLevel: 'silent', plugins: [lastTheme()], build: { write: false } }) as Rollup.RollupOutput;
  const page = result.output.find(item => item.fileName === 'index.html');
  const script = result.output.find(item => item.fileName.includes('last-theme'));
  return { html: page?.type === 'asset' ? String(page.source) : '', file: script?.fileName ?? '', code: script?.type === 'asset' ? String(script.source) : '' };
}
const clean = () => { for (const { name } of [...root.attributes]) root.removeAttribute(name); };

describe('the last theme before the first paint (#4639)', () => {
  let code: string;
  beforeAll(async () => {
    vi.stubGlobal('document', window.document);
    vi.stubGlobal('localStorage', window.localStorage);
    folder = await mkdtemp(join(tmpdir(), 'last-theme-'));
    await writeFile(join(folder, 'index.html'), PAGE);
    await writeFile(join(folder, 'main.js'), 'globalThis.app = 1;');
    ({ code } = await output());
  });
  afterAll(async () => { vi.unstubAllGlobals(); await rm(folder, { recursive: true, force: true }); });
  beforeEach(() => { clean(); localStorage.clear(); });
  const run = () => { new Function(code)(); };

  it.each(['/', '/preview/'])('puts one blocking script file in the head, before the styles and the module script, under %s', async base => {
    const { html, file } = await output(base);
    expect(file).toMatch(/^assets\/last-theme-[\w-]{8}\.js$/);
    const page = new JSDOM(html).window.document;
    const scripts = [...page.scripts];
    const [first] = scripts;
    expect(first?.parentElement).toBe(page.head);
    expect([...(first?.attributes ?? [])].map(({ name, value }) => [name, value])).toEqual([['src', base + file]]);
    expect(scripts.filter(script => script.type === 'module')).toHaveLength(1);
    // The CSP allows no inline code.
    expect(scripts.filter(script => !script.src || script.textContent?.trim())).toEqual([]);
    expect(html.indexOf(file)).toBeLessThan(html.indexOf('<style>'));
  });

  it('is small and holds neither React nor the token list', () => {
    expect(code).not.toMatch(/\b(?:import|export)\b/);
    expect(code).not.toContain('chart-series-1');
    expect(Buffer.byteLength(code)).toBeLessThan(5120);
  });

  it.each<ThemePreference>(['green', { version: 1, from: 'blue', accent }])('shows %j exactly as the app does', theme => {
    rememberTheme('u1', theme);
    run();
    const shown = root.outerHTML.slice(0, root.outerHTML.indexOf('>'));
    expect(root.hasAttribute('data-theme')).toBe(true);
    clean();
    applyTheme(theme);
    expect(shown).toBe(root.outerHTML.slice(0, root.outerHTML.indexOf('>')));
  });

  it.each([null, '{', 'null', '{"theme":"green"}', '{"user":7,"theme":"green"}', '{"user":"u1","theme":"dark-violet"}', '{"user":"u1","theme":{"version":2,"from":"violet"}}', '{"user":"u1","theme":{"version":1,"from":"violet","accent":{"base":"red"}}}'])('leaves the root alone for %s', copy => {
    if (copy !== null) localStorage.setItem('platform:theme-last', copy);
    run();
    expect(root.attributes).toHaveLength(0);
  });

  it('never reads the browser\'s own choice, which the shell shows, and survives blocked storage', () => {
    localStorage.setItem('platform:theme', '"violet"');
    run();
    expect(root.attributes).toHaveLength(0);
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); } });
    try { expect(run).not.toThrow(); } finally { vi.stubGlobal('localStorage', window.localStorage); }
  });
});
