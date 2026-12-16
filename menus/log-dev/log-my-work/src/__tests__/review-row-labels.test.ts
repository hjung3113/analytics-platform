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


it.each(['label', 'accessible'] as const)('allocates against the final Board %s projection in stable identity order', projection => {
  const first = { ...row(requestA, 'signal-a'), title: 'Seal  check' };
  const second = { ...row(requestA, 'signal-b'), title: 'Seal check' };
  const third = { ...row(requestA, 'signal-c'), title: 'Seal check · signal-a · Check A' };
  const fourth = { ...row(requestA, 'signal-d'), title: 'Seal check · signal-a · Check A · 2' };
  const projectNames = (row: typeof first, { itemText, requestSuffix, collisionSuffix = '' }: { itemText: string; requestSuffix: string; collisionSuffix?: string }) => {
    const composed = itemText + (row === first || row === second ? ' · Check A' : '') + requestSuffix + collisionSuffix;
    return projection === 'label'
      ? { label: composed, accessible: row.itemId + composed }
      : { label: row.itemId + composed, accessible: composed };
  };
  for (const rows of [[first, second, third, fourth], [fourth, third, second, first]]) {
    const labels = reviewRowLabels(rows, { lang: 'en', projectNames });
    expect(labels.get(first)).toEqual({ itemText: 'Seal  check · signal-a', requestSuffix: '', collisionSuffix: ' · 3' });
    expect(labels.get(second)).toEqual({ itemText: 'Seal check · signal-b', requestSuffix: '' });
    expect(labels.get(third)).toEqual({ itemText: third.title, requestSuffix: '' });
    expect(labels.get(fourth)).toEqual({ itemText: fourth.title, requestSuffix: '' });
  }
});

it.each(['label', 'accessible'] as const)('qualifies different raw titles when their Board %s names collide', projection => {
  const first = { ...row(requestA, 'signal-a'), title: 'Seal check' };
  const second = { ...row(requestA, 'signal-b'), title: 'Seal check · Check A' };
  const peer = { ...row(requestA, 'signal-c'), title: 'Flow check' };
  const projectNames = (item: typeof first, { itemText, requestSuffix, collisionSuffix = '' }: {
    itemText: string; requestSuffix: string; collisionSuffix?: string;
  }) => {
    const name = itemText + (item === first ? ' · Check A' : '') + requestSuffix + collisionSuffix;
    return projection === 'label'
      ? { label: name, accessible: item.itemId + name }
      : { label: item.itemId + name, accessible: name };
  };
  const labels = reviewRowLabels([first, second, peer], { lang: 'en', projectNames });
  const shown = [first, second, peer].map(item => projectNames(item, labels.get(item)!)[projection]);
  expect(shown).toEqual(['Seal check · signal-a · Check A', 'Seal check · Check A · signal-b', 'Flow check']);
});

it('keeps a legacy label when a titled row for the same item collides', () => {
  const legacy = row(requestA, 'legacy-item');
  const titled = { ...row(requestB, 'legacy-item'), title: 'legacy-item' };
  const other = { ...row(requestA, 'signal-b'), title: 'legacy-item' };
  const labels = reviewRowLabels([legacy, titled, other], { lang: 'en' });
  expect(labels.get(legacy)).toEqual({ itemText: 'legacy-item', requestSuffix: ' · request aaaaaaaa-0' });
  expect(labels.get(titled)).toEqual({ itemText: 'legacy-item · legacy-item', requestSuffix: ' · request aaaaaaaa-1' });
  expect(labels.get(other)).toEqual({ itemText: 'legacy-item · signal-b', requestSuffix: '' });
});

it('keeps request-qualified names when Board context already distinguishes them', () => {
  const first = { ...row(requestA, 'signal-a'), title: 'Seal' };
  const second = { ...row(requestC, 'signal-a'), title: 'Seal' };
  const authored = { ...row(requestA, 'signal-b'), title: 'Seal · request aaaaaaaa' };
  const projectNames = (_item: typeof first, { itemText, requestSuffix, collisionSuffix = '' }: {
    itemText: string; requestSuffix: string; collisionSuffix?: string;
  }) => ({
    label: itemText + ' · Defect candidate · Check A +1 more' + requestSuffix + collisionSuffix,
    accessible: itemText + ' · Defect candidate · Check A, B' + requestSuffix + collisionSuffix,
  });
  const labels = reviewRowLabels([first, second, authored], { lang: 'en', projectNames });
  expect(labels.get(first)).toEqual({ itemText: 'Seal', requestSuffix: ' · request aaaaaaaa' });
  expect(labels.get(second)).toEqual({ itemText: 'Seal', requestSuffix: ' · request aaaaaaab' });
  expect(labels.get(authored)).toEqual({ itemText: authored.title, requestSuffix: '' });
});
