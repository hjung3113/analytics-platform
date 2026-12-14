// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import type { ModelSpecData, SpecDraftData } from '../../../endpoints';
import { specMessages } from '../../../messages';
import { DraftEditor } from '../DraftDrawer';
import { knowledgeRegistry, mountWith } from '../../test-support';

const modelId = '00000003-0000-4000-8000-000000000008';
const revId = '00000007-0000-4000-8000-000000000001';
const registry = knowledgeRegistry(['knowledge:catalog-manage', 'knowledge:spec-publish', 'knowledge:item-publish'], {
  description: { ko: '로그', en: 'Log' },
  homeMenuId: 'log-knowledge-models',
});
const session = testSession(['platform:view', 'knowledge:catalog-manage', 'knowledge:spec-publish']);
const ok = (data: unknown) => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
const published: ModelSpecData = {
  revision: { id: revId, modelId, revisionNo: 1, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: 'Spec', docVersion: '1' }, contentSha256: 'a'.repeat(64), publishedAt: '2026-11-01T00:00:00Z', publishedBy: 'admin' },
  modules: [{ id: 'm1', moduleKey: 'ROBOT', name: 'Robot', parentModuleId: null }],
  events: [{ id: 'e1', moduleId: 'm1', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: 'on move', detailDocRef: null }],
  relations: [],
};
const openDraft: SpecDraftData = {
  revision: { id: revId, modelId, revisionNo: 2, state: 'draft', schemaVersion: 1, sourceDocRef: { docLabel: 'Spec', docVersion: '2' }, version: 3, createdAt: '2026-11-02T00:00:00Z', createdBy: 'admin' },
  modules: [{ id: 'm1', moduleKey: 'ROBOT', name: 'Robot', parentModuleId: null }],
  events: [{ id: 'e1', moduleId: 'm1', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: 'on move', detailDocRef: null }],
  relations: [],
};

const memoryLang = (lang: 'ko' | 'en') =>
  Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: () => lang, setItem: () => undefined, removeItem: () => undefined } });

let nextOutcome: ActionResponse<never>['outcome'] = 'not_found';
let revisions: { id: string; revisionNo: number; state: string; version: number }[] = [];
let writes: MenuAction[] = [];
let restoreGeometry: () => void;

const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });

beforeEach(() => {
  memoryLang('ko');
  nextOutcome = 'not_found';
  revisions = [{ id: revId, revisionNo: 2, state: 'draft', version: 3 }];
  writes = [];
  restoreGeometry = stubCompactTableGeometry();
});

afterEach(() => {
  cleanup();
  restoreGeometry();
  vi.restoreAllMocks();
});

function mountDraft(revisionId: string | null, onClose = vi.fn()) {
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async (req: MenuQuery) => {
      if (req.endpoint === 'logKnowledge.modelSpec') return ok(published);
      if (req.endpoint === 'logKnowledge.modelSpecRevisions') return ok({ rows: revisions, total: revisions.length });
      if (req.endpoint === 'logKnowledge.specDraft') return ok(revisionId ? openDraft : null);
      return ok(null);
    },
    menuAction: async (req: MenuAction) => {
      writes.push(req);
      return { outcome: nextOutcome, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>;
    },
  });
  mountWith({ registry, adapter, ui: <DraftEditor modelId={modelId} modelLabel="M-100" revisionId={revisionId} onClose={onClose} /> });
  return { onClose };
}

