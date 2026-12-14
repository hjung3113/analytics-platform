import { defineConfig } from 'vitest/config';
import { designSources } from './.storybook/design-sources.ts';
import { stateDesigns } from './.storybook/state-designs.ts';

export default defineConfig({
  plugins: [designSources(), stateDesigns()],
  test: {
    environment: 'node',
    include: ['.storybook/**/__tests__/*.test.ts'],
    // Builds a TypeScript program over SDK sources.
    testTimeout: 60_000,
  },
});
