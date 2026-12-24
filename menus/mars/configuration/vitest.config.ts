import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { setupFiles: ['../../../tooling/test-support/late-timers-setup.mjs'] } });
