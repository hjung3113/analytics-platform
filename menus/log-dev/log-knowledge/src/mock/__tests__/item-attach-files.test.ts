// `logKnowledge.itemAttachFiles` in the mock (#3808 f): the server's link rules the mock can see, and the activity
// attachment entry the server's `itemActivity` returns for a linked file.
import { beforeEach, describe, expect, it } from 'vitest';
import { KERNEL_PERMISSIONS, groupId, type MenuMeta } from '@ap/contracts';
import { createMockAdapter, setRole } from '@ap/mock-server';
import { CATALOG_MANAGE_PERMISSION, ITEM_PUBLISH_PERMISSION, SPEC_PUBLISH_PERMISSION } from '../../endpoints';
import { logKnowledgeActionsMock, logKnowledgeMock, resetCatalog, resetItems } from '../index';
import { itemById } from '../items';

type Row = Record<string, unknown>;
const ITEM = `00000005-0000-4000-8000-${(1).toString(16).padStart(12, '0')}`;
const ARCHIVED = `00000005-0000-4000-8000-${(3).toString(16).padStart(12, '0')}`;
const menu = (id: string, permission = 'platform:view') => ({
  id, group: groupId('logKnowledge'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path: `/${id}`, permission, requiresScope: false,
  context: {}, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
}) as unknown as MenuMeta;
const adapter = () => createMockAdapter({
  endpoints: logKnowledgeMock, actions: logKnowledgeActionsMock,
  registry: { menus: [menu('log-knowledge-catalog', CATALOG_MANAGE_PERMISSION), menu('log-knowledge-models'), menu('log-knowledge-items'), menu('log-knowledge-search'), menu('home')] },
  permissions: [...KERNEL_PERMISSIONS, CATALOG_MANAGE_PERMISSION, ITEM_PUBLISH_PERMISSION, SPEC_PUBLISH_PERMISSION],
});
let keySeq = 0;
const key = () => `7a1c2e30-5b4d-4e6f-8a9b-${(++keySeq).toString(16).padStart(12, '0')}`;
type Adapter = ReturnType<typeof adapter>;
const attach = (a: Adapter, input: Row) => a.menuAction({ action: 'logKnowledge.itemAttachFiles', context: {}, input, idempotencyKey: key() });
const upload = async (a: Adapter, name: string, profile?: 'data-file') => {
  const stored = await a.uploadFile!({ file: new Blob(['run,step\n1,PM\n'], { type: 'text/plain' }), name, idempotencyKey: key(), ...(profile && { profile }) });
  expect(stored.outcome).toBe('ok');
  return stored.data!.id;
};
const activity = (a: Adapter, params: Row = {}) =>
  a.menuQuery({ endpoint: 'logKnowledge.itemActivity', context: {}, params: { itemId: ITEM, ...params } });

beforeEach(() => { resetCatalog(); resetItems(); setRole('admin'); });

describe('logKnowledge.itemAttachFiles (mock)', () => {
  it('links the caller’s data-file uploads, keeps the Item version, and shows them under 첨부 and 전체', async () => {
    const a = adapter();
    const first = await upload(a, 'rows-0412.csv', 'data-file');
    const second = await upload(a, 'trace.log', 'data-file');
    expect(await attach(a, { id: ITEM, attachmentIds: [first, second] })).toMatchObject({ outcome: 'ok', version: null, data: { id: ITEM, count: 2 } });
    expect(itemById(ITEM)?.rowVersion).toBe(1);
    const files = await activity(a, { categories: ['attachment'] });
    expect(files.data).toMatchObject({ rows: [
      { kind: 'attachment', attachmentId: first, fileName: 'rows-0412.csv', action: 'attached' },
      { kind: 'attachment', attachmentId: second, fileName: 'trace.log', action: 'attached' },
    ] });
    const all = await activity(a);
    expect((all.data as { rows: { kind: string }[] }).rows.filter(row => row.kind === 'attachment')).toHaveLength(2);
  });

  it('refuses a default-profile upload, an already linked file and an unknown id on that entry, and links nothing', async () => {
    const a = adapter();
    const linked = await upload(a, 'once.csv', 'data-file');
    expect((await attach(a, { id: ITEM, attachmentIds: [linked] })).outcome).toBe('ok');
    const plain = await upload(a, 'notes.txt');
    const fresh = await upload(a, 'fresh.csv', 'data-file');
    const unknown = '00000005-0000-4000-8000-000000000999';
    expect(await attach(a, { id: ITEM, attachmentIds: [fresh, plain, linked, unknown] })).toMatchObject({
      outcome: 'invalid',
      fieldErrors: [
        { path: ['attachmentIds', '1'], code: 'invalid' },
        { path: ['attachmentIds', '2'], code: 'invalid' },
        { path: ['attachmentIds', '3'], code: 'invalid' },
      ],
    });
    expect(itemById(ITEM)?.attachments.map(entry => entry.fileName)).toEqual(['once.csv']);
  });

  it('answers on id for an archived or unknown Item and on attachmentIds for a bad list', async () => {
    const a = adapter();
    const file = await upload(a, 'rows.csv', 'data-file');
    expect(await attach(a, { id: ARCHIVED, attachmentIds: [file] })).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['id'], code: 'archived' }] });
    expect(await attach(a, { id: '00000005-0000-4000-8000-0000000000ff', attachmentIds: [file] })).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['id'], code: 'not_found' }] });
    expect(await attach(a, { id: ITEM, attachmentIds: [] })).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds'], code: 'required' }] });
    expect(await attach(a, { id: ITEM, attachmentIds: [file, file] })).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds'], code: 'duplicate' }] });
    expect(await attach(a, { id: ITEM, attachmentIds: Array.from({ length: 11 }, () => file) })).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds'], code: 'too_many' }] });
  });

  it('is refused for a caller without the publish right', async () => {
    const a = adapter();
    setRole('viewer');
    const file = await upload(a, 'rows.csv', 'data-file');
    expect((await attach(a, { id: ITEM, attachmentIds: [file] })).outcome).toBe('forbidden');
  });
});

