import { expect, it } from 'vitest';
import { createEntryMemos } from '../entry-memos';
import { originPosition, type OriginRecord } from '../return-origin';

it('discards all forward records when a successful push branches from history', () => {
  const history = createEntryMemos();
  const segment = 'active';
  const record: OriginRecord = {
    returnTo: '/source', sourceMenuId: 'source', scopeId: null, carried: {},
    destination: { menuId: 'detail', params: {}, selectors: [] },
  };
  for (const index of [1, 2, 3, 4]) {
    history.entries.set(originPosition(segment, index), { index, url: '/detail', record });
  }

  history.pruneForward(2);

  expect([...history.entries.keys()]).toEqual([originPosition(segment, 1)]);
});
