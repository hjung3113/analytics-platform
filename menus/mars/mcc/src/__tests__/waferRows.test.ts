import { describe, expect, it } from 'vitest';
import { packColumnarRows } from '@ap/contracts';
import { MCC_WAFER_LINKS_DICTIONARY, type MccWaferVisitRow } from '../endpoints';
import { buildWaferRows, firstWaferInSight, readWaferChunk, waferWords } from '../waferRows';

const visit = (visitId: string, fields: Partial<MccWaferVisitRow> = {}): MccWaferVisitRow => ({
  visitId, waferName: 'A', lotId: 'X', enteredAt: 10, enteredState: 'known', leftAt: 20, leftState: 'known', ...fields,
});
const visits = [
  visit('unknown', { enteredAt: null, enteredState: 'unknown' }),
  visit('late', { enteredAt: 11 }),
  visit('outside', { enteredAt: null, enteredState: 'outside' }),
  visit('early', { lotId: 'Y' }),
  visit('null-a', { waferName: null }),
  visit('null-b', { waferName: null }),
];
const answer = { visits, indexOf: new Map(visits.map(({ visitId }, i) => [visitId, i])) };
const rows = () => buildWaferRows(answer, 'ko');
const chunk = (from = 0, to = 30) => ({
  chunk: { key: String(from), from, to, carried: from ? 1 : 0, start: Float64Array.of(10, 21, 22),
    end: Float64Array.of(20, 22, 23), barId: (i: number) => ['bar', 'none', 'unknown'][i]! },
  columns: { kind: Uint16Array.of(0, 0, 0) }, gaps: [],
});
const links = (visitId = 'outside') => packColumnarRows([
  { barId: 'bar', state: 'wafer', visitId: 'early' },
  { barId: 'bar', state: 'wafer', visitId },
  { barId: 'none', state: 'none', visitId: null },
  { barId: 'unknown', state: 'unknown', visitId: null },
], { dictionary: MCC_WAFER_LINKS_DICTIONARY })!;
const ready = (data = links()) => ({ status: 'ready' as const, data });

describe('wafer rows', () => {
  it('orders visits by entry, keeps identities, and disambiguates only known name/Lot pairs', () => {
    expect(rows().rows.map(row => row.id)).toEqual([
      ...['outside', 'early', 'null-a', 'null-b', 'late', 'unknown'].map(id => JSON.stringify(['wafer', id])),
      'wafer-none', 'wafer-unknown',
    ]);
    expect(rows().rows.map(row => row.label)).toEqual([
      'A · X · 들어온 시각 모름', 'A · Y', 'wafer 이름 모름 · X', 'wafer 이름 모름 · X',
      expect.stringMatching(/^A · X · /), 'A · X · 들어온 시각 모름', 'wafer 없음', '모름',
    ]);
  });

  it.each([[0, 15], [15, 30]])('joins linked and carried bars for chunk %i–%i', (from, to) => {
    const result = readWaferChunk(chunk(from, to), rows(), ready());
    expect(result).toMatchObject({ status: 'ready', placement: {
      bar: Uint32Array.of(0, 0, 1, 2), row: Uint32Array.of(1, 0, 6, 7),
    } });
  });

  it.each([
    ['not requested', undefined, 'loading'],
    ['failed', { status: 'failed' as const }, 'links-failed'],
    ['unreadable', ready({ count: 0, columns: {} }), 'links-failed'],
    ['missing visit', ready(links('missing')), 'missing-visit'],
  ])('shows the state of %s links', (_name, read, status) => {
    expect(readWaferChunk(chunk(), rows(), read)).toEqual({ status });
  });

  it.each([
    ['known', 'known', '["wafer","visible"]'],
    ['outside', 'known', '["wafer","visible"]'],
    ['known', 'outside', '["wafer","visible"]'],
    ['outside', 'outside', '["wafer","visible"]'],
    ['unknown', 'known', null],
    ['known', 'unknown', null],
    ['unknown', 'unknown', null],
  ] as const)('starts on a visible stay with %s entry and %s exit', (enteredState, leftState, id) => {
    const visible = visit('visible', {
      enteredState, leftState, enteredAt: enteredState === 'known' ? 10 : null, leftAt: leftState === 'known' ? 20 : null,
    });
    expect(firstWaferInSight(buildWaferRows({ visits: [visible], indexOf: new Map([['visible', 0]]) }, 'ko'),
      [], [12, 15])).toBe(id);
  });

  it.each([
    [3, 'wafer W1, W3 · wafer 이름 모름 · Lot X · Lot 모름'],
    [4, 'wafer 4장 · Lot X · Lot 모름'],
  ])('describes %i linked visits with each Lot once', (count, words) => {
    const visits = Array.from({ length: count }, (_, i) => visit(String(i), {
      waferName: i === 1 ? null : `W${i + 1}`, lotId: i === 1 ? null : 'X',
    }));
    const answer = { visits, indexOf: new Map(visits.map(({ visitId }, index) => [visitId, index])) };
    const records = [
      ...visits.map(({ visitId }) => ({ barId: 'bar', state: 'wafer', visitId })),
      { barId: 'none', state: 'none', visitId: null },
      { barId: 'unknown', state: 'unknown', visitId: null },
    ];
    const data = packColumnarRows(records, { dictionary: MCC_WAFER_LINKS_DICTIONARY })!;
    const result = readWaferChunk(chunk(), buildWaferRows(answer, 'ko'), ready(data));
    expect(waferWords(result, 0, answer, 'ko')).toBe(words);
  });

  it.each([
    ['loading', 0, 'wafer 연결 읽는 중'], ['links-failed', 0, 'wafer 연결을 읽지 못함'],
    ['missing-visit', 0, 'wafer 연결을 읽지 못함'], ['denied', 0, 'wafer를 볼 권한 없음'],
    ['ready', 0, 'wafer A · Lot Y · Lot X'], ['ready', 1, 'wafer 없음'], ['ready', 2, 'wafer 연결 모름'],
  ] as const)('describes a %s link for bar %i', (status, index, label) => {
    const result = status === 'ready' ? readWaferChunk(chunk(), rows(), ready()) : { status };
    expect(waferWords(result, index, answer, 'ko')).toBe(label);
  });
});
