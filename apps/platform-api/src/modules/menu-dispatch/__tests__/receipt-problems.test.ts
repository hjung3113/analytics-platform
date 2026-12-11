import { expect, it } from 'vitest';

import { receiptProblems } from '../receipt-path-validation.js';
import { uuidFields } from './replay-target-samples.js';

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

it.each([
  ['a.b', { 'a.b': id }, { a: { b: id } }, 'a.b'],
  ['x[]', { 'x[]': id }, { x: [id] }, 'x[]'],
  ['', { '': { id } }, { id }, 'id'],
  ['x[', { 'x[': 1 }, { id }, 'id'],
  ['x]', { 'x]': null }, { id }, 'id'],
])('rejects the literal key "%s" while accepting the declared structure', (key, invalidData, validData, path) => {
  const paths = { targets: [path] };
  expect(receiptProblems(paths, validData, null)).toEqual([]);
  expect(receiptProblems(paths, invalidData, null)).toEqual([`receipt[${JSON.stringify(key)}]`]);
});

it('rejects an ambiguous key in a receipt fixture before collecting IDs', () => {
  expect(() => uuidFields({ items: [{ 'part.id': id }] }, 'receipt'))
    .toThrow('receipt.items[]["part.id"]');
});
