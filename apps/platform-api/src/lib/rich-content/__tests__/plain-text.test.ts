import { describe, expect, it } from 'vitest';

import { PLAIN_TEXT_FIXTURES } from '@ap/feature-shared';
import { richContentPlainText } from '@ap/contract-schemas/rich-content';

describe('richContentPlainText', () => {
  it.each(PLAIN_TEXT_FIXTURES.map((fixture, index) => [index, fixture] as const))(
    'derives the plain text of fixture %i',
    (_index, { doc, text }) => {
      expect(richContentPlainText(doc)).toBe(text);
    },
  );
});
