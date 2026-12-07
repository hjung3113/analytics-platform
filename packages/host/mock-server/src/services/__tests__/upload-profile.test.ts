// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readUploadAs, resetUploads, storedUploads, uploadFile } from '../services';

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

  it('stores the same bytes and hash and replays across digest implementations', async () => {
    const file = new Blob(['abc']);
    const webCrypto = globalThis.crypto;
    const webCryptoResult = await upload(file, 'capture.log', 'log-evidence');
    expect(webCryptoResult.outcome).toBe('ok');
    resetUploads();

    vi.stubGlobal('crypto', { getRandomValues: webCrypto.getRandomValues.bind(webCrypto) });
    try {
      const stored = await upload(file, 'capture.log', 'log-evidence');
      expect(stored).toMatchObject({ outcome: 'ok', data: webCryptoResult.data });
      expect(readUploadAs('engineer', stored.data!.id)).toEqual({ ...stored.data, bytes: new TextEncoder().encode('abc') });
      expect(await upload(file, 'capture.log', 'log-evidence')).toEqual({ ...stored, replayed: true });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(await upload(file, 'capture.log', 'log-evidence')).toMatchObject({ outcome: 'ok', data: webCryptoResult.data, replayed: true });
    expect(storedUploads()).toHaveLength(1);
  });

  it('replays identical evidence under the same key', async () => {
    const first = await upload(new Blob(['abc']), 'capture.log', 'log-evidence');
    expect(first.outcome).toBe('ok');
    expect(await upload(new Blob(['abc']), 'capture.log', 'log-evidence')).toEqual({ ...first, replayed: true });
    expect(storedUploads()).toHaveLength(1);
  });

  it('conflicts on the same key for different evidence bytes of the same length', async () => {
    const first = await upload(new Blob(['abc']), 'capture.log', 'log-evidence');
    expect(first.outcome).toBe('ok');
    expect(await upload(new Blob(['xyz']), 'capture.log', 'log-evidence')).toMatchObject({ outcome: 'conflict' });
    expect(storedUploads()).toEqual([first.data]);
  });

  it('conflicts on the same key across upload profiles', async () => {
    const file = new Blob(['abc'], { type: 'text/plain' });
    const first = await upload(file, 'capture.log');
    expect(first.outcome).toBe('ok');
    expect(await upload(file, 'capture.log', 'log-evidence')).toMatchObject({ outcome: 'conflict' });
    expect(storedUploads()).toEqual([first.data]);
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
