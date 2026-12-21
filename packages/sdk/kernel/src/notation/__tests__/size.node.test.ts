import { describe, expect, it } from 'vitest';
import { formatFileSize } from '../size';

describe('formatFileSize', () => {
  it.each([
    [0, '0 B'],
    [1, '1 B'],
    [512, '512 B'],
    [1023, '1023 B'],
    [1023.6, '1.0 KB'],
    [1023.4, '1023 B'],
    [1024, '1.0 KB'],
    [1536, '1.5 KB'],
    [18_432, '18.0 KB'],
    [1_048_575, '1.0 MB'],
    [1_048_576, '1.0 MB'],
    [12_897_484, '12.3 MB'],
    [67_108_864, '64.0 MB'],
    [1_288_490_189, '1.2 GB'],
    [5 * 1024 ** 4, '5120.0 GB'],
  ])('%d bytes read %s', (bytes, text) => {
    expect(formatFileSize(bytes)).toBe(text);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])('%d is not a byte count', bytes => {
    expect(formatFileSize(bytes)).toBe('—');
  });
});
