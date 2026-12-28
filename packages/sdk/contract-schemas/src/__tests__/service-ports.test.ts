import { PEOPLE_LOOKUP_MAX as C_PEOPLE_MAX, UPLOAD_FILE_MAX_BYTES as C_UPLOAD, UPLOAD_FILE_MAX_BYTES_BY_PROFILE as C_UPLOAD_BY_PROFILE, PREFERENCE_KEYS_MAX as C_KEYS, PREFERENCE_KEY_PATTERN, PREFERENCE_REQUEST_MAX_BYTES as C_REQ, PREFERENCE_VALUE_MAX_BYTES as C_VALUE } from '@ap/contracts';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  LOG_ARCHIVE_ENTRY_MAX_BYTES, LOG_ARCHIVE_ENTRY_NAME_MAX, LOG_ARCHIVE_MAX_ENTRIES,
  LOG_ARCHIVE_REFUSALS, isLogArchiveEntries, type LogArchiveInspection,
} from '@ap/contracts';
import {
  PEOPLE_LOOKUP_MAX,
  UPLOAD_FILE_MAX_BYTES,
  UPLOAD_FILE_MAX_BYTES_BY_PROFILE,
  uploadedFileSchema,
  uploadedFileSchemaByProfile,
  logArchiveInspectionSchema,
  PREFERENCE_KEYS_MAX,
  PREFERENCE_REQUEST_MAX_BYTES,
  PREFERENCE_VALUE_MAX_BYTES,
  SCHEMA_FILES,
  createNoticeInputSchema,
  deleteNoticeInputSchema,
  restoreNoticeInputSchema,
  jsonValueSchema,
  noticeSchema,
  peopleLookupRequestSchema,
  peopleLookupResponseSchema,
  preferenceKeySchema,
  preferencesImportSchema,
  preferencesPatchSchema,
  preferencesSnapshotSchema,
  saveNoticeInputSchema,
  toJsonSchema,
  updateNoticeInputSchema,
} from '../index.ts';
import { PREFERENCE_KEY_SOURCE } from '../service-ports.ts';
import type { JsonValue } from '../index.ts';
import * as publicApi from '../index.ts';
import dataFileArtifact from '../../schemas/uploadedFileDataFile.json';
import defaultArtifact from '../../schemas/uploadedFileDefault.json';
import logArchiveArtifact from '../../schemas/uploadedFileLogArchive.json';
import preferencesSnapshotArtifact from '../../schemas/preferencesSnapshot.json';
import { matchesJsonSchema } from './json-schema-assertions.ts';

const text = { ko: '제목', en: 'Title' };
const draft = { title: text, content: text, scopeId: null, until: '2026-10-30T00:00:00' };
const notice = { ...draft, id: 'N-1', version: 'v1' };

describe('port schemas are public and registered as artifacts', () => {
  it('every server-consumable schema is exported and has a JSON artifact', () => {
    const exported = Object.entries(publicApi).filter(([name]) => name.endsWith('Schema') && name !== 'apiResponseSchema' && name !== 'toJsonSchema' && !/^(outcome|assessment|trust|menuQuery|endpointDeclaration)/.test(name));
    expect(exported.length).toBeGreaterThanOrEqual(17);
    const registered = new Set(Object.values(SCHEMA_FILES));
    for (const [name, schema] of exported) expect(registered.has(schema as never), name).toBe(true);
    for (const file of ['jsonValue', 'preferenceKey', 'preferencesSnapshot', 'preferencesPatch', 'preferencesImport', 'groupMember', 'peopleLookupRequest', 'peopleLookupResponse', 'notice', 'noticeListPage', 'createNoticeInput', 'updateNoticeInput', 'saveNoticeInput', 'deleteNoticeInput', 'uploadedFile']) {
      expect(Object.keys(SCHEMA_FILES), file).toContain(file);
    }
  });

  it('limits and key grammar equal the contracts constants', () => {
    expect([PREFERENCE_KEYS_MAX, PREFERENCE_VALUE_MAX_BYTES, PREFERENCE_REQUEST_MAX_BYTES, PEOPLE_LOOKUP_MAX]).toEqual([C_KEYS, C_VALUE, C_REQ, C_PEOPLE_MAX]);
    expect(PREFERENCE_KEY_SOURCE).toBe(PREFERENCE_KEY_PATTERN.source);
    expect(UPLOAD_FILE_MAX_BYTES).toBe(C_UPLOAD);
    expect(UPLOAD_FILE_MAX_BYTES_BY_PROFILE).toEqual(C_UPLOAD_BY_PROFILE);
    expect(UPLOAD_FILE_MAX_BYTES_BY_PROFILE).toEqual({ default: 33_554_432, 'data-file': 67_108_864, 'log-archive': 33_554_432 });
  });
});

