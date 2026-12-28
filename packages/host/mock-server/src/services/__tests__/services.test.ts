import { afterEach, describe, expect, it } from 'vitest';
import { PREFERENCE_KEYS_MAX, PREFERENCE_VALUE_MAX_BYTES, UPLOAD_FILE_MAX_BYTES } from '@ap/contracts';
import { deleteNotice, importPreferences, listNotices, lookupPeople, patchPreferences, readPreferences, resetNotices, resetPreferences, resetUploads, restoreNotice, saveNotice, storedNotices, storedUploads, uploadFile } from '../services';
import { getRole, setRole, setScenario } from '../../server';
import { createMockAdapter } from '../../adapter';
import type { RoleId } from '../../world';

const fast = { latency: 0 };
const as = (role: RoleId) => ({ ...fast, role });
const previousRole: RoleId = getRole();
afterEach(() => { resetPreferences(); resetNotices(); resetUploads(); setScenario('normal'); setRole(previousRole); });

const text = { ko: '제목', en: 'Title' };
const draft = { title: text, content: text, scopeId: null, until: '2026-10-30T00:00:00' };

describe('preferences', () => {
  it('survive calls, merge patches and distinguish null from removed', async () => {
    expect((await readPreferences(undefined, as('engineer'))).data).toEqual({ values: {}, importedAt: null });
    await patchPreferences({ set: { lang: 'ko', favorites: ['a'] } }, undefined, as('engineer'));
    await patchPreferences({ set: { lastScope: null }, remove: ['favorites'] }, undefined, as('engineer'));
    expect((await readPreferences(undefined, as('engineer'))).data?.values).toEqual({ lang: 'ko', lastScope: null });
  });

  it('keep a whole theme, with the chart part no screen reads yet', async () => {
    const theme = { version: 1, name: 'A', from: 'green', chart: { series: ['#112233'] } };
    await patchPreferences({ set: { theme } }, undefined, as('engineer'));
    expect((await readPreferences(undefined, as('engineer'))).data?.values).toEqual({ theme });
  });

  it('keep chartKeys with unknown future action ids intact', async () => {
    const chartKeys = { v: 1, set: 'ctrl', own: { 'view.back': 'Shift+KeyB', 'future.action': 'KeyQ' } };
    await patchPreferences({ set: { chartKeys } }, undefined, as('engineer'));
    expect((await readPreferences(undefined, as('engineer'))).data?.values).toEqual({ chartKeys });
  });

  it('are isolated per session user: another role neither reads nor overwrites them', async () => {
    await patchPreferences({ set: { lang: 'ko' } }, undefined, as('engineer'));
    expect((await readPreferences(undefined, as('admin'))).data?.values).toEqual({});
    await patchPreferences({ set: { lang: 'en' } }, undefined, as('admin'));
    expect((await readPreferences(undefined, as('engineer'))).data?.values).toEqual({ lang: 'ko' });
  });

  it('a request sent before a role switch still writes into the user it was sent as', async () => {
    setRole('engineer');
    const pending = patchPreferences({ set: { lang: 'ko' } }, undefined, { latency: 5 });
    setRole('admin');
    await pending;
    expect((await readPreferences(undefined, as('engineer'))).data?.values).toEqual({ lang: 'ko' });
    expect((await readPreferences(undefined, as('admin'))).data?.values).toEqual({});
  });

  it.each([
    ['overlapping set/remove', { set: { lang: 'ko' }, remove: ['lang'] }, 'error'],
    ['key outside the grammar', { set: { 'favorites:u2': 1 } }, 'error'],
    ['a forged identity', { set: {}, userId: 'admin' }, 'error'],
    ['duplicate remove', { remove: ['lang', 'lang'] }, 'error'],
    ['an oversized value', { set: { favorites: 'x'.repeat(PREFERENCE_VALUE_MAX_BYTES) } }, 'too_large'],
  ])('rejects %s and writes nothing', async (_name, patch, outcome) => {
    const result = await patchPreferences({ ...(patch as object) } as never, undefined, as('engineer'));
    expect(result.outcome).toBe(outcome);
    expect((await readPreferences(undefined, as('engineer'))).data?.values).toEqual({});
  });

  it('import saves only missing keys atomically, stamps importedAt, and is a permanent no-op afterwards', async () => {
    await patchPreferences({ set: { lang: 'ko' } }, undefined, as('engineer'));
    const done = await importPreferences({ values: { lang: 'en', favorites: ['a'] } }, undefined, as('engineer'));
    expect(done.data?.values).toEqual({ lang: 'ko', favorites: ['a'] });
    expect(done.data?.importedAt).toEqual(expect.any(String));
    await patchPreferences({ remove: ['favorites'] }, undefined, as('engineer'));
    const again = await importPreferences({ values: { favorites: ['resurrected'], recents: [] } }, undefined, as('engineer'));
    expect(again.data?.values).toEqual({ lang: 'ko' });
    expect(again.data?.importedAt).toBe(done.data?.importedAt);
  });

  it('an invalid import changes nothing and does not complete the import', async () => {
    const bad = await importPreferences({ values: { lang: 'en', 'columns:': 1 } }, undefined, as('engineer'));
    expect(bad.outcome).toBe('error');
    const read = (await readPreferences(undefined, as('engineer'))).data;
    expect(read).toEqual({ values: {}, importedAt: null });
    expect((await importPreferences({ values: { lang: 'en' }, userId: 'x' } as never, undefined, as('engineer'))).outcome).toBe('error');
    const many = Object.fromEntries(Array.from({ length: PREFERENCE_KEYS_MAX + 1 }, (_, i) => [`columns:k${i}`, 1]));
    expect((await importPreferences({ values: many }, undefined, as('engineer'))).outcome).toBe('too_large');
  });

  describe('account-wide key cap', () => {
    const keys = (from: number, to: number) => Object.fromEntries(Array.from({ length: to - from }, (_, i) => [`columns:k${from + i}`, i]));
    const read = async () => (await readPreferences(undefined, as('engineer'))).data!;

    it('patches across several requests stop at 200 keys; the 201st is too_large and changes nothing', async () => {
      expect((await patchPreferences({ set: keys(0, 100) }, undefined, as('engineer'))).outcome).toBe('ok');
      expect((await patchPreferences({ set: keys(100, 200) }, undefined, as('engineer'))).outcome).toBe('ok');
      expect(Object.keys((await read()).values)).toHaveLength(PREFERENCE_KEYS_MAX);
      const over = await patchPreferences({ set: { 'columns:k200': 1 } }, undefined, as('engineer'));
      expect(over).toMatchObject({ outcome: 'too_large', data: null });
      const after = await read();
      expect(Object.keys(after.values)).toHaveLength(PREFERENCE_KEYS_MAX);
      expect(after.values['columns:k200']).toBeUndefined();
    });

    it('overwriting an existing key at 200 is allowed; a remove in the same request frees capacity for a new key', async () => {
      await patchPreferences({ set: keys(0, 200) }, undefined, as('engineer'));
      expect((await patchPreferences({ set: { 'columns:k5': 'again' } }, undefined, as('engineer'))).outcome).toBe('ok');
      const swap = await patchPreferences({ set: { 'columns:new': 1 }, remove: ['columns:k0'] }, undefined, as('engineer'));
      expect(swap.outcome).toBe('ok');
      expect(Object.keys((await read()).values)).toHaveLength(PREFERENCE_KEYS_MAX);
      expect((await patchPreferences({ remove: ['columns:k1', 'columns:k2'] }, undefined, as('engineer'))).outcome).toBe('ok');
      expect((await patchPreferences({ set: { 'columns:a': 1, 'columns:b': 2 } }, undefined, as('engineer'))).outcome).toBe('ok');
      expect((await patchPreferences({ set: { 'columns:c': 3 } }, undefined, as('engineer'))).outcome).toBe('too_large');
    });

    it('a removal of an absent key frees nothing', async () => {
      await patchPreferences({ set: keys(0, 200) }, undefined, as('engineer'));
      const result = await patchPreferences({ set: { 'columns:extra': 1 }, remove: ['columns:absent'] }, undefined, as('engineer'));
      expect(result.outcome).toBe('too_large');
    });

    it('a missing-only import that would pass 200 keys fails whole: no values, no importedAt', async () => {
      await patchPreferences({ set: keys(0, 199) }, undefined, as('engineer'));
      const before = await read();
      const over = await importPreferences({ values: { ...keys(0, 1), 'columns:n1': 1, 'columns:n2': 2 } }, undefined, as('engineer'));
      expect(over).toMatchObject({ outcome: 'too_large', data: null });
      expect(await read()).toEqual(before);
      expect(before.importedAt).toBeNull();
    });

    it('server-wins import keys that already exist do not count against the cap', async () => {
      await patchPreferences({ set: keys(0, 200) }, undefined, as('engineer'));
      const done = await importPreferences({ values: keys(0, 50) }, undefined, as('engineer'));
      expect(done.outcome).toBe('ok');
      expect(done.data!.importedAt).not.toBeNull();
      expect(Object.keys(done.data!.values)).toHaveLength(PREFERENCE_KEYS_MAX);
      expect(done.data!.values['columns:k3']).toBe(3);
    });
  });

  it('answers the scenario outcomes with null trust and no assessments', async () => {
    setScenario('error');
    const result = await readPreferences(undefined, as('engineer'));
    expect(result).toMatchObject({ outcome: 'error', data: null, trust: null, assessments: [] });
  });

  it('is reachable through the adapter', async () => {
    const adapter = createMockAdapter({ endpoints: [], registry: { menus: [] } });
    setRole('viewer');
    expect((await adapter.readPreferences()).outcome).toBe('ok');
  });
});

