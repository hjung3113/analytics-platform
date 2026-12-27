import { fileURLToPath } from 'node:url';
import type { Plugin, ResolvedConfig } from 'vite';
import { classicScript } from './classic-script.ts';

const SCRIPT = fileURLToPath(new URL('../src/last-theme-script.ts', import.meta.url));

/**
 * Shows the last theme before the first paint (#4639): one classic script in the head, a file of its own since the CSP allows no inline code.
 * It is not `async`, because a script that arrives after the first paint would show the default colours first. It holds the same parser and
 * apply function as the app, built from the same source. The dev server has no such script and starts in the default colours.
 */
export function lastTheme(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'ap-last-theme',
    apply: 'build',
    configResolved(resolved) { config = resolved; },
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const html = bundle['index.html'];
        if (html?.type !== 'asset' || typeof html.source !== 'string') return;
        const file = this.getFileName(this.emitFile({ type: 'asset', name: 'last-theme.js', source: await classicScript(SCRIPT, config.build.target) }));
        const page = html.source.replace('</title>', tag => `${tag}\n    <script src="${config.base}${file}"></script>`);
        if (page === html.source) this.error('index.html has no title to put the theme script after');
        html.source = page;
      },
    },
  };
}
