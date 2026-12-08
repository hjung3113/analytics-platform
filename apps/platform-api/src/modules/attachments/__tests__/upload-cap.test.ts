import { UPLOAD_FILE_MAX_BYTES_BY_PROFILE } from '@ap/contract-schemas';
import { describe, expect, it } from 'vitest';

import { PLATFORM_FILE_MAX_BYTES } from '../upload-part.js';

// #3807: the contract owns the upload caps; the server imports them and keeps no copy of its own.
describe('upload cap source', () => {
  it('the server cap is the contract cap of the default profile', () => {
    expect(PLATFORM_FILE_MAX_BYTES).toBe(UPLOAD_FILE_MAX_BYTES_BY_PROFILE.default);
  });
});
