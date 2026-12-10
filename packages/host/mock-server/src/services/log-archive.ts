import { createSha256, inspectArchiveBytes, openInspectedArchiveEntry } from '@ap/contracts';

// Bound the input of each decompressor write: browsers may emit all of a write's output before yielding backpressure.
const COMPRESSED_CHUNK_BYTES = 4 * 1024;

function archiveIO(signal?: AbortSignal) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  return {
    decodeName: (nameBytes: Uint8Array) => decoder.decode(nameBytes),
    hash: createSha256,
    checkAbort: () => signal?.throwIfAborted(),
    async *inflate(compressed: Uint8Array, format: 'deflate-raw') {
      let offset = 0;
      const source = new ReadableStream<BufferSource>({
        pull(controller) {
          if (offset === compressed.length) {
            controller.close();
          } else {
            const chunk = compressed.subarray(offset, offset + COMPRESSED_CHUNK_BYTES);
            if (chunk.buffer instanceof ArrayBuffer) {
              controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
            } else {
              controller.enqueue(new Uint8Array(chunk));
            }
            offset += chunk.length;
          }
        },
      });
      const reader = source.pipeThrough(new DecompressionStream(format), { signal }).getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          yield value;
        }
      } finally {
        // A refusal stops the output iterator early. Close the pipeline and keep the original refusal.
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    },
  };
}

export function inspectLogArchive(name: string, bytes: Uint8Array, signal?: AbortSignal) {
  return inspectArchiveBytes(name, bytes, archiveIO(signal));
}

export function openLogArchiveEntry(name: string, bytes: Uint8Array, entryName: string, signal?: AbortSignal) {
  return openInspectedArchiveEntry(name, bytes, entryName, archiveIO(signal));
}
