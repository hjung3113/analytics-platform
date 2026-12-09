// `logKnowledge.itemComment` row citations in the mock (#3808 f): the server's checks (an active file of this Item with its
// stored hash, the shape bounds) with the same field paths and codes, and the activity read's file name and `deleted`.
// KI-8 is the seeded Item with two files (`items.ts` `seedFiles`); no other Item has files.
import { beforeEach, describe, expect, it } from 'vitest';
import { KERNEL_PERMISSIONS, groupId, type MenuMeta } from '@ap/contracts';
import { createMockAdapter, setRole } from '@ap/mock-server';
import type { RowReference } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION, ITEM_PUBLISH_PERMISSION, SPEC_PUBLISH_PERMISSION, type ItemActivityPage } from '../../endpoints';
import { logKnowledgeActionsMock, logKnowledgeMock, resetCatalog, resetItems } from '../index';
import { allItems, type ItemRec } from '../items';

type Row = Record<string, unknown>;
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
const key = () => `7a1c2e30-5b4d-4e6f-8a9c-${(++keySeq).toString(16).padStart(12, '0')}`;
type Adapter = ReturnType<typeof adapter>;
const bodyRichContent = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '합성 인용 댓글' }] }] };

const filed = (): ItemRec => allItems().find(item => item.itemNo === 8)!;
const fileOf = (n: 0 | 1) => filed().attachments[n]!;
const text = (n: 0 | 1 = 0, rows: [number, number] = [2, 4], sha256 = fileOf(n).sha256): RowReference =>
  ({ attachmentId: fileOf(n).attachmentId, sha256, sheet: null, rowFrom: rows[0], rowTo: rows[1], delimiter: 'tab' });
const comment = (a: Adapter, input: Row) =>
  a.menuAction({ action: 'logKnowledge.itemComment', context: {}, input: { id: filed().id, bodyRichContent, ...input }, idempotencyKey: key() });
async function comments(a: Adapter, itemId = filed().id) {
  const page = await a.menuQuery({ endpoint: 'logKnowledge.itemActivity', context: {}, params: { itemId, categories: ['comment'] } });
  return (page.data as ItemActivityPage).rows.flatMap(row => (row.kind === 'comment' ? [row] : []));
}

const idOf = (reply: { outcome: string; data?: unknown }) => {
  expect(reply.outcome).toBe('ok');
  return (reply.data as { commentId: string }).commentId;
};
const commentsById = async (a: Adapter) => new Map((await comments(a)).map(c => [c.id.replace('comment:', ''), c]));

beforeEach(() => { resetCatalog(); resetItems(); setRole('viewer'); });

describe('logKnowledge.itemComment row references (mock)', () => {
  it('stores the references in order and reads them with the file name; a comment without them reads none', async () => {
    const a = adapter();
    const refs = [text(1, [10, 12]), { ...text(0), sheet: 'Sheet 1', delimiter: null }];
    const cited = await comment(a, { references: [{ ...refs[0], attachmentId: refs[0]!.attachmentId.toUpperCase() }, refs[1]] });
    const plain = await comment(a, {});
    const byId = await commentsById(a);
    expect(byId.get(idOf(cited))?.references).toEqual([
      { ...refs[0], fileName: 'robot-handoff-trace.log', deleted: false },
      { ...refs[1], fileName: 'chamber-pressure-rows.csv', deleted: false },
    ]);
    expect(byId.get(idOf(plain))?.references).toEqual([]);
  });

  it.each<[string, () => Row, { path: string[]; code: string }]>([
    ['another Item’s file', () => ({ id: allItems().find(item => item.itemNo === 1)!.id, references: [text()] }), { path: ['references', '0', 'attachmentId'], code: 'not_found' }],
    ['an unknown file', () => ({ references: [{ ...text(), attachmentId: '0000000a-0000-4000-8000-0000000000ff' }] }), { path: ['references', '0', 'attachmentId'], code: 'not_found' }],
    ['a wrong sha256', () => ({ references: [text(0, [1, 1], 'f'.repeat(64))] }), { path: ['references', '0', 'sha256'], code: 'mismatch' }],
    ['a sheet of 129 characters', () => ({ references: [{ ...text(), sheet: 'S'.repeat(129), delimiter: null }] }), { path: ['references', '0', 'sheet'], code: 'too_long' }],
    ['both a sheet and a delimiter', () => ({ references: [{ ...text(), sheet: 'Sheet 1' }] }), { path: ['references', '0', 'delimiter'], code: 'forbidden' }],
    ['rowFrom > rowTo', () => ({ references: [text(0, [5, 4])] }), { path: ['references', '0', 'rowTo'], code: 'before_row_from' }],
    ['a span of 1001 rows', () => ({ references: [text(0, [1, 1001])] }), { path: ['references', '0', 'rowTo'], code: 'too_many_rows' }],
    ['11 references', () => ({ references: Array.from({ length: 11 }, () => text()) }), { path: ['references'], code: 'too_many' }],
  ])('refuses %s with the server’s field error and stores no comment', async (_label, input, error) => {
    const a = adapter();
    const target = input();
    const itemId = (target.id as string | undefined) ?? filed().id;
    const before = (await comments(a, itemId)).length;
    expect(await comment(a, target)).toMatchObject({ outcome: 'invalid', fieldErrors: [error] });
    expect(await comments(a, itemId)).toHaveLength(before);
  });

  it('gives a correction its own references and reads a citation of an archived file with no delete event as deleted, without its name', async () => {
    const a = adapter();
    const gone = text(0, [1, 2]);
    const kept = text(1, [7, 9]);
    const original = await comment(a, { references: [gone] });
    const correction = await comment(a, { correctsCommentId: idOf(original), references: [kept] });
    // Stage the row archive alone to distinguish it from a history event.
    fileOf(0).archived = true;
    const byId = await commentsById(a);
    expect(byId.get(idOf(original))?.references).toEqual([{ ...gone, fileName: null, deleted: true }]);
    expect(byId.get(idOf(correction))).toMatchObject({ correctsCommentId: idOf(original) });
    expect(byId.get(idOf(correction))?.references).toEqual([{ ...kept, fileName: 'robot-handoff-trace.log', deleted: false }]);
    const activity = await a.menuQuery({ endpoint: 'logKnowledge.itemActivity', context: {}, params: { itemId: filed().id, categories: ['attachment'] } });
    const archivedEntries = (activity.data as ItemActivityPage).rows.filter(row => row.kind === 'attachment' && row.attachmentId === gone.attachmentId);
    expect(archivedEntries).toMatchObject([{ action: 'attached', fileName: null, deleted: true }]);
  });
});
