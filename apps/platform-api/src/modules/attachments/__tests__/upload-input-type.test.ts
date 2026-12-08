import { describe, expect, it } from 'vitest';

import type { createAttachmentsService } from '../service.js';

// #3807 (rq4 Q17): a `data-file` upload always carries its hash. The type refuses the call at compile time instead of
// the DB CHECK refusing it after the object was written. Checked by `tsc --noEmit` (an unused expect-error fails it).
type UploadArgs = Parameters<ReturnType<typeof createAttachmentsService>['uploadAttachmentCommand']>[0];
type Base = Omit<UploadArgs, 'intakeProfile' | 'sha256'>;
const base = {} as Base;

describe('upload input type', () => {
  it('requires sha256 for the data-file profile and keeps it optional for the default one', () => {
    const hashed: UploadArgs = { ...base, intakeProfile: 'data-file', sha256: 'a'.repeat(64) };
    const plain: UploadArgs = { ...base };
    // @ts-expect-error a data-file upload without its hash
    const unhashed: UploadArgs = { ...base, intakeProfile: 'data-file' };
    expect([hashed, plain, unhashed]).toHaveLength(3);
  });
});