describe('uploadedFileSchema', () => {
  const file = { id: 'f-1', name: 'a.batch.json', size: 2, mimeType: 'application/json' };
  it('accepts the stored-file shape and refuses a stray key, a missing key and a size over the limit', () => {
    expect(uploadedFileSchema.safeParse(file).success).toBe(true);
    expect(uploadedFileSchema.safeParse({ ...file, size: UPLOAD_FILE_MAX_BYTES }).success).toBe(true);
    expect(uploadedFileSchema.safeParse({ ...file, size: 67_108_865 }).success).toBe(false);
    expect(uploadedFileSchema.safeParse({ ...file, storageKey: 'x' }).success).toBe(false);
    for (const key of Object.keys(file)) expect(uploadedFileSchema.safeParse({ ...file, [key]: undefined }).success, key).toBe(false);
  });

  it('accepts a 64 MiB upload with an optional lowercase SHA-256', () => {
    const evidence = { ...file, size: 67_108_864 };
    expect(uploadedFileSchema.safeParse(evidence).success).toBe(true);
    expect(uploadedFileSchema.safeParse({ ...evidence, sha256: 'ab'.repeat(32) }).success).toBe(true);
    expect(uploadedFileSchema.safeParse({ ...evidence, sha256: 'AB'.repeat(32) }).success).toBe(false);
  });
});

describe('uploadedFileSchemaByProfile', () => {
  const MIB = 1024 * 1024;
  const file = { id: 'f-1', name: 'a', size: 2, mimeType: 'text/plain' };
  const hashed = { ...file, sha256: 'ab'.repeat(32) };
  const entry = { name: 'log.txt', order: 1, sha256: hashed.sha256, lineCount: 1, inflatedBytes: 10 };
  const archive = { ...hashed, archiveEntries: [entry] };
  const profiles = [
    ['default', defaultArtifact, hashed],
    ['data-file', dataFileArtifact, hashed],
    ['log-archive', logArchiveArtifact, archive],
  ] as const;
  type Profile = (typeof profiles)[number][0];
  const answers: [label: string, answer: object, accepting: Profile[]][] = [
    ['no hash', file, ['default']],
    ['hash', hashed, ['default', 'data-file']],
    ['hash and entries', archive, ['log-archive']],
    ['entries without a hash', { ...file, archiveEntries: [entry] }, []],
    ['upper-case hash', { ...hashed, sha256: 'AB'.repeat(32) }, []],
    ['short hash', { ...hashed, sha256: 'a'.repeat(63) }, []],
    ['empty entries', { ...hashed, archiveEntries: [] }, []],
    ['unsafe entry name', { ...hashed, archiveEntries: [{ ...entry, name: '../log.txt' }] }, []],
    ['40 MiB', { ...hashed, size: 40 * MIB }, ['data-file']],
  ];

  it('has one schema and one registered artifact for every upload profile', () => {
    expect(Object.keys(uploadedFileSchemaByProfile)).toEqual(Object.keys(UPLOAD_FILE_MAX_BYTES_BY_PROFILE));
    const registered = Object.entries(SCHEMA_FILES).filter(([, schema]) => (Object.values(uploadedFileSchemaByProfile) as unknown[]).includes(schema));
    expect(registered.map(([name]) => name)).toEqual(['uploadedFileDefault', 'uploadedFileDataFile', 'uploadedFileLogArchive']);
  });

  describe.each(profiles)('%s: schema and artifact', (profile, artifact, valid) => {
    const both = (answer: object) => ({ schema: uploadedFileSchemaByProfile[profile].safeParse(answer).success, artifact: matchesJsonSchema(artifact, answer) });

    it.each(answers)('agree on %s', (_label, answer, accepting) => {
      const accepted = accepting.includes(profile);
      expect(both(answer)).toEqual({ schema: accepted, artifact: accepted });
    });

    it('state the size range, every required key and no other key', () => {
      const cap = UPLOAD_FILE_MAX_BYTES_BY_PROFILE[profile];
      const accepted = { schema: true, artifact: true };
      const refused = { schema: false, artifact: false };
      expect(both({ ...valid, size: 0 })).toEqual(accepted);
      expect(both({ ...valid, size: cap })).toEqual(accepted);
      expect(both({ ...valid, extra: 1 })).toEqual(refused);
      for (const size of [-1, 1.5, cap + 1]) expect(both({ ...valid, size }), String(size)).toEqual(refused);
      for (const key of Object.keys(file)) {
        expect(both(Object.fromEntries(Object.entries(valid).filter(([name]) => name !== key))), key).toEqual(refused);
      }
    });
  });
});

