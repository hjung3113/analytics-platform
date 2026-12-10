// 지식 Item files in the mock read and publish (#3808 f2): `itemDetail.files` and the `attachment` evidence row read the one file
// store `itemAttachFiles` writes, and revise/create check an `attachment` pointer like the server's `attachmentEvidenceErrors`.
import { beforeEach, describe, expect, it } from 'vitest';
import { KERNEL_PERMISSIONS, groupId, type MenuMeta } from '@ap/contracts';
import { createMockAdapter, setRole } from '@ap/mock-server';
import { CATALOG_MANAGE_PERMISSION, ITEM_PUBLISH_PERMISSION, SPEC_PUBLISH_PERMISSION, type ItemDetail } from '../../endpoints';
import { logKnowledgeActionsMock, logKnowledgeMock, resetCatalog, resetItems } from '../index';
import { allItems } from '../items';

type Row = Record<string, unknown>;
const itemId = (n: number) => `00000005-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const WITH_FILES = itemId(8), PLAIN = itemId(2);
const menu = (id: string, permission = 'platform:view') => ({
  id, group: groupId('logKnowledge'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path: `/${id}`, permission, requiresScope: false,
  context: {}, pageType: 'management', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
}) as unknown as MenuMeta;
const adapter = () => createMockAdapter({
  endpoints: logKnowledgeMock, actions: logKnowledgeActionsMock,
  registry: { menus: [menu('log-knowledge-catalog', CATALOG_MANAGE_PERMISSION), menu('log-knowledge-models'), menu('log-knowledge-items'), menu('log-knowledge-search'), menu('home')] },
  permissions: [...KERNEL_PERMISSIONS, CATALOG_MANAGE_PERMISSION, ITEM_PUBLISH_PERMISSION, SPEC_PUBLISH_PERMISSION],
});
type Adapter = ReturnType<typeof adapter>;
let keySeq = 0;
const key = () => `7a1c2e30-5b4d-4e6f-8a9b-${(++keySeq).toString(16).padStart(12, '0')}`;
const detail = async (a: Adapter, id: string) => (await a.menuQuery({ endpoint: 'logKnowledge.itemDetail', context: {}, params: { itemId: id } })).data as ItemDetail;
const run = (a: Adapter, action: string, input: Row, expectedVersion?: string) =>
  a.menuAction({ action: `logKnowledge.${action}`, context: {}, input, idempotencyKey: key(), ...(expectedVersion === undefined ? {} : { expectedVersion }) });
/** A revise of the Item's latest Revision as read, with `evidence` replaced. */
async function revise(a: Adapter, id: string, evidence: (current: ItemDetail['revision']['evidence']) => Row[]) {
  const read = await detail(a, id);
  const r = read.revision;
  return run(a, 'itemRevise', {
    id, typeCode: r.typeCode, title: r.title, observation: r.observation, expected: r.expected, analysisOpinion: r.analysisOpinion, improvement: r.improvement,
    evidence: evidence(r.evidence), changeNote: '파일 근거 확인',
  }, read.item.version);
}
/** The pointer as the revise form sends it: the read fields, without the read-only `fileName`/`deleted`. */
const asSent = ({ ordinal: _ordinal, fileName: _fileName, deleted: _deleted, ...pointer }: ItemDetail['revision']['evidence'][number]) => pointer;
const filePointer = (evidence: ItemDetail['revision']['evidence']) => evidence.find(e => e.sourceKind === 'attachment')!;

beforeEach(() => { resetCatalog(); resetItems(); setRole('admin'); });

describe('itemDetail files (mock)', () => {
  it('lists the seeded Item’s files oldest first with name, size, uploader and time, never a hash or key; other Items have none', async () => {
    const a = adapter();
    const read = await detail(a, WITH_FILES);
    expect(read.files).toEqual([
      { id: expect.any(String), fileName: 'chamber-pressure-rows.csv', sizeBytes: 18_432, uploadedBy: expect.any(String), uploadedAt: '2026-10-04T10:00:00.000Z' },
      { id: expect.any(String), fileName: 'robot-handoff-trace.log', sizeBytes: 5_120, uploadedBy: expect.any(String), uploadedAt: '2026-10-04T11:00:00.000Z' },
    ]);
    expect(JSON.stringify(read.files)).not.toMatch(/[0-9a-f]{64}/);
    expect((await detail(a, PLAIN)).files).toEqual([]);
    expect(allItems().filter(rec => rec.attachments.length > 0).map(rec => rec.itemNo)).toEqual([8]);
  });

  it('names the cited file on its `attachment` evidence row, with the rows 3–7', async () => {
    const a = adapter();
    const read = await detail(a, WITH_FILES);
    expect(filePointer(read.revision.evidence)).toMatchObject({ sourceRef: read.files[0]!.id, locator: '3-7', fileName: 'chamber-pressure-rows.csv', deleted: false });
  });

  it('lists a file linked by itemAttachFiles after the seeded ones (the same store)', async () => {
    const a = adapter();
    const stored = await a.uploadFile!({ file: new Blob(['run,step\n1,PM\n'], { type: 'text/plain' }), name: 'later.csv', idempotencyKey: key(), profile: 'data-file' });
    expect((await run(a, 'itemAttachFiles', { id: WITH_FILES, attachmentIds: [stored.data!.id] })).outcome).toBe('ok');
    expect((await detail(a, WITH_FILES)).files.map(file => file.fileName)).toEqual(['chamber-pressure-rows.csv', 'robot-handoff-trace.log', 'later.csv']);
  });

  it('lists the archived file id separately from active files and leaves out its name', async () => {
    const a = adapter();
    const [file, survivor] = (await detail(a, WITH_FILES)).files;
    expect((await run(a, 'itemDeleteFile', { id: WITH_FILES, attachmentId: file!.id, reason: 'Uploaded to the wrong record' })).outcome).toBe('ok');
    const read = await detail(a, WITH_FILES);
    expect(read.archivedAttachmentIds).toEqual([file!.id]);
    expect(read.files.map(active => active.id)).toEqual([survivor!.id]);
    expect(JSON.stringify(read)).not.toContain(file!.fileName);
  });
});

describe('an `attachment` evidence pointer on publish (mock)', () => {
  it('accepts the carried pointer unchanged', async () => {
    const a = adapter();
    expect((await revise(a, WITH_FILES, evidence => evidence.map(asSent))).outcome).toBe('ok');
  });

  it('reads the prior evidence as deleted and refuses to carry it into a new Revision', async () => {
    const a = adapter();
    const original = await detail(a, WITH_FILES);
    const attachmentId = filePointer(original.revision.evidence).sourceRef;
    expect((await run(a, 'itemDeleteFile', { id: WITH_FILES, attachmentId, reason: 'Uploaded to the wrong record' })).outcome).toBe('ok');
    const archived = await detail(a, WITH_FILES);
    expect(archived.files.map(file => file.id)).not.toContain(attachmentId);
    expect(filePointer(archived.revision.evidence)).toMatchObject({ sourceRef: attachmentId, fileName: null, deleted: true });
    const at = String(original.revision.evidence.findIndex(e => e.sourceRef === attachmentId));
    expect(await revise(a, WITH_FILES, evidence => evidence.map(asSent))).toMatchObject({
      outcome: 'invalid', fieldErrors: [{ path: ['evidence', at, 'sourceRef'], code: 'attachment_not_on_item' }],
    });
  });

  it.each([
    ['another Item’s file', (p: Row) => ({ ...p, sourceRef: '0000000a-0000-4000-8000-0000000000ff' }), 'sourceRef', 'attachment_not_on_item'],
    ['a changed hash', (p: Row) => ({ ...p, contentHash: '0'.repeat(64) }), 'contentHash', 'hash_mismatch'],
  ])('refuses %s on that entry', async (_case, change, field, code) => {
    const a = adapter();
    const result = await revise(a, WITH_FILES, evidence => evidence.map(e => (e.sourceKind === 'attachment' ? change(asSent(e)) : asSent(e))));
    const at = String((await detail(a, WITH_FILES)).revision.evidence.findIndex(e => e.sourceKind === 'attachment'));
    expect(result).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['evidence', at, field], code }] });
  });

  it('refuses any `attachment` pointer on create (a new Item has no file)', async () => {
    const a = adapter();
    const pointer = asSent(filePointer((await detail(a, WITH_FILES)).revision.evidence));
    const model = (await detail(a, WITH_FILES)).item.owner.modelId;
    const result = await run(a, 'itemCreate', { ownerModelId: model, typeCode: 'anomaly', title: '새 Item', observation: '관찰', evidence: [pointer] });
    expect(result).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['evidence', '0', 'sourceRef'], code: 'attachment_not_on_item' }] });
  });
});
