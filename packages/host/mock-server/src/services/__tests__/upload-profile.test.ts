// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { resetUploads, storedUploads, uploadFile } from '../services';

const upload = (file: Blob, name: string, profile?: 'log-evidence') =>
  uploadFile({ file, name, idempotencyKey: '00000000-0000-4000-8000-000000000001', ...(profile && { profile }) }, undefined, { role: 'engineer', latency: 0 });

afterEach(resetUploads);

describe('uploadFile profiles', () => {
  it('accepts an uppercase evidence extension with an empty declared type and hashes the bytes', async () => {
    const result = await upload(new Blob(['abc']), 'capture.LOG', 'log-evidence');
    expect(result).toMatchObject({
      outcome: 'ok',
      data: { mimeType: 'text/plain', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
    });
  });

  it.each([
    ['evidence over 64 MiB', 'capture.log', 67_108_865, 'too_large'],
    ['an unsupported extension', 'capture.xls', 1, 'unsupported_type'],
  ])('refuses %s for log-evidence', async (_label, name, size, code) => {
    const file = new Blob(['x'], { type: 'text/plain' });
    Object.defineProperty(file, 'size', { value: size });
    expect(await upload(file, name, 'log-evidence')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['file'], code }] });
    expect(storedUploads()).toHaveLength(0);
  });

  it('refuses an empty declared type for the default profile', async () => {
    expect(await upload(new Blob(['abc']), 'capture.log')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['file'], code: 'unsupported_type' }] });
  });
});