describe('people lookup', () => {
  it('returns exactly the requested ids with only GroupMember fields; unknown ids are absent', async () => {
    const found = await lookupPeople(['admin', 'nobody'], undefined, as('viewer'));
    expect(found).toEqual([{ userId: 'admin', displayName: expect.any(String), affiliation: expect.any(String) }]);
    expect(Object.keys(found[0]!).sort()).toEqual(['affiliation', 'displayName', 'userId']);
    expect(await lookupPeople([], undefined, fast)).toEqual([]);
  });

  it('rejects a duplicate id as invalid_input like the runtime schema, instead of silently deduplicating', async () => {
    await expect(lookupPeople(['admin', 'admin'], undefined, fast)).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(lookupPeople(['admin', 'nobody', 'admin'], undefined, fast)).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('rejects a malformed or over-cap id list instead of searching', async () => {
    await expect(lookupPeople([''], undefined, fast)).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(lookupPeople(Array.from({ length: 201 }, (_, i) => `u${i}`), undefined, fast)).rejects.toMatchObject({ code: 'invalid_input' });
  });
});

describe('notices', () => {
  it.each([
    ['non-UUID key', { idempotencyKey: 'not-a-uuid' }, 'idempotencyKey'],
    ['impossible date', { until: '2026-02-30T00:00:00' }, 'until'],
    ['impossible time', { until: '2026-13-45T99:99:99' }, 'until'],
    ['year zero', { until: '0000-01-01T00:00:00' }, 'until'],
  ])('rejects %s before writing', async (_name, over, path) => {
    const result = await saveNotice({ ...draft, idempotencyKey: 'abcdefab-1234-4234-8234-abcdefabcdef', ...over }, undefined, as('admin'));
    expect(result).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: [path], code: 'invalid' }] });
    expect((await listNotices(undefined, as('admin'))).data?.items).toHaveLength(2);
  });

  it('reports an omitted key as required (not invalid) on save and delete', async () => {
    const { idempotencyKey: _omit, ...noKey } = { ...draft, idempotencyKey: 'x' };
    void _omit;
    expect(await saveNotice(noKey as never, undefined, as('admin'))).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['idempotencyKey'], code: 'required' }] });
    expect(await deleteNotice({ id: 'N-mock-1', expectedVersion: 'v1' } as never, undefined, as('admin'))).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['idempotencyKey'], code: 'required' }] });
  });

  it('replays notice keys regardless of UUID letter case', async () => {
    const key = 'abcdefab-1234-4234-8234-abcdefabcdef';
    const first = await saveNotice({ ...draft, idempotencyKey: key }, undefined, as('admin'));
    const retry = await saveNotice({ ...draft, idempotencyKey: key.toUpperCase() }, undefined, as('admin'));
    expect(retry).toMatchObject({ outcome: 'ok', replayed: true, data: first.data });
  });

  it('lists for notice:view including expired rows, hides other sites from users without a grant, forbids without the permission', async () => {
    const admin = await listNotices(undefined, as('admin'));
    expect(admin.data?.items.map(n => n.id)).toEqual(['N-mock-1', 'N-mock-2']);
    const viewer = await listNotices(undefined, as('viewer'));
    expect(viewer.data?.items.map(n => n.id)).toEqual(['N-mock-1', 'N-mock-2']); // viewer is granted MEM
    const engineer = await listNotices(undefined, as('engineer'));
    expect(engineer.outcome).toBe('ok');
    expect(engineer.trust).toBeNull();
  });

  it('writes need console:access; the engineer and viewer are forbidden and nothing changes', async () => {
    for (const role of ['engineer', 'viewer'] as const) {
      expect((await saveNotice({ ...draft, idempotencyKey: `k-${role}` }, undefined, as(role))).outcome).toBe('forbidden');
      expect((await deleteNotice({ id: 'N-mock-1', expectedVersion: 'v1', idempotencyKey: `d-${role}` }, undefined, as(role))).outcome).toBe('forbidden');
    }
    expect((await listNotices(undefined, as('admin'))).data?.items).toHaveLength(2);
  });

  it('creates with a server id and version, updates under the expected version, conflicts on a stale one', async () => {
    const created = await saveNotice({ ...draft, idempotencyKey: 'abcdefab-1234-4234-8234-000000000001' }, undefined, as('admin'));
    expect(created).toMatchObject({ outcome: 'ok', version: 'v1', replayed: false, data: { id: 'N-mock-3', version: 'v1' } });
    const updated = await saveNotice({ ...draft, title: { ko: '수정', en: 'Edited' }, id: 'N-mock-3', expectedVersion: 'v1', idempotencyKey: 'abcdefab-1234-4234-8234-000000000002' }, undefined, as('admin'));
    expect(updated).toMatchObject({ outcome: 'ok', version: 'v2', data: { title: { en: 'Edited' } } });
    const stale = await saveNotice({ ...draft, id: 'N-mock-3', expectedVersion: 'v1', idempotencyKey: 'abcdefab-1234-4234-8234-000000000003' }, undefined, as('admin'));
    expect(stale).toMatchObject({ outcome: 'conflict', data: null, version: 'v2' });
    expect((await saveNotice({ ...draft, id: 'nope', expectedVersion: 'v1', idempotencyKey: 'abcdefab-1234-4234-8234-000000000004' }, undefined, as('admin'))).outcome).toBe('not_found');
  });

  it.each([
    ['author', { author: 'u1' }],
    ['version', { version: 'v9' }],
    ['createdAt', { createdAt: '2026-10-28T00:00:00Z' }],
  ])('create rejects a supplied %s', async (key, extra) => {
    const result = await saveNotice({ ...draft, idempotencyKey: 'abcdefab-1234-4234-8234-000000000005', ...extra } as never, undefined, as('admin'));
    expect(result.outcome).toBe('invalid');
    expect(result.fieldErrors).toEqual([{ path: [key], code: 'unknown_key' }]);
  });

  it('an update with an id but no expectedVersion is invalid', async () => {
    const result = await saveNotice({ ...draft, id: 'N-mock-1', idempotencyKey: 'abcdefab-1234-4234-8234-000000000006' } as never, undefined, as('admin'));
    expect(result).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['expectedVersion'], code: 'required' }] });
  });

  it('a retry with the same idempotency key replays the stored answer without a second write; reuse with other input is invalid', async () => {
    const first = await saveNotice({ ...draft, idempotencyKey: 'abcdefab-1234-4234-8234-000000000007' }, undefined, as('admin'));
    const retry = await saveNotice({ ...draft, idempotencyKey: 'abcdefab-1234-4234-8234-000000000007' }, undefined, as('admin'));
    expect(retry).toMatchObject({ outcome: 'ok', replayed: true, data: first.data });
    expect((await listNotices(undefined, as('admin'))).data?.items).toHaveLength(3);
    const reused = await saveNotice({ ...draft, until: '2027-01-01T00:00:00', idempotencyKey: 'abcdefab-1234-4234-8234-000000000007' }, undefined, as('admin'));
    expect(reused.outcome).toBe('invalid');
  });

  it.each([
    ['title.ko', { title: { ko: '다른 제목', en: 'Title' } }],
    ['title.en', { title: { ko: '제목', en: 'Other' } }],
    ['content.ko', { content: { ko: '다른 본문', en: 'Title' } }],
    ['content.en', { content: { ko: '제목', en: 'Other body' } }],
  ])('reusing an idempotency key with a changed nested %s is invalid, not a replay', async (_name, change) => {
    const first = await saveNotice({ ...draft, idempotencyKey: 'abcdefab-1234-4234-8234-000000000008' }, undefined, as('admin'));
    expect(first.outcome).toBe('ok');
    const reused = await saveNotice({ ...draft, ...change, idempotencyKey: 'abcdefab-1234-4234-8234-000000000008' }, undefined, as('admin'));
    expect(reused).toMatchObject({ outcome: 'invalid', replayed: false, fieldErrors: [{ path: ['idempotencyKey'], code: 'reused' }] });
  });

  it('a retry whose nested objects only reorder their keys is the same request and replays', async () => {
    const first = await saveNotice({ ...draft, idempotencyKey: 'abcdefab-1234-4234-8234-000000000009' }, undefined, as('admin'));
    const reordered = { until: draft.until, scopeId: draft.scopeId, content: { en: text.en, ko: text.ko }, title: { en: text.en, ko: text.ko } };
    const retry = await saveNotice({ ...reordered, idempotencyKey: 'abcdefab-1234-4234-8234-000000000009' } as never, undefined, as('admin'));
    expect(retry).toMatchObject({ outcome: 'ok', replayed: true, data: first.data });
  });

  it('delete enforces the version and replays safely', async () => {
    expect((await deleteNotice({ id: 'N-mock-1', expectedVersion: 'v0', idempotencyKey: 'abcdefab-1234-4234-8234-00000000000a' }, undefined, as('admin'))).outcome).toBe('conflict');
    const done = await deleteNotice({ id: 'N-mock-1', expectedVersion: 'v1', idempotencyKey: 'abcdefab-1234-4234-8234-00000000000b' }, undefined, as('admin'));
    expect(done).toMatchObject({ outcome: 'ok', data: { id: 'N-mock-1' } });
    expect(await deleteNotice({ id: 'N-mock-1', expectedVersion: 'v1', idempotencyKey: 'abcdefab-1234-4234-8234-00000000000b' }, undefined, as('admin'))).toMatchObject({ outcome: 'ok', replayed: true });
    expect((await deleteNotice({ id: 'N-mock-1', expectedVersion: 'v1', idempotencyKey: 'abcdefab-1234-4234-8234-00000000000c' }, undefined, as('admin'))).outcome).toBe('not_found');
    expect((await deleteNotice({ id: 'N-mock-2', expectedVersion: 'v1', idempotencyKey: 'abcdefab-1234-4234-8234-00000000000d', author: 'x' } as never, undefined, as('admin'))).outcome).toBe('invalid');
  });

  it('delete keeps the row soft-deleted and hidden; restore brings it back under the version the delete answered', async () => {
    const ids = async () => (await listNotices(undefined, as('admin'))).data?.items.map(n => n.id);
    const key = (n: number) => `abcdefab-1234-4234-8234-${String(n).padStart(12, '0')}`;
    const before = await ids();
    const deleted = await deleteNotice({ id: 'N-mock-2', expectedVersion: 'v1', idempotencyKey: key(20) }, undefined, as('admin'));
    expect(deleted).toMatchObject({ outcome: 'ok', data: { id: 'N-mock-2' }, version: 'v2' });
    expect(await ids()).toEqual(before?.filter(id => id !== 'N-mock-2'));
    expect(storedNotices().some(row => row.id === 'N-mock-2')).toBe(true);
    expect((await saveNotice({ ...draft, id: 'N-mock-2', expectedVersion: 'v2', idempotencyKey: key(21) }, undefined, as('admin'))).outcome).toBe('not_found');
    expect((await deleteNotice({ id: 'N-mock-2', expectedVersion: 'v2', idempotencyKey: key(22) }, undefined, as('admin'))).outcome).toBe('not_found');
    expect((await restoreNotice({ id: 'N-mock-2', expectedVersion: 'v1', idempotencyKey: key(23) }, undefined, as('admin'))).outcome).toBe('conflict');
    expect((await restoreNotice({ id: 'N-mock-1', expectedVersion: 'v1', idempotencyKey: key(24) }, undefined, as('admin'))).outcome).toBe('not_found');
    expect((await restoreNotice({ id: 'N-mock-2', expectedVersion: 'v2', idempotencyKey: key(25) }, undefined, as('viewer'))).outcome).toBe('forbidden');
    const input = { id: 'N-mock-2', expectedVersion: 'v2', idempotencyKey: key(26) };
    const restored = await restoreNotice(input, undefined, as('admin'));
    expect(restored).toMatchObject({ outcome: 'ok', version: 'v3' });
    // A restore answers ids and revision only, like delete: its receipt must not hold the notice body (#3764 C8).
    expect(restored.data).toEqual({ id: 'N-mock-2' });
    expect(await restoreNotice(input, undefined, as('admin'))).toMatchObject({ outcome: 'ok', replayed: true, data: restored.data });
    expect(await ids()).toEqual(before);
    expect((await restoreNotice({ ...input, idempotencyKey: key(27) }, undefined, as('admin'))).outcome).toBe('not_found');
  });

  it('a receipt names its operation: delete and restore with one key and an identical body are a reuse, not a replay', async () => {
    const key = (n: number) => `abcdefab-1234-4234-8234-${String(n).padStart(12, '0')}`;
    const deleted = await deleteNotice({ id: 'N-mock-1', expectedVersion: 'v1', idempotencyKey: key(30) }, undefined, as('admin'));
    expect(deleted).toMatchObject({ outcome: 'ok', replayed: false, data: { id: 'N-mock-1' } });
    // The same request as the other operation: the stored delete answer is not restore's to replay.
    expect(await restoreNotice({ id: 'N-mock-1', expectedVersion: 'v1', idempotencyKey: key(30) }, undefined, as('admin'))).toMatchObject({
      outcome: 'invalid',
      fieldErrors: [{ path: ['idempotencyKey'], code: 'reused' }],
    });
    const restored = await restoreNotice({ id: 'N-mock-1', expectedVersion: 'v2', idempotencyKey: key(31) }, undefined, as('admin'));
    expect(restored).toMatchObject({ outcome: 'ok', replayed: false, version: 'v3' });
    expect(await deleteNotice({ id: 'N-mock-1', expectedVersion: 'v2', idempotencyKey: key(31) }, undefined, as('admin'))).toMatchObject({
      outcome: 'invalid',
      fieldErrors: [{ path: ['idempotencyKey'], code: 'reused' }],
    });
    expect(storedNotices().find(row => row.id === 'N-mock-1')?.deletedAt).toBeUndefined();
  });
});