describe('DraftEditor refusal handling (#4191 addition)', () => {
  it('shows notFound and preserves typed source fields when specDraftCreate returns not_found', async () => {
    mountDraft(null);
    const label = await screen.findByLabelText<HTMLInputElement>('원본 문서· 필수', {}, slow);
    const version = screen.getByLabelText<HTMLInputElement>('문서 버전· 필수');
    fireEvent.change(label, { target: { value: 'Spec X' } });
    fireEvent.change(version, { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: '초안 작성' }));

    expect(await screen.findByText(specMessages.notFound.ko, {}, slow)).toBeTruthy();
    expect(screen.queryByText(specMessages.draftResultUnknown.ko)).toBeNull();
    expect(screen.queryByText(specMessages.draftAlreadyClosed.ko)).toBeNull();
    expect(screen.queryByRole('button', { name: '최신 발행본 확인' })).toBeNull();
    expect(label.value).toBe('Spec X');
    expect(version.value).toBe('9');
    expect(label.disabled).toBe(false);
  });

  it('shows notFound and keeps typed draft text editable when specDraftSave returns not_found', async () => {
    mountDraft(revId);
    const tsv = await screen.findByLabelText<HTMLTextAreaElement>('명세 TSV', {}, slow);
    await waitFor(() => expect(tsv.value).toContain('Robot'), slow);
    const typed = 'kind\tmodule\nmodule\tKeptByUser';
    fireEvent.change(tsv, { target: { value: typed } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText(specMessages.notFound.ko, {}, slow)).toBeTruthy();
    expect(screen.queryByText(specMessages.draftResultUnknown.ko)).toBeNull();
    expect(screen.queryByText(specMessages.draftAlreadyClosed.ko)).toBeNull();
    expect(screen.queryByRole('button', { name: '최신 발행본 확인' })).toBeNull();
    expect(tsv.value).toBe(typed);
    expect(tsv.disabled).toBe(false);
  });

  it('closes the open publish dialog, shows notFound, and keeps the draft text visible when specPublish returns not_found', async () => {
    const { onClose } = mountDraft(revId);
    const tsv = await screen.findByLabelText<HTMLTextAreaElement>('명세 TSV', {}, slow);
    await waitFor(() => expect(tsv.value).toContain('Robot'), slow);

    fireEvent.click(screen.getByRole('button', { name: '발행' }));
    const dialog = await screen.findByRole('dialog', { name: '명세 발행 확인' }, slow);
    fireEvent.click(within(dialog).getByRole('button', { name: '확인하고 발행' }));

    expect(await screen.findByText(specMessages.notFound.ko, {}, slow)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), slow);
    expect(screen.queryByText(specMessages.draftResultUnknown.ko)).toBeNull();
    expect(screen.queryByText(specMessages.draftAlreadyClosed.ko)).toBeNull();
    expect(screen.queryByRole('button', { name: '최신 발행본 확인' })).toBeNull();
    expect(tsv.value).toContain('Robot');
    expect(tsv.disabled).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes the open reject dialog, shows notFound, and keeps typed draft text visible when specReject returns not_found', async () => {
    const { onClose } = mountDraft(revId);
    const tsv = await screen.findByLabelText<HTMLTextAreaElement>('명세 TSV', {}, slow);
    await waitFor(() => expect(tsv.value).toContain('Robot'), slow);
    const typed = 'kind\tmodule\nmodule\tUnsavedDraftText';
    fireEvent.change(tsv, { target: { value: typed } });

    fireEvent.click(screen.getByRole('button', { name: '반려' }));
    const dialog = await screen.findByRole('dialog', { name: '초안 반려' }, slow);
    fireEvent.change(within(dialog).getByLabelText('반려 사유'), { target: { value: 'needs rework' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '반려 확인' }));

    expect(await screen.findByText(specMessages.notFound.ko, {}, slow)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), slow);
    expect(screen.queryByText(specMessages.draftResultUnknown.ko)).toBeNull();
    expect(screen.queryByText(specMessages.draftAlreadyClosed.ko)).toBeNull();
    expect(screen.queryByRole('button', { name: '최신 발행본 확인' })).toBeNull();
    expect(tsv.value).toBe(typed);
    expect(tsv.disabled).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('clears conflict recovery and keeps user text when recovery create returns not_found', async () => {
    nextOutcome = 'conflict';
    revisions = [{ id: revId, revisionNo: 1, state: 'published', version: 1 }];
    mountDraft(revId);
    const tsv = await screen.findByLabelText<HTMLTextAreaElement>('명세 TSV', {}, slow);
    await waitFor(() => expect(tsv.value).toContain('Robot'), slow);
    const typed = 'kind\tmodule\nmodule\tRecoveryDraftText';
    fireEvent.change(tsv, { target: { value: typed } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    fireEvent.click(await screen.findByRole('button', { name: '최신 발행본 확인' }, slow));
    await screen.findByRole('group', { name: '현재 발행본 r1' }, slow);
    nextOutcome = 'not_found';
    fireEvent.click(screen.getByRole('button', { name: '내 입력 유지' }));

    expect(await screen.findByText(specMessages.notFound.ko, {}, slow)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '최신 발행본 확인' })).toBeNull();
    expect(tsv.value).toBe(typed);
    expect(tsv.disabled).toBe(false);
  });

  it('shows the English notFound sentence without distinguishing hidden from missing targets', async () => {
    memoryLang('en');
    mountDraft(revId);
    const tsv = await screen.findByLabelText<HTMLTextAreaElement>('Specification TSV', {}, slow);
    await waitFor(() => expect(tsv.value).toContain('Robot'), slow);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(specMessages.notFound.en, {}, slow)).toBeTruthy();
    expect(screen.queryByText(specMessages.draftResultUnknown.en)).toBeNull();
  });

  it.each([
    ['error', specMessages.draftResultUnknown.ko],
    ['unknown', specMessages.draftResultUnknown.ko],
    ['forbidden', specMessages.releasePermissionDenied.ko],
  ] as const)('keeps %s outcome behavior unchanged', async (outcome, expectedText) => {
    nextOutcome = outcome;
    mountDraft(revId);
    const tsv = await screen.findByLabelText<HTMLTextAreaElement>('명세 TSV', {}, slow);
    await waitFor(() => expect(tsv.value).toContain('Robot'), slow);
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText(expectedText, {}, slow)).toBeTruthy();
  });

  it('keeps conflict outcome behavior unchanged on publish dialog', async () => {
    nextOutcome = 'conflict';
    mountDraft(revId);
    const tsv = await screen.findByLabelText<HTMLTextAreaElement>('명세 TSV', {}, slow);
    await waitFor(() => expect(tsv.value).toContain('Robot'), slow);
    fireEvent.click(screen.getByRole('button', { name: '발행' }));
    const dialog = await screen.findByRole('dialog', { name: '명세 발행 확인' }, slow);
    fireEvent.click(within(dialog).getByRole('button', { name: '확인하고 발행' }));

    expect(await screen.findByText(specMessages.draftWriteConflict.ko, {}, slow)).toBeTruthy();
    expect(screen.getByRole('button', { name: '최신 발행본 확인' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
