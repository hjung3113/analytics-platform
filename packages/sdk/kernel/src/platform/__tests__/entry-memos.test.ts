import { expect, it } from 'vitest';
import { createEntryMemos } from '../entry-memos';
import { originPosition, type OriginRecord } from '../return-origin';

const seg = 'active';
const idx = 1;
const url = '/detail';
const selectionUrl = '/detail?picked=E1';
const record: OriginRecord = {
  returnTo: '/source', sourceMenuId: 'source', scopeId: null, carried: {},
  destination: { menuId: 'detail', params: {}, selectors: [] },
};
const at = { url, owner: {} };

function seededMemos() {
  const memos = createEntryMemos();
  memos.setOrigin(seg, idx, { ...at, record });
  return memos;
}

it('reads an origin at the same owner and URL', () => {
  expect(seededMemos().origin(seg, idx, at)).toBe(record);
});

it('rejects an origin from another owner', () => {
  expect(seededMemos().origin(seg, idx, { ...at, owner: {} })).toBeUndefined();
});

it('rejects an origin at another URL', () => {
  expect(seededMemos().origin(seg, idx, { ...at, url: '/other' })).toBeUndefined();
});

it('clears all origin fields, retaining a selection step and deleting an empty memo', () => {
  const memos = seededMemos();
  memos.setSelection(seg, idx, selectionUrl);
  memos.setOrigin(seg, idx + 1, { ...at, record });
  memos.setOrigin(seg, idx, undefined);
  memos.setOrigin(seg, idx + 1, undefined);
  const memo = memos.entries.get(originPosition(seg, idx));
  expect(memo?.record).toBeUndefined();
  expect(memo?.url).toBeUndefined();
  expect(memo?.owner).toBeUndefined();
  expect(memos.selection(seg, idx)).toBe(selectionUrl);
  expect(memos.entries.has(originPosition(seg, idx + 1))).toBe(false);
});

it('invalidates origins and keeps selection steps across a Scope change', () => {
  const memos = seededMemos();
  memos.setSelection(seg, idx, selectionUrl);
  memos.invalidate('scope');
  expect(memos.origin(seg, idx, at)).toBeUndefined();
  expect(memos.entries.get(originPosition(seg, idx))?.owner).toBeUndefined();
  expect(memos.selection(seg, idx)).toBe(selectionUrl);
});

it('invalidates only selection steps after the given index', () => {
  const memos = seededMemos();
  for (const index of [idx - 1, idx, idx + 1]) memos.setSelection(seg, index, selectionUrl);
  memos.setOrigin(seg, idx + 1, { ...at, record });
  memos.invalidate('selection', idx);
  expect(memos.origin(seg, idx + 1, at)).toBe(record);
  expect(memos.selection(seg, idx - 1)).toBe(selectionUrl);
  expect(memos.selection(seg, idx)).toBe(selectionUrl);
  expect(memos.selection(seg, idx + 1)).toBeUndefined();
});

it('empties the ledger across a segment boundary', () => {
  const memos = seededMemos();
  memos.setSelection(seg, idx, selectionUrl);
  memos.invalidate('boundary');
  expect(memos.entries.size).toBe(0);
});

it('prunes origins at and beyond the written index and keeps selection steps', () => {
  const memos = seededMemos();
  for (const index of [idx + 1, idx + 2]) {
    memos.setOrigin(seg, index, { ...at, record });
    memos.setSelection(seg, index, selectionUrl);
  }
  memos.pruneForward(idx + 1);
  expect(memos.origin(seg, idx, at)).toBe(record);
  for (const index of [idx + 1, idx + 2]) {
    expect(memos.origin(seg, index, at)).toBeUndefined();
    expect(memos.entries.get(originPosition(seg, index))?.owner).toBeUndefined();
    expect(memos.selection(seg, index)).toBe(selectionUrl);
  }
});
