// #4493: only a workspace whose steps lack panels (`awayPanels`) stores a whole layout. The others read and write what they did before.
// `unsteppedRecords.main.json` was written by the code before that field existed, from the same inputs.
// Since then only the row order of two cycle time records changed: `summary`, moved to a new last row, is the last (#4700).
import { expect, it } from 'vitest';
import { applyCommand } from '../commands';
import { readWorkspace } from '../read';
import main from './unsteppedRecords.main.json';
import { recordsOf, workspaces } from './unsteppedRecords.inputs';

it.each(['configuration', 'cycleTime', 'rcc'] as const)('stores for %s what it stored before', name => {
  const records = recordsOf(workspaces[name], { apply: applyCommand, read: readWorkspace });
  records.forEach((record, index) => { expect(record, JSON.stringify(workspaces[name].steps[index])).toEqual(main[name][index]); });
  expect(records.some(record => 'wholeLayout' in record)).toBe(false);
});
