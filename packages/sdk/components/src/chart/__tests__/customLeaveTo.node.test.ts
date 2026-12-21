// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it.each(['development', 'production'])('verifies ECharts custom leaveTo with the real SVG renderer (%s)', mode => {
  const fixture = fileURLToPath(new URL('./customLeaveTo.svg.mjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--test', '--test-isolation=none', '--test-reporter=tap', fixture], {
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, NODE_ENV: mode },
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
