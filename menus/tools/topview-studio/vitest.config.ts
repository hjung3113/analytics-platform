import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { environment: 'node', setupFiles: ['../../../tooling/test-support/late-timers-setup.mjs', './src/test-setup.ts'] } });
