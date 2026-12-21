import { describe, expect, it } from 'vitest';

import { UI_RICH_CONTENT_PLAIN_TEXT_FIXTURES } from '../fixtures-local';
import { richContentPlainText } from '../plain-text';

describe('richContentPlainText (UI mirror)', () => {
  it.each(UI_RICH_CONTENT_PLAIN_TEXT_FIXTURES.map((fixture, index) => [index, fixture] as const))(
    'derives the plain text of fixture %i',
    (_index, { doc, text }) => {
      expect(richContentPlainText(doc)).toBe(text);
    },
  );
});