describe('logKnowledge.itemDeleteFile (mock)', () => {
  const reason = 'Uploaded to the wrong record';
  const FILE_ITEM = '00000005-0000-4000-8000-000000000008';
  const remove = (a: Adapter, input: Row) =>
    a.menuAction({ action: 'logKnowledge.itemDeleteFile', context: {}, input, idempotencyKey: key() });
  const cite = (a: Adapter, reference: Row, itemId = ITEM) =>
    a.menuAction({ action: 'logKnowledge.itemComment', context: {}, idempotencyKey: key(), input: {
      id: itemId, bodyRichContent: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Reviewed' }] }] },
      references: [reference],
    } });

  it('accepts the UUID of a freshly uploaded file in a citation', async () => {
    const a = adapter();
    const attachmentId = await upload(a, 'rows.csv', 'data-file');
    expect((await attach(a, { id: ITEM, attachmentIds: [attachmentId] })).outcome).toBe('ok');
    const file = itemById(ITEM)?.attachments.find(entry => entry.attachmentId === attachmentId);
    expect(await cite(a, { attachmentId, sha256: file?.sha256, sheet: null, rowFrom: 1, rowTo: 1, delimiter: 'comma' })).toMatchObject({ outcome: 'ok' });
  });

  it('keeps the reason in history and hides the archived file across reads and citations', async () => {
    const a = adapter();
    const file = itemById(FILE_ITEM)?.attachments[0];
    expect(file).toBeDefined();
    const attachmentId = file?.attachmentId;
    const reference = { attachmentId, sha256: file?.sha256, sheet: null, rowFrom: 1, rowTo: 1, delimiter: 'comma' };
    expect((await cite(a, reference, FILE_ITEM)).outcome).toBe('ok');
    expect(await remove(a, { id: FILE_ITEM, attachmentId, reason })).toMatchObject({ outcome: 'ok', version: null, data: { id: expect.any(String), itemId: FILE_ITEM } });
    const result = (await a.menuQuery({ endpoint: 'logKnowledge.itemActivity', context: {}, params: { itemId: FILE_ITEM } })).data as { rows: Row[] };
    expect(result.rows.filter(row => row.attachmentId === attachmentId)).toMatchObject([
      { action: 'attached', fileName: null, deleted: true, reason: null },
      { action: 'deleted', fileName: null, deleted: true, reason },
    ]);
    expect(result.rows.find(row => row.body === 'Reviewed')).toMatchObject({ references: [{ ...reference, deleted: true, fileName: null }] });
    expect(await cite(a, reference, FILE_ITEM)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['references', '0', 'attachmentId'], code: 'not_found' }] });
    expect(await remove(a, { id: FILE_ITEM, attachmentId, reason })).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentId'], code: 'not_found' }] });
  });

  it.each([
    ['missing reason', undefined, 'malformed'],
    ['blank reason', ' ', 'required'],
    ['file name', 'NAME', 'contains_file_name'],
    ['email', 'reader@example.org', 'contains_email'],
  ])('refuses %s', async (_label, value, code) => {
    const a = adapter();
    const file = itemById(FILE_ITEM)?.attachments[0];
    expect(await remove(a, { id: FILE_ITEM, attachmentId: file?.attachmentId, reason: value === 'NAME' ? file?.fileName : value }))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['reason'], code }] });
  });

  it('refuses a non-admin, an archived or missing Item and a file of another Item', async () => {
    const a = adapter();
    const attachmentId = itemById(FILE_ITEM)?.attachments[0]?.attachmentId;
    const unknown = '00000005-0000-4000-8000-0000000000ff';
    setRole('engineer');
    expect(await remove(a, { id: FILE_ITEM, attachmentId, reason })).toMatchObject({ outcome: 'forbidden' });
    setRole('admin');
    expect(await remove(a, { id: ARCHIVED, attachmentId, reason })).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['id'], code: 'archived' }] });
    expect(await remove(a, { id: unknown, attachmentId, reason })).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['id'], code: 'not_found' }] });
    expect(await remove(a, { id: ITEM, attachmentId, reason })).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attachmentId'], code: 'not_found' }] });
  });
});
