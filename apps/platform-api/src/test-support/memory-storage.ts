// An in-memory `StorageBackend` for suites that need uploads without S3 and want to look at what was stored.

import { Readable } from 'node:stream';

import type { StorageBackend, StorageGetResult, StoragePutInput, StorageReadRange } from '../lib/storage/index.js';

export function memoryStorage(): StorageBackend & { store: Map<string, { bytes: Buffer; mimeType: string }> } {
  const store = new Map<string, { bytes: Buffer; mimeType: string }>();
  return {
    store,
    async put(input: StoragePutInput) {
      // A stream is read to its end like an object store would (its error rejects the put and stores nothing).
      const bytes = Buffer.isBuffer(input.bytes) ? Buffer.from(input.bytes) : Buffer.concat(await input.bytes.toArray());
      store.set(input.key, { bytes, mimeType: input.mimeType });
      return { key: input.key };
    },
    async get(key: string, range?: StorageReadRange): Promise<StorageGetResult> {
      const entry = store.get(key);
      if (!entry) throw Object.assign(new Error('no such key'), { name: 'NoSuchKey' });
      const end = range?.end === undefined ? undefined : range.end + 1;
      const bytes = entry.bytes.subarray(range?.start, end);
      return { stream: Readable.from(bytes), mimeType: entry.mimeType, size: bytes.byteLength };
    },
    async delete(key: string) {
      store.delete(key);
    },
    async exists(key: string) {
      return store.has(key);
    },
  };
}
