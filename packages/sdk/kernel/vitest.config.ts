import { defineConfig } from 'vitest/config';
import { splitNodeAndJsdomProjects } from '../../../tooling/test-support/vitest-projects.mjs';

const NODE_TESTS = [
  'src/__tests__/beforeAfterPeriods.test.ts',
  'src/__tests__/clone-equal.test.ts',
  'src/__tests__/contract-is-uuid.test.ts',
  'src/__tests__/json-hash.test.ts',
  'src/context/__tests__/drillReset.test.ts',
  'src/context/__tests__/drillValueLabel.test.ts',
  'src/context/__tests__/equipmentAxes.test.ts',
  'src/context/__tests__/hiddenState.test.ts',
  'src/context/__tests__/pageNavigation.test.ts',
  'src/error/__tests__/chunk-failure.test.ts',
  'src/notation/__tests__/size.test.ts',
  'src/platform/__tests__/access-request.types.test.ts',
  'src/platform/__tests__/screen-module.test.ts',
  'src/platform/__tests__/write-attempts.test.ts',
  'src/query/__tests__/condition-preset.test.ts',
  'src/query/__tests__/is-answered.test.ts',
  'src/query/__tests__/page-conditions.test.ts',
  'src/query/__tests__/shared-query-read.test.ts',
  'src/registry/__tests__/chart-fields.test.ts',
  'src/registry/__tests__/menu-vocab.types.test.ts',
  'src/registry/__tests__/panel-inputs.test.ts',
  'src/saved-view/__tests__/diagnose.test.ts',
  'src/saved-view/__tests__/fake-store.test.ts',
  'src/saved-view/__tests__/panel-graph.test.ts',
  'src/saved-view/__tests__/table-slots.test.ts',
  'src/scope/__tests__/selection-port-cache.test.ts',
];

export default defineConfig({
  test: {
    projects: splitNodeAndJsdomProjects({
      nodeFiles: NODE_TESTS,
      nodeIsolate: false,
      jsdom: { setupFiles: ['./src/test-setup.ts'] },
    }),
  },
});
