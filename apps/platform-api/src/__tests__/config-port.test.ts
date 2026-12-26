import { afterEach, expect, it, vi } from 'vitest';

import { loadConfig } from '../config.js';

afterEach(() => vi.unstubAllEnvs());

it.each([
  [undefined, 3001],
  ['3011', 3011],
  ['0', 0],
])('reads PORT=%s as %s', (value, port) => {
  vi.stubEnv('PORT', value);
  expect(loadConfig().PORT).toBe(port);
});

it.each(['', ' ', '-1', '80.5', 'http'])('refuses PORT=%j', (value) => {
  vi.stubEnv('PORT', value);
  expect(() => loadConfig()).toThrow(/PORT/);
});
