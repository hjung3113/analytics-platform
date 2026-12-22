import { fileURLToPath } from 'node:url';
import { build, type Plugin, type ResolvedConfig, type Rolldown } from 'vite';

const APP_ROOT = fileURLToPath(new URL('..', import.meta.url));
const TAKING_SIDE = fileURLToPath(new URL('../src/real/early-session.ts', import.meta.url));
const SCRIPT = fileURLToPath(new URL('../src/real/early-session-script.ts', import.meta.url));

/** A build of its own, so no code the script shares with the start file is moved out of it. */
async function scriptSource(target: ResolvedConfig['build']['target']): Promise<string> {
  const result = await build({
    root: APP_ROOT,
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      target,
      modulePreload: false,
      rolldownOptions: { input: SCRIPT, output: { format: 'iife' }, treeshake: { moduleSideEffects: id => id === SCRIPT } },
    },
  }) as Rolldown.RolldownOutput;
  return result.output[0].code;
}

/**
 * Asks for the session before the start file arrives (#4550): one classic script beside the other hashed files, since the CSP allows no
 * inline code. Only a build that bundles the taking side gets it; elsewhere nobody would use the answer.
 */
export function earlySession(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'ap-early-session',
    apply: 'build',
    configResolved(resolved) { config = resolved; },
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const taken = Object.values(bundle).some(item => item.type === 'chunk' && item.moduleIds.includes(TAKING_SIDE));
        const html = bundle['index.html'];
        if (!taken || html?.type !== 'asset' || typeof html.source !== 'string') return;
        const file = this.getFileName(this.emitFile({ type: 'asset', name: 'early-session.js', source: await scriptSource(config.build.target) }));
        const page = html.source.replace('<script type="module"', tag => `<script async src="${config.base}${file}"></script>\n    ${tag}`);
        if (page === html.source) this.error('index.html has no module script to put the early session script before');
        html.source = page;
      },
    },
  };
}
