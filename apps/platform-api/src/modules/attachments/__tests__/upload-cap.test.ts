import { UPLOAD_FILE_MAX_BYTES_BY_PROFILE } from '@ap/contract-schemas';
import { describe, expect, it } from 'vitest';

import type { FastifyRequest } from 'fastify';

import { DATA_FILE_MAX_BYTES, MULTIPART_CEILING_BYTES, PLATFORM_FILE_MAX_BYTES, readUploadPart } from '../upload-part.js';

// #3807: the contract owns the upload caps; the server imports them and keeps no copy of its own.
describe('upload cap source', () => {
  it('the server cap is the contract cap of the default profile', () => {
    expect(PLATFORM_FILE_MAX_BYTES).toBe(UPLOAD_FILE_MAX_BYTES_BY_PROFILE.default);
  });

  it('the multipart ceiling is the largest profile cap (the data-file cap), never a route default', () => {
    expect(DATA_FILE_MAX_BYTES).toBe(UPLOAD_FILE_MAX_BYTES_BY_PROFILE['data-file']);
    expect(MULTIPART_CEILING_BYTES).toBe(DATA_FILE_MAX_BYTES);
  });

  // ATT-03: a read that omits its cap, or passes one above the ceiling, fails instead of inheriting 64 MiB.
  it.each([
    ['no cap', {}],
    ['an undefined cap', { maxBytes: undefined }],
    ['a cap above the ceiling', { maxBytes: MULTIPART_CEILING_BYTES + 1 }],
    ['a zero cap', { maxBytes: 0 }],
  ])('refuses to read with %s', async (_label, opts) => {
    await expect(readUploadPart({} as FastifyRequest, opts as never)).rejects.toThrow(/own size cap/);
  });
});
