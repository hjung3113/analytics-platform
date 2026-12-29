// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type Plugin, type Rollup } from 'vite';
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
    const [runtime, paths, screens] = JSON.parse(lookup!) as [string, string[], Record<string, string>];
    expect(result.output.find(item => item.fileName === runtime)).toMatchObject({ type: 'chunk', isEntry: true });
    const output = (name: string) => result.output.find(item => item.fileName.startsWith(`assets/${name}-`))?.fileName;
    const closures = Object.values(screens).map(dependencies => [...dependencies].map(index => paths[Number.parseInt(index, 36)]));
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

/** Builds screens declared by separate modules in a new directory. `first` is transformed completely before any other declaring module loads. */
async function buildScreens(screens: readonly string[], first = screens[0]!) {
  const root = await mkdtemp(join(tmpdir(), 'screen-module-order-'));
  const workingDirectory = process.cwd();
  try {
    // Vite hashes module paths relative to the working directory, and each checkout builds from its own app directory.
    process.chdir(root);
    const declaring = (screen: string) => `declare-${screen}`;
    const files = {
      'index.html': '<html><head></head><body><script type="module" src="/main.js"></script></body></html>',
      'main.js': [...screens.map(screen => `import './${declaring(screen)}';`), "import './inlined.js';"].join('\n'),
      'kernel-sdk.js': 'export const screenModule = (...args) => args;',
      'lazy-chunk-sdk.js': 'export const lazyChunk = (...args) => args;',
      'shared.js': "export const shared = 'shared';",
      // Also a static import of the start, so it has no file of its own.
      'inlined.js': "import { screenModule } from '@ap/kernel';\nimport './inlined-screen.js';\nglobalThis.inlined = screenModule(() => import('./inlined-screen.js'));",
      'inlined-screen.js': 'globalThis.inlinedScreen = true; export default true;',
      ...Object.fromEntries(screens.flatMap(screen => [
        [declaring(screen), `import { screenModule } from '@ap/kernel';\nglobalThis['${screen}'] = screenModule(() => import('./${screen}'));`],
        [screen, `import { shared } from './shared.js';\nexport default shared + '${screen}';`],
      ])),
    };
    await Promise.all(Object.entries(files).map(([name, source]) => writeFile(join(root, name), source)));

    const transformed: string[] = [];
    const nameOf = (id: string) => screens.find(screen => id.endsWith(`/${declaring(screen)}`));
    let release = () => {};
    const firstDone = new Promise<void>(resolve => { release = resolve; });
    const order: Plugin = {
      name: 'force-transform-order',
      async load(id) {
        const screen = nameOf(id);
        if (screen && screen !== first) await firstDone;
        return null;
      },
      transform(_code, id) {
        const screen = nameOf(id);
        if (screen) transformed.push(screen);
        if (screen === first) release();
        return null;
      },
    };
    const result = await build({
      root, configFile: false, logLevel: 'silent',
      resolve: { alias: { '@ap/kernel': join(root, 'kernel-sdk.js') } },
      plugins: [screenModuleFiles(join(root, 'lazy-chunk-sdk.js')), order],
      build: { modulePreload: { polyfill: false }, write: false },
    }) as Rollup.RollupOutput;
    const output = Object.fromEntries(result.output.map(item => [item.fileName, item.type === 'chunk' ? item.code : String(item.source)]));
    const lookup = output['index.html']?.match(/<script id="ap-screen-assets" type="application\/json">([^<]+)<\/script>/)?.[1];
    return { output, transformed, lookup: JSON.parse(lookup!) as [string, string[], Record<string, string>] };
  } finally {
    process.chdir(workingDirectory);
    await rm(root, { recursive: true, force: true });
  }
}

it('emits the same names and contents whichever screen is transformed first', async () => {
  const alphaFirst = await buildScreens(['alpha.js', 'beta.js'], 'alpha.js');
  const betaFirst = await buildScreens(['alpha.js', 'beta.js'], 'beta.js');
  expect(alphaFirst.transformed).toEqual(['alpha.js', 'beta.js']);
  expect(betaFirst.transformed).toEqual(['beta.js', 'alpha.js']);
  expect(Object.keys(betaFirst.output)).toEqual(Object.keys(alphaFirst.output));
  expect(betaFirst.output).toEqual(alphaFirst.output);
});

it('emits the same names and contents from two directories', async () => {
  const [one, other] = [await buildScreens(['alpha.js', 'beta.js']), await buildScreens(['alpha.js', 'beta.js'])];
  expect(Object.keys(other.output)).toEqual(Object.keys(one.output));
  expect(other.output).toEqual(one.output);
});

it('gives each reference its own screen files, and none to a screen inlined into the start', async () => {
  const { output, lookup: [runtime, paths, screens] } = await buildScreens(['alpha.js', 'beta.js']);
  const code = output[runtime]!;
  const filesOf = (screen: string) => {
    // The minifier writes a number as decimal or hex, whichever is shorter.
    const ref = code.match(new RegExp(`${screen}-[^;]*?,\\s*[\\w$]+\\((\\w+)\\)`))?.[1];
    expect(ref, `reference of ${screen} in ${code}`).toBeDefined();
    return [...screens[Number(ref)] ?? ''].map(index => paths[Number.parseInt(index, 36)]);
  };
  for (const screen of ['alpha', 'beta']) {
    expect(filesOf(screen)).toEqual([expect.stringMatching(`^assets/${screen}-`), expect.stringMatching('^assets/shared-')]);
  }
  expect(Object.values(screens).filter(Boolean)).toHaveLength(2);
});

it('fails the build and names both screens when their numbers collide', async () => {
  // The paths of these two hash to the same 24 bits.
  await expect(buildScreens(['screen-6494.js', 'screen-6664.js'])).rejects.toThrow(/screen-6494\.js and .*screen-6664\.js have the same number 4624168/);
});
