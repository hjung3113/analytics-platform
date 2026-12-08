// #3807 a2: `POST /api/v1/platform/files/data-file`, the streamed 64 MiB `data-file` intake, against a real Postgres
// (throwaway DB only; app as platform_app, fixtures as platform_migrate) through the real `buildServer`.
//
// Storage is a fake that reads the stream it is handed the way an object store does: it hashes and counts the bytes
// without keeping them, records each put's chunk sizes, and holds an object from the first byte it reads (a partial or
// completed put), so a test sees whether the intake deleted it. Large bodies are generated as streams, never as one
// 64 MiB literal. One admission slot: a later upload that is admitted proves the earlier one released its slot.

import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';

import type { FastifyInstance } from 'fastify';
import FormData from 'form-data';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { type DbHandle, createDb } from '../../../db/client.js';
import { type StorageBackend, StorageUnavailableError } from '../../../lib/storage/index.js';
import { SESSION_COOKIE_NAME } from '../../../middleware/require-session.js';
import { buildServer } from '../../../server.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { loginAs } from '../../../test-support/auth.js';
import { defined } from '../../../test-support/defined.js';
import { UPLOAD_PARSER_LIMITS, readUploadPart } from '../upload-part.js';

// The buffering intake (`readUploadPart` → `consumeToBuffer`) is spied on: the data-file route must never enter it.
vi.mock('../upload-part.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../upload-part.js')>();
  return { ...actual, readUploadPart: vi.fn(actual.readUploadPart) };
});

const APP_URL = process.env.DATABASE_URL ?? '';
const MIGRATE_URL = process.env.DATABASE_URL_MIGRATE ?? '';
const WORKSPACE = process.env.WORKSPACE_ID ?? '';
const MIB = 1024 * 1024;
const DATA_FILE_CAP = 64 * MIB;
const CHUNK = 64 * 1024;
const DATA_FILE_URL = '/api/v1/platform/files/data-file';
const DEFAULT_URL = '/api/v1/platform/files';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const tag = `dfi-${randomUUID().slice(0, 8)}`;
const H = (c: string) => c.repeat(64);
const ISSUE_TABLES = ['validation_issue_attachment_event', 'validation_issue_transition', 'validation_issue_comment', 'validation_issue_number', 'validation_issue'];

interface Person { id: string; cookie: string; csrf: string }
interface Answer {
  outcome: string;
  data: { id: string; name: string; size: number; mimeType: string; sha256?: string } | null;
  fieldErrors: { path: string[]; code: string }[];
  replayed: boolean;
  message?: string;
}
interface Put { key: string; readable: boolean; maxChunk: number }

/** A text body of `size` bytes as 64 KiB chunks, the same chunks every time it is read. */
function* textChunks(size: number): Generator<Buffer> {
  const block = Buffer.alloc(CHUNK, 'a,b,c\n');
  for (let sent = 0; sent < size; sent += CHUNK) yield block.subarray(0, Math.min(CHUNK, size - sent));
}
const sha256Of = (chunks: Iterable<Buffer>) => {
  const hash = createHash('sha256');
  for (const chunk of chunks) hash.update(chunk);
  return hash.digest('hex');
};

/** A one-part multipart body; `contentType: null` sends the part without a Content-Type header. */
function multipart(filename: string, body: Buffer | { size: number }, contentType: string | null = null) {
  const boundary = `----dfi${randomUUID().replace(/-/g, '')}`;
  const type = contentType === null ? '' : `Content-Type: ${contentType}\r\n`;
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n${type}\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const chunks = () => (Buffer.isBuffer(body) ? [body] : textChunks(body.size));
  const size = Buffer.isBuffer(body) ? body.byteLength : body.size;
  return {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': String(head.byteLength + size + tail.byteLength) },
    payload: () => Readable.from((function* () { yield head; yield* chunks(); yield tail; })()),
    sha256: sha256Of(chunks()),
  };
}

