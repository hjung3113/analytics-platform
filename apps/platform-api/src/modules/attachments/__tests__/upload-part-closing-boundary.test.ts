// #3851: a multipart body that stops after its first file part, without the closing boundary (`--boundary--`), is
// malformed. The multipart plugin ends `req.parts()` normally on that parser error, so the refusal must not depend on
// whether the file part had already been judged when the body ended. `app.inject` delivers the body at once and always
// cuts the part short, so this runs over a real socket: the file part and its delimiter first, then a pause, then the end.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { type DataFileUploadSteps, intakeDataFile } from '../data-file-intake.js';
import { MULTIPART_CEILING_BYTES, PLATFORM_FILE_MAX_BYTES, readFilePart, readUploadPart } from '../upload-part.js';

const BOUNDARY = 'boundary3851';
const ACTOR = { actor_id: '22222222-2222-4222-8222-222222222222', workspace_id: '11111111-1111-4111-8111-111111111111' };
// Time for the server to finish reading the file part before the body ends (the default route has no hook to wait on).
const JUDGE_SETTLE_MS = 100;

/** One file part up to and including the delimiter that ends it; the body continues with `--` (close) or nothing. */
function filePart(filename: string, mimeType: string, content: string): string {
  return (
    `--${BOUNDARY}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n` +
    `${content}\r\n--${BOUNDARY}`
  );
}
const CLOSING = '--\r\n';

type Answer = { ok: boolean; reason?: string };

// The data-file steps stand in for storage and the row: `put` reads the stream to its end, like a real upload.
let puts: string[] = [];
let discards: string[] = [];
let records: string[] = [];
// Resolved once the data-file part is stored (or the tolerant judge has read its part), before the body ends; `Promise.withResolvers` is outside the repo's ES2023 lib.
let partStored: Promise<void>;
let markStored: () => void = () => undefined;
const steps: DataFileUploadSteps = {
  newUploadObject: (_actor, filename) => ({ attachmentId: `att-${puts.length}`, storageKey: `ws/${puts.length}/${filename}` }),
  putObject: async ({ storageKey, bytes }) => {
    for await (const chunk of bytes) void chunk;
    puts.push(storageKey);
    markStored();
  },
  discardObject: async (storageKey) => {
    discards.push(storageKey);
  },
  recordUpload: async (args) => {
    records.push(args.object.storageKey);
    return {
      status: 201,
      body: { id: args.object.attachmentId, name: args.filename, size_bytes: args.sizeBytes } as never,
      replayed: false,
    };
  },
};

let app: FastifyInstance;
let port: number;

beforeAll(async () => {
  app = Fastify();
  // The registration of `composition/core-transport.ts`.
  await app.register(multipart, { limits: { fileSize: MULTIPART_CEILING_BYTES, files: 1 } });
  app.post('/upload', async (req): Promise<Answer> => {
    const read = await readUploadPart(req, { maxBytes: PLATFORM_FILE_MAX_BYTES });
    return read.ok ? { ok: true } : { ok: false, reason: read.reason };
  });
  // The tolerant read with a judge that signals once it has read the whole part, so the body ends only after the
  // first file was judged (a fixed delay could end it earlier on a slow runner and cut the part short).
  app.post('/upload-tolerant', async (req): Promise<Answer> => {
    const read = await readFilePart(req, { maxBytes: PLATFORM_FILE_MAX_BYTES, tolerateTrailingErrors: true }, async (part) => {
      for await (const chunk of part.file) void chunk;
      markStored();
      return { ok: true as const };
    });
    return read.ok ? { ok: true } : { ok: false, reason: read.reason };
  });
  app.post('/data-file', async (req): Promise<Answer> => {
    const read = await intakeDataFile(steps, req, { actor: ACTOR, idempotencyKey: 'key-3851', fingerprint: () => 'fp' });
    return read.ok ? { ok: true } : { ok: false, reason: read.reason };
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = (app.server.address() as AddressInfo).port;
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  puts = [];
  discards = [];
  records = [];
  partStored = new Promise<void>((resolve) => {
    markStored = resolve;
  });
});

/** Sends `head`, waits for `settled`, then ends the body with `tail` (chunked, so the server sees each write as it comes). */
function slowPost(path: string, head: string, settled: () => Promise<void>, tail: string): Promise<Answer> {
  return new Promise<Answer>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          text += chunk;
        });
        res.on('end', () => resolve(JSON.parse(text) as Answer));
      },
    );
    req.on('error', reject);
    req.write(head);
    settled().then(
      () => req.end(tail),
      (err: unknown) => {
        req.destroy();
        reject(err);
      },
    );
  });
}

const afterJudge = () => delay(JUDGE_SETTLE_MS);
const afterPut = () => partStored;

describe('a body without the closing multipart boundary (#3851)', () => {
  it.each([
    ['without', '', { ok: false, reason: 'malformed' }],
    ['with', CLOSING, { ok: true }],
  ])('POST /platform/files intake: a slow body %s the closing boundary', async (_label, tail, expected) => {
    await expect(slowPost('/upload', filePart('a.txt', 'text/plain', 'hello'), afterJudge, tail)).resolves.toEqual(expected);
  });

  it('data-file intake: a slow body without the closing boundary is malformed and leaves nothing stored', async () => {
    const answer = await slowPost('/data-file', filePart('a.csv', 'text/csv', 'a,b\n1,2\n'), afterPut, '');
    expect(answer).toEqual({ ok: false, reason: 'malformed' });
    expect(puts).toHaveLength(1);
    expect(discards).toEqual(puts);
    expect(records).toEqual([]);
  });

  it('data-file intake: the same slow body with the closing boundary is stored and recorded', async () => {
    const answer = await slowPost('/data-file', filePart('a.csv', 'text/csv', 'a,b\n1,2\n'), afterPut, CLOSING);
    expect(answer).toEqual({ ok: true });
    expect(records).toEqual(puts);
    expect(discards).toEqual([]);
  });

  // No file part at all: the cut body is malformed, not a request that forgot its file (`missing`), on the strict and the
  // tolerant read alike (legacy `POST /attachments` answers `validation.malformed_request`). `app.inject` shows this one.
  it.each(['/upload', '/upload-tolerant'])('%s: a body with only a text field and no closing boundary is malformed', async (url) => {
    const response = await app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
      payload: `--${BOUNDARY}\r\nContent-Disposition: form-data; name="note"\r\n\r\nhello\r\n--${BOUNDARY}`,
    });
    expect(response.json()).toEqual({ ok: false, reason: 'malformed' });
  });

  // Legacy `POST /attachments` keeps a valid first file when only the rest of the body is broken.
  it('the tolerant legacy intake still accepts a valid first file without the closing boundary', async () => {
    await expect(
      slowPost('/upload-tolerant', filePart('a.txt', 'text/plain', 'hello'), afterPut, ''),
    ).resolves.toEqual({ ok: true });
  });
});
