import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';

const NODE_TESTS = [
  'src/__tests__/theme.test.ts',
  'src/permissions/__tests__/PermissionBlockedPanel.types.test.ts',
  'src/rich-content/__tests__/allowlist-drift.test.ts',
  'src/rich-content/__tests__/fixtures-drift.test.ts',
  'src/rich-content/__tests__/plain-text.test.ts',
  'src/rich-content/__tests__/sanitizeClient.test.ts',
  'src/rich-content/__tests__/toolbar-css.test.ts',
  'src/rich-content/__tests__/tsv.test.ts',
  'src/styles/__tests__/box-borders.test.ts',
  'src/styles/__tests__/elevation-and-band.test.ts',
  'src/styles/__tests__/removed-label-utilities.test.ts',
  'src/styles/__tests__/rich-code-contrast.test.ts',
  'src/styles/__tests__/surface-hatched.test.ts',
  'src/styles/__tests__/table-header-case.test.ts',
  'src/styles/__tests__/token-fidelity.test.ts',
  'src/styles/__tests__/tokens.test.ts',
  'src/utils/__tests__/cn.test.ts',
  'src/utils/__tests__/isDevelopment.test.ts',
  'src/utils/__tests__/isProductionEnv.test.ts',
];

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    projects: splitNodeAndJsdomProjects({
      nodeFiles: NODE_TESTS,
      nodeIsolate: false,
      jsdom: { setupFiles: ['./src/vitest.setup.ts'] },
    }),
  },
});
