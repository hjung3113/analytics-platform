import { describe, expect, it } from 'vitest';

import { PLAIN_TEXT_FIXTURES } from '../fixtures.js';
import { richContentPlainText } from '../plain-text.js';

describe('richContentPlainText', () => {
  it.each(PLAIN_TEXT_FIXTURES.map((fixture, index) => [index, fixture] as const))(
    'derives the plain text of fixture %i',
    (_index, { doc, text }) => {
      expect(richContentPlainText(doc)).toBe(text);
    },
  );
});
