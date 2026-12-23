// The wire fields of an evidence location in a worker body (`result` and `opinions`): one definition for both parsers. Pure.
// The other parsers of a location differ on purpose (hash case, trimming, length, line maximum, codes) and keep their own rules.

import type { EvidenceRef } from '@ap/feature-shared';
import { z } from 'zod';

const text = z.string({ required_error: 'required', invalid_type_error: 'malformed' });

export const evidenceRefSchema = z
  .object({
    fileRef: text,
    line: z.number({ required_error: 'required', invalid_type_error: 'malformed' }).int('malformed').min(1, 'malformed'),
    fileSha256: text.regex(/^[0-9a-f]{64}$/, 'malformed'),
  })
  .strict() satisfies z.ZodType<EvidenceRef>;
