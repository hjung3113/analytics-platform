// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { UPLOAD_FILE_MAX_BYTES_BY_PROFILE, type ActionResponse, type ApiResponse, type RowReference } from '@ap/contracts';
import { useQueryContext } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { manifests } from '../../../index';
import { ITEM_PUBLISH_PERMISSION, type ItemActivityEntry } from '../../../endpoints';
import ItemDetail from '../ItemDetail';
import { knowledgeRegistry, treeWith } from '../../test-support';

const { onLinked } = vi.hoisted(() => ({ onLinked: vi.fn() }));
// Observe the optional local refetch callback while running the real queue, action and invalidation.
vi.mock('@ap/components', async importOriginal => {
  const components = await importOriginal<typeof import('@ap/components')>();
  return {
    ...components,
    useFileAttachments: (options: Parameters<typeof components.useFileAttachments>[0]) => components.useFileAttachments({
      ...options,
      onLinked: options.onLinked && (() => { onLinked(); options.onLinked?.(); }),
    }),
  };
});

const registry = knowledgeRegistry(['knowledge:catalog-manage', 'knowledge:item-publish', 'knowledge:spec-publish'], {
  description: { ko: '로그 지식', en: 'Log Knowledge' }, homeMenuId: 'log-knowledge-items',
});
const ITEM = '00000005-0000-4000-8000-000000000002';
const SEEDED = '00000005-0000-4000-8000-000000000008';
const FILE = 'rows-0412.csv';
const CSV = 'time,value\na,1\nb,2\nc,3\nd,4\ne,5\nf,6';
const wait = { timeout: 8000 };
vi.setConfig({ testTimeout: 20000 });

