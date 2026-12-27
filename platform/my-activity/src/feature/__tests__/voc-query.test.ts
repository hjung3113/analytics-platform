import { describe, expect, it } from 'vitest';
import { parseVocPage } from '../voc-query';

const VOC_ID = '11111111-1111-4111-8111-11111111111a';

describe('parseVocPage focus normalization (#4845 C4)', () => {
  it('lowercases a valid uppercase focus UUID', () => {
    const parsed = parseVocPage((key) => (key === 'focus' ? VOC_ID.toUpperCase() : null));
    expect(parsed).toEqual({
      ok: true,
      query: { q: '', mine: false, systemId: null },
      focus: VOC_ID,
    });
  });

  it('still rejects and preserves an invalid focus value', () => {
    const parsed = parseVocPage((key) => (key === 'focus' ? 'NOT-A-UUID' : null));
    expect(parsed).toEqual({ ok: false, key: 'focus', value: 'NOT-A-UUID' });
  });
});
