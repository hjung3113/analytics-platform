import { defineConfig } from 'vitest/config';
import { testLimits } from '../../tooling/test-support/test-limits.mjs';
export default defineConfig({ test: { ...testLimits, environment: 'jsdom', setupFiles: ['../../tooling/test-support/late-timers-setup.mjs'] } });
