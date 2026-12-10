import { validRoundLogPreviewParams, type RoundLogEntryPreview, type RoundLogEntryPreviewRequest } from '@ap/contracts';
import { expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod/v4';

import { roundLogEntryPreviewRequestSchema, roundLogEntryPreviewSchema } from '../round-log-entry-preview.ts';

it('agrees with the mock on citation window bounds and the request and response wire types', () => {
  const roundId = '8d619fa9-39f6-4088-89b6-d8ba44851228';
  const params = { roundId, fileRef: '8000fd55-9380-43fb-8072-23d42247487e#path/one#2.log', line: 1, limit: 500 };
  for (const [candidate, valid] of [
    [params, true], [{ ...params, limit: 501 }, false], [{ ...params, line: 0 }, false],
    [{ ...params, fileRef: params.fileRef.replace('path/', '../') }, false],
  ] as const) {
    expect(roundLogEntryPreviewRequestSchema.safeParse(candidate).success).toBe(valid);
    expect(validRoundLogPreviewParams(candidate)).toBe(valid);
  }
  expectTypeOf<z.infer<typeof roundLogEntryPreviewRequestSchema>>().toEqualTypeOf<RoundLogEntryPreviewRequest>();
  expectTypeOf<z.infer<typeof roundLogEntryPreviewSchema>>().toEqualTypeOf<RoundLogEntryPreview>();
});
