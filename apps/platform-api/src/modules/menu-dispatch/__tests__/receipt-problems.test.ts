import { expect, it } from 'vitest';

import { receiptProblems } from '../replay-targets.js';

const id = '00000000-0000-4000-8000-000000000001';
const otherId = '00000000-0000-4000-8000-000000000002';

it('reports an unlisted slug', () => {
  expect(receiptProblems({ targets: ['layoutId'] }, { layoutId: 'layout-demo', newLayoutKey: 'layout-demo' }, null))
    .toEqual(['receipt.newLayoutKey']);
});

it('reports an unlisted path inside an array', () => {
  expect(receiptProblems({}, { items: [{ id }] }, null)).toEqual(['receipt.items[].id']);
});

it('reports a UUID-spelled value at a fixed path', () => {
  expect(receiptProblems({ fixed: ['stamp'] }, { stamp: id }, null)).toEqual(['receipt.stamp']);
});

it('reports a version UUID absent from the data', () => {
  expect(receiptProblems({ targets: ['id'] }, { id }, `${otherId}:2`)).toEqual(['version']);
});

it('accepts a conforming nested receipt and a version using its ID', () => {
  expect(receiptProblems({
    targets: ['items[].id'],
    metadata: { 'items[].display': 'Display label.' },
    fixed: ['items[].states[]'],
  }, { items: [{ id, display: otherId, states: ['ready'] }], count: 1 }, `${id}:2`)).toEqual([]);
});