describe('preferences', () => {
  it.each(['favorites', 'recents', 'lastScope', 'lang', 'motion', 'theme', 'chartKeys', 'columns:equipment.list'])('accepts key %s', (key) => {
    expect(preferenceKeySchema.safeParse(key).success).toBe(true);
  });

  it.each(['favorites:user-1', 'columns:', 'columns:a b', 'board:layout', 'userId'])('rejects key %s (no identity, no board payload)', (key) => {
    expect(preferenceKeySchema.safeParse(key).success).toBe(false);
  });

  it('accepts recursive JSON values and null; rejects non-finite numbers', () => {
    const deep = { a: [1, 'x', null, { b: [true, { c: 'd' }] }] };
    expect(jsonValueSchema.safeParse(deep).success).toBe(true);
    expect(preferencesPatchSchema.safeParse({ set: { favorites: deep, lang: null } }).success).toBe(true);
    expect(jsonValueSchema.safeParse(Number.NaN).success).toBe(false);
    expect(jsonValueSchema.safeParse(undefined).success).toBe(false);
  });

  it('JSON depth is at most 32 like the mock and ADR-0098: 32 passes, 33 and a very deep input are rejected without throwing', () => {
    const nest = (levels: number): JsonValue => {
      let value: JsonValue = 'leaf';
      for (let i = 0; i < levels; i += 1) value = [value];
      return value;
    };
    expect(jsonValueSchema.safeParse(nest(32)).success).toBe(true);
    expect(jsonValueSchema.safeParse(nest(33)).success).toBe(false);
    expect(preferencesPatchSchema.safeParse({ set: { favorites: nest(32) } }).success).toBe(true);
    expect(preferencesPatchSchema.safeParse({ set: { favorites: nest(33) } }).success).toBe(false);
    expect(preferencesImportSchema.safeParse({ values: { favorites: nest(33) } }).success).toBe(false);
    expect(preferencesSnapshotSchema.safeParse({ values: { favorites: nest(33) }, importedAt: null }).success).toBe(false);
    const object32: JsonValue = Array.from({ length: 32 }).reduce<JsonValue>((value) => ({ k: value }), 'leaf');
    expect(jsonValueSchema.safeParse(object32).success).toBe(true);
    expect(jsonValueSchema.safeParse({ k: object32 }).success).toBe(false);
    for (const levels of [10_000, 200_000]) {
      const deep = nest(levels);
      expect(() => jsonValueSchema.safeParse(deep)).not.toThrow();
      expect(jsonValueSchema.safeParse(deep).success).toBe(false);
      expect(() => preferencesPatchSchema.safeParse({ set: { favorites: deep } })).not.toThrow();
      expect(preferencesPatchSchema.safeParse({ set: { favorites: deep } }).success).toBe(false);
    }
  });

  it('snapshot: values and importedAt are required, importedAt may be null', () => {
    expect(preferencesSnapshotSchema.safeParse({ values: {}, importedAt: null }).success).toBe(true);
    expect(preferencesSnapshotSchema.safeParse({ values: {}, importedAt: '2026-10-28T09:00:00Z' }).success).toBe(true);
    expect(preferencesSnapshotSchema.safeParse({ values: {} }).success).toBe(false);
    expect(preferencesSnapshotSchema.safeParse({ importedAt: null }).success).toBe(false);
  });

  it('snapshot accepts unknown keys from later versions while keeping size limits; patch and import refuse them', () => {
    const withLaterKey = { values: { laterKey: { v: 2 } }, importedAt: null };
    expect(preferencesSnapshotSchema.safeParse(withLaterKey).success).toBe(true);
    expect(matchesJsonSchema(preferencesSnapshotArtifact, withLaterKey)).toBe(true);
    expect(preferencesPatchSchema.safeParse({ set: { laterKey: 1 } }).success).toBe(false);
    expect(preferencesImportSchema.safeParse({ values: { laterKey: 1 } }).success).toBe(false);
    expect(
      preferencesSnapshotSchema.safeParse({
        values: { laterKey: 'x'.repeat(PREFERENCE_VALUE_MAX_BYTES) },
        importedAt: null,
      }).success,
    ).toBe(false);
  });

  it('patch: set, remove, both, neither are shapes; overlapping keys are rejected at runtime', () => {
    expect(preferencesPatchSchema.safeParse({}).success).toBe(true);
    expect(preferencesPatchSchema.safeParse({ set: { lang: 'ko' }, remove: ['recents'] }).success).toBe(true);
    expect(preferencesPatchSchema.safeParse({ set: { lang: 'ko' }, remove: ['lang'] }).success).toBe(false);
    expect(preferencesPatchSchema.safeParse({ remove: ['lang', 'lang'] }).success).toBe(false);
  });

  it.each([
    ['userId', { userId: 'u2', set: {} }],
    ['actor', { set: {}, actor: 'u2' }],
  ])('patch rejects an unknown identity key %s, and so does the artifact', (_name, body) => {
    expect(preferencesPatchSchema.safeParse(body).success).toBe(false);
    expect(toJsonSchema(preferencesPatchSchema)).toMatchObject({ additionalProperties: false });
  });

  it('import rejects identity keys and an oversized value or request', () => {
    expect(preferencesImportSchema.safeParse({ values: { lang: 'ko' } }).success).toBe(true);
    expect(preferencesImportSchema.safeParse({ values: {}, userId: 'u2' }).success).toBe(false);
    expect(preferencesImportSchema.safeParse({ values: { favorites: 'x'.repeat(PREFERENCE_VALUE_MAX_BYTES) } }).success).toBe(false);
    const many = Object.fromEntries(Array.from({ length: PREFERENCE_KEYS_MAX + 1 }, (_, i) => [`columns:k${i}`, 1]));
    expect(preferencesImportSchema.safeParse({ values: many }).success).toBe(false);
  });

  it('patch: set and remove together hold at most PREFERENCE_KEYS_MAX keys; the size message is the one the server maps to too_large', () => {
    const keys = (n: number, p: string) => Array.from({ length: n }, (_, i) => `columns:${p}${i}`);
    const set = (n: number) => Object.fromEntries(keys(n, 's').map((k) => [k, 1]));
    expect(preferencesPatchSchema.safeParse({ set: set(100), remove: keys(100, 'r') }).success).toBe(true);
    expect(preferencesPatchSchema.safeParse({ remove: keys(PREFERENCE_KEYS_MAX, 'r') }).success).toBe(true);
    const over = preferencesPatchSchema.safeParse({ set: set(1), remove: keys(PREFERENCE_KEYS_MAX, 'r') });
    expect(over.success).toBe(false);
    expect(over.error?.issues.map((issue) => issue.message)).toEqual([`at most ${PREFERENCE_KEYS_MAX} keys`]);
    expect(preferencesPatchSchema.safeParse({ set: set(100), remove: keys(101, 'r') }).success).toBe(false);
  });

  it('the artifact carries the representable constraints', () => {
    const patch = toJsonSchema(preferencesPatchSchema) as { properties: Record<string, Record<string, unknown>> };
    expect(patch.properties['remove']).toMatchObject({ type: 'array', uniqueItems: true });
    expect(patch.properties['set']).toMatchObject({ type: 'object', maxProperties: PREFERENCE_KEYS_MAX, propertyNames: { pattern: PREFERENCE_KEY_SOURCE } });
  });
});

