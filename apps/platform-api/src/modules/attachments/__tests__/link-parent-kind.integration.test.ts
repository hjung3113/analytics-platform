// Attachment parent kinds and link guards (#1451, #3807) against a throwaway Postgres.
// Issue and hash cases require migration 0154; intake profile cases require 0158.

import { createHash, randomUUID } from 'node:crypto';

import { UPLOAD_FILE_MAX_BYTES_BY_PROFILE } from '@ap/contract-schemas';
import multipart from '@fastify/multipart';
import Fastify from 'fastify';
import FormData from 'form-data';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type DbHandle, createDb } from '../../../db/client.js';
import { insertActorRow } from '../../../test-support/actor-fixtures.js';
import { insertMsDirectly } from '../../../test-support/core-fixtures.js';
import { memoryStorage } from '../../../test-support/memory-storage.js';
import { deleteRecoveryFixtureParents } from '../../../test-support/recovery-fixtures.js';
import { cleanupTestActorsByExternalIdPrefix, insertVocDirectly } from '../../../test-support/voc-fixtures.js';
import { CORE_AUDIT_EVENTS, createAuditService } from '../../core/audit/index.js';
import { createIdempotencyService } from '../../core/idempotency/idempotency-service.js';
import { listAttachmentsByParent } from '../repo-read.js';
import { LinkAttachmentsRejected, linkAttachments } from '../repo.js';
import type { DataFileIntakeResult } from '../data-file-intake.js';
import { createAttachmentsService } from '../service.js';
import { MULTIPART_CEILING_BYTES, PLATFORM_FILE_MAX_BYTES } from '../upload-part.js';

const APP_URL = process.env.DATABASE_URL ?? '';
const WORKSPACE_ID = process.env.WORKSPACE_ID ?? '';
const runIntegration = Boolean(APP_URL && WORKSPACE_ID);

