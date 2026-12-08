import { describe, expect, it } from 'vitest';

import type { DataFileUploadSteps } from '../data-file-intake.js';
import type { createAttachmentsService } from '../service.js';

// Checked by `tsc --noEmit` (an unused expect-error fails it).
// #3807 a2: the Buffer path (`uploadAttachmentCommand`) takes the default profile only. A `data-file` row is written only by
// `intakeDataFile`, after its content judgment (ATT-10, ATT-13), so the call is refused at compile time.
// #3807 (rq4 Q17): the shared record step writes a `data-file` row only with its hash, refused at compile time instead of
// by the DB CHECK after the object was written.
type UploadArgs = Parameters<ReturnType<typeof createAttachmentsService>['uploadAttachmentCommand']>[0];
type RecordArgs = Parameters<DataFileUploadSteps['recordUpload']>[0];
const upload = {} as Omit<UploadArgs, 'sha256'>;
const record = {} as Omit<RecordArgs, 'intakeProfile' | 'sha256'>;
const sha256 = 'a'.repeat(64);

describe('upload input type', () => {
  it('refuses the data-file profile on the Buffer path, even with a hash', () => {
    const plain: UploadArgs = { ...upload };
    const hashed: UploadArgs = { ...upload, sha256 };
    // @ts-expect-error the Buffer path never writes a data-file row
    const dataFile: UploadArgs = { ...upload, intakeProfile: 'data-file', sha256 };
    expect([plain, hashed, dataFile]).toHaveLength(3);
  });

  it('requires sha256 for a data-file record and keeps it optional for the default one', () => {
    const hashed: RecordArgs = { ...record, intakeProfile: 'data-file', sha256 };
    const plain: RecordArgs = { ...record };
    // @ts-expect-error a data-file record without its hash
    const unhashed: RecordArgs = { ...record, intakeProfile: 'data-file' };
    expect([hashed, plain, unhashed]).toHaveLength(3);
  });
});
