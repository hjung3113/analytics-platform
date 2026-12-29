import { defineConfig } from 'vitest/config';
import { testLimits } from '../test-support/test-limits.mjs';
import { designSources } from './.storybook/design-sources.ts';
import { stateDesigns } from './.storybook/state-designs.ts';

export default defineConfig({
  oxc: { jsx: { runtime: 'automatic' } },
  plugins: [designSources(), stateDesigns()],
  test: {
    ...testLimits,
    environment: 'node',
    setupFiles: ['../test-support/late-timers-setup.mjs'],
    include: ['.storybook/**/__tests__/*.test.ts', 'src/states/__tests__/*.test.tsx'],
    // Builds a TypeScript program over SDK sources.
    testTimeout: 60_000,
  },
});
