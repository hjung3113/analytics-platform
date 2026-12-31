import { expect, it } from 'vitest';
import { rangeBarTime } from '../rangeBarTime';

const at = (text: string) => Date.parse(`${text}Z`);
const DAY = [at('2026-12-27T00:00:00'), at('2026-12-28T00:00:00')] as const;

it.each([
  ['a time of the queried day', '2026-12-27T23:59:40.749', DAY, '23:59:40.749'],
  ['a bar that began the day before', '2026-12-26T23:59:40.749', DAY, '12-26 23:59:40.749'],
  ['the end of the queried day', '2026-12-28T00:00:00.000', DAY, '00:00:00.000'],
  ['a period over two days', '2026-12-27T10:00:00.000', [DAY[0], DAY[1] + 1] as const, '12-27 10:00:00.000'],
])('shows %s', (_name, time, domain, text) => {
  expect(rangeBarTime(at(time), domain, 'milliseconds')).toBe(text);
  expect(rangeBarTime(at(time), domain, 'seconds')).toBe(text.slice(0, -4));
});
