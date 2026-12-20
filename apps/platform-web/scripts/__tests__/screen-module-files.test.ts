// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type Rollup } from 'vite';
import { expect, it } from 'vitest';
import { screenModuleFiles } from '../screen-module-files.ts';

it('emits a shared lookup of managed page and engine imports, their static dependencies and CSS', async () => {
  const root = await mkdtemp(join(tmpdir(), 'screen-module-files-'));
  try {
    const files = {
      'index.html': '<html><head></head><body><script type="module" src="/menus/fixture/src/main.js"></script></body></html>',
      'menus/fixture/src/main.js': `
        import { screenModule as declared } from '@ap/kernel';
        import './engine-chunk.js';
        const __apScreenAssetHints = 'fixture';
        const screenModule = (...args) => args.length;
        const shadowed = declared => declared(() => import('./shadowed.js'));
        const shadowSameName = screenModule => screenModule(() => import('./shadow-same-name.js'));
        globalThis.fixture = [
          declared /* renamed */ (() => import('./page.js')).length,
          screenModule(() => import('./local.js')),
          shadowed(screenModule),
          shadowSameName(screenModule),
          __apScreenAssetHints,
        ];
        globalThis.other = () => import('./other.js');
      `,
      'menus/fixture/src/page.js': `
        import './page.css';
        import { shared } from './shared.js';
        export default shared;
      `,
      'menus/fixture/src/engine-chunk.js': `
        import { lazyChunk } from './lazy-chunk-sdk.js';
        globalThis.engine = lazyChunk(() => import('./engine.js')).length;
      `,
      'menus/fixture/src/engine.js': "export { shared as default } from './shared.js';",
      'menus/fixture/src/kernel-sdk.js': 'export const screenModule = (...args) => args;',
      'menus/fixture/src/lazy-chunk-sdk.js': 'export const lazyChunk = (...args) => args;',
      'menus/fixture/src/local.js': 'export default 1;',
      'menus/fixture/src/shadowed.js': 'export default 2;',
      'menus/fixture/src/shadow-same-name.js': 'export default 3;',
      'menus/fixture/src/other.js': "export { shared as default } from './shared.js';",
      'menus/fixture/src/shared.js': "export const shared = 'shared';",
      'menus/fixture/src/page.css': 'main { color: green }',
    };
    await Promise.all(Object.entries(files).map(async ([name, source]) => {
      const file = join(root, name);
      await mkdir(join(file, '..'), { recursive: true });
      await writeFile(file, source);
    }));
    const resolve = { alias: {
      '@ap/kernel': join(root, 'menus/fixture/src/kernel-sdk.js'),
      './lazy-chunk-sdk.js': join(root, 'menus/fixture/src/lazy-chunk-sdk.js'),
    } };
    const config = { root, base: '/preview/', configFile: false as const, logLevel: 'silent' as const, resolve };
    const result = await build({ ...config, plugins: [screenModuleFiles(join(root, 'menus/fixture/src/lazy-chunk-sdk.js'))], build: { modulePreload: { polyfill: false }, outDir: 'with-plugin', sourcemap: true } }) as Rollup.RollupOutput;
    const unmodified = await build({ ...config, build: { modulePreload: { polyfill: false }, outDir: 'plain' } }) as Rollup.RollupOutput;
    const html = result.output.find(item => item.fileName === 'index.html');
    const source = html?.type === 'asset' ? String(html.source) : '';
    expect(source).toContain('/preview/assets/');
    expect(source.indexOf('id="ap-screen-assets"')).toBeGreaterThan(source.indexOf('</head>'));
    const lookup = source.match(/<script id="ap-screen-assets" type="application\/json">([^<]+)<\/script>/)?.[1];
    expect(lookup).toBeDefined();
    const [runtime, paths, screens] = JSON.parse(lookup!) as [string, string[], string[]];
    expect(result.output.find(item => item.fileName === runtime)).toMatchObject({ type: 'chunk', isEntry: true });
    const output = (name: string) => result.output.find(item => item.fileName.startsWith(`assets/${name}-`))?.fileName;
    const closures = screens.map(dependencies => [...dependencies].map(index => paths[Number.parseInt(index, 36)]));
    const dependencies = (name: string) => closures.find(closure => closure[0] === output(name));
    expect(dependencies('page')).toEqual(expect.arrayContaining([output('page'), output('shared'), expect.stringMatching(/\.css$/)]));
    expect(dependencies('engine')).toEqual(expect.arrayContaining([output('engine'), output('shared')]));
    for (const unrelated of ['other', 'local', 'shadowed', 'shadow-same-name']) expect(dependencies(unrelated)).toBeUndefined();
    for (const [buildOutput, directory, count] of [[result, 'with-plugin', 2], [unmodified, 'plain', 1]] as const) {
      const entry = buildOutput.output.find(item => item.type === 'chunk' && item.isEntry)!;
      await import(/* @vite-ignore */ pathToFileURL(join(root, directory, entry.fileName)).href);
      expect(globalThis).toMatchObject({ fixture: [count, 1, 1, 1, 'fixture'], engine: count });
    }
    expect(paths.filter(path => path === output('shared'))).toHaveLength(1);
    expect(result.output.find(item => item.type === 'chunk' && item.isEntry)).toMatchObject({
      code: expect.not.stringContaining(lookup!),
      map: expect.objectContaining({ sourcesContent: expect.arrayContaining([files['menus/fixture/src/main.js']]) }),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