beforeEach(() => {
  onLinked.mockClear();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const FILE_ID = '0000000a-0000-4000-8000-000000000091';
const SEED_ID = '0000000a-0000-4000-8000-000000000092';
const ACTOR = '0000000a-0000-4000-8000-000000000093';
const HASH = 'a'.repeat(64);
const AT = '2026-12-04T09:00:00Z';
const ACTIVITY_PAGE_SIZE = 50;
const NEWER_ACTIVITY_COUNT = ACTIVITY_PAGE_SIZE + 1;
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
const answer = (data: unknown): ActionResponse<never> => ({ outcome: 'ok', data, fieldErrors: [], replayed: false, version: null, correlationId: 'test' }) as ActionResponse<never>;
type FixtureFile = { id: string; fileName: string; sizeBytes: number; uploadedBy: string; uploadedAt: string };
const uploaded = { id: FILE_ID, name: FILE, size: CSV.length, mimeType: 'text/csv', sha256: HASH };
function QueryScope() {
  return <output aria-label="Query Scope">{useQueryContext().scopeId}</output>;
}
function fileRow(id: string, fileName: string): FixtureFile {
  return { id, fileName, sizeBytes: CSV.length, uploadedBy: ACTOR, uploadedAt: AT };
}
function mount(role: 'admin' | 'engineer' | 'viewer' | 'deleter', id = ITEM, revision = '', options: { newerAttachmentEvents?: number } = {}) {
  const attached: FixtureFile[] = id === SEEDED ? [fileRow(SEED_ID, 'chamber-pressure-rows.csv')] : [];
  const archivedAttachmentIds: string[] = [];
  const newerActivity = Array.from({ length: options.newerAttachmentEvents ?? 0 }, (_, index): ItemActivityEntry => ({
    kind: 'attachment', id: `newer-${index}`, attachmentId: `newer-file-${index}`, fileName: `newer-${index}.csv`, sizeBytes: CSV.length,
    action: 'attached', reason: null, actorId: ACTOR, at: '2026-12-05T09:00:00Z',
  }));
  let activity: ItemActivityEntry[] = attached.map(file => ({
    kind: 'attachment', id: file.id, attachmentId: file.id, fileName: file.fileName, sizeBytes: file.sizeBytes,
    action: 'attached', reason: null, actorId: ACTOR, at: AT,
  }));
  // `deleter`: a person granted the console without the right to publish Items, who deletes files but attaches none.
  const rights = role === 'viewer' ? [] : role === 'deleter' ? ['console:access' as const] : [ITEM_PUBLISH_PERMISSION, ...(role === 'admin' ? ['console:access' as const] : [])];
  const session = testSession(['platform:view', ...rights], { user: { id: ACTOR } });
  const adapter = testAdapter({
    session: () => session,
    fileDownloadHref: fileId => `/api/files/${fileId}`,
    uploadFile: async () => answer(uploaded),
    menuQuery: async request => {
      const params = request.params as Record<string, unknown>;
      if (request.endpoint === 'logKnowledge.itemAttachmentPreview') {
        const from = Number(params.from);
        const rows = Array.from({ length: 8 - from }, (_, i) => ({ row: from + i, cells: ['value', String(from + i)] }));
        return ok({
          attachmentId: params.attachmentId, sha256: HASH, rows, format: 'text', encoding: 'utf-8', delimiter: 'comma',
          sheet: null, sheets: [], encodingReplaced: false, nextFrom: null, truncated: { columns: false, cells: false },
        });
      }
      if (request.endpoint === 'logKnowledge.itemActivity') {
        const entries = [...activity, ...newerActivity];
        const matching = Array.isArray(params.categories) ? entries.filter(entry => entry.kind === 'attachment') : entries;
        const end = typeof params.cursor === 'string' ? Number(params.cursor) : matching.length;
        const start = Math.max(0, end - ACTIVITY_PAGE_SIZE);
        return ok({ rows: matching.slice(start, end), ...(start > 0 ? { olderCursor: String(start) } : {}) });
      }
      if (request.endpoint === 'logKnowledge.itemDetail') {
        const revisionNo = params.revisionNo === 1 ? 1 : 2;
        const archived = id.endsWith('3');
        const owner = { kind: 'model', modelId: ITEM, modelName: 'Alpha 100' };
        const revision = {
          revisionNo, title: 'Item fixture', typeCode: 'anomaly', observation: 'Verified observations', expected: null,
          analysisOpinion: null, improvement: null, changeNote: null, publishedBy: ACTOR, publishedAt: AT,
          evidence: id === SEEDED ? [{ ordinal: 1, sourceKind: 'attachment', sourceOwner: 'platform', sourceRef: SEED_ID,
            sourceVersion: null, contentHash: HASH, locator: '3-7', note: null,
            fileName: attached[0]?.fileName ?? null, deleted: attached.length === 0 }] : [],
        };
        return ok({
          item: { id, itemNo: 8, title: revision.title, typeCode: 'anomaly', owner, verificationState: 'observed',
            processingState: 'open', publicationState: archived ? 'archived' : 'published', latestRevisionNo: 2,
            updatedAt: AT, version: '1', createdBy: ACTOR, createdAt: AT },
          revision, assessments: [], revisions: [], links: [], subjects: [], relations: [], files: [...attached],
          archivedAttachmentIds: [...archivedAttachmentIds],
        });
      }
      return ok({ rows: [], total: 0 });
    },
    menuAction: async request => {
      const input = request.input as Record<string, unknown>;
      if (request.action === 'logKnowledge.itemAttachFiles') {
        const [id] = input.attachmentIds as [string];
        const file = fileRow(id, FILE);
        attached.push(file);
        activity.push({ kind: 'attachment', id, actorId: ACTOR, at: AT, attachmentId: id,
          fileName: FILE, sizeBytes: file.sizeBytes, action: 'attached', reason: null });
      }
      if (request.action === 'logKnowledge.itemComment') {
        const references = (input.references as RowReference[] | undefined) ?? [];
        const bodyRichContent = input.bodyRichContent as never;
        const text = (input.bodyRichContent as { content: { content: { text: string }[] }[] }).content[0]?.content[0]?.text ?? '';
        activity.push({ kind: 'comment', id: 'comment', at: AT, actorId: ACTOR, body: text, bodyRichContent, correctsCommentId: null,
          references: references.map(ref => ({ ...ref, fileName: FILE, deleted: false })) });
      }
      if (request.action === 'logKnowledge.itemDeleteFile') {
        const file = attached.find(entry => entry.id === input.attachmentId);
        if (!file) throw new Error('Missing fixture file');
        if (input.reason === file.fileName) {
          return { ...answer(null), outcome: 'invalid', fieldErrors: [{ path: ['reason'], code: 'contains_file_name' }] };
        }
        attached.splice(attached.indexOf(file), 1);
        archivedAttachmentIds.push(file.id);
        activity = activity.map(entry => {
          if (entry.kind === 'attachment' && entry.attachmentId === file.id) return { ...entry, fileName: null };
          if (entry.kind !== 'comment') return entry;
          return { ...entry, references: entry.references.map(ref => ref.attachmentId === file.id ? { ...ref, fileName: null, deleted: true } : ref) };
        });
        activity.push({ kind: 'attachment', id: 'deleted', actorId: ACTOR, at: AT, attachmentId: file.id,
          fileName: null, sizeBytes: file.sizeBytes, reason: String(input.reason), action: 'deleted' });
      }
      return answer({ id });
    },
  });
  const execute = adapter.menuAction;
  const query = adapter.menuQuery;
  const actions = vi.spyOn(adapter, 'menuAction');
  const queries = vi.spyOn(adapter, 'menuQuery');
  const uploads = vi.spyOn(adapter, 'uploadFile');
  window.history.replaceState(null, '', `/log/knowledge/items/${id}?v=1${revision}`);
  render(treeWith({ registry, adapter, ui: <StrictMode><QueryScope /><ItemDetail params={{ itemId: id }} /></StrictMode>, slot: true }));
  const visit = (search: string) => {
    history.replaceState(null, '', `/log/knowledge/items/${id}?v=1${search}`);
    fireEvent.popState(window);
  };
  return { actions, queries, uploads, execute, query, visit };
}
const attachmentRegion = () => screen.findByRole('region', { name: '첨부' }, wait);
const activityRegion = () => document.querySelector<HTMLElement>('[data-detail-region="activity"]')!;
const upload = (region: HTMLElement, file = new File([CSV], FILE, { type: 'text/csv' })) =>
  fireEvent.change(region.querySelector('input[type="file"]')!, { target: { files: [file] } });
const pasteComment = async (text: string) => {
  const editor = await within(activityRegion()).findByRole('textbox', { name: '댓글 작성' }, wait);
  fireEvent.paste(editor, { clipboardData: { files: [], items: [], getData: (type: string) => type === 'text/plain' ? text : '' } });
};

async function openPreview(name = FILE) {
  fireEvent.click(await waitFor(() => within(screen.getByRole('region', { name: '첨부' })).getByRole('button', { name: `${name} 미리보기` }), wait));
  return within(await screen.findByRole('dialog', { name }, wait));
}

async function citeFile(name = FILE) {
  const dialog = await openPreview(name);
  fireEvent.click(await dialog.findByRole('button', { name: '3행' }, wait));
  fireEvent.click(dialog.getByRole('button', { name: '7행' }), { shiftKey: true });
  fireEvent.click(dialog.getByRole('button', { name: '인용' }));
}

describe('Knowledge Item attachment files in Strict Mode', () => {
  it('keeps the focus in the Item body when the last file and its section leave, for a person who cannot attach (#5063)', async () => {
    mount('deleter', SEEDED);
    const region = within(await attachmentRegion());
    expect(region.queryByRole('button', { name: '파일 첨부' })).toBeNull();
    const trigger = region.getByRole('button', { name: 'chamber-pressure-rows.csv 삭제' });
    trigger.focus();
    fireEvent.click(trigger);
    const confirm = within(await screen.findByRole('dialog', { name: '파일 삭제' }, wait));
    fireEvent.change(confirm.getByRole('textbox'), { target: { value: 'synthetic reason' } });
    const submit = confirm.getByRole('button', { name: '삭제' });
    submit.focus();
    fireEvent.click(submit);
    await waitFor(() => { expect(screen.queryByRole('region', { name: '첨부' })).toBeNull(); }, wait);
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); }, wait);
    await waitFor(() => { expect(document.activeElement === screen.getByTestId('knowledge-item-body')).toBe(true); }, { timeout: 2000 });
  });

  it('clears the attachment failure and preview only on Scope change while keeping both drafts', async () => {
    const { actions, visit, queries } = mount('admin', SEEDED, '&scopeId=MEM');
    const seeded = 'chamber-pressure-rows.csv';
    const chip = /chamber-pressure-rows\.csv.*3.*7/;
    expect(screen.getByLabelText('Query Scope').textContent).toBe('MEM');
    await citeFile(seeded);
    await pasteComment('Keep this Scope-independent draft');
    fireEvent.click(within(activityRegion()).getByRole('radio', { name: '댓글' }));
    const detailReads = () => queries.mock.calls.filter(([request]) => request.endpoint === 'logKnowledge.itemDetail');
    const before = detailReads().length;
    actions.mockResolvedValueOnce({ ...answer(null), outcome: 'invalid', fieldErrors: [{ path: ['id'], code: 'not_found' }] });
    upload(await attachmentRegion());
    const failure = await within(await attachmentRegion()).findByRole('alert');
    expect(failure.textContent).toContain(FILE);
    await waitFor(() => expect(detailReads()).toHaveLength(before + 1), wait);
    expect(within(await attachmentRegion()).getByRole('alert')).toBe(failure);

    visit('&scopeId=MEM&rev=1');
    await waitFor(() => expect(within(screen.getByRole('region', { name: '첨부' }))
      .getByRole<HTMLButtonElement>('button', { name: '파일 첨부' }).disabled).toBe(true), wait);
    expect(within(await attachmentRegion()).getByRole('alert')).toBe(failure);
    visit('&scopeId=MEM');
    const verification = screen.getByRole('button', { name: '검증 상태 변경' });
    await openPreview(seeded);

    visit('&scopeId=XIA');
    expect(screen.getByLabelText('Query Scope').textContent).toBe('XIA');
    expect.soft(failure.isConnected).toBe(false);
    expect(screen.queryByRole('dialog', { name: seeded })).toBeNull();
    const region = within(await attachmentRegion());
    expect(region.queryByRole('alert')).toBeNull();
    expect(region.queryByText(FILE, { exact: false })).toBeNull();
    const activity = within(activityRegion());
    expect(activity.getByRole('textbox', { name: '댓글 작성' }).textContent).toBe('Keep this Scope-independent draft');
    expect(activity.getByRole('button', { name: chip })).toBeTruthy();
    expect(activity.getByRole('radio', { name: '댓글' }).getAttribute('aria-checked')).toBe('true');
    // A state change belongs to one Scope, so its control is a new one.
    expect(verification.isConnected).toBe(false);
    expect(screen.getByRole('button', { name: '검증 상태 변경' })).toBeTruthy();
    upload(await attachmentRegion());
    expect(await region.findByRole('link', { name: FILE }, wait)).toBeTruthy();
  });

  it.each(['forbidden', 'ok'] as const)('isolates a late %s attachment answer after changing Scope', async outcome => {
    const { actions, execute, queries, visit } = mount('admin', ITEM, '&scopeId=MEM');
    const region = await attachmentRegion();
    let complete = () => {};
    const pending = new Promise<void>(resolve => { complete = resolve; });
    actions.mockImplementationOnce(async request => {
      await pending;
      return outcome === 'ok' ? execute(request) : { ...answer(null), outcome };
    });
    upload(region);
    await waitFor(() => expect(actions).toHaveBeenCalledTimes(1), wait);
    visit('&scopeId=XIA');
    expect(screen.getByLabelText('Query Scope').textContent).toBe('XIA');
    const detailReads = () => queries.mock.calls.filter(([request]) => request.endpoint === 'logKnowledge.itemDetail');
    const before = detailReads().length;
    await act(async () => { complete(); });
    const current = within(await attachmentRegion());
    expect(current.queryByRole('alert')).toBeNull();
    if (outcome === 'ok') {
      // The committed link must appear through the Kernel's invalidation of the shared detail.
      expect(await current.findByRole('link', { name: FILE }, wait)).toBeTruthy();
      expect(onLinked).not.toHaveBeenCalled();
      expect(detailReads()).toHaveLength(before + 1);
    } else {
      expect(current.queryByText(FILE, { exact: false })).toBeNull();
      expect(detailReads()).toHaveLength(before);
    }
  });

  it('clears the same comment editor when an in-flight comment succeeds after changing Scope', async () => {
    const { actions, execute, visit } = mount('admin', ITEM, '&scopeId=MEM');
    await attachmentRegion();
    await pasteComment('Already sending this comment');
    const editor = within(activityRegion()).getByRole('textbox', { name: '댓글 작성' });
    let complete = () => {};
    const pending = new Promise<void>(resolve => { complete = resolve; });
    actions.mockImplementationOnce(async request => { await pending; return execute(request); });
    fireEvent.click(within(activityRegion()).getByRole('button', { name: '댓글 남기기' }));
    await waitFor(() => expect(actions).toHaveBeenCalledTimes(1), wait);

    visit('&scopeId=XIA');
    expect(screen.getByLabelText('Query Scope').textContent).toBe('XIA');
    expect.soft(editor.isConnected).toBe(true);
    await act(async () => { complete(); });
    expect(await within(activityRegion()).findByText((text, node) =>
      text === 'Already sending this comment' && !!node?.closest('li'), {}, wait)).toBeTruthy();
    expect(within(activityRegion()).getByRole('textbox', { name: '댓글 작성' }).textContent).toBe('');
  });

  it('offers attachment with the write right and refuses over 64 MiB before upload', async () => {
    const { uploads } = mount('admin');
    const region = await attachmentRegion();
    expect(within(region).getByRole('button', { name: '파일 첨부' })).toBeTruthy();
    expect(within(region).getByText('첨부한 파일이 없습니다.')).toBeTruthy();
    const oversized = new File(['x'], 'too-large.csv');
    Object.defineProperty(oversized, 'size', { value: UPLOAD_FILE_MAX_BYTES_BY_PROFILE['data-file'] + 1 });
    upload(region, oversized);
    expect((await within(region).findByRole('alert')).textContent).toContain('64 MB를 넘는 파일');
    expect(uploads).not.toHaveBeenCalled();
  });

  it('gates an archived Item and an older Revision for a publisher', async () => {
    mount('admin', '00000005-0000-4000-8000-000000000003');
    await screen.findByRole('region', { name: '근거' }, wait);
    expect(screen.queryByRole('button', { name: '파일 첨부' })).toBeNull();
    cleanup();
    mount('admin', '00000005-0000-4000-8000-000000000001', '&rev=1');
    const button = within(await attachmentRegion()).getByRole('button', { name: '파일 첨부' });
    expect(button.hasAttribute('disabled')).toBe(true);
  });

  it('withholds attachment and delete from a viewer', async () => {
    mount('viewer', SEEDED);
    const region = await attachmentRegion();
    expect(within(region).getAllByRole('button', { name: /미리보기$/ })).toBeTruthy();
    expect(within(region).queryByRole('button', { name: '파일 첨부' })).toBeNull();
    expect(within(region).queryByRole('button', { name: /삭제$/ })).toBeNull();
  });

  it('uploads, cites 3–7, sends the reference and reopens its window', async () => {
    const { actions, queries } = mount('admin');
    upload(await attachmentRegion());
    const link = await waitFor(() => within(screen.getByRole('region', { name: '첨부' })).getByRole('link', { name: FILE }), wait);
    expect(link.getAttribute('download')).toBe(FILE);
    expect(await waitFor(() => within(activityRegion()).getByRole('link', { name: FILE }), wait)).toBeTruthy();
    await citeFile();
    const activity = within(activityRegion());
    const chip = new RegExp(FILE.replace('.', '\\.') + '.*3.*7');
    expect(within(activityRegion()).getByRole('button', { name: chip })).toBeTruthy();
    await pasteComment('Rows cited for review');
    fireEvent.click(activity.getByRole('button', { name: '댓글 남기기' }));
    const entry = await waitFor(() => {
      const posted = within(activityRegion()).getByText('Rows cited for review').closest('li');
      expect(posted).not.toBeNull();
      return posted!;
    }, wait);
    expect(actions.mock.calls.find(([request]) => request.action === 'logKnowledge.itemComment')?.[0].input).toMatchObject({
      references: [{ attachmentId: expect.any(String), sha256: expect.stringMatching(/^[a-f0-9]{64}$/), sheet: null, delimiter: 'comma', rowFrom: 3, rowTo: 7 }],
    });
    fireEvent.click(within(entry).getByRole('button', { name: chip }));
    const read = within(await screen.findByRole('dialog', { name: FILE }, wait));
    expect(await read.findByText('3–7행 선택 (5행)', {}, wait)).toBeTruthy();
    expect(read.queryByRole('button', { name: '인용' })).toBeNull();
    expect(queries.mock.calls.filter(([request]) => request.endpoint === 'logKnowledge.itemAttachmentPreview').at(-1)?.[0].params).toMatchObject({ from: 3 });
  });

  it('opens saved Evidence Pointer rows with the server default format', async () => {
    const { queries } = mount('viewer', SEEDED);
    const evidence = within(await screen.findByRole('region', { name: '근거' }, wait));
    fireEvent.click(await evidence.findByRole('button', { name: /chamber-pressure-rows.csv.*3.*7/ }, wait));
    const preview = within(await screen.findByRole('dialog', { name: 'chamber-pressure-rows.csv' }, wait));
    expect(await preview.findByText('3–7행 선택 (5행)', {}, wait)).toBeTruthy();
    const request = queries.mock.calls.find(([query]) => query.endpoint === 'logKnowledge.itemAttachmentPreview')?.[0].params;
    expect(request).toMatchObject({ from: 3 });
    expect(request).not.toHaveProperty('delimiter');
    expect(request).not.toHaveProperty('sheet');
  });

  it('links both files when two uploads finish during one attach request', async () => {
    const { actions, uploads, execute } = mount('admin');
    let completeFirst = () => {};
    const first = new Promise<void>(resolve => { completeFirst = resolve; });
    let completeUpload = () => {};
    const second = new Promise<void>(resolve => { completeUpload = resolve; });
    const secondId = '0000000a-0000-4000-8000-000000000094';
    uploads.mockImplementationOnce(async () => { await second; return answer(uploaded); });
    uploads.mockResolvedValueOnce(answer({ ...uploaded, id: secondId }));
    actions.mockImplementationOnce(async request => { await first; return execute(request); });
    const region = await attachmentRegion();
    upload(region);
    upload(region);
    try {
      await waitFor(() => expect(actions).toHaveBeenCalledTimes(1), wait);
      completeUpload();
      await waitFor(() => expect(within(region).queryAllByRole('progressbar')).toHaveLength(0), wait);
    } finally {
      completeFirst();
    }
    await waitFor(() => expect(actions.mock.calls.filter(([request]) => request.action === 'logKnowledge.itemAttachFiles')
      .map(([request]) => (request.input as { attachmentIds: string[] }).attachmentIds)).toEqual([[secondId], [FILE_ID]]), wait);
  });

  it('keeps the comment and citation when the server refuses the reference', async () => {
    const { actions } = mount('admin');
    upload(await attachmentRegion());
    await citeFile();
    await pasteComment('Keep this draft');
    actions.mockResolvedValueOnce({
      outcome: 'invalid', fieldErrors: [{ path: ['references', '0', 'attachmentId'], code: 'not_found' }],
      correlationId: 'citation-refused', data: null, replayed: false, version: null,
    });
    fireEvent.click(within(activityRegion()).getByRole('button', { name: '댓글 남기기' }));
    expect(await within(activityRegion()).findByText('인용한 파일을 열 수 없습니다. 인용을 빼거나 다시 선택해 주세요.', {}, wait)).toBeTruthy();
    expect(within(activityRegion()).getByRole('textbox', { name: '댓글 작성' }).textContent).toBe('Keep this draft');
    expect(within(activityRegion()).getByRole('button', { name: /rows-0412.csv.*3.*7/ })).toBeTruthy();
    fireEvent.click(within(activityRegion()).getByRole('button', { name: '인용 제거' }));
    expect(within(activityRegion()).queryByRole('button', { name: /rows-0412.csv.*3.*7/ })).toBeNull();
  });

  it('keeps a draft editable and blocks sending after the cited file is archived', async () => {
    const { actions } = mount('admin');
    upload(await attachmentRegion());
    await citeFile();
    await pasteComment('Keep this Item draft');
    fireEvent.click(within(await attachmentRegion()).getByRole('button', { name: `${FILE} 삭제` }));
    const confirm = within(await screen.findByRole('dialog', { name: '파일 삭제' }, wait));
    fireEvent.change(confirm.getByRole('textbox', { name: /사유/ }), { target: { value: 'Archived after drafting' } });
    fireEvent.click(confirm.getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(within(activityRegion()).getByText('Archived after drafting')).toBeTruthy(), wait);
    const tombstone = await within(activityRegion()).findByText((_, node) => node?.textContent === '삭제된 파일 · 3–7행' && node.hasAttribute('aria-hidden'), {}, wait);
    const activity = within(activityRegion());
    expect(activityRegion().textContent).not.toContain(FILE);
    expect(tombstone.closest('button, a')).toBeNull();
    expect(tombstone.parentElement?.querySelector('button, a, [tabindex]')).toBeNull();
    fireEvent.click(tombstone);
    expect(screen.queryByRole('dialog', { name: FILE })).toBeNull();
    const editor = activity.getByRole('textbox', { name: '댓글 작성' });
    const send = activity.getByRole<HTMLButtonElement>('button', { name: '댓글 남기기' });
    expect(editor.textContent).toBe('Keep this Item draft');
    expect(editor.getAttribute('contenteditable')).toBe('true');
    expect(send.disabled).toBe(true);
    expect(activity.getByText('삭제된 파일의 인용을 빼거나 다른 파일의 행을 인용해 주세요.').id).toBe(send.getAttribute('aria-describedby'));
    fireEvent.keyDown(editor, { key: 'Enter', metaKey: true });
    expect(actions.mock.calls.some(([request]) => request.action === 'logKnowledge.itemComment')).toBe(false);

    fireEvent.click(activity.getByRole('button', { name: '인용 제거' }));
    expect(tombstone.isConnected).toBe(false);
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await waitFor(() => {
      const input = actions.mock.calls.find(([request]) => request.action === 'logKnowledge.itemComment')?.[0].input;
      expect(input).toMatchObject({ id: ITEM, bodyRichContent: { content: [{ content: [{ text: 'Keep this Item draft' }] }] } });
      expect(input).not.toHaveProperty('references');
    }, wait);
  });

  it('blocks a draft citation when its archive confirmation is older than the newest activity page', async () => {
    const { actions } = mount('admin', ITEM, '', { newerAttachmentEvents: NEWER_ACTIVITY_COUNT });
    upload(await attachmentRegion());
    await citeFile();
    await pasteComment('Draft with an archived citation');
    fireEvent.click(within(await attachmentRegion()).getByRole('button', { name: `${FILE} 삭제` }));
    const confirm = within(await screen.findByRole('dialog', { name: '파일 삭제' }, wait));
    const reason = 'Archived before the newer activity';
    fireEvent.change(confirm.getByRole('textbox', { name: /사유/ }), { target: { value: reason } });
    fireEvent.click(confirm.getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: '첨부' })).queryByRole('link', { name: FILE })).toBeNull(), wait);

    const activity = within(activityRegion());
    const older = activity.getByRole('button', { name: '이전 활동' });
    expect(activity.queryByText(reason)).toBeNull();
    const tombstone = await activity.findByText((_, node) => node?.textContent === '삭제된 파일 · 3–7행' && node.hasAttribute('aria-hidden'), {}, wait);
    expect(tombstone.closest('button, a')).toBeNull();
    expect(tombstone.parentElement?.querySelector('button, a, [tabindex]')).toBeNull();
    expect(activityRegion().textContent).not.toContain(FILE);
    expect(activity.getByRole('button', { name: '인용 제거' })).toBeTruthy();
    expect(activity.getByRole<HTMLButtonElement>('button', { name: '댓글 남기기' }).disabled).toBe(true);
    fireEvent.keyDown(activity.getByRole('textbox', { name: '댓글 작성' }), { key: 'Enter', ctrlKey: true });
    expect(actions.mock.calls.some(([request]) => request.action === 'logKnowledge.itemComment')).toBe(false);
    fireEvent.click(older);
    expect(await activity.findByText(reason, {}, wait)).toBeTruthy();
  });

  it('keeps a citation active when the newest activity page omits its file without archive confirmation', async () => {
    const { actions } = mount('admin', ITEM, '', { newerAttachmentEvents: NEWER_ACTIVITY_COUNT });
    upload(await attachmentRegion());
    await citeFile();
    await pasteComment('Draft with an active citation');
    const activity = within(activityRegion());
    expect(activity.getByRole('button', { name: '이전 활동' })).toBeTruthy();
    expect(activity.queryByRole('link', { name: FILE })).toBeNull();
    expect(activity.getByRole('button', { name: /rows-0412\.csv.*3.*7/ })).toBeTruthy();
    const send = activity.getByRole<HTMLButtonElement>('button', { name: '댓글 남기기' });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(actions.mock.calls.find(([request]) => request.action === 'logKnowledge.itemComment')?.[0].input)
      .toMatchObject({ references: [{ attachmentId: FILE_ID, rowFrom: 3, rowTo: 7 }] }), wait);
  });

  it('requires a reason, shows a reason refusal on the field, and archives the file for all earlier references', async () => {
    const { actions } = mount('admin');
    upload(await attachmentRegion());
    await citeFile();
    await pasteComment('Archive test comment');
    fireEvent.click(within(activityRegion()).getByRole('button', { name: '댓글 남기기' }));
    await waitFor(() => expect(within(activityRegion()).getByText('Archive test comment').closest('li')).not.toBeNull(), wait);
    const region = await attachmentRegion();
    fireEvent.click(within(region).getByRole('button', { name: `${FILE} 삭제` }));
    const confirm = within(await screen.findByRole('dialog', { name: '파일 삭제' }, wait));
    const reason = confirm.getByRole('textbox', { name: /사유/ });
    const remove = confirm.getByRole('button', { name: '삭제' });
    fireEvent.click(remove);
    expect(reason.getAttribute('aria-invalid')).toBe('true');
    expect(actions.mock.calls.some(([request]) => request.action.endsWith('DeleteFile'))).toBe(false);
    fireEvent.change(reason, { target: { value: FILE } });
    fireEvent.click(remove);
    expect(await confirm.findByText('사유에서 파일 이름을 빼 주세요.', {}, wait)).toBeTruthy();
    expect((reason as HTMLTextAreaElement).value).toBe(FILE);
    fireEvent.change(reason, { target: { value: '다른 항목에 올릴 파일' } });
    fireEvent.click(remove);
    expect(await waitFor(() => within(activityRegion()).getByText('다른 항목에 올릴 파일'), wait)).toBeTruthy();
    expect(within(await attachmentRegion()).queryByRole('link', { name: FILE })).toBeNull();
    const tombstone = within(activityRegion()).getByText((_, node) => node?.textContent === '삭제된 파일 · 3–7행' && node.hasAttribute('aria-hidden'));
    expect(tombstone.closest('button, a')).toBeNull();
    expect(tombstone.parentElement?.querySelector('button, a, [tabindex="0"]')).toBeNull();
  });

  it('re-reads itemDetail when itemAttachFiles succeeds (#4201)', async () => {
    const { actions, queries } = mount('admin');
    const region = await attachmentRegion();
    const detailReadsBefore = queries.mock.calls.filter(([req]) => req.endpoint === 'logKnowledge.itemDetail').length;
    upload(region);
    await waitFor(() => expect(actions.mock.calls.some(([req]) => req.action === 'logKnowledge.itemAttachFiles')).toBe(true), wait);
    await waitFor(() => {
      const detailReadsAfter = queries.mock.calls.filter(([req]) => req.endpoint === 'logKnowledge.itemDetail').length;
      expect(detailReadsAfter).toBeGreaterThan(detailReadsBefore);
      expect(onLinked).toHaveBeenCalledOnce();
    }, wait);
  });

  it('refreshes itemDetail when itemAttachFiles refuses id as archived or not_found (#4201)', async () => {
    const { actions, queries, query } = mount('admin');
    const region = await attachmentRegion();
    let mode: 'normal' | 'archived' | 'missing' = 'normal';
    queries.mockImplementation(async (request, signal) => {
      const response = await query(request, signal);
      if (request.endpoint === 'logKnowledge.itemDetail') {
        if (mode === 'missing') return { ...ok(null), outcome: 'empty' };
        if (mode === 'archived' && response.outcome === 'ok' && response.data) {
          const data = response.data as { item: Record<string, unknown> };
          return { ...response, data: { ...data, item: { ...data.item, publicationState: 'archived' } } };
        }
      }
      return response;
    });
    actions.mockImplementationOnce(async () => {
      mode = 'archived';
      return { ...answer(null), outcome: 'invalid', fieldErrors: [{ path: ['id'], code: 'archived' }] };
    });

    upload(region);
    expect(await screen.findByText('보관된 Item · 조회·이력 유지. 수정·판단 변경은 보관 해제 후 진행합니다.', {}, wait)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '파일 첨부' })).toBeNull();

    cleanup();
    const second = mount('admin');
    const secondRegion = await attachmentRegion();
    let missingSecond = false;
    second.queries.mockImplementation(async (request, signal) => {
      if (missingSecond && request.endpoint === 'logKnowledge.itemDetail') {
        return ok(null);
      }
      return second.query(request, signal);
    });
    second.actions.mockImplementationOnce(async () => {
      missingSecond = true;
      return { ...answer(null), outcome: 'invalid', fieldErrors: [{ path: ['id'], code: 'not_found' }] };
    });

    upload(secondRegion);
    expect(await screen.findByText('이 Item을 찾을 수 없습니다', {}, wait)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '파일 첨부' })).toBeNull();
  });
});