describe('people lookup', () => {
  it('takes explicit distinct opaque ids up to the cap and returns only GroupMember fields', () => {
    expect(peopleLookupRequestSchema.safeParse({ ids: ['u1', 'u2'] }).success).toBe(true);
    expect(peopleLookupRequestSchema.safeParse({ ids: ['u1', 'u1'] }).success).toBe(false);
    expect(peopleLookupRequestSchema.safeParse({ ids: [''] }).success).toBe(false);
    expect(peopleLookupRequestSchema.safeParse({ ids: Array.from({ length: PEOPLE_LOOKUP_MAX + 1 }, (_, i) => `u${i}`) }).success).toBe(false);
    expect(peopleLookupRequestSchema.safeParse({ ids: [], query: 'kim' }).success).toBe(false);
    const member = { userId: 'u1', displayName: 'Kim', affiliation: 'Fab A' };
    expect(peopleLookupResponseSchema.safeParse({ items: [member] }).success).toBe(true);
    expect(peopleLookupResponseSchema.safeParse({ items: [{ ...member, role: 'admin' }] }).success).toBe(false);
  });
});

describe('notices', () => {
  it('Notice requires every field; scopeId is nullable', () => {
    expect(noticeSchema.safeParse(notice).success).toBe(true);
    expect(noticeSchema.safeParse({ ...notice, scopeId: 'MEM' }).success).toBe(true);
    for (const key of Object.keys(notice)) expect(noticeSchema.safeParse({ ...notice, [key]: undefined }).success, key).toBe(false);
    expect(noticeSchema.safeParse({ ...notice, until: '2026-10-30' }).success).toBe(false);
  });

  it('create rejects a supplied id, author, time or version; update needs id and expectedVersion', () => {
    const create = { ...draft, idempotencyKey: 'k1' };
    expect(createNoticeInputSchema.safeParse(create).success).toBe(true);
    for (const extra of [{ id: 'N-1' }, { author: 'u1' }, { createdAt: '2026-10-28T00:00:00Z' }, { version: 'v1' }]) {
      expect(createNoticeInputSchema.safeParse({ ...create, ...extra }).success).toBe(false);
    }
    const update = { ...create, id: 'N-1', expectedVersion: 'v1' };
    expect(updateNoticeInputSchema.safeParse(update).success).toBe(true);
    expect(updateNoticeInputSchema.safeParse(create).success).toBe(false);
    expect(updateNoticeInputSchema.safeParse({ ...update, author: 'u1' }).success).toBe(false);
    expect(saveNoticeInputSchema.safeParse(create).success).toBe(true);
    expect(saveNoticeInputSchema.safeParse(update).success).toBe(true);
    expect(saveNoticeInputSchema.safeParse({ ...create, id: 'N-1' }).success).toBe(false);
  });

  it('delete needs id, expectedVersion and idempotencyKey', () => {
    expect(deleteNoticeInputSchema.safeParse({ id: 'N-1', expectedVersion: 'v1', idempotencyKey: 'k' }).success).toBe(true);
    expect(deleteNoticeInputSchema.safeParse({ id: 'N-1', idempotencyKey: 'k' }).success).toBe(false);
    expect(deleteNoticeInputSchema.safeParse({ id: 'N-1', expectedVersion: 'v1', idempotencyKey: 'k', author: 'u' }).success).toBe(false);
  });

  it('restore takes the same three fields as delete and nothing else', () => {
    expect(restoreNoticeInputSchema.safeParse({ id: 'N-1', expectedVersion: 'v2', idempotencyKey: 'k' }).success).toBe(true);
    for (const body of [{ id: 'N-1', idempotencyKey: 'k' }, { id: 'N-1', expectedVersion: 'v2', idempotencyKey: 'k', title: { ko: 'x', en: 'x' } }]) {
      expect(restoreNoticeInputSchema.safeParse(body).success).toBe(false);
    }
  });

  it('artifacts forbid unknown identity keys', () => {
    for (const schema of [noticeSchema, createNoticeInputSchema, updateNoticeInputSchema, deleteNoticeInputSchema]) {
      expect(toJsonSchema(schema)).toMatchObject({ additionalProperties: false });
    }
  });
});


