import { defineConfig } from 'vitest/config';
import { testLimits } from '../../../tooling/test-support/test-limits.mjs';

// Kept isolated: shared-worker runs with one worker leaked `@ap/components` mocks between RCC drill and abbreviation tests (#4451).
export default defineConfig({ test: { ...testLimits, environment: 'node', setupFiles: ['../../../tooling/test-support/late-timers-setup.mjs'], isolate: true } });
