import { afterEach, beforeEach, expect, it } from 'vitest';
import { collectMarks } from '../../__tests__/observedMarks';
import { createEditObserver } from '../editObserver';
import type { WorkspaceState } from '../state/types';

let seen: ReturnType<typeof collectMarks>;
beforeEach(() => { seen = collectMarks(); });
afterEach(() => { seen.stop(); });

const state = (preset: string): WorkspaceState => ({ version: 2, preset, layout: { mode: 'fit', root: { type: 'group', panels: ['a'], active: 'a' } } });

it.each([
  ['the same arrangement', { scope: 's1', compact: false }, [{ commands: ['reset'] }]],
  ['another scope', { scope: 's2', compact: false }, []],
  ['the other side of the compact width', { scope: 's1', compact: true }, []],
])('a command committed together with %s', (_, place, expected) => {
  const edits = createEditObserver();
  edits.commit({ state: state('one'), scope: 's1', compact: false });
  edits.send([{ type: 'reset' }]);
  edits.take();
  edits.commit({ state: state('two'), ...place });
  expect(seen.of('workspace-edit')).toEqual(expected);
});
