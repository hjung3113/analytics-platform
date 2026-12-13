import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useFeatureTime } from '../../../components/FeatureTimestamp';
import { formatDateOnly } from '../datetime';

describe('host time notation', () => {
  it.each(['2026-10-01T06:05:00.000Z', 'invalid'])('delegates each notation for %s', (at) => {
    const { result } = renderHook(useFeatureTime);
    expect(result.current.list(at)).toBe(`list:${at}`);
    expect(result.current.summary(at)).toBe(`summary:${at}`);
    expect(result.current.feed(at)).toEqual({ text: `feed:${at}`, title: `title:${at}` });
  });

  it('forwards the explicit list time zone to the host', () => {
    const { result } = renderHook(useFeatureTime);
    expect(result.current.list('2026-11-06T16:30:00.000Z', { timeZone: 'Europe/Berlin' }))
      .toBe('list@Europe/Berlin:2026-11-06T16:30:00.000Z');
  });
});

describe('formatDateOnly', () => {
  it.each([
    // Date-only values represent their calendar day at midnight UTC; they must not shift a day.
    { input: '2026-10-01', expected: '2026. 10. 1.' },
    { input: '2024-02-29', expected: '2024. 2. 29.' },
    { input: '0999-12-31', expected: '999. 12. 31.' },
    { input: '2026-02-29', expected: '—' },
    { input: '2026-02-30', expected: '—' },
    { input: 'invalid', expected: '—' },
  ])('formats $input as $expected', ({ input, expected }) => {
    expect(formatDateOnly(input)).toBe(expected);
  });

  it('keeps the dotted date shape when the locale formatter uses slashes', () => {
    const formatter = new Intl.DateTimeFormat('ko-KR');
    Object.defineProperty(formatter, 'format', { value: () => '2026/10/1' });
    const dateTimeFormat = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function () {
      return formatter;
    });

    try {
      expect(formatDateOnly('2026-10-01')).toBe('2026. 10. 1.');
    } finally {
      dateTimeFormat.mockRestore();
    }
  });
});
