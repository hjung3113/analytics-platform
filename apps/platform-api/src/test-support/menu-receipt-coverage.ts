import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { TestProject } from 'vitest/node';

import { replayTargetRegistry } from '../modules/menu-dispatch/__tests__/replay-target-registry.js';

declare module 'vitest' {
  interface ProvidedContext {
    menuReceiptCoverageFile: string;
  }
}

// These modules own every built-in menu action. Full runs and runs of all six
// modules check complete registry coverage. Smaller selections still check every receipt they receive.
const actionSuites = /\/modules\/(eqv|improvement-items|log-datasets|log-explorer|log-knowledge|log-lifecycle)\/.*\.integration\.test\.ts$/;

export default async function setup(project: TestProject) {
  const directory = await mkdtemp(join(tmpdir(), 'menu-receipt-coverage-'));
  const file = join(directory, 'checked-actions');
  await writeFile(file, '');
  project.provide('menuReceiptCoverageFile', file);

  return async () => {
    try {
      const { testFiles } = await project.globTestFiles();
      const completed = new Set(project.vitest.state.getFiles().map(test => test.filepath));
      if (project.vitest.getGlobalTestNamePattern() || testFiles.some(path => actionSuites.test(path) && !completed.has(path))) return;

      const checked = new Set((await readFile(file, 'utf8')).split('\n'));
      const { actionIds } = replayTargetRegistry();
      const missing = actionIds.filter(action => !checked.has(action)).sort();
      if (missing.length > 0) {
        throw new Error(`Registered actions without a successful HTTP receipt checked by the inventory:\n${missing.join('\n')}`);
      }
      console.info(`[menu receipts] Inventory checked a successful HTTP receipt for all ${actionIds.length} registered actions.`);
    } finally {
      await rm(directory, { recursive: true });
    }
  };
}
