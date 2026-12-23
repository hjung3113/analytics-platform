import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// `--bundle-only` (`check:start-size`, #4665): the same bundle and its build guards, without the two type checks of `build:prod`.
const build = process.argv.includes('--bundle-only') ? ['exec', 'vite', 'build'] : ['run', 'build:prod'];
const assembly = resolve(appRoot, 'src/real/http-assembly.tsx');
const result = spawnSync('pnpm', build, {
  cwd: appRoot,
  env: { ...process.env, AP_PLATFORM_ASSEMBLY: assembly },
  stdio: 'inherit',
});

if (result.error) {
  console.error(`Could not run the real-assembly production build: ${result.error.message}`);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
