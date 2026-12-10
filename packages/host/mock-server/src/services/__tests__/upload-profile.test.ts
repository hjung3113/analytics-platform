// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readUploadAs, resetUploads, storedUploads, uploadFile } from '../services';

const upload = (file: Blob, name: string, profile?: 'data-file') =>
  uploadFile({ file, name, idempotencyKey: '00000000-0000-4000-8000-000000000001', ...(profile && { profile }) }, undefined, { role: 'engineer', latency: 0 });

afterEach(resetUploads);

describe('uploadFile profiles', () => {
  it('reports intermediate upload bytes before completion', async () => {
    vi.useFakeTimers();
    try {
      const onProgress = vi.fn();
      const pending = uploadFile({
        file: new Blob(['abcdefgh']), name: 'capture.log', profile: 'data-file',
        idempotencyKey: '00000000-0000-4000-8000-000000000001', onProgress,
      }, undefined, { role: 'engineer', latency: 80 });
      await vi.advanceTimersByTimeAsync(79);
      expect(onProgress.mock.calls).toEqual([[2, 8], [4, 8], [6, 8]]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toMatchObject({ outcome: 'ok' });
      expect(onProgress).toHaveBeenLastCalledWith(8, 8);
    } finally {
      vi.useRealTimers();
    }
  });

  it('accepts an uppercase evidence extension with an empty declared type and hashes the bytes', async () => {
    const result = await upload(new Blob(['abc']), 'capture.LOG', 'data-file');
    expect(result).toMatchObject({
      outcome: 'ok',
      data: { mimeType: 'text/plain', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
    });
  });

  it('stores the same bytes and hash and replays across digest implementations', async () => {
    const file = new Blob(['abc']);
    const webCrypto = globalThis.crypto;
    const webCryptoResult = await upload(file, 'capture.log', 'data-file');
    expect(webCryptoResult.outcome).toBe('ok');
    resetUploads();

    vi.stubGlobal('crypto', { getRandomValues: webCrypto.getRandomValues.bind(webCrypto) });
    try {
      const stored = await upload(file, 'capture.log', 'data-file');
      expect(stored).toMatchObject({ outcome: 'ok', data: webCryptoResult.data });
      expect(readUploadAs('engineer', stored.data!.id)).toEqual({ ...stored.data, bytes: new TextEncoder().encode('abc') });
      expect(await upload(file, 'capture.log', 'data-file')).toEqual({ ...stored, replayed: true });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(await upload(file, 'capture.log', 'data-file')).toMatchObject({ outcome: 'ok', data: webCryptoResult.data, replayed: true });
    expect(storedUploads()).toHaveLength(1);
  });

  it('replays identical evidence under the same key', async () => {
    const first = await upload(new Blob(['abc']), 'capture.log', 'data-file');
    expect(first.outcome).toBe('ok');
    expect(await upload(new Blob(['abc']), 'capture.log', 'data-file')).toEqual({ ...first, replayed: true });
    expect(storedUploads()).toHaveLength(1);
  });

  it('conflicts on the same key for different evidence bytes of the same length', async () => {
    const first = await upload(new Blob(['abc']), 'capture.log', 'data-file');
    expect(first.outcome).toBe('ok');
    expect(await upload(new Blob(['xyz']), 'capture.log', 'data-file')).toMatchObject({ outcome: 'conflict' });
    expect(storedUploads()).toEqual([first.data]);
  });

  it('conflicts on the same key across upload profiles', async () => {
    const file = new Blob(['abc'], { type: 'text/plain' });
    const first = await upload(file, 'capture.log');
    expect(first.outcome).toBe('ok');
    expect(await upload(file, 'capture.log', 'data-file')).toMatchObject({ outcome: 'conflict' });
    expect(storedUploads()).toEqual([first.data]);
  });

  it.each([
    ['evidence over 64 MiB', 'capture.log', 67_108_865, 'too_large'],
    ['an unsupported extension', 'capture.xls', 1, 'unsupported_type'],
  ])('refuses %s for data-file', async (_label, name, size, code) => {
    const file = new Blob(['x'], { type: 'text/plain' });
    Object.defineProperty(file, 'size', { value: size });
    expect(await upload(file, name, 'data-file')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['file'], code }] });
    expect(storedUploads()).toHaveLength(0);
  });

  it.each([
    ['an .xls', 'unsupported_type', 'capture.xls', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])],
    ['a .txt that starts with a NUL byte', 'type_mismatch', 'capture.txt', new Uint8Array([0x00, 0x61])],
  ])('judges the type before the size, like the server: %s over 64 MiB is %s', async (_label, code, name, bytes) => {
    const file = new Blob([bytes]);
    Object.defineProperty(file, 'size', { value: 67_108_865 });
    expect(await upload(file, name, 'data-file')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['file'], code }] });
    expect(storedUploads()).toHaveLength(0);
  });

  it.each([
    ['a NUL byte in a text file', 'capture.txt', new Uint8Array([0x61, 0x00, 0x62])],
    ['UTF-16 LE text', 'capture.csv', new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0x2c, 0x00])],
    ['an .xlsx that is not a zip', 'capture.xlsx', new TextEncoder().encode('a,b')],
  ])('refuses %s for data-file as type_mismatch, like the server', async (_label, name, bytes) => {
    expect(await upload(new Blob([bytes]), name, 'data-file')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['file'], code: 'type_mismatch' }] });
    expect(storedUploads()).toHaveLength(0);
  });

  it('accepts an .xlsx that starts with the zip signature and records the contract type', async () => {
    const result = await upload(new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])]), 'book.xlsx', 'data-file');
    expect(result).toMatchObject({ outcome: 'ok', data: { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } });
  });

  it('refuses an empty declared type for the default profile', async () => {
    expect(await upload(new Blob(['abc']), 'capture.log')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['file'], code: 'unsupported_type' }] });
  });
});
