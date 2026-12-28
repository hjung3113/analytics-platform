import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('limits the receiver and loss predicate to the kept state and the tab address', () => {
  const source = readFileSync(new URL('../useWorkspacePanels.ts', import.meta.url), 'utf8');
  const cleanup = source.slice(source.indexOf('useLayoutEffect(() => () =>'), source.indexOf('useLayoutEffect(() => () =>') + 500);
  expect(cleanup).toMatch(/\{ hold: _hold, confirm: _confirm, status: _status, \.\.\.address \} = current.now/);
  expect(cleanup).toContain('current.detached = keptValue(current.state.panels)');
  const keep = source.slice(source.indexOf('const keepWork'), source.indexOf('const receive'));
  expect(keep).toContain('keptAddress(at)');
  expect(keep).not.toContain('...at');
});
