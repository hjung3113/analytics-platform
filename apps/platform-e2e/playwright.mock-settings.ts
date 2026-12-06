import type { PlaywrightTestConfig } from '@playwright/test';

export const mockRunnerSettings = {
  testDir: './tests',
  // One worker keeps evidence screenshots in contract order while sharing the mock server.
  workers: 1,
  // #666: let CI shard by individual test group even with one worker per shard.
  fullyParallel: true,
  // On a busy host, cold lazy chunks can exhaust the default timeouts (#2129). CI keeps the default budget.
  timeout: process.env.CI ? 30_000 : 240_000,
  expect: { timeout: process.env.CI ? 5_000 : 60_000 },
  // An intermittent contract violation still fails the gate.
  retries: 0,
  // A leftover `.only` would let the gate pass on one test.
  forbidOnly: !!process.env.CI,
  use: {
    viewport: { width: 1440, height: 900 },
    locale: 'ko-KR',
    trace: 'retain-on-failure',
    // If a check fails before its evidence() call, this becomes the item's failure evidence.
    screenshot: 'only-on-failure',
  },
} satisfies PlaywrightTestConfig;