describe.skipIf(!APP_URL || !MIGRATE_URL || !WORKSPACE)('POST /api/v1/platform/files/data-file (#3807 a2)', () => {
  /** Keys with an object, and what each streamed put saw. */
  const objects = new Map<string, { complete: boolean }>();
  const puts: Put[] = [];
  /** When set, the fake storage throws after reading this many bytes of a stream (mid-stream storage outage). */
  let failAfterBytes: number | null = null;
  const storage: StorageBackend = {
    async put(input) {
      if (Buffer.isBuffer(input.bytes)) {
        objects.set(input.key, { complete: true });
        return { key: input.key };
      }
      const put: Put = { key: input.key, readable: input.bytes instanceof Readable, maxChunk: 0 };
      puts.push(put);
      let read = 0;
      for await (const chunk of input.bytes as AsyncIterable<Buffer>) {
        objects.set(input.key, { complete: false });
        read += chunk.byteLength;
        put.maxChunk = Math.max(put.maxChunk, chunk.byteLength);
        if (failAfterBytes !== null && read >= failAfterBytes) throw new StorageUnavailableError('fake storage failed mid-stream');
      }
      objects.set(input.key, { complete: true });
      return { key: input.key };
    },
    async get() {
      throw Object.assign(new Error('not stored'), { name: 'NoSuchKey' });
    },
    async delete(key) {
      objects.delete(key);
    },
    async exists(key) {
      return objects.has(key);
    },
  };

  let app: FastifyInstance;
  let db: DbHandle;
  let migrate: DbHandle;
  let admin: Person;
  let writer: Person;
  const people: string[] = [];
  const vendors: string[] = [];
  const models: string[] = [];
  const projects: string[] = [];
  const issues: string[] = [];

  const sql = (text: string, values: unknown[] = []) => migrate.pool.query(text, values);
  const objectsNamed = (filename: string) => [...objects.keys()].filter((key) => key.endsWith(`/${filename}`));
  const rowsNamed = async (filename: string) =>
    (await sql('select id, size_bytes, mime_type, sha256, intake_profile from voc.voc_attachments where name = $1', [filename])).rows;

  async function person(roleLevel: 'admin' | 'user' = 'user'): Promise<Person> {
    const externalId = `${tag}-${people.length}`;
    const { id } = await insertActorRow(db, { workspaceId: WORKSPACE, externalId, roleLevel });
    people.push(id);
    const session = await loginAs(app, externalId);
    const boot = await app.inject({ method: 'GET', url: '/api/v1/platform/bootstrap', headers: { cookie: `${SESSION_COOKIE_NAME}=${session}` } });
    return { id, cookie: session, csrf: boot.json<{ csrfToken: string }>().csrfToken };
  }
  const authHeaders = (key: string = randomUUID(), who: Person = writer) => ({
    cookie: `${SESSION_COOKIE_NAME}=${who.cookie}`,
    'x-csrf-token': who.csrf,
    'idempotency-key': key,
  });

  async function upload(filename: string, body: Buffer | { size: number }, opts: { contentType?: string | null; key?: string } = {}) {
    const form = multipart(filename, body, opts.contentType ?? null);
    const res = await app.inject({
      method: 'POST',
      url: DATA_FILE_URL,
      headers: { ...form.headers, ...authHeaders(opts.key) },
      payload: form.payload(),
    });
    expect(res.statusCode, res.body).toBe(200);
    return { answer: res.json<Answer>(), sha256: form.sha256 };
  }
  async function uploadDefault(filename: string, bytes: Buffer, contentType: string, key: string = randomUUID()) {
    const fd = new FormData();
    fd.append('file', bytes, { filename, contentType });
    const res = await app.inject({ method: 'POST', url: DEFAULT_URL, headers: { ...fd.getHeaders(), ...authHeaders(key) }, payload: fd.getBuffer() });
    return res.json<Answer>();
  }
  /** Waits until one admission slot is free again: a small upload stops answering `busy`. */
  async function nextUploadAdmitted(): Promise<Answer> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const { answer } = await upload(`${tag}-after-${randomUUID()}.csv`, Buffer.from('a,b\n'));
      if (!(answer.outcome === 'error' && answer.message?.startsWith('Too many uploads'))) return answer;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('the upload slot was never released');
  }
  const expectNothingStored = async (filename: string) => {
    expect(await rowsNamed(filename)).toEqual([]);
    expect(objectsNamed(filename)).toEqual([]);
  };

  beforeEach(async () => {
    failAfterBytes = null;
    await sql('delete from core.rate_limits');
  });

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = createDb(APP_URL);
    migrate = createDb(MIGRATE_URL);
    app = await buildServer({ config: { ...loadConfig(), ATTACHMENT_UPLOAD_CONCURRENCY: 1 }, dbHandle: db, storage });
    await app.ready();
    admin = await person('admin');
    writer = await person();
  }, 60_000);

  afterAll(async () => {
    if (!migrate) return;
    const client = await migrate.pool.connect();
    try {
      await client.query('begin');
      for (const table of ISSUE_TABLES) {
        await client.query(`alter table log_lifecycle.${table} disable trigger ${table}_append_only`);
        await client.query(`delete from log_lifecycle.${table} where ${table === 'validation_issue' ? 'id' : 'issue_id'} = any($1)`, [issues]);
        await client.query(`alter table log_lifecycle.${table} enable trigger ${table}_append_only`);
      }
      await client.query('delete from voc.voc_attachments where uploaded_by_actor_id = any($1)', [people]);
      await client.query('delete from log_lifecycle.validation_round where project_id = any($1)', [projects]);
      await client.query('delete from log_lifecycle.development_project where id = any($1)', [projects]);
      await client.query('delete from knowledge.equipment_model where id = any($1)', [models]);
      await client.query('delete from knowledge.vendor where id = any($1)', [vendors]);
      for (const [table, column] of [['permission.permission_grants', 'actor_id'], ['core.idempotency_keys', 'actor_id'], ['core.audit_log', 'actor_id'], ['core.sessions', 'actor_id'], ['core.actors', 'id']]) {
        await client.query(`delete from ${table} where ${column} = any($1)`, [people]);
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
    await app?.close();
    await db?.close();
    await migrate.close();
  });

  describe('size and storage', () => {
    it('accepts exactly 64 MiB as a stream of small chunks, stores its SHA-256 and never buffers the part', async () => {
      vi.mocked(readUploadPart).mockClear();
      const filename = `${tag}-cap.csv`;
      const { answer, sha256 } = await upload(filename, { size: DATA_FILE_CAP });
      expect(answer).toMatchObject({ outcome: 'ok', replayed: false, data: { name: filename, size: DATA_FILE_CAP, mimeType: 'text/csv', sha256 } });
      expect(await rowsNamed(filename)).toEqual([
        { id: answer.data?.id, size_bytes: String(DATA_FILE_CAP), mime_type: 'text/csv', sha256, intake_profile: 'data-file' },
      ]);
      const put = defined(puts.find((p) => p.key.endsWith(`/${filename}`)));
      expect(put.readable).toBe(true);
      expect(put.maxChunk).toBeLessThanOrEqual(MIB);
      expect(objects.get(put.key)).toEqual({ complete: true });
      expect(readUploadPart).not.toHaveBeenCalled();
    }, 120_000);

    it('refuses 64 MiB + 1 as too_large and keeps no row and no object', async () => {
      const filename = `${tag}-over.csv`;
      const { answer } = await upload(filename, { size: DATA_FILE_CAP + 1 });
      expect(answer).toMatchObject({ outcome: 'invalid', data: null, fieldErrors: [{ path: ['file'], code: 'too_large' }] });
      await expectNothingStored(filename);
    }, 120_000);

    // ATT-13: refusals that can come after the first part was stored. A second file part and a parser limit reach the
    // intake only once the part is stored whole (it deletes the object); the cut body fails the part while it streams.
    const fileField = (boundary: string, name: string, body: string) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\n\r\n${body}\r\n`;
    it.each([
      ['a second file part after a valid one as too_many_parts', (b: string) => `${fileField(b, 'second.csv', 'x,y\n')}--${b}--\r\n`, 'too_many_parts'],
      [
        `text fields past the parser's limit after a valid file as malformed`,
        (b: string) => `${Array.from({ length: UPLOAD_PARSER_LIMITS.fields + 1 }, (_, i) => `--${b}\r\nContent-Disposition: form-data; name="f${i}"\r\n\r\nv\r\n`).join('')}--${b}--\r\n`,
        'malformed',
      ],
      ['a body cut after the first part, with no closing boundary, as malformed', (b: string) => `--${b}\r\n`, 'malformed'],
    ])('refuses %s and leaves nothing of the first part stored', async (_label, rest, code) => {
      const filename = `${tag}-${randomUUID().slice(0, 6)}.csv`;
      const boundary = `----dfi${randomUUID().replace(/-/g, '')}`;
      const first = fileField(boundary, filename, 'a,b\n1,2\n');
      const res = await app.inject({
        method: 'POST',
        url: DATA_FILE_URL,
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, ...authHeaders() },
        payload: Buffer.from(first + rest(boundary)),
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json<Answer>()).toMatchObject({ outcome: 'invalid', data: null, fieldErrors: [{ path: ['file'], code }] });
      expect(puts.some((p) => p.key.endsWith(`/${filename}`))).toBe(true);
      await expectNothingStored(filename);
    });

    it('a storage error mid-stream answers `error`, keeps no row and no object, and releases the slot', async () => {
      const filename = `${tag}-storage.csv`;
      failAfterBytes = 2 * MIB;
      const { answer } = await upload(filename, { size: 8 * MIB });
      expect(answer).toMatchObject({ outcome: 'error', data: null, message: 'File storage is unavailable; retry shortly' });
      expect(puts.some((p) => p.key.endsWith(`/${filename}`))).toBe(true);
      await expectNothingStored(filename);
      failAfterBytes = null;
      expect((await nextUploadAdmitted()).outcome).toBe('ok');
    }, 60_000);

    /** Sends the headers and the first 1 MiB over a real socket, waits until storage holds part of it, then calls `cut`. */
    async function stallMidBody(port: number, filename: string, cut: (req: http.ClientRequest) => void): Promise<void> {
      const form = multipart(filename, { size: 8 * MIB });
      const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: DATA_FILE_URL, headers: { ...form.headers, ...authHeaders() } });
      req.on('error', () => undefined);
      req.on('response', (res) => res.resume());
      let sent = 0;
      for await (const chunk of form.payload()) {
        req.write(chunk);
        sent += (chunk as Buffer).byteLength;
        if (sent >= MIB) break;
      }
      for (let i = 0; i < 200 && objectsNamed(filename).length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
      expect(objectsNamed(filename)).toHaveLength(1);
      cut(req);
    }

    it('a client that leaves mid-body leaves no row and no object, and releases the slot', async () => {
      await app.listen({ port: 0, host: '127.0.0.1' });
      try {
        const filename = `${tag}-abort.csv`;
        await stallMidBody((app.server.address() as AddressInfo).port, filename, (req) => req.destroy());
        expect((await nextUploadAdmitted()).outcome).toBe('ok');
        await expectNothingStored(filename);
      } finally {
        await app.server.close?.call(app.server);
      }
    }, 60_000);

    it('a body slower than the request timeout ends with no row and no object, and releases the slot', async () => {
      // The same Node request timeout the server sets (HTTP_REQUEST_TIMEOUT_MS), shortened, with a fast timeout check.
      const server = http.createServer({ requestTimeout: 1_500, connectionsCheckingInterval: 50 }, (req, res) => app.routing(req, res));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        const filename = `${tag}-slow.csv`;
        let ended!: (status: number | undefined) => void;
        const status = new Promise<number | undefined>((resolve) => {
          ended = resolve;
        });
        await stallMidBody((server.address() as AddressInfo).port, filename, (req) => {
          req.on('response', (res) => ended(res.statusCode));
          req.on('close', () => ended(undefined));
        });
        expect(await status).toBe(408);
        expect((await nextUploadAdmitted()).outcome).toBe('ok');
        await expectNothingStored(filename);
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    }, 60_000);
  });

  describe('type by extension plus content', () => {
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64, 1)]);
    it.each([
      ['.csv', Buffer.from('a,b\n1,2\n'), 'text/csv'],
      ['.tsv', Buffer.from('a\tb\n1\t2\n'), 'text/tab-separated-values'],
      ['.txt', Buffer.from('plain text\n'), 'text/plain'],
      ['.log', Buffer.from('2026-12-08 00:00:00 INFO start\n'), 'text/plain'],
      ['.XLSX', zip, XLSX_MIME],
    ])('accepts %s with no declared type and with a wrong one, recording the type of the extension', async (extension, bytes, mimeType) => {
      for (const contentType of [null, 'application/x-msdownload']) {
        const filename = `${tag}-${randomUUID().slice(0, 6)}${extension}`;
        const { answer, sha256 } = await upload(filename, bytes, { contentType });
        expect(answer, String(contentType)).toMatchObject({ outcome: 'ok', data: { mimeType, sha256, size: bytes.byteLength } });
        expect(await rowsNamed(filename)).toMatchObject([{ mime_type: mimeType, sha256, intake_profile: 'data-file' }]);
      }
    });

    it.each([
      ['a NUL byte in the first chunk of a .txt', '.txt', Buffer.from('header\u0000line\n'), 'type_mismatch'],
      ['UTF-16 LE text in a .csv', '.csv', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a,b\n1,2\n', 'utf16le')]), 'type_mismatch'],
      ['an .xlsx that is not a zip', '.xlsx', Buffer.from('a,b\n1,2\n'), 'type_mismatch'],
      ['an .xls workbook', '.xls', Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), 'unsupported_type'],
    ])('refuses %s and stores nothing', async (_label, extension, bytes, code) => {
      const filename = `${tag}-${randomUUID().slice(0, 6)}${extension}`;
      const { answer } = await upload(filename, bytes, { contentType: 'text/plain' });
      expect(answer).toMatchObject({ outcome: 'invalid', data: null, fieldErrors: [{ path: ['file'], code }] });
      if (code === 'type_mismatch') expect(answer.message).toContain('UTF-16');
      await expectNothingStored(filename);
    });
  });

  describe('idempotency and audit', () => {
    it('replays the same key and file with the same row and hash', async () => {
      const filename = `${tag}-replay.log`;
      const key = randomUUID();
      const first = await upload(filename, Buffer.from('one line\n'), { key });
      const again = await upload(filename, Buffer.from('one line\n'), { key });
      expect(first.answer).toMatchObject({ outcome: 'ok', replayed: false });
      expect(again.answer).toEqual({ ...first.answer, replayed: true, correlationId: expect.any(String) });
      expect(await rowsNamed(filename)).toHaveLength(1);
      expect(objectsNamed(filename)).toHaveLength(1);
    });

    it('never replays a default-route upload as a data-file answer under the same key', async () => {
      const filename = `${tag}-cross.txt`;
      const key = randomUUID();
      const bytes = Buffer.from('same bytes\n');
      expect(await uploadDefault(filename, bytes, 'text/plain', key)).toMatchObject({ outcome: 'ok', replayed: false });
      const { answer } = await upload(filename, bytes, { key, contentType: 'text/plain' });
      expect(answer).toMatchObject({ outcome: 'conflict', data: null });
      expect(await rowsNamed(filename)).toMatchObject([{ intake_profile: 'default', sha256: null }]);
      expect(objectsNamed(filename)).toHaveLength(1);
    });

    it('writes one attachment_uploaded audit row without the filename', async () => {
      const filename = `${tag}-zq-secret-audit-name.csv`;
      const { answer } = await upload(filename, Buffer.from('a,b\n'));
      const id = defined(answer.data).id;
      const { rows } = await sql("select detail from core.audit_log where event_type = 'attachment_uploaded' and subject_id = $1", [id]);
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain('zq-secret-audit-name');
      expect(rows[0]?.detail).toMatchObject({ storage_key: `${WORKSPACE}/${id}`, size_bytes: 4, mime_type: 'text/csv' });
    });
  });

  describe('validation issue evidence (end to end)', () => {
    async function seedIssue(): Promise<string> {
      await sql("insert into permission.permission_grants (workspace_id,actor_id,capability,granted_by_actor_id) values ($1,$2,'lifecycle.issue.contribute',$3)", [WORKSPACE, writer.id, admin.id]);
      const code = `${tag}-m`;
      const vendorId = String(defined((await sql('insert into knowledge.vendor (workspace_id,code,code_key,name,created_by,updated_by) values ($1,$2,$2,$2,$3,$3) returning id', [WORKSPACE, `${code}-v`, writer.id])).rows[0]).id);
      vendors.push(vendorId);
      const modelId = String(defined((await sql("insert into knowledge.equipment_model (workspace_id,vendor_id,code,code_key,name,access_mode,created_by,updated_by) values ($1,$2,$3,$3,$3,'internal',$4,$4) returning id", [WORKSPACE, vendorId, code, writer.id])).rows[0]).id);
      models.push(modelId);
      const projectId = String(defined((await sql("insert into log_lifecycle.development_project (workspace_id,model_id,kind,owner_actor_id,created_by,updated_by) values ($1,$2,'new',$3,$3,$3) returning id", [WORKSPACE, modelId, writer.id])).rows[0]).id);
      projects.push(projectId);
      const sampleSet = JSON.stringify({ files: [{ fileRef: 'synthetic.log', order: 1, sha256: H('a') }], sourceOwner: 'synthetic' });
      const roundId = String(defined((await sql("insert into log_lifecycle.validation_round (workspace_id,project_id,seq,stage,status,sample_set,sample_manifest_digest,created_by,updated_by) values ($1,$2,1,'registered','open',$3,$4,$5,$5) returning id", [WORKSPACE, projectId, sampleSet, H('a'), writer.id])).rows[0]).id);
      const issueId = String(defined((await sql("insert into log_lifecycle.validation_issue (workspace_id,project_id,first_round_id,title,body,reporter_actor_id) values ($1,$2,$3,'Synthetic observation','Synthetic body',$4) returning id", [WORKSPACE, projectId, roundId, writer.id])).rows[0]).id);
      issues.push(issueId);
      return issueId;
    }
    const attach = async (issueId: string, attachmentIds: string[]) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/menu-action',
        headers: { cookie: `${SESSION_COOKIE_NAME}=${writer.cookie}`, 'x-csrf-token': writer.csrf },
        payload: { action: 'logLifecycle.validationIssueAttachFiles', context: {}, input: { issueId, attachmentIds }, idempotencyKey: randomUUID() },
      });
      expect(res.statusCode, res.body).toBe(200);
      return res.json<{ outcome: string; data: unknown; fieldErrors: { path: string[]; code: string }[] }>();
    };

    it('links a file from this route to a validation issue and refuses a default-route upload (wrong_intake)', async () => {
      const issueId = await seedIssue();
      const evidence = defined((await upload(`${tag}-evidence.log`, Buffer.from('evidence\n'))).answer.data).id;
      expect(await attach(issueId, [evidence])).toMatchObject({ outcome: 'ok', data: { issueId, count: 1 } });
      const plain = defined((await uploadDefault(`${tag}-plain.log`, Buffer.from('plain\n'), 'text/plain')).data).id;
      const refused = await attach(issueId, [plain]);
      // The only refusal left for the caller's own unlinked upload is the intake profile (ATT-10 `wrong_intake`).
      expect(refused.outcome).toBe('invalid');
      expect(refused.fieldErrors.map((e) => `${e.path.join('.')}:${e.code}`)).toEqual(['attachmentIds.0:invalid']);
      const { rows } = await sql('select id, parent_kind, intake_profile from voc.voc_attachments where id = any($1) order by intake_profile', [[evidence, plain]]);
      expect(rows).toEqual([
        { id: evidence, parent_kind: 'validation_issue', intake_profile: 'data-file' },
        { id: plain, parent_kind: null, intake_profile: 'default' },
      ]);
    });
  });
});
