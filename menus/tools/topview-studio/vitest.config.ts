import { defineConfig } from 'vitest/config';
import { testLimits } from '../../../tooling/test-support/test-limits.mjs';

export default defineConfig({ test: { ...testLimits, environment: 'node', setupFiles: ['../../../tooling/test-support/late-timers-setup.mjs', './src/test-setup.ts'] } });
