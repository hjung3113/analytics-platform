import { expect, it } from 'vitest';
import { reviewRowLabels } from '../review-row-labels';

const languages = ['ko', 'en'] as const;
const waitingSince = '2026-12-01T00:07:10Z';
const requestA = 'aaaaaaaa-0000-4000-8000-000000000001';
const requestB = 'aaaaaaaa-1000-4000-8000-000000000002';
const requestC = 'aaaaaaab-0000-4000-8000-000000000003';
const itemA = '12345678-0000-4000-8000-000000000001';
const itemB = '12345678-0000-4000-8000-000000000002';
const itemC = '12345678-1000-4000-8000-000000000001';
const itemD = '12345678-abcd-4000-8000-000000000001';
const itemE = '12345679-0000-4000-8000-000000000001';

function row(requestId: string, itemId: string, roundId = 'round-a') {
  return {
    requestId, itemId, roundId, roundSeq: 1, modelCode: 'SYN-1', softwareLabel: null,
    waitingSince, reviewKind: 'defect_candidate', checkIds: [roundId],
  };
}

it.each(languages)('distinguishes every row in every subset of the review pool (%s)', lang => {
  const pool = [
    row(requestA, 'VF-001'), row(requestB, 'VF-001', 'round-b'),
    row(requestA, itemA), row(requestA, itemB), row(requestB, itemA, 'round-b'),
    row(requestB, itemC, 'round-b'), row(requestB, itemD, 'round-b'), row(requestC, itemE),
  ];
  // Each bit includes one row. These pairs of request ID and full item ID are all distinct.
  for (let mask = 0; mask < 2 ** pool.length; mask++) {
    const rows = pool.filter((_, index) => (mask & (1 << index)) !== 0);
    const labels = reviewRowLabels(rows, { lang });
    const names = rows.map(row => {
      const { itemText, requestSuffix } = labels.get(row)!;
      return JSON.stringify([row.modelCode, row.roundSeq, itemText + requestSuffix]);
    });
    expect(new Set(names).size, JSON.stringify(rows.map(row => [row.requestId, row.itemId]))).toBe(rows.length);
  }
});

it.each(languages)('gives a request the same name in every tagged row on screen (%s)', lang => {
  const rows = [
    row(requestA, 'VF-001'), row(requestB, 'VF-001'),
    row(requestA, itemA), row(requestC, itemA),
  ];
  const labels = reviewRowLabels(rows, { lang });
  const request = lang === 'ko' ? '요청' : 'request';
  expect(rows.map(row => labels.get(row)!.requestSuffix)).toEqual([
    ` · ${request} aaaaaaaa-0`, ` · ${request} aaaaaaaa-1`,
    ` · ${request} aaaaaaaa-0`, ` · ${request} aaaaaaab`,
  ]);
});

it.each(languages)('preserves plain text for IDs without a shared item or prefix (%s)', lang => {
  const rows = [row(requestA, 'VF-001'), row(requestB, itemA), row(requestC, itemE)];
  const labels = reviewRowLabels(rows, { lang });
  expect(rows.map(row => labels.get(row))).toEqual([
    { itemText: 'VF-001', requestSuffix: '' },
    { itemText: '12345678…', requestSuffix: '' },
    { itemText: '12345679…', requestSuffix: '' },
  ]);
});

it('extends a UUID only as far as needed against all visible item IDs', () => {
  const rows = [row(requestA, itemA), row(requestB, itemC), row(requestC, '12345678-00-extra')];
  const labels = reviewRowLabels(rows, { lang: 'en' });
  expect(rows.map(row => labels.get(row)!.itemText)).toEqual([
    '12345678-000…', '12345678-1…', '12345678-00-extra',
  ]);
});

it('uses review titles and keeps repeated titles and requests distinguishable', () => {
  const rows = [
    { ...row(requestA, 'VF-001'), title: 'Review valve timing' },
    { ...row(requestB, 'VF-001'), title: 'Review valve timing' },
    { ...row(requestA, 'VF-002'), title: 'Review valve timing' },
    { ...row(requestA, 'VF-003'), title: 'Review cycle count' },
    row(requestA, 'VF-004'),
  ];
  const labels = reviewRowLabels(rows, { lang: 'en' });
  expect(rows.map(row => labels.get(row))).toEqual([
    { itemText: 'Review valve timing · VF-001', requestSuffix: ' · request aaaaaaaa-0' },
    { itemText: 'Review valve timing · VF-001', requestSuffix: ' · request aaaaaaaa-1' },
    { itemText: 'Review valve timing · VF-002', requestSuffix: '' },
    { itemText: 'Review cycle count', requestSuffix: '' },
    { itemText: 'VF-004', requestSuffix: '' },
  ]);
});
