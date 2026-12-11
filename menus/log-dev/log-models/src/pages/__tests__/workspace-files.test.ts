import { expect, it, vi } from 'vitest';
import { admitWorkspaceBatch } from '../workspace-batch';

it('does not open a Round after an intake rejection even if every accepted file uploaded', async () => {
  const roundOpen = vi.fn();
  await admitWorkspaceBatch({ expected: 1, rejected: true, files: [{ id: 'one', name: 'log-2026-11-03T00.gz' }] }, roundOpen);
  expect(roundOpen).not.toHaveBeenCalled();
});

it('commits a successful batch once all accepted files uploaded', async () => {
  const roundOpen = vi.fn();
  const first = { id: 'one', name: 'log-2026-11-03T00.gz' };
  const second = { id: 'two', name: 'log-2026-11-03T01.gz' };
  await admitWorkspaceBatch({ expected: 2, rejected: false, files: [first] }, roundOpen);
  expect(roundOpen).not.toHaveBeenCalled();
  await admitWorkspaceBatch({ expected: 2, rejected: false, files: [first, second] }, roundOpen);
  expect(roundOpen).toHaveBeenCalledExactlyOnceWith([first, second]);
});
