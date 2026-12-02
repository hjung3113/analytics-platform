import { expect, it } from 'vitest';
import { emptyGlobal, wallClockEpochMs } from '@ap/contracts';
import { EQUIPMENT as INVENTORY, MockRequestError } from '@ap/mock-server';
import type { ConfigHistory } from '../endpoints';
import { configurationMock, makeRow } from './index';

const PHOTO_ROWS = INVENTORY.filter(row => row.site === 'MEM' && row.room === 'PHOTO');
const PHOTO_IDS = PHOTO_ROWS.map(row => row.equipmentId).sort();
const context = { ...emptyGlobal, from: '2026-11-16T00:00:00', to: '2026-11-18T00:00:00' };
const request = (itemId: string) => ({ params: { itemId, equipment: PHOTO_IDS }, context, equipment: PHOTO_ROWS, actor: 'engineer' as const });
const endpoint = () => configurationMock.find(entry => entry.spec.id === 'configuration.history')!;
const read = (itemId: string) => endpoint().handle(request(itemId)) as ConfigHistory;

it.each([[0, 'number'], [1, 'string']] as const)('returns deterministic bounded history for item %i with a matching closing snapshot', (index, valueType) => {
  const item = makeRow(index, { mode: 'all', ref: PHOTO_IDS[0], status: 'all', q: '', asOf: 'latest' }, PHOTO_IDS);
  const history = read(item.id);
  expect(history).toEqual(read(item.id));
  expect(history.valueType).toBe(valueType);
  expect(history.series.map(series => series.equipment)).toEqual(PHOTO_IDS);
  expect(history.series.some(series => series.points.length > 1)).toBe(true);
  for (const series of history.series) {
    expect(Date.parse(series.points[0].at)).toBe(wallClockEpochMs(context.from));
    expect(series.points.at(-1)?.value).toBe(item.values[series.equipment].value);
    series.points.forEach((point, pointIndex) => {
      expect(Date.parse(point.at)).toBeLessThan(wallClockEpochMs(context.to)!);
      if (pointIndex > 0) {
        expect(Date.parse(point.at)).toBeGreaterThan(Date.parse(series.points[pointIndex - 1].at));
        expect(point.value).not.toBe(series.points[pointIndex - 1].value);
      }
    });
  }
});

it('rejects malformed item ids, equipment and applied periods, and equipment outside Context', () => {
  const input = request('cfg-000000');
  expect(endpoint().validate?.(input)).toBeNull();
  expect(endpoint().validate?.(request('cfg-999999'))).toBeTruthy();
  expect(endpoint().validate?.({ ...input, params: { ...input.params, equipment: ['PHOTO0103', 'PHOTO0103'] } })).toBeTruthy();
  expect(endpoint().validate?.({ ...input, context: { ...context, to: context.from } })).toBeTruthy();
  expect(() => endpoint().handle({ ...input, params: { itemId: 'cfg-000000', equipment: ['PHOTO0103', 'ETCH0125'] } })).toThrow(MockRequestError);
});
