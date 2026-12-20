// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, type Rollup } from 'vite';
import { expect, it } from 'vitest';
import { screenModuleFiles } from '../screen-module-files.ts';

it('emits a shared lookup of managed page and engine imports, their static dependencies and CSS', async () => {
  const root = await mkdtemp(join(tmpdir(), 'screen-module-files-'));
  try {
    const files = {
      'index.html': '<html><head></head><body><script type="module" src="/menus/fixture/src/main.js"></script></body></html>',
      'menus/fixture/src/main.js': `
        const screenModule = (...args) => window.screen = args;
        screenModule(() => import('./page.js'));
        import './engine-chunk.js';
        window.other = () => import('./other.js');
      `,
      'menus/fixture/src/page.js': `
        import './page.css';
        import { shared } from './shared.js';
        export default shared;
      `,
      'menus/fixture/src/engine-chunk.js': `
        const lazyChunk = (...args) => window.engine = args;
        lazyChunk(() => import('./engine.js'));
      `,
      'menus/fixture/src/engine.js': "export { shared as default } from './shared.js';",
      'menus/fixture/src/other.js': "export { shared as default } from './shared.js';",
      'menus/fixture/src/shared.js': "export const shared = 'shared';",
      'menus/fixture/src/page.css': 'main { color: green }',
    };
    await Promise.all(Object.entries(files).map(async ([name, source]) => {
      const file = join(root, name);
      await mkdir(join(file, '..'), { recursive: true });
      await writeFile(file, source);
    }));
    const result = await build({ root, base: '/preview/', configFile: false, logLevel: 'silent',
      plugins: [screenModuleFiles()], build: { write: false } }) as Rollup.RollupOutput;
    const html = result.output.find(item => item.fileName === 'index.html');
    const source = html?.type === 'asset' ? String(html.source) : '';
    expect(source).toContain('/preview/assets/');
    expect(source.indexOf('id="ap-screen-assets"')).toBeGreaterThan(source.indexOf('</head>'));
    const lookup = source.match(/<script id="ap-screen-assets" type="application\/json">([^<]+)<\/script>/)?.[1];
    expect(lookup).toBeDefined();
    const [runtime, paths, screens] = JSON.parse(lookup!) as [string, string[], Record<number, number[]>];
    expect(result.output.find(item => item.fileName === runtime)).toMatchObject({ type: 'chunk', isEntry: true });
    const output = (name: string) => result.output.find(item => item.fileName.startsWith(`assets/${name}-`))?.fileName;
    const closures = Object.values(screens).map(dependencies => dependencies.map(index => paths[index]));
    const dependencies = (name: string) => closures.find(closure => closure[0] === output(name));
    expect(dependencies('page')).toEqual(expect.arrayContaining([output('page'), output('shared'), expect.stringMatching(/\.css$/)]));
    expect(dependencies('engine')).toEqual(expect.arrayContaining([output('engine'), output('shared')]));
    expect(dependencies('other')).toBeUndefined();
    expect(paths.filter(path => path === output('shared'))).toHaveLength(1);
    expect(result.output.find(item => item.type === 'chunk' && item.isEntry)).toMatchObject({
      code: expect.not.stringContaining(lookup!),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
