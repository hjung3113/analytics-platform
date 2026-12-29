import { expect, it } from 'vitest';
import { createEntryMemos } from '../entry-memos';
import type { OriginRecord } from '../return-origin';

const idx = 1;
const step = (index: number) => `step-${index}`;
const url = '/detail';
const selectionUrl = '/detail?picked=E1';
const record: OriginRecord = {
  returnTo: '/source', sourceMenuId: 'source', scopeId: null, carried: {},
  destination: { menuId: 'detail', params: {}, selectors: [] },
};
const at = { url, owner: {} };

function seededMemos() {
  const memos = createEntryMemos();
  memos.setOrigin(step(idx), idx, { ...at, record });
  return memos;
}

it('reads an origin at the same owner and URL', () => {
  expect(seededMemos().origin(step(idx), at)).toBe(record);
});

it('rejects an origin from another owner', () => {
  expect(seededMemos().origin(step(idx), { ...at, owner: {} })).toBeUndefined();
});

it('rejects an origin at another URL', () => {
  expect(seededMemos().origin(step(idx), { ...at, url: '/other' })).toBeUndefined();
});

it('clears all origin fields, retaining a selection step and deleting an empty memo', () => {
  const memos = seededMemos();
  memos.setSelection(step(idx), idx, selectionUrl);
  memos.setOrigin(step(idx + 1), idx + 1, { ...at, record });
  memos.setOrigin(step(idx), idx, undefined);
  memos.setOrigin(step(idx + 1), idx + 1, undefined);
  const memo = memos.entries.get(step(idx));
  expect(memo?.record).toBeUndefined();
  expect(memo?.url).toBeUndefined();
  expect(memo?.owner).toBeUndefined();
  expect(memos.selection(step(idx))?.url).toBe(selectionUrl);
  expect(memos.entries.has(step(idx + 1))).toBe(false);
});

it('invalidates origins and keeps selection steps across a Scope change', () => {
  const memos = seededMemos();
  memos.setSelection(step(idx), idx, selectionUrl);
  memos.invalidate('scope');
  expect(memos.origin(step(idx), at)).toBeUndefined();
  expect(memos.entries.get(step(idx))?.owner).toBeUndefined();
  expect(memos.selection(step(idx))?.url).toBe(selectionUrl);
});

it('invalidates only selection steps after the given index', () => {
  const memos = seededMemos();
  for (const index of [idx - 1, idx, idx + 1]) memos.setSelection(step(index), index, selectionUrl);
  memos.setOrigin(step(idx + 1), idx + 1, { ...at, record });
  memos.invalidate('selection', idx);
  expect(memos.origin(step(idx + 1), at)).toBe(record);
  expect(memos.selection(step(idx - 1))?.url).toBe(selectionUrl);
  expect(memos.selection(step(idx))?.url).toBe(selectionUrl);
  expect(memos.selection(step(idx + 1))).toBeUndefined();
});

it('empties the ledger across a segment boundary', () => {
  const memos = seededMemos();
  memos.setSelection(step(idx), idx, selectionUrl);
  memos.invalidate('boundary');
  expect(memos.entries.size).toBe(0);
});

it('prunes origins at and beyond the written index and keeps selection steps', () => {
  const memos = seededMemos();
  for (const index of [idx + 1, idx + 2]) {
    memos.setOrigin(step(index), index, { ...at, record });
    memos.setSelection(step(index), index, selectionUrl);
  }
  memos.pruneForward(idx + 1);
  expect(memos.origin(step(idx), at)).toBe(record);
  for (const index of [idx + 1, idx + 2]) {
    expect(memos.origin(step(index), at)).toBeUndefined();
    expect(memos.entries.get(step(index))?.owner).toBeUndefined();
    expect(memos.selection(step(index))?.url).toBe(selectionUrl);
  }
});