describe('log archive inspection parity', () => {
  const entry = { name: 'log.txt', order: 1, sha256: 'a'.repeat(64), lineCount: 1, inflatedBytes: 10 };
  const archive = { id: 'upload', name: 'hour.zip', size: C_UPLOAD_BY_PROFILE['log-archive'], mimeType: 'application/zip', sha256: entry.sha256, archiveEntries: [entry] };

  it('emits the shared name restrictions in both archive artifacts', () => {
    type EntriesJson = { items: { properties: { name: { pattern: string } } } };
    const inspection = toJsonSchema(logArchiveInspectionSchema) as { anyOf: [{ properties: { entries: EntriesJson } }] };
    const receipt = toJsonSchema(uploadedFileSchema) as { properties: { archiveEntries: EntriesJson } };
    const patterns = [
      inspection.anyOf[0].properties.entries.items.properties.name.pattern,
      receipt.properties.archiveEntries.items.properties.name.pattern,
    ];
    for (const pattern of patterns) {
      expect(pattern).toEqual(expect.any(String));
      const regexp = new RegExp(pattern, 'u');
      for (const [name, safe] of [
        ['logs/한글 #%.txt', true], ['logs/.../log.txt', true], ['logs//log.txt', true],
        ['/log.txt', false], ['C:log.txt', false], ['logs\\log.txt', false],
        ['../log.txt', false], ['logs/./log.txt', false], ['logs//..', false],
        ['log.txt\n', false], ['log\u0000.txt', false], ['log\u007f.txt', false], ['log\u009f.txt', false],
      ] as const) {
        expect(regexp.test(name), name).toBe(safe);
        expect(isLogArchiveEntries([{ ...entry, name }]), name).toBe(safe);
      }
    }
  });

  it.each([
    ['unsafe path', [{ ...entry, name: '../log.txt' }]],
    ['aggregate inflated cap', Array.from({ length: 17 }, (_, index) => ({
      ...entry, name: `${index}.txt`, order: index + 1, inflatedBytes: LOG_ARCHIVE_ENTRY_MAX_BYTES,
    }))],
  ] as const)('matches the HTTP entry policy for %s', (_label, entries) => {
    expect(isLogArchiveEntries(entries)).toBe(false);
    expect(logArchiveInspectionSchema.safeParse({ ok: true, entries }).success).toBe(false);
    expect(uploadedFileSchema.safeParse({ ...archive, archiveEntries: entries }).success).toBe(false);
  });

  it.each([
    ['missing stored digest', { sha256: undefined }],
    ['compressed archive cap', { size: C_UPLOAD_BY_PROFILE['log-archive'] + 1 }],
  ] as const)('refuses an archive receipt with %s', (_label, changes) => {
    expect(uploadedFileSchema.safeParse(archive).success).toBe(true);
    expect(uploadedFileSchema.safeParse({ ...archive, ...changes }).success).toBe(false);
  });

  it('pins inspection bounds and refusal codes to the archive intake policy', () => {
    const entry = { name: 'a'.repeat(LOG_ARCHIVE_ENTRY_NAME_MAX), order: 1, sha256: 'a'.repeat(64), lineCount: 1, inflatedBytes: LOG_ARCHIVE_ENTRY_MAX_BYTES };
    const entries = Array.from({ length: LOG_ARCHIVE_MAX_ENTRIES }, (_, index) => ({
      ...entry, name: `${index}.txt`, order: index + 1, inflatedBytes: index,
      lineCount: index > 0 ? 1 : 0,
    }));
    const parsed = logArchiveInspectionSchema.parse({ ok: true, entries });
    expectTypeOf(parsed).toEqualTypeOf<LogArchiveInspection>();
    expect(parsed).toEqual({ ok: true, entries });
    const result = (changes: Partial<typeof entry>) => logArchiveInspectionSchema.safeParse({ ok: true, entries: [{ ...entry, ...changes }] });
    expect(result({}).success).toBe(true);
    expect(result({ name: entry.name + 'a' }).success).toBe(false);
    expect(result({ inflatedBytes: entry.inflatedBytes + 1 }).success).toBe(false);
    expect(logArchiveInspectionSchema.safeParse({ ok: true, entries: [...entries, { ...entry, order: entries.length + 1 }] }).success).toBe(false);
    expect(logArchiveInspectionSchema.options[1].shape.reason.options).toEqual([...LOG_ARCHIVE_REFUSALS]);
  });
});
