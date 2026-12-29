import { defineConfig } from 'vitest/config';
import { testLimits } from '../../../tooling/test-support/test-limits.mjs';

// Unit tests only. The endpoints snapshot (vitest.endpoints.config.mjs) reads menu sources and runs from the root `pnpm sdk:test`.
export default defineConfig({ test: { ...testLimits, environment: 'node', isolate: false, include: ['src/**/*.test.ts'] } });