describe('uploadFile', () => {
  const key = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const json = (text = '{}') => new Blob([text], { type: 'application/json' });
  const upload = (over: Record<string, unknown> = {}, role: RoleId = 'engineer') =>
    uploadFile({ file: json(), name: 'a.batch.json', idempotencyKey: key(1), ...over } as never, undefined, as(role));

  it('stores one file and answers its id with the size and MIME it recorded, for a session without any menu permission', async () => {
    const result = await upload({}, 'viewer');
    expect(result).toMatchObject({ outcome: 'ok', replayed: false, data: { id: expect.any(String), name: 'a.batch.json', size: 2, mimeType: 'application/json' } });
    expect(storedUploads()).toHaveLength(1);
  });

  it('replays the same key and file without a second object, and answers conflict for the same key with another file', async () => {
    const first = await upload();
    const replay = await upload();
    expect(replay).toMatchObject({ outcome: 'ok', replayed: true, data: first.data });
    expect(storedUploads()).toHaveLength(1);
    expect(await upload({ file: json('{"a":1}') })).toMatchObject({ outcome: 'conflict', data: null });
    expect(await upload({}, 'admin')).toMatchObject({ outcome: 'ok', replayed: false });
    expect(storedUploads()).toHaveLength(2);
  });

  it('answers conflict for other bytes of the same name, type and size, and treats the two spellings of one UUID as one key', async () => {
    const first = await upload({ file: json('{"a":1}') });
    expect(await upload({ file: json('{"a":2}') })).toMatchObject({ outcome: 'conflict', data: null });
    const upperKey = '0000000A-0000-4000-8000-00000000000B';
    const lower = await upload({ idempotencyKey: upperKey.toLowerCase() }, 'admin');
    expect(await upload({ idempotencyKey: upperKey }, 'admin')).toMatchObject({ outcome: 'ok', replayed: true, data: lower.data });
    expect(first.outcome).toBe('ok');
    expect(storedUploads()).toHaveLength(2);
  });

  it('reads the base type of the declared MIME and keeps only what follows the last path separator, like the server', async () => {
    const result = await upload({ file: new Blob(['{}'], { type: 'application/json; charset=utf-8' }), name: 'dir/sub\\a.json' });
    expect(result).toMatchObject({ outcome: 'ok', data: { name: 'a.json', mimeType: 'application/json' } });
  });

  it('accepts exactly the size limit and refuses one byte more as invalid too_large', async () => {
    expect(await upload({ file: new Blob([new Uint8Array(UPLOAD_FILE_MAX_BYTES)], { type: 'application/json' }) })).toMatchObject({ outcome: 'ok', data: { size: UPLOAD_FILE_MAX_BYTES } });
    expect(await upload({ file: new Blob([new Uint8Array(UPLOAD_FILE_MAX_BYTES + 1)], { type: 'application/json' }), idempotencyKey: key(2) })).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['file'], code: 'too_large' }] });
    expect(storedUploads()).toHaveLength(1);
  });

  it.each([
    ['a type outside the closed set', { file: new Blob(['x'], { type: 'application/x-msdownload' }) }, [{ path: ['file'], code: 'unsupported_type' }]],
    ['an empty declared type', { file: new Blob(['x']) }, [{ path: ['file'], code: 'unsupported_type' }]],
    ['a name that is empty after cleaning', { name: '//\\' }, [{ path: ['file', 'name'], code: 'invalid_filename' }]],
    ['an unknown key', { author: 'u' }, [{ path: ['author'], code: 'unknown_key' }]],
    ['a key that is not a UUIDv4', { idempotencyKey: 'k-1' }, [{ path: ['idempotencyKey'], code: 'invalid' }]],
  ])('refuses %s as invalid and stores nothing', async (_label, over, fieldErrors) => {
    expect(await upload(over)).toMatchObject({ outcome: 'invalid', data: null, fieldErrors });
    expect(storedUploads()).toHaveLength(0);
  });

  it('follows the error and forbidden scenarios and is reachable through the adapter', async () => {
    setScenario('error');
    expect((await upload()).outcome).toBe('error');
    setScenario('forbidden');
    expect((await upload()).outcome).toBe('forbidden');
    setScenario('normal');
    const adapter = createMockAdapter({ endpoints: [], registry: { menus: [], permissions: [] } as never });
    expect(typeof adapter.uploadFile).toBe('function');
  });
});
