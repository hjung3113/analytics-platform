import { fileURLToPath } from 'node:url';
import { build, type ResolvedConfig, type Rolldown } from 'vite';

const APP_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** The code of one classic script for `index.html`. A build of its own, so no code the script shares with the start file is moved out of it. */
export async function classicScript(input: string, target: ResolvedConfig['build']['target']): Promise<string> {
  const result = await build({
    root: APP_ROOT,
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      target,
      modulePreload: false,
      rolldownOptions: { input, output: { format: 'iife' }, treeshake: { moduleSideEffects: id => id === input } },
    },
  }) as Rolldown.RolldownOutput;
  return result.output[0].code;
}
