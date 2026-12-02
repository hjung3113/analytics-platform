import { describe, expect, it } from 'vitest';
import { HW_TIME_EQUIPMENT_ID_PATTERN, HW_TIME_ROW_ID_PATTERN, HW_TIME_TREND_ID_PATTERN, isHwTimeRowId, isHwTimeTrendId } from '../endpoints';

const CASES: readonly [string, boolean][] = [
  ['PM01', true],
  ['pm01Ab', true],
  ['A', true],
  ['ABCDEFGHIJ', true],
  ['ABCDEFGHIJK', false],
  ['', false],
  ['PHOTO.0103', false],
  ['MEM-PHOTO', false],
  ['EQ_1', false],
  [' PM01', false],
  ['설비1', false],
];

describe('HW Time equipment ID patterns (#3448)', () => {
  it.each(CASES)('HW_TIME_EQUIPMENT_ID_PATTERN(%j) -> %s', (value, accepted) => {
    expect(HW_TIME_EQUIPMENT_ID_PATTERN.test(value)).toBe(accepted);
  });

  it.each(CASES)('composite row and trend IDs follow the equipment ID rule for %j -> %s', (value, accepted) => {
    expect(HW_TIME_ROW_ID_PATTERN.test(`${value}.H1`)).toBe(accepted);
    expect(isHwTimeRowId(`${value}.H1`)).toBe(accepted);
    expect(HW_TIME_TREND_ID_PATTERN.test(value)).toBe(accepted);
    expect(HW_TIME_TREND_ID_PATTERN.test(`${value}.H4`)).toBe(accepted);
    expect(isHwTimeTrendId(value)).toBe(accepted);
    expect(isHwTimeTrendId(`${value}.H4`)).toBe(accepted);
  });

  it('still rejects invalid sub-item suffixes', () => {
    expect(isHwTimeRowId('PM01')).toBe(false);
    expect(isHwTimeRowId('PM01.H5')).toBe(false);
    expect(isHwTimeTrendId('PM01.H5')).toBe(false);
  });
});