describe.skipIf(!runIntegration)('linkAttachments parent kinds (#1451)', () => {
  const prefix = `it-1451-link-${randomUUID()}`;
  let handle: DbHandle;
  let actor = '';
  let ms = '';
  let voc = '';
  const keys: string[] = [];

  const seed = async (): Promise<string> => {
    const id = randomUUID();
    const key = `${WORKSPACE_ID}/${id}/e.txt`;
    keys.push(key);
    await handle.pool.query(
      `insert into voc.voc_attachments (id, name, size_bytes, mime_type, storage_key, uploaded_by_actor_id) values ($1,'e.txt',1,'text/plain',$2,$3)`,
      [id, key, actor],
    );
    return id;
  };
  const row = async (id: string) =>
    (await handle.pool.query('select voc_id, comment_id, parent_kind, parent_id, linked_at from voc.voc_attachments where id = $1', [id])).rows[0] as {
      voc_id: string | null;
      comment_id: string | null;
      parent_kind: string | null;
      parent_id: string | null;
      linked_at: Date | null;
    };
  const link = (ids: string[], parent: Parameters<typeof linkAttachments>[1]['parent']) =>
    handle.db.transaction((tx) => linkAttachments(tx, { attachmentIds: ids, parent, uploaderActorId: actor }));

  beforeAll(async () => {
    handle = createDb(APP_URL);
    actor = (await insertActorRow(handle, { workspaceId: WORKSPACE_ID, externalId: prefix, roleLevel: 'admin' })).id;
    ms = await insertMsDirectly(handle, WORKSPACE_ID, prefix, 'Link parent kind');
    voc = (await insertVocDirectly(handle, WORKSPACE_ID, ms, actor, prefix)).id;
  });
  afterAll(async () => {
    await handle.pool.query('delete from voc.voc_attachments where storage_key = any($1::text[])', [keys]);
    await handle.pool.query('delete from voc.vocs where primary_managed_system_id = $1', [ms]);
    await deleteRecoveryFixtureParents(handle, 'delete from core.managed_systems where id = $1', [ms]);
    await cleanupTestActorsByExternalIdPrefix(handle, WORKSPACE_ID, prefix);
    await handle.close();
  });

  it('a VOC link keeps voc_id and records parent kind voc', async () => {
    const id = await seed();
    await link([id], { kind: 'voc', vocId: voc });
    const r = await row(id);
    expect(r).toMatchObject({ voc_id: voc, comment_id: null, parent_kind: 'voc', parent_id: null });
    expect(r.linked_at).not.toBeNull();
  });

  it('a round link records the round id and leaves voc_id and comment_id NULL', async () => {
    const id = await seed();
    const round = randomUUID();
    await link([id], { kind: 'validation_round', roundId: round });
    expect(await row(id)).toMatchObject({ voc_id: null, comment_id: null, parent_kind: 'validation_round', parent_id: round });
  });

  it.each([
    ['a VOC-linked row', { kind: 'voc', vocId: randomUUID() } as const],
    ['a round-linked row', { kind: 'validation_round', roundId: randomUUID() } as const],
  ])('%s cannot be linked again to a round', async (_label, first) => {
    const id = await seed();
    await handle.pool.query(
      first.kind === 'voc'
        ? 'update voc.voc_attachments set voc_id = $2, parent_kind = $3, linked_at = now() where id = $1'
        : 'update voc.voc_attachments set parent_id = $2, parent_kind = $3, linked_at = now() where id = $1',
      [id, first.kind === 'voc' ? voc : first.roundId, first.kind === 'voc' ? 'voc' : 'validation_round'],
    );
    await expect(link([id], { kind: 'validation_round', roundId: randomUUID() })).rejects.toMatchObject({
      reason: 'already_linked',
    });
    await expect(link([id], { kind: 'validation_round', roundId: randomUUID() })).rejects.toBeInstanceOf(LinkAttachmentsRejected);
  });

  it('the check constraint refuses a round parent that also carries voc_id', async () => {
    const id = await seed();
    await expect(
      handle.pool.query("update voc.voc_attachments set voc_id = $2, parent_kind = 'validation_round', parent_id = $3 where id = $1", [id, voc, randomUUID()]),
    ).rejects.toThrow(/voc_attachments_parent_kind_check/);
  });

  it('the check constraint refuses a NULL parent_kind that carries parent_id (UNKNOWN is not accepted)', async () => {
    const id = await seed();
    await expect(
      handle.pool.query('update voc.voc_attachments set parent_id = $2 where id = $1', [id, randomUUID()]),
    ).rejects.toThrow(/voc_attachments_parent_kind_check/);
  });

  it('uploads a hash and returns it when listing the linked validation issue attachment', async () => {
    const storage = memoryStorage();
    const service = createAttachmentsService({
      storage,
      auditService: createAuditService(CORE_AUDIT_EVENTS),
      idempotencyService: createIdempotencyService(),
      db: handle.db,
      vocReadService: {
        async getVocDetail() { throw new Error('unexpected VOC read'); },
        async canReadConversationEntry() { throw new Error('unexpected conversation read'); },
      },
    });
    const bytes = Buffer.from('validation issue evidence');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    // A data-file row has one writer, the data-file intake (ATT-13), so the row is seeded through it over a multipart request.
    let intake: DataFileIntakeResult | undefined;
    const app = Fastify();
    try {
      await app.register(multipart, { limits: { fileSize: MULTIPART_CEILING_BYTES, files: 1 } });
      app.post('/data-file', async (req) => {
        intake = await service.intakeDataFile(req, {
          actor: { actor_id: actor, workspace_id: WORKSPACE_ID },
          idempotencyKey: randomUUID(),
          fingerprint: (file) => file.sha256,
        });
        return {};
      });
      const form = new FormData();
      form.append('file', bytes, { filename: 'e.txt' });
      await app.inject({ method: 'POST', url: '/data-file', headers: form.getHeaders(), payload: form.getBuffer() });
    } finally {
      await app.close();
      keys.push(...storage.store.keys());
    }
    if (!intake?.ok) throw new Error(`data-file intake refused the seed: ${JSON.stringify(intake)}`);
    const { id } = intake.body;
    const stored = await handle.pool.query('select sha256 from voc.voc_attachments where id = $1', [id]);
    expect(stored.rows).toEqual([{ sha256 }]);

    const issueId = randomUUID();
    await link([id], { kind: 'validation_issue', issueId });
    expect(await row(id)).toMatchObject({ voc_id: null, comment_id: null, parent_kind: 'validation_issue', parent_id: issueId });
    const listed = await listAttachmentsByParent(handle.db, {
      workspaceId: WORKSPACE_ID, parentKind: 'validation_issue', parentId: issueId,
    });
    expect(listed.map((attachment) => ({ id: attachment.id, sha256: attachment.sha256 }))).toEqual([{ id, sha256 }]);
  });

  it('refuses an unhashed default-intake issue attachment and rolls back an earlier link in the batch', async () => {
    const hashed = await seed();
    const unhashed = await seed();
    await handle.pool.query("update voc.voc_attachments set sha256 = $2, intake_profile = 'data-file' where id = $1", [hashed, 'a'.repeat(64)]);

    await expect(link([hashed, unhashed], { kind: 'validation_issue', issueId: randomUUID() })).rejects.toMatchObject({
      index: 1, attachmentId: unhashed, reason: 'wrong_intake',
    });
    expect(await row(hashed)).toMatchObject({ parent_kind: null, parent_id: null, linked_at: null });
  });

  it.each(['voc', 'public_update', 'validation_round'] as const)('%s enforces the default intake cap', async (kind) => {
    const atCap = await seed();
    const overCap = await seed();
    await handle.pool.query('update voc.voc_attachments set size_bytes = $2 where id = $1', [atCap, PLATFORM_FILE_MAX_BYTES]);
    await handle.pool.query('update voc.voc_attachments set size_bytes = $2 where id = $1', [overCap, PLATFORM_FILE_MAX_BYTES + 1]);
    const parents = {
      voc: { kind: 'voc', vocId: voc },
      public_update: { kind: 'public_update', commentId: randomUUID() },
      validation_round: { kind: 'validation_round', roundId: randomUUID() },
    } as const;

    await expect(link([overCap], parents[kind])).rejects.toMatchObject({
      index: 0, attachmentId: overCap, reason: 'too_large_for_parent',
    });
    await expect(link([atCap], parents[kind])).resolves.toMatchObject([{ id: atCap }]);
  });

  it('links a hashed evidence file over the default intake cap to a validation issue (64 MiB data file)', async () => {
    const big = await seed();
    await handle.pool.query("update voc.voc_attachments set size_bytes = $2, sha256 = $3, intake_profile = 'data-file' where id = $1", [big, 64 * 1024 * 1024, 'b'.repeat(64)]);
    const issueId = randomUUID();
    await expect(link([big], { kind: 'validation_issue', issueId })).resolves.toMatchObject([{ id: big }]);
    expect(await row(big)).toMatchObject({ parent_kind: 'validation_issue', parent_id: issueId });
  });

  it('lists an attachment without a hash as null', async () => {
    const id = await seed();
    const roundId = randomUUID();
    await link([id], { kind: 'validation_round', roundId });
    const listed = await listAttachmentsByParent(handle.db, {
      workspaceId: WORKSPACE_ID, parentKind: 'validation_round', parentId: roundId,
    });
    expect(listed).toMatchObject([{ id, sha256: null }]);
  });

  it('the check constraint refuses an issue parent that also carries voc_id', async () => {
    const id = await seed();
    await expect(handle.pool.query(
      "update voc.voc_attachments set voc_id = $2, parent_kind = 'validation_issue', parent_id = $3 where id = $1",
      [id, voc, randomUUID()],
    )).rejects.toMatchObject({ code: '23514', constraint: 'voc_attachments_parent_kind_check' });
  });

  it.each(['A'.repeat(64), 'a'.repeat(63)])('the check constraint refuses an invalid hash (%s)', async (hash) => {
    const id = await seed();
    await expect(handle.pool.query(
      'update voc.voc_attachments set sha256 = $2 where id = $1', [id, hash],
    )).rejects.toMatchObject({ code: '23514', constraint: 'voc_attachments_sha256_check' });
  });

  // Q17 (#3807, migration 0158): the intake pins its profile; a hash alone never makes a file issue evidence.
  describe('intake profile', () => {
    const dataFile = async (): Promise<string> => {
      const id = await seed();
      await handle.pool.query("update voc.voc_attachments set sha256 = $2, intake_profile = 'data-file' where id = $1", [id, 'c'.repeat(64)]);
      return id;
    };
    const profileOf = async (id: string) =>
      (await handle.pool.query('select intake_profile from voc.voc_attachments where id = $1', [id])).rows[0]?.intake_profile as string;

    it('refuses a hashed default-intake row for a validation issue and rolls back an earlier link in the batch', async () => {
      const linkable = await dataFile();
      const hashedDefault = await seed();
      await handle.pool.query('update voc.voc_attachments set sha256 = $2 where id = $1', [hashedDefault, 'd'.repeat(64)]);

      await expect(link([linkable, hashedDefault], { kind: 'validation_issue', issueId: randomUUID() })).rejects.toMatchObject({
        index: 1, attachmentId: hashedDefault, reason: 'wrong_intake',
      });
      expect(await row(linkable)).toMatchObject({ parent_kind: null, parent_id: null, linked_at: null });
      expect(await row(hashedDefault)).toMatchObject({ parent_kind: null, parent_id: null, linked_at: null });
    });

    it('stores default when the upload command is given a hash but no profile, and the issue link refuses it', async () => {
      const service = createAttachmentsService({
        storage: {
          async put({ key }) {
            keys.push(key);
            return { key };
          },
          async get() { throw new Error('unexpected download'); },
          async delete() {},
          async exists() { return false; },
        },
        auditService: createAuditService(CORE_AUDIT_EVENTS),
        idempotencyService: createIdempotencyService(),
        db: handle.db,
        vocReadService: {
          async getVocDetail() { throw new Error('unexpected VOC read'); },
          async canReadConversationEntry() { throw new Error('unexpected conversation read'); },
        },
      });
      const bytes = Buffer.from('default intake with a hash');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const { body: { id } } = await service.uploadAttachmentCommand({
        actor: { actor_id: actor, workspace_id: WORKSPACE_ID },
        bytes,
        mimeType: 'text/plain',
        filename: 'e.txt',
        idempotencyKey: randomUUID(),
        requestHash: sha256,
        sha256,
      });
      expect(await profileOf(id)).toBe('default');
      await expect(link([id], { kind: 'validation_issue', issueId: randomUUID() })).rejects.toMatchObject({ reason: 'wrong_intake' });
    });

    it('reads default for a row stored without a profile (rows from before migration 0158)', async () => {
      expect(await profileOf(await seed())).toBe('default');
    });

    it.each(Object.keys(UPLOAD_FILE_MAX_BYTES_BY_PROFILE))('the check constraint accepts the contract profile %s', async (profile) => {
      const id = await seed();
      await handle.pool.query('update voc.voc_attachments set sha256 = $2, intake_profile = $3 where id = $1', [id, 'e'.repeat(64), profile]);
      expect(await profileOf(id)).toBe(profile);
    });

    it('the check constraint refuses a data-file row without a hash', async () => {
      const id = await seed();
      await expect(handle.pool.query(
        "update voc.voc_attachments set intake_profile = 'data-file' where id = $1", [id],
      )).rejects.toMatchObject({ code: '23514', constraint: 'voc_attachments_data_file_sha256_check' });
    });

    it('the check constraint refuses an unknown profile', async () => {
      const id = await seed();
      await expect(handle.pool.query(
        "update voc.voc_attachments set sha256 = $2, intake_profile = 'log-file' where id = $1", [id, 'f'.repeat(64)],
      )).rejects.toMatchObject({ code: '23514', constraint: 'voc_attachments_intake_profile_check' });
    });

    it('lists the intake profile of each linked attachment', async () => {
      const issueId = randomUUID();
      const roundId = randomUUID();
      const evidence = await dataFile();
      const plain = await seed();
      await link([evidence], { kind: 'validation_issue', issueId });
      await link([plain], { kind: 'validation_round', roundId });
      const list = (parentKind: 'validation_issue' | 'validation_round', parentId: string) =>
        listAttachmentsByParent(handle.db, { workspaceId: WORKSPACE_ID, parentKind, parentId });
      expect(await list('validation_issue', issueId)).toMatchObject([{ id: evidence, intakeProfile: 'data-file' }]);
      expect(await list('validation_round', roundId)).toMatchObject([{ id: plain, intakeProfile: 'default' }]);
    });
  });
});
