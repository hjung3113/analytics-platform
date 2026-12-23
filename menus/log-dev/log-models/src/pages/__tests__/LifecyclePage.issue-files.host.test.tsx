// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { groupId, spaceId, UPLOAD_FILE_MAX_BYTES_BY_PROFILE, type ActionResponse, type ApiResponse, type RoundWorkspace, type RowReference } from '@ap/contracts';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { manifests } from '../../index';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction, usePlatform } from '@ap/kernel';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { Cpu } from 'lucide-react';
import { ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ITEM_DECIDE, FOLLOWUP_REQUEST, actionNamed, endpointNamed, type IssueActivityEntry, type Project, type RoundDetail, type ValidationIssueDetail } from '../../endpoints';
import LifecyclePage from '../LifecyclePage';
import { loadCommentEditor } from './comment-editor-support';

const registry = createRegistry({
  permissions: [ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ITEM_DECIDE, FOLLOWUP_REQUEST],
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-models' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: manifests,
});
function Slot() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} />;
}
const ITEM = '0000000a-0000-4000-8000-000000000001';
const OTHER_ITEM = '0000000a-0000-4000-8000-000000000004';
const PROJECT_ID = '0000000a-0000-4000-8000-000000000002';
const ROUND_ID = '0000000a-0000-4000-8000-000000000003';
const project = {
  id: PROJECT_ID, modelId: PROJECT_ID, model: { code: 'ETCH-300', name: '식각', vendorName: '설비사' }, kind: 'new', stage: 'alpha',
  owner: { id: PROJECT_ID, displayName: 'Developer' }, softwareId: null, targetDate: null, nextStages: [], reopenTo: null, openRound: { id: ROUND_ID, seq: 3 }, version: '1',
  gateTarget: null, gate: { latest: null },
} as Project;
const round = {
  id: ROUND_ID, projectId: PROJECT_ID, seq: 3, stage: 'alpha', status: 'open', version: '1', sampleManifestDigest: '',
  sampleSet: { sourceOwner: 'team', files: [] }, gateDecisions: [], gateAvailability: { reasons: [], decisions: {} }, basis: {},
} as unknown as RoundDetail;
const FILE = 'rows-0412.csv';
const CSV = 'time,value\na,1\nb,2\nc,3\nd,4\ne,5\nf,6';
const wait = { timeout: 8000 };
vi.setConfig({ testTimeout: 20000 });

// Load the lazy comment editor first, so its import time does not count against a wait inside a test (#4079).
beforeAll(loadCommentEditor);
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const FILE_ID = '0000000a-0000-4000-8000-000000000091';
const SEED_ID = '0000000a-0000-4000-8000-000000000092';
const ACTOR = '0000000a-0000-4000-8000-000000000093';
const HASH = 'a'.repeat(64);
const AT = '2026-12-04T09:00:00Z';
const SEED_NAME = 'synthetic-sample-01.log';
const ARCHIVED_MESSAGE = '삭제된 파일의 인용을 빼거나 다른 파일의 행을 인용해 주세요.';
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
const answer = (data: unknown): ActionResponse<never> => ({ outcome: 'ok', data, fieldErrors: [], replayed: false, version: null, correlationId: 'test' }) as ActionResponse<never>;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(deliver => { resolve = deliver; });
  return { promise, resolve };
}
type FixtureFile = { id: string; fileName: string; sizeBytes: number; uploadedBy: string; uploadedAt: string };
const uploaded = { id: FILE_ID, name: FILE, size: CSV.length, mimeType: 'text/csv', sha256: HASH };
function fileRow(id: string, fileName: string): FixtureFile {
  return { id, fileName, sizeBytes: CSV.length, uploadedBy: ACTOR, uploadedAt: AT };
}
function ScopeProbe() {
  const { scope, global } = usePlatform();
  return <output aria-label="Scope">{global.scopeId}: {scope.status}</output>;
}

function mount(role: 'admin' | 'engineer' | 'viewer' | 'delete-and-triage', id = ITEM, initialScope?: string, surface: 'standalone' | 'workspace' = 'standalone') {
  const attached: FixtureFile[] = [fileRow(SEED_ID, SEED_NAME)];
  let activity: IssueActivityEntry[] = attached.map(file => ({
    kind: 'attachment', id: file.id, attachmentId: file.id, fileName: file.fileName, sizeBytes: file.sizeBytes,
    action: 'attached', reason: null, actorId: ACTOR, at: AT,
  }));
  const rights = {
    admin: [ISSUE_CONTRIBUTE, ROUND_MANAGE, 'console:access'],
    engineer: [ISSUE_CONTRIBUTE],
    viewer: [],
    'delete-and-triage': ['console:access', ISSUE_TRIAGE],
  } as const;
  const permissions = ['platform:view' as const, ...rights[role]];
  const allowedTransitions: ValidationIssueDetail['allowedTransitions'] = role === 'delete-and-triage'
    ? [{ toState: 'dismissed', requirements: {
      reason: 'required', assigneeActorId: 'optional', basisCommentId: 'optional', occurrenceId: 'forbidden', duplicateOfIssueId: 'optional',
    } }]
    : [];
  let session = testSession(permissions, { user: { id: ACTOR } });
  const listeners = new Set<() => void>();
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    fileDownloadHref: fileId => `/api/files/${fileId}`,
    uploadFile: async () => answer(uploaded),
    menuQuery: async request => {
      const params = request.params as Record<string, unknown>;
      if (request.endpoint === 'logLifecycle.issueAttachmentPreview') {
        const from = Number(params.from);
        const rows = Array.from({ length: 8 - from }, (_, i) => ({ row: from + i, cells: ['value', String(from + i)] }));
        return ok({
          attachmentId: params.attachmentId, sha256: HASH, rows, format: 'text', encoding: 'utf-8', delimiter: 'comma',
          sheet: null, sheets: [], encodingReplaced: false, nextFrom: null, truncated: { columns: false, cells: false },
        });
      }
      if (request.endpoint === 'logLifecycle.validationIssueActivity') {
        return ok({ rows: Array.isArray(params.categories) ? activity.filter(entry => entry.kind === 'attachment') : activity });
      }
      if (request.endpoint === 'logLifecycle.projectDetail') return ok(project);
      if (request.endpoint === 'logLifecycle.roundWorkspace') return ok({
        project: { ...project, softwareLabel: null }, materials: { rows: [] },
        rounds: [{ id: round.id, seq: round.seq, stage: round.stage, status: round.status, sampleCount: 0,
          validation: null, gateDecision: null, latestRequestCreatedAt: null, latestAttempt: null,
          roundLogFiles: { roundId: round.id, seq: round.seq, rows: [] }, latestOpinions: [], vfSnapshot: null, failureCount: 0, ruleChanges: null }],
      } satisfies RoundWorkspace);
      if (request.endpoint === 'logLifecycle.roundDetail') return ok(round);
      if (request.endpoint === 'logLifecycle.validationIssueDetail') return ok({
        id: params.issueId === OTHER_ITEM ? OTHER_ITEM : id, projectId: PROJECT_ID, firstRoundId: ROUND_ID,
        title: params.issueId === OTHER_ITEM ? 'Other validation issue' : 'Synthetic validation issue', body: 'Details',
        expected: null, actual: null, repro: null, reporterActorId: ACTOR, createdAt: AT, displayNo: 1,
        state: 'reported', assigneeActorId: null, lastTransition: null, stateVersion: '0', allowedTransitions, occurrences: { rows: [] },
      });
      return ok({ rows: [], total: 0 });
    },
    menuAction: async request => {
      const input = request.input as Record<string, unknown>;
      if (request.action === 'logLifecycle.validationIssueAttachFiles') {
        const [id] = input.attachmentIds as [string];
        const file = fileRow(id, FILE);
        attached.push(file);
        activity.push({ kind: 'attachment', id, actorId: ACTOR, at: AT, attachmentId: id,
          fileName: FILE, sizeBytes: file.sizeBytes, action: 'attached', reason: null });
      }
      if (request.action === 'logLifecycle.validationIssueComment') {
        const references = (input.references as RowReference[] | undefined) ?? [];
        const bodyRichContent = input.bodyRichContent as never;
        const text = (input.bodyRichContent as { content: { content: { text: string }[] }[] }).content[0]?.content[0]?.text ?? '';
        activity.push({ kind: 'comment', id: 'comment', at: AT, actorId: ACTOR, body: text, bodyRichContent, correctsCommentId: null,
          references: references.map(ref => ({ ...ref, fileName: FILE, deleted: false })) });
      }
      if (request.action === 'logLifecycle.validationIssueDeleteFile') {
        const file = attached.find(entry => entry.id === input.attachmentId);
        if (!file) throw new Error('Missing fixture file');
        if (input.reason === file.fileName) {
          return { ...answer(null), outcome: 'invalid', fieldErrors: [{ path: ['reason'], code: 'contains_file_name' }] };
        }
        attached.splice(attached.indexOf(file), 1);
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
  const workspace = surface === 'workspace';
  const path = workspace ? `/logDev/log-model-project/${PROJECT_ID}` : initialScope ? `/log/models/${PROJECT_ID}/rounds/${ROUND_ID}` : `/logDev/log-model-round/${PROJECT_ID}/${ROUND_ID}`;
  window.history.replaceState(null, '', `${path}?v=1&issue=${id}${initialScope ? `&scopeId=${initialScope}` : ''}${workspace ? `&stage=validate&view=verify&round=${ROUND_ID}` : ''}`);
  const refreshRoundOnly = {
    ...actionNamed('roundClose'),
    id: 'test.refreshRoundOnly',
    invalidates: [endpointNamed('roundDetail')],
  };
  const refreshActivityOnly = { ...refreshRoundOnly, id: 'test.refreshActivityOnly', invalidates: [endpointNamed('validationIssueActivity')] };
  let refreshRound = async () => {};
  let refreshActivity = async () => {};
  function RefreshRound() {
    const action = useMenuAction(refreshRoundOnly);
    const activity = useMenuAction(refreshActivityOnly);
    refreshActivity = async () => { await activity.run({ id: ROUND_ID }, { expectedVersion: '1' }); };
    refreshRound = async () => { await action.run({ id: ROUND_ID }, { expectedVersion: '1' }); };
    return null;
  }
  render(<StrictMode><I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider>
    <LifecyclePage params={{ projectId: PROJECT_ID, ...(!workspace && { roundId: ROUND_ID }) }} />
    <RefreshRound /><Slot />{initialScope && <ScopeProbe />}
  </DetailPanelSlotProvider></PlatformProvider></I18nProvider></StrictMode>);
  function replaceSession(rights: readonly (typeof permissions)[number][], actor = ACTOR) {
    act(() => {
      session = testSession(rights, { user: { id: actor } });
      listeners.forEach(listener => listener());
    });
  }
  return { actions, queries, uploads, execute, query, refreshRound: () => refreshRound(), refreshActivity: () => refreshActivity(),
    changeSession: () => replaceSession(permissions, '0000000a-0000-4000-8000-000000000094'),
    setContribution: (allowed: boolean) => replaceSession(allowed ? permissions : permissions.filter(permission => permission !== ISSUE_CONTRIBUTE)),
  };
}
const attachmentRegion = () => screen.findByRole('region', { name: '첨부' }, wait);
const activityRegion = () => document.querySelector<HTMLElement>('[data-detail-region="activity"]')!;
const upload = (region: HTMLElement, file = new File([CSV], FILE, { type: 'text/csv' })) =>
  fireEvent.change(region.querySelector('input[type="file"]')!, { target: { files: [file] } });
const pasteComment = async (text: string) => {
  const editor = await within(activityRegion()).findByRole('textbox', { name: '댓글 작성' }, wait);
  fireEvent.paste(editor, { clipboardData: { files: [], items: [], getData: (type: string) => type === 'text/plain' ? text : '' } });
};

async function citeFile(name = FILE) {
  fireEvent.click(await waitFor(() => within(screen.getByRole('region', { name: '첨부' })).getByRole('button', { name: `${name} 미리보기` }), wait));
  const dialog = within(await screen.findByRole('dialog', { name }, wait));
  fireEvent.click(await dialog.findByRole('button', { name: '3행' }, wait));
  fireEvent.click(dialog.getByRole('button', { name: '7행' }), { shiftKey: true });
  fireEvent.click(dialog.getByRole('button', { name: '인용' }));
}

async function closeIssue() {
  fireEvent.click(screen.getByRole('button', { name: '상세 닫기' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: '상세 닫기' })).toBeNull(), wait);
}

function changeIssueUrl(values: Record<string, string>) {
  const params = new URLSearchParams(window.location.search);
  for (const [key, value] of Object.entries(values)) params.set(key, value);
  act(() => {
    window.history.pushState(null, '', `?${params}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

describe('Validation issue attachment files in Strict Mode', () => {
  it('offers attachment with the write right and refuses over 64 MiB before upload', async () => {
    const { uploads } = mount('admin');
    const region = await attachmentRegion();
    expect(within(region).getByRole('button', { name: '파일 첨부' })).toBeTruthy();
    const oversized = new File(['x'], 'too-large.csv');
    Object.defineProperty(oversized, 'size', { value: UPLOAD_FILE_MAX_BYTES_BY_PROFILE['data-file'] + 1 });
    upload(region, oversized);
    expect(await within(region).findByRole('alert')).toHaveTextContent('64 MB를 넘는 파일');
    expect(uploads).not.toHaveBeenCalled();
  });

  it('keeps the attach control when the last active file is deleted', async () => {
    mount('admin');
    const region = await attachmentRegion();
    fireEvent.click(await within(region).findByRole('button', { name: 'synthetic-sample-01.log 삭제' }, wait));
    const confirm = within(await screen.findByRole('dialog', { name: '파일 삭제' }, wait));
    fireEvent.change(confirm.getByRole('textbox', { name: /사유/ }), { target: { value: '다른 항목에 올릴 파일' } });
    fireEvent.click(confirm.getByRole('button', { name: '삭제' }));
    expect(await screen.findByText('첨부한 파일이 없습니다.', {}, wait)).toBeTruthy();
    expect(within(await attachmentRegion()).getByRole('button', { name: '파일 첨부' })).toBeEnabled();
  });

  it('withholds attachment and delete from a viewer', async () => {
    mount('viewer', ITEM);
    const region = await attachmentRegion();
    expect(within(region).getAllByRole('button', { name: /미리보기$/ })).toBeTruthy();
    expect(within(region).queryByRole('button', { name: '파일 첨부' })).toBeNull();
    expect(within(region).queryByRole('button', { name: /삭제$/ })).toBeNull();
  });

  async function proveAttachmentScroll(surface: 'standalone' | 'workspace') {
    const { queries, query } = mount('admin', ITEM, undefined, surface);
    const comment = 'Activity before the attachments return';
    await within(await attachmentRegion()).findByRole('link', { name: SEED_NAME }, wait);
    await within(activityRegion()).findByRole('link', { name: SEED_NAME }, wait);
    await pasteComment(comment);

    // jsdom has no layout. The stand-in has no scroll room; the detail has 300 px until its file rows add height.
    const main = document.querySelector<HTMLElement>('[data-detail-main-scroll]')!;
    const visibleGrid = () => main.querySelector('[data-detail-regions]:not([hidden])');
    const room = () => {
      const grid = visibleGrid();
      if (!grid?.querySelector('[data-detail-region="activity"]')) return 0;
      return grid.querySelector(`[data-detail-region="body"] a[download="${SEED_NAME}"]`) ? 400 : 300;
    };
    let offset = 0;
    Object.defineProperty(main, 'scrollTop', {
      get() { offset = Math.min(offset, room()); return offset; },
      set(value: number) { offset = Math.max(0, Math.min(value, room())); },
    });
    const savedOffset = 360;
    act(() => { main.scrollTop = savedOffset; main.dispatchEvent(new Event('scroll')); });
    expect(main.scrollTop).toBe(savedOffset);

    let releaseDetail = () => {};
    let releaseFiles = () => {};
    const detailPending = new Promise<void>(resolve => { releaseDetail = resolve; });
    const filesPending = new Promise<void>(resolve => { releaseFiles = resolve; });
    queries.mockImplementation(async (request, signal) => {
      const params = request.params as { categories?: string[] };
      if (request.endpoint === 'logLifecycle.validationIssueDetail') await detailPending;
      if (request.endpoint === 'logLifecycle.validationIssueActivity' && params.categories?.includes('attachment')) await filesPending;
      return query(request, signal);
    });
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    try {
      fireEvent.click(within(activityRegion()).getByRole('button', { name: '댓글 남기기' }));
      await waitFor(() => expect(activityRegion().closest('[hidden]')).not.toBeNull(), wait);
      act(() => { main.dispatchEvent(new Event('scroll')); });
      expect(main.scrollTop).toBe(0);

      await act(async () => releaseDetail());
      expect(await within(activityRegion()).findByText(comment, {}, wait)).toBeVisible();
      expect(within(await attachmentRegion()).queryByRole('link', { name: SEED_NAME })).toBeNull();
      expect(main.scrollTop).toBe(300);

      const pastFollowWindowMs = 1200;
      act(() => { vi.advanceTimersByTime(pastFollowWindowMs); });
      await act(async () => releaseFiles());
      expect(await within(await attachmentRegion()).findByRole('link', { name: SEED_NAME }, wait)).toBeVisible();
      act(() => { vi.advanceTimersToNextFrame(); });
      expect(main.scrollTop).toBe(savedOffset);
    } finally {
      releaseDetail();
      releaseFiles();
      vi.useRealTimers();
    }
  }
  it('restores the issue drawer scroll when attachments answer after the follow window', () => proveAttachmentScroll('standalone'));
  it('restores the project issue drawer scroll when attachments answer after the follow window', () => proveAttachmentScroll('workspace'));

  it('uploads, cites 3–7, sends the reference and reopens its window', async () => {
    const { actions, queries } = mount('admin');
    upload(await attachmentRegion());
    const link = await waitFor(() => within(screen.getByRole('region', { name: '첨부' })).getByRole('link', { name: FILE }), wait);
    expect(link).toHaveAttribute('download', FILE);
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
    expect(actions.mock.calls.find(([request]) => request.action === 'logLifecycle.validationIssueComment')?.[0].input).toMatchObject({
      references: [{ attachmentId: expect.any(String), sha256: expect.stringMatching(/^[a-f0-9]{64}$/), sheet: null, delimiter: 'comma', rowFrom: 3, rowTo: 7 }],
    });
    fireEvent.click(within(entry).getByRole('button', { name: chip }));
    const read = within(await screen.findByRole('dialog', { name: FILE }, wait));
    expect(await read.findByText('3–7행 선택 (5행)', {}, wait)).toBeTruthy();
    expect(read.queryByRole('button', { name: '인용' })).toBeNull();
    expect(queries.mock.calls.filter(([request]) => request.endpoint === 'logLifecycle.issueAttachmentPreview').at(-1)?.[0].params).toMatchObject({ from: 3 });
  });

  it('keeps the body and cited rows together across closing and reopening only that issue', async () => {
    const { actions } = mount('admin');
    const draft = 'Keep these rows with this issue';
    const chip = /rows-0412\.csv.*3.*7/;
    const editor = () => screen.findByRole('textbox', { name: '댓글 작성' }, wait);
    const close = async () => {
      fireEvent.click(screen.getByRole('button', { name: '상세 닫기' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: '상세 닫기' })).toBeNull(), wait);
    };
    const reopen = (id: string) => {
      act(() => {
        window.history.pushState(null, '', `?v=1&issue=${id}`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      return editor();
    };

    upload(await attachmentRegion());
    await citeFile();
    await pasteComment(draft);
    expect(within(activityRegion()).getByRole('button', { name: chip })).toBeTruthy();
    await close();

    expect(await reopen(OTHER_ITEM)).toHaveTextContent(/^$/);
    expect(within(activityRegion()).queryByRole('button', { name: chip })).toBeNull();
    await close();

    expect(await reopen(ITEM)).toHaveTextContent(draft);
    expect(await within(activityRegion()).findByRole('button', { name: chip }, wait)).toBeTruthy();
    fireEvent.click(within(activityRegion()).getByRole('button', { name: '댓글 남기기' }));
    await waitFor(() => {
      const input = actions.mock.calls.find(([request]) => request.action === 'logLifecycle.validationIssueComment')?.[0].input as
        { references?: RowReference[] } | undefined;
      expect(input).toMatchObject({ issueId: ITEM,
        bodyRichContent: { content: [{ type: 'paragraph', content: [{ type: 'text', text: draft }] }] } });
      expect(input?.references).toEqual([{ attachmentId: FILE_ID, sha256: HASH, sheet: null, delimiter: 'comma', rowFrom: 3, rowTo: 7 }]);
    }, wait);
    expect(await within(activityRegion()).findByText(draft, {}, wait)).toBeTruthy();
    expect(await editor()).toHaveTextContent(/^$/);
    expect(within(activityRegion()).queryByRole('button', { name: '인용 제거' })).toBeNull();
  });

  it('restores an archived citation as a removable tombstone and blocks sending until removed', async () => {
    const { actions, queries, execute, query } = mount('admin');
    upload(await attachmentRegion());
    await citeFile();
    await citeFile(SEED_NAME);
    await pasteComment('Keep the surviving rows');
    await closeIssue();

    await execute({ action: 'logLifecycle.validationIssueDeleteFile', context: {}, idempotencyKey: FILE_ID,
      input: { issueId: ITEM, attachmentId: FILE_ID, reason: 'Archived by another admin' } });
    let resolveRead = () => {};
    const pending = new Promise<void>(resolve => { resolveRead = resolve; });
    queries.mockImplementation(async (request, signal) => {
      const params = request.params as { categories?: string[] };
      if (request.endpoint === 'logLifecycle.validationIssueActivity' && params.categories?.includes('attachment')) await pending;
      return query(request, signal);
    });
    changeIssueUrl({ issue: ITEM });
    try {
      expect(await screen.findByRole('textbox', { name: '댓글 작성' }, wait)).toHaveTextContent('Keep the surviving rows');
      expect(activityRegion()).not.toHaveTextContent(FILE);
      expect(within(activityRegion()).getByRole('button', { name: '댓글 남기기' })).toHaveAccessibleDescription('인용한 파일을 확인하고 있습니다.');
    } finally {
      resolveRead();
    }
    await waitFor(() => expect(within(screen.getByRole('region', { name: '첨부' })).getByRole('button', { name: `${SEED_NAME} 미리보기` })).toBeVisible(), wait);
    const activity = within(activityRegion());
    const editor = await activity.findByRole('textbox', { name: '댓글 작성' }, wait);
    expect(editor).toHaveTextContent('Keep the surviving rows');
    expect(activityRegion()).not.toHaveTextContent(FILE);
    expect(activity.getByRole('button', { name: /synthetic-sample-01\.log.*3.*7/ })).toBeEnabled();
    const tombstone = activity.getByText((_, node) => node?.textContent === '삭제된 파일 · 3–7행' && node.hasAttribute('aria-hidden'));
    expect(tombstone.closest('button, a')).toBeNull();
    expect(tombstone.parentElement).not.toHaveAttribute('tabindex');
    expect(tombstone.parentElement?.querySelector('button, a, [tabindex]')).toBeNull();
    const previewCalls = () => queries.mock.calls.filter(([request]) => request.endpoint === 'logLifecycle.issueAttachmentPreview');
    const previousPreviews = previewCalls().length;
    fireEvent.click(tombstone);
    expect(screen.queryByRole('dialog', { name: FILE })).toBeNull();
    expect(previewCalls()).toHaveLength(previousPreviews);
    const send = activity.getByRole('button', { name: '댓글 남기기' });
    expect(send).toBeDisabled();
    expect(send).toHaveAccessibleDescription(ARCHIVED_MESSAGE);
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
    expect(actions.mock.calls.some(([request]) => request.action === 'logLifecycle.validationIssueComment')).toBe(false);

    fireEvent.click(within(tombstone.parentElement!.parentElement!).getByRole('button', { name: '인용 제거' }));
    expect(tombstone).not.toBeInTheDocument();
    expect(send).toBeEnabled();
    fireEvent.click(send);
    await waitFor(() => expect(actions.mock.calls.find(([request]) => request.action === 'logLifecycle.validationIssueComment')?.[0].input)
      .toMatchObject({ issueId: ITEM, references: [{ attachmentId: SEED_ID, rowFrom: 3, rowTo: 7 }] }), wait);
  });

  it.each(['session', 'validated Scope'])('clears the body and citations when the %s changes with the issue closed', async boundary => {
    const { changeSession } = mount('admin', ITEM, boundary === 'validated Scope' ? 'S1' : undefined);
    if (boundary === 'validated Scope') await waitFor(() => expect(screen.getByLabelText('Scope')).toHaveTextContent('S1: valid'), wait);
    upload(await attachmentRegion());
    await citeFile();
    await pasteComment('Draft from the previous context');
    expect(within(activityRegion()).getByRole('textbox', { name: '댓글 작성' })).toHaveTextContent('Draft from the previous context');
    expect(within(activityRegion()).getByRole('button', { name: /rows-0412\.csv.*3.*7/ })).toBeEnabled();
    await closeIssue();

    if (boundary === 'session') changeSession();
    else {
      changeIssueUrl({ scopeId: 'S2' });
      await waitFor(() => expect(screen.getByLabelText('Scope')).toHaveTextContent('S2: valid'), wait);
    }
    changeIssueUrl({ issue: ITEM });
    await waitFor(() => expect(within(screen.getByRole('region', { name: '첨부' })).getByRole('button', { name: `${SEED_NAME} 미리보기` })).toBeVisible(), wait);
    expect(within(activityRegion()).getByRole('textbox', { name: '댓글 작성' })).toHaveTextContent(/^$/);
    expect(within(activityRegion()).queryByRole('button', { name: '인용 제거' })).toBeNull();
  });

  it.each(['during the link', 'after the reread'])('links a second upload that finishes %s', async timing => {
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
      if (timing === 'after the reread') {
        completeFirst();
        await waitFor(() => within(screen.getByRole('region', { name: '첨부' })).getByRole('link', { name: FILE }), wait);
      }
      completeUpload();
      if (timing === 'during the link') {
        await waitFor(() => expect(within(region).queryAllByRole('progressbar')).toHaveLength(0), wait);
      }
    } finally {
      completeFirst();
    }
    await waitFor(() => expect(actions.mock.calls.filter(([request]) => request.action === 'logLifecycle.validationIssueAttachFiles')
      .map(([request]) => (request.input as { attachmentIds: string[] }).attachmentIds)).toEqual([[secondId], [FILE_ID]]), wait);
  });

  it('blocks a fresh file deletion and defers a queued file link during the Round reread', async () => {
    const { actions, uploads, execute, queries, query, refreshRound } = mount('admin');
    const firstLink = deferred<void>();
    const secondUpload = deferred<void>();
    const roundProof = deferred<void>();
    const secondId = '0000000a-0000-4000-8000-000000000094';
    const linkedIds = () => actions.mock.calls
      .filter(([request]) => request.action === 'logLifecycle.validationIssueAttachFiles')
      .flatMap(([request]) => (request.input as { attachmentIds: string[] }).attachmentIds);
    const deleteCalls = () => actions.mock.calls.filter(([request]) => request.action === 'logLifecycle.validationIssueDeleteFile');
    uploads.mockImplementationOnce(async () => { await secondUpload.promise; return answer({ ...uploaded, id: secondId }); });
    uploads.mockResolvedValueOnce(answer(uploaded));
    actions.mockImplementationOnce(async request => { await firstLink.promise; return execute(request); });
    const region = await attachmentRegion();
    try {
      upload(region);
      upload(region);
      await waitFor(() => expect(linkedIds()).toEqual([FILE_ID]), wait);
      await act(async () => secondUpload.resolve());
      await waitFor(() => expect(within(region).queryAllByRole('progressbar')).toHaveLength(0), wait);
      fireEvent.click(await within(region).findByRole('button', { name: `${SEED_NAME} 삭제` }, wait));
      const dialog = await screen.findByRole('dialog', { name: '파일 삭제' }, wait);
      const reason = within(dialog).getByRole('textbox', { name: /사유/ });
      const submit = within(dialog).getByRole('button', { name: '삭제' });
      fireEvent.change(reason, { target: { value: 'Synthetic deletion reason' } });
      queries.mockImplementation(async (request, signal) => {
        if (request.endpoint === 'logLifecycle.roundDetail') await roundProof.promise;
        return query(request, signal);
      });
      await act(refreshRound);
      await waitFor(() => expect(document.querySelector('[data-detail-held-body][inert]')).toBeTruthy(), wait);
      expect(within(dialog).getByText('차수 정보를 읽는 동안에는 첨부를 추가하거나 삭제할 수 없습니다.')).toBeVisible();
      expect(submit).toBeDisabled();
      fireEvent.click(submit);
      fireEvent.submit(reason.closest('form')!);
      expect(deleteCalls()).toHaveLength(0);
      await act(async () => firstLink.resolve());
      expect(linkedIds()).toEqual([FILE_ID]);
      expect(document.querySelector('[data-detail-held-body][inert]')).toBeTruthy();
      await act(async () => roundProof.resolve());
      await waitFor(() => expect(linkedIds()).toEqual([FILE_ID, secondId]), wait);
    } finally {
      firstLink.resolve();
      secondUpload.resolve();
      roundProof.resolve();
    }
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
    expect(reason).toHaveAttribute('aria-invalid', 'true');
    expect(actions.mock.calls.some(([request]) => request.action.endsWith('DeleteFile'))).toBe(false);
    fireEvent.change(reason, { target: { value: FILE } });
    fireEvent.click(remove);
    expect(await confirm.findByText('사유에서 파일 이름을 빼 주세요.', {}, wait)).toBeTruthy();
    expect(reason).toHaveValue(FILE);
    fireEvent.change(reason, { target: { value: '다른 항목에 올릴 파일' } });
    fireEvent.click(remove);
    expect(await waitFor(() => within(activityRegion()).getByText('다른 항목에 올릴 파일'), wait)).toBeTruthy();
    expect(within(await attachmentRegion()).queryByRole('link', { name: FILE })).toBeNull();
    const tombstone = within(activityRegion()).getByText((_, node) => node?.textContent === '삭제된 파일 · 3–7행' && node.hasAttribute('aria-hidden'));
    expect(tombstone.closest('button, a')).toBeNull();
    expect(tombstone.parentElement?.querySelector('button, a, [tabindex="0"]')).toBeNull();
  });

  it.each([
    { outcome: 'not_found' },
    { outcome: 'unknown', message: 'http_404' },
  ] as const)('drops the body and attachments when a link answers $outcome and the re-read finds no issue', async refusal => {
    const { actions, queries, execute, query } = mount('admin');
    const region = await attachmentRegion();
    await within(region).findByRole('link', { name: SEED_NAME }, wait);
    expect(screen.getByText('Details')).toBeVisible();

    let missing = false;
    actions.mockImplementationOnce(async request => {
      if (request.action === 'logLifecycle.validationIssueAttachFiles') {
        missing = true;
        return { ...answer(null), ...refusal };
      }
      return execute(request);
    });
    queries.mockImplementation(async (request, signal) => {
      if (missing && request.endpoint === 'logLifecycle.validationIssueDetail') {
        return ok(null);
      }
      return query(request, signal);
    });

    upload(region);
    expect(await screen.findByText('선택한 사람 등록 항목을 찾을 수 없거나 읽을 수 없습니다.', {}, wait)).toBeVisible();
    expect(actions).toHaveBeenCalledWith(expect.objectContaining({ action: 'logLifecycle.validationIssueAttachFiles' }));
    expect(screen.queryByText('Details')).toBeNull();
    expect(screen.queryByRole('region', { name: '첨부' })).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('drops protected detail when a comment answers not_found and the re-read finds no issue', async () => {
    const { actions, queries, execute, query } = mount('admin');
    const region = await attachmentRegion();
    await within(region).findByRole('link', { name: SEED_NAME }, wait);
    expect(screen.getByText('Details')).toBeVisible();

    let missing = false;
    actions.mockImplementationOnce(async request => {
      if (request.action === 'logLifecycle.validationIssueComment') {
        missing = true;
        return { ...answer(null), outcome: 'not_found' };
      }
      return execute(request);
    });
    queries.mockImplementation(async (request, signal) => {
      if (missing && request.endpoint === 'logLifecycle.validationIssueDetail') {
        return { ...ok(null), outcome: 'empty' };
      }
      return query(request, signal);
    });

    await pasteComment('Draft kept only while missing');
    fireEvent.click(within(activityRegion()).getByRole('button', { name: '댓글 남기기' }));
    expect(await screen.findByText('선택한 사람 등록 항목을 찾을 수 없거나 읽을 수 없습니다.', {}, wait)).toBeVisible();
    expect(screen.queryByText('Details')).toBeNull();
    expect(screen.queryByRole('region', { name: '첨부' })).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('retains the unsent comment text and keeps the composer free when a comment answers not_found while the issue stays visible', async () => {
    const { actions, queries, execute } = mount('admin');
    await within(await attachmentRegion()).findByRole('link', { name: SEED_NAME }, wait);
    const detailReadsBefore = queries.mock.calls.filter(([req]) => req.endpoint === 'logLifecycle.validationIssueDetail').length;

    actions.mockImplementationOnce(async request => {
      if (request.action === 'logLifecycle.validationIssueComment') {
        return { ...answer(null), outcome: 'not_found' };
      }
      return execute(request);
    });

    await pasteComment('Keep this unsent draft');
    fireEvent.click(within(activityRegion()).getByRole('button', { name: '댓글 남기기' }));
    await waitFor(() => {
      const detailReadsAfter = queries.mock.calls.filter(([req]) => req.endpoint === 'logLifecycle.validationIssueDetail').length;
      expect(detailReadsAfter).toBeGreaterThan(detailReadsBefore);
    }, wait);

    const editor = await within(activityRegion()).findByRole('textbox', { name: '댓글 작성' }, wait);
    expect(editor).toHaveTextContent('Keep this unsent draft');
    expect(editor).toHaveAttribute('contenteditable', 'true');
    const send = within(activityRegion()).getByRole<HTMLButtonElement>('button', { name: '댓글 남기기' });
    expect(send.disabled).toBe(false);
  });
});

it('R3 keeps a delete reason after own Issue re-read closes the confirmation', async () => {
  const { queries, query } = mount('admin');
  const removeTrigger = within(await attachmentRegion()).getByRole('button', { name: `${SEED_NAME} 삭제` });
  await pasteComment('Synthetic Issue revalidation trigger');
  let release = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  let releaseFiles = () => {};
  const pendingFiles = new Promise<void>(resolve => { releaseFiles = resolve; });
  queries.mockImplementation(async (request, signal) => {
    if (request.endpoint === 'logLifecycle.validationIssueDetail') await pending;
    if (request.endpoint === 'logLifecycle.validationIssueActivity'
      && Array.isArray((request.params as { categories?: string[] }).categories)) await pendingFiles;
    return query(request, signal);
  });
  const send = within(activityRegion()).getByRole('button', { name: '댓글 남기기' });
  fireEvent.click(removeTrigger);
  const dialog = await screen.findByRole('dialog', { name: '파일 삭제' }, wait);
  const draft = 'Synthetic delete draft retained under own Issue hold';
  fireEvent.change(within(dialog).getByRole('textbox', { name: /사유/ }), { target: { value: draft } });
  expect(within(dialog).getByRole('textbox', { name: /사유/ })).toHaveValue(draft);
  try {
    fireEvent.click(send);
    await waitFor(() => expect(activityRegion().closest('[hidden]')).not.toBeNull(), wait);
    expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBeNull();
    await act(async () => release());
    const revealed = within(await attachmentRegion());
    expect(revealed.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(revealed.queryByRole('button', { name: `${SEED_NAME} 삭제` })).toBeNull();
    await act(async () => releaseFiles());
    const reopenedTrigger = await revealed.findByRole('button', { name: `${SEED_NAME} 삭제` }, wait);
    fireEvent.click(reopenedTrigger);
    const reopened = await screen.findByRole('dialog', { name: '파일 삭제' }, wait);
    expect(within(reopened).getByRole('textbox', { name: /사유/ })).toHaveValue(draft);
  } finally {
    release();
    releaseFiles();
  }
});

it('R3 retains the same-file delete reason without Issue contribution permission', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const { actions, queries, query } = mount('delete-and-triage');
  const region = within(await attachmentRegion());
  const removeTrigger = region.getByRole('button', { name: `${SEED_NAME} 삭제` });
  expect(region.queryByRole('button', { name: '파일 첨부' })).toBeNull();
  expect(within(activityRegion()).queryByRole('textbox', { name: '댓글 작성' })).toBeNull();

  const stateResponse = deferred<ActionResponse<never>>();
  const detailRead = deferred<void>();
  const fileRead = deferred<void>();
  const changeState = { ...answer({ id: 'synthetic-transition', issueId: ITEM, state: 'dismissed' }), version: '1' };
  actions.mockReturnValueOnce(stateResponse.promise);
  let attachmentReadPending = false;
  queries.mockImplementation(async (request, signal) => {
    if (request.endpoint === 'logLifecycle.validationIssueDetail') {
      await detailRead.promise;
      const response = await query(request, signal);
      return ok({ ...(response.data as ValidationIssueDetail), state: 'dismissed', stateVersion: '1', allowedTransitions: [] });
    }
    if (request.endpoint === 'logLifecycle.validationIssueActivity'
      && Array.isArray((request.params as { categories?: string[] }).categories)) {
      attachmentReadPending = true;
      await fileRead.promise;
    }
    return query(request, signal);
  });

  try {
    fireEvent.click(screen.getByRole('button', { name: '상태 변경' }));
    fireEvent.click(screen.getByRole('radio', { name: '기각' }));
    fireEvent.change(screen.getByRole('textbox', { name: /결정 사유/ }), { target: { value: 'Synthetic state change reason' } });
    fireEvent.click(screen.getByRole('button', { name: '기각' }));
    await waitFor(() => expect(actions).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      action: 'logLifecycle.validationIssueChangeState',
      input: expect.objectContaining({ issueId: ITEM, toState: 'dismissed' }),
    })), wait);

    fireEvent.click(removeTrigger);
    const dialog = within(await screen.findByRole('dialog', { name: '파일 삭제' }, wait));
    const reason = dialog.getByRole('textbox', { name: /사유/ });
    const draft = 'Synthetic reason from a non-contributor';
    fireEvent.change(reason, { target: { value: draft } });
    expect(reason).toHaveValue(draft);

    await act(async () => stateResponse.resolve(changeState));
    await waitFor(() => expect(activityRegion().closest('[hidden]')).not.toBeNull(), wait);
    expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBeNull();

    await act(async () => detailRead.resolve());
    await waitFor(() => {
      expect(screen.getByText('Details')).toBeVisible();
      expect(attachmentReadPending).toBe(true);
    }, wait);
    expect(screen.queryByRole('region', { name: '첨부' })).toBeNull();
    expect(screen.queryByRole('button', { name: `${SEED_NAME} 삭제` })).toBeNull();

    await act(async () => fileRead.resolve());
    const reopenedTrigger = await within(await attachmentRegion()).findByRole('button', { name: `${SEED_NAME} 삭제` }, wait);
    fireEvent.click(reopenedTrigger);
    const reopened = within(await screen.findByRole('dialog', { name: '파일 삭제' }, wait));
    expect(reopened.getByRole('textbox', { name: /사유/ })).toHaveValue(draft);
  } finally {
    stateResponse.resolve(changeState);
    detailRead.resolve();
    fileRead.resolve();
  }
});

it.each(['visible', 'held'] as const)('B Issue file delete checks validation on %s delivery', async mode => {
  const { actions, execute, queries, query, refreshRound } = mount('admin');
  const roundProof = deferred<void>();
  const deleteCalls = () => actions.mock.calls.filter(([request]) => request.action === 'logLifecycle.validationIssueDeleteFile');
  const region = within(await attachmentRegion());
  const invalid = deferred<ActionResponse<unknown>>();
  actions.mockImplementation((request, signal) => request.action === 'logLifecycle.validationIssueDeleteFile'
    ? invalid.promise : execute(request, signal));
  fireEvent.click(await region.findByRole('button', { name: `${SEED_NAME} 삭제` }, wait));
  const modal = await screen.findByRole('dialog', { name: '파일 삭제' }, wait);
  const dialog = within(modal);
  const reason = dialog.getByRole('textbox', { name: /사유/ });
  const remove = dialog.getByRole('button', { name: '삭제' });
  const close = dialog.getByRole('button', { name: '닫기' });
  const draft = 'Synthetic Issue removal reason';
  const error = '사유에서 이메일 주소를 빼 주세요.';
  fireEvent.change(reason, { target: { value: draft } });

  try {
    fireEvent.click(remove);
    await waitFor(() => expect(deleteCalls()).toHaveLength(1), wait);
    if (mode === 'held') {
      queries.mockImplementation(async (request, signal) => {
        if (request.endpoint === 'logLifecycle.roundDetail') await roundProof.promise;
        return query(request, signal);
      });
      await act(refreshRound);
      await waitFor(() => expect(document.querySelector('[data-detail-held-body][inert]')).toBeTruthy(), wait);
      expect(screen.getByRole('dialog', { name: '파일 삭제' })).toBe(modal);
      expect(reason).toHaveValue(draft);
      act(() => close.focus());
      expect(close).toHaveFocus();
    }
    await act(async () => invalid.resolve({
      ...answer(null), outcome: 'invalid', fieldErrors: [{ path: ['reason'], code: 'contains_email' }],
    }));
    if (mode === 'held') {
      expect(close).toHaveFocus();
      expect(deleteCalls()).toHaveLength(1);
      expect(reason).toHaveValue(draft);
      expect(reason).not.toHaveAccessibleDescription(error);
      expect(reason).not.toHaveAttribute('aria-invalid');
      expect(dialog.queryByText(error)).toBeNull();
      expect(remove).toBeDisabled();
      fireEvent.click(remove);
      fireEvent.submit(reason.closest('form')!);
      expect(deleteCalls()).toHaveLength(1);
      await act(async () => roundProof.resolve());
    }
    expect(reason).toHaveValue(draft);
    await waitFor(() => expect(reason).toHaveAccessibleDescription(error), wait);
    expect(reason).toHaveFocus();
    expect(remove).toBeEnabled();
  } finally {
    invalid.resolve(answer(null));
    roundProof.resolve();
  }
});

it('B Issue file preview retires its open intent when the Issue re-reads', async () => {
  const { queries, query } = mount('admin');
  const region = await attachmentRegion();
  const previewRead = deferred<void>();
  const detailRead = deferred<void>();
  const previewSignals: AbortSignal[] = [];
  queries.mockImplementation(async (request, signal) => {
    if (request.endpoint === 'logLifecycle.issueAttachmentPreview') {
      if (signal) previewSignals.push(signal);
      await previewRead.promise;
    }
    if (request.endpoint === 'logLifecycle.validationIssueDetail') await detailRead.promise;
    return query(request, signal);
  });

  try {
    await pasteComment('Trigger an Issue proof refresh with a window in flight');
    const send = within(activityRegion()).getByRole('button', { name: '댓글 남기기' });
    fireEvent.click(within(region).getByRole('button', { name: `${SEED_NAME} 미리보기` }));
    await screen.findByRole('dialog', { name: SEED_NAME }, wait);
    const activeRequests = () => previewSignals.filter(signal => !signal.aborted);
    await waitFor(() => expect(activeRequests()).toHaveLength(1), wait);
    const openingReads = previewSignals.length;
    fireEvent.click(send);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: SEED_NAME })).toBeNull(), wait);
    expect(activeRequests()).toHaveLength(0);

    await act(async () => { previewRead.resolve(); detailRead.resolve(); });
    await waitFor(() => expect(activityRegion().closest('[hidden]')).toBeNull(), wait);
    expect(screen.queryByRole('dialog', { name: SEED_NAME })).toBeNull();
    const fresh = await within(await attachmentRegion()).findByRole('button', { name: `${SEED_NAME} 미리보기` }, wait);
    expect(previewSignals).toHaveLength(openingReads);
    fireEvent.click(fresh);
    await screen.findByRole('dialog', { name: SEED_NAME }, wait);
    await waitFor(() => expect(previewSignals.length).toBeGreaterThan(openingReads), wait);
  } finally {
    previewRead.resolve();
    detailRead.resolve();
  }
});

it.each(['Issue', 'Round', 'retarget'] as const)('admits each queued Issue attachment against the committed %s owner', async hold => {
  const { actions, execute, queries, query, uploads, refreshRound } = mount('admin');
  const region = await attachmentRegion();
  const firstLink = deferred<void>();
  const secondUpload = deferred<void>();
  const proof = deferred<void>();
  const attachCalls = () => actions.mock.calls.map(([request]) => request).filter(request => request.action === 'logLifecycle.validationIssueAttachFiles');
  const firstFile = { ...uploaded, id: FILE_ID, name: 'first.csv' };
  const secondFile = { ...uploaded, id: '0000000a-0000-4000-8000-000000000095', name: 'second.csv' };
  uploads.mockImplementation(async request => {
    if (request.name === secondFile.name) await secondUpload.promise;
    return answer(request.name === firstFile.name ? firstFile : secondFile);
  });
  actions.mockImplementation(async request => {
    if (request.action === 'logLifecycle.validationIssueAttachFiles' && (request.input as { attachmentIds: string[] }).attachmentIds[0] === firstFile.id) await firstLink.promise;
    return execute(request);
  });
  queries.mockImplementation(async (request, signal) => {
    if (request.endpoint === (hold === 'Issue' ? 'logLifecycle.validationIssueDetail' : 'logLifecycle.roundDetail')) await proof.promise;
    return query(request, signal);
  });
  try {
    upload(region, new File([CSV], firstFile.name));
    upload(region, new File([CSV], secondFile.name));
    await waitFor(() => {
      expect(uploads).toHaveBeenCalledTimes(2);
      expect(attachCalls()).toHaveLength(1);
    }, wait);
    await act(async () => secondUpload.resolve());
    await waitFor(() => expect(within(region).queryAllByRole('progressbar')).toHaveLength(0), wait);
    expect(attachCalls()).toHaveLength(1);

    if (hold === 'Issue') {
      await pasteComment('Synthetic Issue proof refresh');
      fireEvent.click(within(activityRegion()).getByRole('button', { name: '댓글 남기기' }));
    } else {
      await act(async () => refreshRound());
    }
    await waitFor(() => expect(region.closest('[hidden]')).not.toBeNull(), wait);
    if (hold === 'retarget') changeIssueUrl({ issue: OTHER_ITEM });
    await act(async () => firstLink.resolve());
    expect(attachCalls()).toHaveLength(1);
    await act(async () => proof.resolve());
    if (hold === 'retarget') {
      await screen.findByText('Other validation issue', {}, wait);
      expect(attachCalls()).toHaveLength(1);
    } else {
      await waitFor(() => expect(attachCalls().map(request => request.input)).toEqual([
        { issueId: ITEM, attachmentIds: [firstFile.id] },
        { issueId: ITEM, attachmentIds: [secondFile.id] },
      ]), wait);
    }
  } finally {
    firstLink.resolve();
    secondUpload.resolve();
    proof.resolve();
  }
});

it.each(['resume', 'retarget'] as const)('replays the original Issue file request only under its live proof (%s)', async disposition => {
  const { actions, queries, query } = mount('admin');
  const region = await attachmentRegion();
  const proof = deferred<void>();
  const attachCalls = () => actions.mock.calls.map(([request]) => request).filter(request => request.action === 'logLifecycle.validationIssueAttachFiles');
  actions.mockImplementationOnce(async () => { throw new Error('Synthetic lost link response'); });
  upload(region);
  const retry = await within(region).findByRole('button', { name: '다시 시도' }, wait);
  expect(attachCalls()).toHaveLength(1);
  queries.mockImplementation(async (request, signal) => {
    if (request.endpoint === 'logLifecycle.validationIssueDetail') await proof.promise;
    return query(request, signal);
  });
  try {
    await pasteComment('Synthetic Issue proof refresh');
    fireEvent.click(within(activityRegion()).getByRole('button', { name: '댓글 남기기' }));
    await waitFor(() => expect(retry.closest('[hidden]')).not.toBeNull(), wait);
    await act(async () => { fireEvent.click(retry); });
    expect(attachCalls()).toHaveLength(1);
    if (disposition === 'retarget') changeIssueUrl({ issue: OTHER_ITEM });
    await act(async () => proof.resolve());
    if (disposition === 'retarget') {
      await screen.findByText('Other validation issue', {}, wait);
      expect(attachCalls()).toHaveLength(1);
    } else {
      await waitFor(() => expect(attachCalls()).toHaveLength(2), wait);
      const [original, replay] = attachCalls();
      expect(replay).toMatchObject({ input: original!.input, idempotencyKey: original!.idempotencyKey });
    }
  } finally {
    proof.resolve();
  }
});

const QUEUED_FILE = { ...uploaded, id: '0000000a-0000-4000-8000-000000000095', name: 'queued.csv' };

type FilesHost = ReturnType<typeof mount>;
const issueLinkCalls = ({ actions }: FilesHost) => actions.mock.calls.map(([request]) => request)
  .filter(request => request.action === 'logLifecycle.validationIssueAttachFiles');
const firstAttachmentReads = ({ queries }: FilesHost) => queries.mock.calls.filter(([request]) => {
  const { issueId, categories, cursor } = request.params as { issueId?: string; categories?: string[]; cursor?: string };
  return request.endpoint === 'logLifecycle.validationIssueActivity' && issueId === ITEM
    && categories?.length === 1 && categories[0] === 'attachment' && !cursor;
});

async function queueBehindLink(host: FilesHost, region: HTMLElement) {
  const inFlight = deferred<ActionResponse<never>>();
  const secondUpload = deferred<void>();
  host.uploads.mockImplementation(async request => {
    if (request.name === QUEUED_FILE.name) {
      await secondUpload.promise;
      return answer(QUEUED_FILE);
    }
    return answer(uploaded);
  });
  host.actions.mockImplementation(request => request.action === 'logLifecycle.validationIssueAttachFiles'
    ? inFlight.promise : host.execute(request));
  upload(region);
  upload(region, new File([CSV], QUEUED_FILE.name));
  await waitFor(() => {
    expect(host.uploads).toHaveBeenCalledTimes(2);
    expect(issueLinkCalls(host)).toHaveLength(1);
  }, wait);
  await act(async () => secondUpload.resolve());
  await waitFor(() => expect(within(region).queryAllByRole('progressbar')).toHaveLength(0), wait);
  expect(issueLinkCalls(host)).toHaveLength(1);
  host.actions.mockImplementation(host.execute);
  return inFlight;
}

it.each(['standalone', 'workspace'] as const)('keeps queued Issue links across a recoverable Round failure (%s)', async surface => {
  const host = mount('admin', ITEM, undefined, surface);
  const region = await attachmentRegion();
  await within(region).findByRole('link', { name: SEED_NAME }, wait);
  const inFlight = await queueBehindLink(host, region);
  const proof = deferred<ApiResponse<never>>();
  const roundReads = () => host.queries.mock.calls.filter(([request]) => request.endpoint === 'logLifecycle.roundDetail');
  const reads = () => [roundReads().length, firstAttachmentReads(host).length] as const;
  const before = reads();
  const workbench = screen.getByTestId('result-first-workbench');
  host.queries.mockImplementation((request, signal) => request.endpoint === 'logLifecycle.roundDetail'
    ? proof.promise : host.query(request, signal));

  await act(async () => host.refreshRound());
  await waitFor(() => expect(region.closest('[hidden]')).not.toBeNull(), wait);
  expect(workbench.closest('[hidden][inert]')).not.toBeNull();
  await act(async () => proof.resolve({ ...ok(null), outcome: 'error', recovery: { retryable: true } }));
  const retry = await screen.findByRole('button', { name: '다시 시도' }, wait);
  expect(workbench).not.toBeInTheDocument();
  expect(region).not.toBeInTheDocument();
  retry.focus();
  expect(retry).toHaveFocus();
  expect(screen.queryByText('Details')).toBeNull();
  await act(async () => inFlight.resolve(answer({ id: ITEM })));
  expect(issueLinkCalls(host)).toHaveLength(1);
  expect(reads()).toEqual([before[0] + 2, before[1]]);

  const attachmentProof = deferred<void>();
  host.queries.mockImplementation(async (request, signal) => {
    const params = request.params as { categories?: string[] };
    if (request.endpoint === 'logLifecycle.validationIssueActivity' && params.categories?.[0] === 'attachment') {
      await attachmentProof.promise;
    }
    return host.query(request, signal);
  });
  fireEvent.click(retry);
  await waitFor(() => expect(firstAttachmentReads(host)).toHaveLength(before[1] + 1), wait);
  expect(reads()).toEqual([before[0] + 4, before[1] + 1]);
  expect(issueLinkCalls(host)).toHaveLength(1);
  await act(async () => attachmentProof.resolve());
  await waitFor(() => expect(issueLinkCalls(host).map(request => request.input)).toEqual([
    { issueId: ITEM, attachmentIds: [FILE_ID] }, { issueId: ITEM, attachmentIds: [QUEUED_FILE.id] },
  ]), wait);
  expect(host.uploads).toHaveBeenCalledTimes(2);
  await within(await attachmentRegion()).findByRole('link', { name: FILE }, wait);
  expect(reads()).toEqual([before[0] + 5, before[1] + 2]);
});

it.each(['standalone', 'workspace'] as const)('keeps the original Issue attachment retry through Round failure and reproof (%s)', async surface => {
  const host = mount('admin', ITEM, undefined, surface);
  const region = await attachmentRegion();
  host.actions.mockRejectedValueOnce(new Error('Synthetic lost attachment response'));
  host.uploads.mockResolvedValueOnce(answer(QUEUED_FILE));
  upload(region, new File([CSV], QUEUED_FILE.name));
  await within(region).findByRole('button', { name: '다시 시도' }, wait);
  const proof = deferred<ApiResponse<never>>();
  host.queries.mockImplementation((request, signal) => request.endpoint === 'logLifecycle.roundDetail'
    ? proof.promise : host.query(request, signal));
  await act(async () => host.refreshRound());
  await waitFor(() => expect(region.closest('[hidden]')).not.toBeNull(), wait);
  await act(async () => proof.resolve({ ...ok(null), outcome: 'error', recovery: { retryable: true } }));
  const retryRead = await screen.findByRole('button', { name: '다시 시도' }, wait);
  expect(region).not.toBeInTheDocument();
  expect(issueLinkCalls(host)).toHaveLength(1);

  host.queries.mockImplementation(host.query);
  fireEvent.click(retryRead);
  const restored = await attachmentRegion();
  fireEvent.click(await within(restored).findByRole('button', { name: '다시 시도' }, wait));
  await waitFor(() => expect(issueLinkCalls(host)).toHaveLength(2), wait);
  const [original, replay] = issueLinkCalls(host);
  expect(replay).toMatchObject({ input: original!.input, idempotencyKey: original!.idempotencyKey });
  expect(host.uploads).toHaveBeenCalledOnce();
});

it.each(['Round denied', 'Round mismatch', 'Issue denied', 'Issue mismatch'] as const)(
  'retires queued Issue links when their parent/read owner is lost (%s)', async loss => {
    const host = mount('admin');
    const region = await attachmentRegion();
    const inFlight = await queueBehindLink(host, region);
    const proof = deferred<void>();
    const parent = loss.startsWith('Round');
    host.queries.mockImplementation(async (request, signal) => {
      if (request.endpoint === (parent ? 'logLifecycle.roundDetail' : 'logLifecycle.validationIssueDetail')) {
        await proof.promise;
        if (loss.endsWith('denied')) return { ...ok(null), outcome: 'forbidden' };
        return ok(parent ? { ...round, projectId: OTHER_ITEM } : { id: OTHER_ITEM, projectId: PROJECT_ID });
      }
      return host.query(request, signal);
    });
    if (parent) await act(async () => host.refreshRound());
    else {
      await pasteComment('Independent Issue loss');
      fireEvent.click(within(activityRegion()).getByRole('button', { name: '댓글 남기기' }));
    }
    await waitFor(() => expect(region.closest('[hidden]')).not.toBeNull(), wait);
    await act(async () => proof.resolve());
    expect(region).not.toBeInTheDocument();
    await act(async () => inFlight.resolve(answer({ id: ITEM })));
    host.queries.mockImplementation(host.query);
    changeIssueUrl({ issue: OTHER_ITEM });
    await act(async () => host.refreshRound());
    await screen.findByText('Other validation issue', {}, wait);
    changeIssueUrl({ issue: ITEM });
    await screen.findByText('Synthetic validation issue', {}, wait);
    expect(issueLinkCalls(host)).toHaveLength(1);
    expect(within(await attachmentRegion()).queryByRole('link', { name: FILE })).toBeNull();
  },
);

const firstPageLosses = ['forbidden', 'hidden', 'empty', 'not-found'] as const;
it.each(firstPageLosses.flatMap(loss => (['upload', 'replay'] as const).map(queued => [loss, queued] as const)))(
  'retires a queued link on first-page Issue activity refusal (%s, %s)', async (loss, queued) => {
    const host = mount('admin');
    const region = await attachmentRegion();
    await within(region).findByRole('link', { name: SEED_NAME }, wait);
    let retry: HTMLElement | undefined;
    if (queued === 'replay') {
      host.actions.mockResolvedValueOnce({ ...answer(null), outcome: 'error' });
      host.uploads.mockResolvedValueOnce(answer(QUEUED_FILE));
      upload(region, new File([CSV], QUEUED_FILE.name));
      retry = await within(region).findByRole('button', { name: '다시 시도' }, wait);
    }
    const inFlight = queued === 'upload' ? await queueBehindLink(host, region) : undefined;
    const firstPage = deferred<ApiResponse<never>>();
    const readsBefore = firstAttachmentReads(host).length;
    host.queries.mockImplementation((request, signal) => {
      const params = request.params as { categories?: string[]; cursor?: string };
      return request.endpoint === 'logLifecycle.validationIssueActivity' && params.categories?.[0] === 'attachment' && !params.cursor
        ? firstPage.promise : host.query(request, signal);
    });
    await act(async () => host.refreshActivity());
    await waitFor(() => expect(firstAttachmentReads(host)).toHaveLength(readsBefore + 1), wait);
    if (retry) {
      const retryLink = retry;
      expect(retryLink).toBeEnabled();
      await act(async () => { fireEvent.click(retryLink); });
      expect(issueLinkCalls(host)).toHaveLength(1);
    }
    const refusal = {
      forbidden: { ...ok(null), outcome: 'forbidden' },
      hidden: ok(null),
      empty: { ...ok(null), outcome: 'empty' },
      'not-found': { ...ok(null), outcome: 'error', message: 'http_404' },
    } as const;
    await act(async () => firstPage.resolve(refusal[loss]));
    expect(screen.getByText('Details')).toBeVisible();
    const locked = await attachmentRegion();
    expectPickerLocked(locked, unavailableFiles);
    expect(within(locked).queryByRole('link', { name: SEED_NAME })).toBeNull();
    if (loss !== 'hidden') {
      await act(async () => inFlight?.resolve({ ...answer(null), outcome: 'error' }));
    }
    expect(issueLinkCalls(host)).toHaveLength(1);

    host.queries.mockImplementation(host.query);
    await act(async () => host.refreshActivity());
    const restored = await attachmentRegion();
    await within(restored).findByRole('link', { name: SEED_NAME }, wait);
    if (loss === 'hidden') {
      await act(async () => inFlight?.resolve({ ...answer(null), outcome: 'error' }));
    }
    expect(issueLinkCalls(host)).toHaveLength(1);
    expect(firstAttachmentReads(host)).toHaveLength(readsBefore + 2);
    expect(within(restored).queryByRole('button', { name: '다시 시도' })).toBeNull();
  },
);

it('keeps a queued Issue link while its first attachment page can be retried', async () => {
  const host = mount('admin');
  const region = await attachmentRegion();
  await within(region).findByRole('link', { name: SEED_NAME }, wait);
  const inFlight = await queueBehindLink(host, region);
  const readsBefore = firstAttachmentReads(host).length;
  host.queries.mockImplementation((request, signal) => {
    const params = request.params as { categories?: string[] };
    return request.endpoint === 'logLifecycle.validationIssueActivity' && params.categories?.[0] === 'attachment'
      ? Promise.resolve({ ...ok(null), outcome: 'error', recovery: { retryable: true } })
      : host.query(request, signal);
  });

  await act(async () => host.refreshActivity());
  const retryRead = await within(region).findByRole('button', { name: '다시 시도' }, wait);
  expect(firstAttachmentReads(host)).toHaveLength(readsBefore + 1);
  expect(screen.getByText('Details')).toBeVisible();
  await act(async () => inFlight.resolve({ ...answer(null), outcome: 'error' }));
  expect(issueLinkCalls(host)).toHaveLength(1);

  host.queries.mockImplementation(host.query);
  fireEvent.click(retryRead);
  await waitFor(() => expect(issueLinkCalls(host).map(request => request.input)).toEqual([
    { issueId: ITEM, attachmentIds: [FILE_ID] }, { issueId: ITEM, attachmentIds: [QUEUED_FILE.id] },
  ]), wait);
});

const surfaces = ['standalone', 'workspace'] as const;
const unavailableFiles = '첨부 목록을 볼 수 없습니다.';
const loadingFileList = '첨부 목록을 읽는 중입니다.';
const terminalFiles = {
  forbidden: { ...ok(null), outcome: 'forbidden' },
  hidden: ok(null),
  empty: { ...ok(null), outcome: 'empty' },
  'not-found': { ...ok(null), outcome: 'error', message: 'http_404' },
} as const;
const earlierCursor = 'earlier-attachments';

function attachmentRoute(request: Parameters<FilesHost['query']>[0]) {
  if (request.endpoint !== 'logLifecycle.validationIssueActivity') return null;
  const { categories, cursor } = request.params as { categories?: string[]; cursor?: string };
  return categories?.[0] === 'attachment' ? { cursor } : null;
}

// Capture the actual handlers installed on the mounted controls so a detached DOM node
// or a disabled native button cannot hide an erroneously live callback.
function captureHandler<T>(node: HTMLElement, name: string): (event: T) => void {
  const propsKey = Object.keys(node).find(key => key.startsWith('__reactProps$'))!;
  return (Object.getOwnPropertyDescriptor(node, propsKey)!.value as Record<string, (event: T) => void>)[name]!;
}

function pickerControls(region: HTMLElement) {
  const button = within(region).getByRole('button', { name: '파일 첨부' });
  const input = region.querySelector<HTMLInputElement>('input[type="file"]')!;
  const open = captureHandler<void>(button, 'onClick');
  const change = captureHandler<{ currentTarget: HTMLInputElement }>(input, 'onChange');
  return { button, input, open, change: () => {
    Object.defineProperty(input, 'files', { configurable: true, value: [new File([CSV], FILE)] });
    change({ currentTarget: input });
  } };
}

function expectPickerLocked(region: HTMLElement, reason: string) {
  const picker = within(region).getByRole('button', { name: '파일 첨부' });
  expect(picker).toBeDisabled();
  expect(picker).toHaveAccessibleDescription(reason);
  expect(within(region).getByText(reason)).toBeVisible();
}

it.each(surfaces.flatMap(surface => firstPageLosses.map(loss => [surface, loss] as const)))(
  'locks fresh intake on first attachment refusal with the same Issue held (%s, %s)', async (surface, loss) => {
    const host = mount('admin', ITEM, undefined, surface);
    const region = await attachmentRegion();
    await within(region).findByRole('link', { name: SEED_NAME }, wait);
    const old = pickerControls(region);
    const nativeOpen = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    fireEvent.click(old.button);
    expect(nativeOpen).toHaveBeenCalledOnce();
    nativeOpen.mockClear();

    const response = deferred<ApiResponse<never>>();
    const firstReads = firstAttachmentReads(host).length;
    host.queries.mockImplementation((request, signal) => attachmentRoute(request) ? response.promise : host.query(request, signal));
    await act(async () => host.refreshActivity());
    await act(async () => response.resolve(terminalFiles[loss]));
    const locked = await attachmentRegion();
    expectPickerLocked(locked, unavailableFiles);
    expect(screen.getByText('Details')).toBeVisible();
    expect(within(activityRegion()).getByRole('link', { name: SEED_NAME })).toBeVisible();
    expect(within(locked).queryByRole('link', { name: SEED_NAME })).toBeNull();
    expect(within(locked).queryByRole('button', { name: '다시 시도' })).toBeNull();
    fireEvent.click(pickerControls(locked).button);
    upload(locked);
    fireEvent.drop(locked, { dataTransfer: { files: [new File([CSV], FILE)], types: ['Files'] } });
    await act(async () => { old.open(); old.change(); });
    expect(nativeOpen).not.toHaveBeenCalled();
    expect(host.uploads).not.toHaveBeenCalled();
    expect(issueLinkCalls(host)).toHaveLength(0);
    expect(firstAttachmentReads(host)).toHaveLength(firstReads + 1);

    host.queries.mockImplementation(host.query);
    await act(async () => host.refreshActivity());
    const restored = await attachmentRegion();
    await within(restored).findByRole('link', { name: SEED_NAME }, wait);
    expect(firstAttachmentReads(host)).toHaveLength(firstReads + 2);
    await act(async () => { old.open(); old.change(); });
    expect(nativeOpen).not.toHaveBeenCalled();
    expect(host.uploads).not.toHaveBeenCalled();
    fireEvent.click(pickerControls(restored).button);
    expect(nativeOpen).toHaveBeenCalledOnce();
    upload(restored);
    await waitFor(() => expect(issueLinkCalls(host)).toHaveLength(1), wait);
    expect(host.uploads).toHaveBeenCalledOnce();
  },
);

const laterLossCases = surfaces.flatMap(surface => firstPageLosses.flatMap(loss =>
  (loss === 'not-found' ? ['queued', 'saved retry'] as const : ['queued'] as const)
    .map(work => [surface, loss, work] as const)));
it.each(laterLossCases)(
  'retires queued and captured attachment work on a later terminal page (%s, %s, %s)', async (surface, loss, work) => {
    const host = mount('admin', ITEM, undefined, surface);
    const later = deferred<ApiResponse<never>>();
    const cursorReads = vi.fn(() => later.promise);
    host.queries.mockImplementation(async (request, signal) => {
      const route = attachmentRoute(request);
      if (route?.cursor) return cursorReads();
      const result = await host.query(request, signal);
      return route ? ok({ ...(result.data as object), olderCursor: earlierCursor }) : result;
    });
    const more = await screen.findByRole('button', { name: '이전 첨부 보기' }, wait);
    const region = await attachmentRegion();
    const before = firstAttachmentReads(host).length;
    let replay: (() => void) | undefined;
    if (work === 'saved retry') {
      host.actions.mockResolvedValueOnce({ ...answer(null), outcome: 'error' });
      upload(region);
      replay = captureHandler<void>(await within(region).findByRole('button', { name: '다시 시도' }, wait), 'onClick');
    }
    const inFlight = work === 'queued' ? await queueBehindLink(host, region) : undefined;
    const old = pickerControls(region);
    fireEvent.click(more);
    await waitFor(() => expect(cursorReads).toHaveBeenCalledOnce(), wait);
    await act(async () => later.resolve(terminalFiles[loss]));
    await act(async () => { inFlight?.resolve({ ...answer(null), outcome: 'error' }); replay?.(); });
    expect(issueLinkCalls(host)).toHaveLength(1);
    expect(firstAttachmentReads(host)).toHaveLength(before);
    const locked = await attachmentRegion();
    expectPickerLocked(locked, unavailableFiles);
    expect(screen.getByText('Details')).toBeVisible();
    expect(within(locked).queryByRole('button', { name: '다시 시도' })).toBeNull();

    host.queries.mockImplementation(host.query);
    await act(async () => host.refreshActivity());
    const restored = await attachmentRegion();
    await within(restored).findByRole('link', { name: SEED_NAME }, wait);
    await act(async () => { old.change(); replay?.(); });
    expect(issueLinkCalls(host)).toHaveLength(1);
    expect(host.uploads).toHaveBeenCalledTimes(work === 'queued' ? 2 : 1);
    expect(firstAttachmentReads(host)).toHaveLength(before + 1);
    expect(cursorReads).toHaveBeenCalledOnce();
  },
);

it.each(surfaces)('holds fresh file intake during first-page retry without abandoning accepted links (%s)', async surface => {
  const host = mount('admin', ITEM, undefined, surface);
  const region = await attachmentRegion();
  await within(region).findByRole('link', { name: SEED_NAME }, wait);
  const old = pickerControls(region);
  const nativeOpen = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
  const inFlight = await queueBehindLink(host, region);
  const response = deferred<ApiResponse<never>>();
  const before = firstAttachmentReads(host).length;
  host.queries.mockImplementation((request, signal) => attachmentRoute(request) ? response.promise : host.query(request, signal));
  await act(async () => host.refreshActivity());
  expectPickerLocked(await attachmentRegion(), loadingFileList);
  await act(async () => { old.open(); old.change(); });
  expect(nativeOpen).not.toHaveBeenCalled();
  expect(host.uploads).toHaveBeenCalledTimes(2);

  await act(async () => response.resolve({ ...ok(null), outcome: 'error', recovery: { retryable: true } }));
  const locked = await attachmentRegion();
  expectPickerLocked(locked, '첨부 목록을 불러오지 못했습니다.');
  expect(screen.getByText('Details')).toBeVisible();
  const retry = within(locked).getByRole('button', { name: '다시 시도' });
  await act(async () => inFlight.resolve({ ...answer(null), outcome: 'error' }));
  expect(issueLinkCalls(host)).toHaveLength(1);
  expect(firstAttachmentReads(host)).toHaveLength(before + 1);

  host.queries.mockImplementation(host.query);
  host.actions.mockResolvedValueOnce({ ...answer(null), outcome: 'error' });
  fireEvent.click(retry);
  await waitFor(() => expect(issueLinkCalls(host).map(request => request.input)).toEqual([
    { issueId: ITEM, attachmentIds: [FILE_ID] }, { issueId: ITEM, attachmentIds: [QUEUED_FILE.id] },
  ]), wait);
  expect(firstAttachmentReads(host)).toHaveLength(before + 2);
  expect(host.uploads).toHaveBeenCalledTimes(2);
});

it.each(surfaces.flatMap(surface => (['cursor_invalid', 'network_error'] as const).map(code => [surface, code] as const)))(
  'recovers the active attachment cursor through its existing read path (%s, %s)', async (surface, code) => {
    const host = mount('admin', ITEM, undefined, surface);
    const cursorReads = vi.fn(() => ok({ rows: [] }))
      .mockReturnValueOnce({ ...ok(null), outcome: 'error', message: code, recovery: { retryable: true } });
    host.queries.mockImplementation(async (request, signal) => {
      const route = attachmentRoute(request);
      if (route?.cursor) return cursorReads();
      const result = await host.query(request, signal);
      return route ? ok({ ...(result.data as object), olderCursor: earlierCursor }) : result;
    });
    const more = await screen.findByRole('button', { name: '이전 첨부 보기' }, wait);
    const before = firstAttachmentReads(host).length;
    fireEvent.click(more);
    if (code === 'cursor_invalid') {
      await waitFor(() => expect(firstAttachmentReads(host)).toHaveLength(before + 1), wait);
      expect(cursorReads).toHaveBeenCalledOnce();
    } else {
      const region = await attachmentRegion();
      fireEvent.click(await within(region).findByRole('button', { name: '다시 시도' }, wait));
      await waitFor(() => expect(cursorReads).toHaveBeenCalledTimes(2), wait);
      expect(firstAttachmentReads(host)).toHaveLength(before);
    }
    const region = await attachmentRegion();
    await within(region).findByRole('link', { name: SEED_NAME }, wait);
    expect(pickerControls(region).button).toBeEnabled();
    expect(screen.getByText('Details')).toBeVisible();
  },
);

it.each(surfaces)('rejects a late upload from the retired chooser after same-Issue reproof (%s)', async surface => {
  const host = mount('admin', ITEM, undefined, surface);
  const region = await attachmentRegion();
  await within(region).findByRole('link', { name: SEED_NAME }, wait);
  const late = deferred<ActionResponse<never>>();
  host.uploads.mockImplementationOnce(() => late.promise);
  upload(region);
  await waitFor(() => expect(host.uploads).toHaveBeenCalledOnce(), wait);
  host.queries.mockImplementation((request, signal) => attachmentRoute(request)
    ? Promise.resolve(terminalFiles.hidden) : host.query(request, signal));
  await act(async () => host.refreshActivity());
  expect(screen.getByText('Details')).toBeVisible();
  expect(within(await attachmentRegion()).queryByRole('link', { name: SEED_NAME })).toBeNull();

  host.queries.mockImplementation(host.query);
  await act(async () => host.refreshActivity());
  const restored = await attachmentRegion();
  await within(restored).findByRole('link', { name: SEED_NAME }, wait);
  await act(async () => late.resolve(answer(uploaded)));
  expect(issueLinkCalls(host)).toHaveLength(0);
  expect(host.uploads).toHaveBeenCalledOnce();
  upload(restored);
  await waitFor(() => expect(issueLinkCalls(host)).toHaveLength(1), wait);
  expect(host.uploads).toHaveBeenCalledTimes(2);
});

it.each(surfaces)('retires the held attachment owner when closing and reopening the same Issue (%s)', async surface => {
  const host = mount('admin', ITEM, undefined, surface);
  const region = await attachmentRegion();
  await within(region).findByRole('link', { name: SEED_NAME }, wait);
  const old = pickerControls(region);
  const inFlight = await queueBehindLink(host, region);
  await closeIssue();
  changeIssueUrl({ issue: ITEM });
  const restored = await attachmentRegion();
  await within(restored).findByRole('link', { name: SEED_NAME }, wait);
  await act(async () => { old.change(); inFlight.resolve({ ...answer(null), outcome: 'error' }); });
  expect(issueLinkCalls(host)).toHaveLength(1);
  expect(host.uploads).toHaveBeenCalledTimes(2);
  expect(within(restored).queryByRole('button', { name: '다시 시도' })).toBeNull();
});

it.each(surfaces.flatMap(surface => (['contribution', 'session', 'scope'] as const).map(boundary => [surface, boundary] as const)))(
  'retires upload and link callbacks on live owner change (%s, %s)', async (surface, boundary) => {
    const host = mount('admin', ITEM, boundary === 'scope' ? 'S1' : undefined, surface);
    if (boundary === 'scope') await waitFor(() => expect(screen.getByLabelText('Scope')).toHaveTextContent('S1: valid'), wait);
    const region = await attachmentRegion();
    await within(region).findByRole('link', { name: SEED_NAME }, wait);
    const old = pickerControls(region);
    const inFlight = await queueBehindLink(host, region);
    if (boundary === 'contribution') {
      host.setContribution(false);
      await waitFor(() => expect(screen.queryByRole('button', { name: '파일 첨부' })).toBeNull(), wait);
      expect(screen.getByText('Details')).toBeVisible();
      host.setContribution(true);
    } else if (boundary === 'scope') {
      changeIssueUrl({ scopeId: 'S2' });
      await waitFor(() => expect(screen.getByLabelText('Scope')).toHaveTextContent('S2: valid'), wait);
    } else host.changeSession();
    const restored = await attachmentRegion();
    await within(restored).findByRole('link', { name: SEED_NAME }, wait);
    await act(async () => { old.change(); inFlight.resolve({ ...answer(null), outcome: 'error' }); });
    expect(host.uploads).toHaveBeenCalledTimes(2);
    expect(issueLinkCalls(host)).toHaveLength(1);
    expect(within(restored).queryByRole('button', { name: '다시 시도' })).toBeNull();
  },
);

it.each(surfaces)('waits for first-page reproof before sending an explicitly saved replay (%s)', async surface => {
  const host = mount('admin', ITEM, undefined, surface);
  const region = await attachmentRegion();
  await within(region).findByRole('link', { name: SEED_NAME }, wait);
  host.actions.mockResolvedValueOnce({ ...answer(null), outcome: 'error' });
  upload(region);
  const retry = await within(region).findByRole('button', { name: '다시 시도' }, wait);
  const proof = deferred<ApiResponse<never>>();
  const before = firstAttachmentReads(host).length;
  host.queries.mockImplementation((request, signal) => attachmentRoute(request) ? proof.promise : host.query(request, signal));
  await act(async () => host.refreshActivity());
  expect(firstAttachmentReads(host)).toHaveLength(before + 1);
  expectPickerLocked(await attachmentRegion(), loadingFileList);
  host.actions.mockResolvedValueOnce({ ...answer(null), outcome: 'error' });
  await act(async () => { fireEvent.click(retry); });
  expect(issueLinkCalls(host)).toHaveLength(1);

  await act(async () => proof.resolve(ok({ rows: [] })));
  await waitFor(() => expect(issueLinkCalls(host)).toHaveLength(2), wait);
  const [original, replay] = issueLinkCalls(host);
  expect(replay).toMatchObject({ input: original!.input, idempotencyKey: original!.idempotencyKey });
  expect(firstAttachmentReads(host)).toHaveLength(before + 1);
  expect(host.uploads).toHaveBeenCalledOnce();
});

const refusedLists = {
  forbidden: { ...ok(null), outcome: 'forbidden' },
  too_large: { ...ok(null), outcome: 'too_large' },
} as const;
const seedChip = /synthetic-sample-01\.log.*3.*7/;
const seedPreview = `${SEED_NAME} 미리보기`;

function holdPreviews(host: FilesHost) {
  const answered = deferred<void>();
  const signals: AbortSignal[] = [];
  const next = host.queries.getMockImplementation()!;
  host.queries.mockImplementation(async (request, signal) => {
    if (request.endpoint === 'logLifecycle.issueAttachmentPreview') {
      if (signal) signals.push(signal);
      await answered.promise;
    }
    return next(request, signal);
  });
  return { signals, answer: () => answered.resolve() };
}

async function openHeldPreview(region: HTMLElement, signals: AbortSignal[]) {
  fireEvent.click(within(region).getByRole('button', { name: seedPreview }));
  await screen.findByRole('dialog', { name: SEED_NAME }, wait);
  await waitFor(() => expect(signals.some(signal => !signal.aborted)).toBe(true), wait);
}

async function expectFilesWithdrawn(host: FilesHost, signals: AbortSignal[], draft: string) {
  expect(screen.queryByRole('dialog', { name: SEED_NAME })).toBeNull();
  expect(signals.every(signal => signal.aborted)).toBe(true);
  const region = await attachmentRegion();
  expectPickerLocked(region, unavailableFiles);
  expect(within(region).queryByRole('button', { name: '다시 시도' })).toBeNull();
  const activity = within(activityRegion());
  expect(activity.queryByRole('button', { name: seedChip })).toBeNull();
  expect(activity.queryByRole('button', { name: seedPreview })).toBeNull();
  expect(activity.getByText('이름 없는 파일').parentElement).toHaveTextContent(/^이름 없는 파일 · 3–7행$/);
  expect(activity.getByRole('button', { name: '인용 제거' })).toBeEnabled();
  const editor = activity.getByRole('textbox', { name: '댓글 작성' });
  expect(editor).toHaveTextContent(draft);
  const send = activity.getByRole('button', { name: '댓글 남기기' });
  expect(send).toBeDisabled();
  expect(send).toHaveAccessibleDescription(/^인용한 파일을 열 수 없습니다\./);
  fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
  expect(host.actions.mock.calls.some(([request]) => request.action === 'logLifecycle.validationIssueComment')).toBe(false);
}

async function expectFilesRestored(host: FilesHost, draft: string) {
  host.queries.mockImplementation(host.query);
  await act(async () => host.refreshActivity());
  await within(await attachmentRegion()).findByRole('button', { name: seedPreview }, wait);
  expect(screen.queryByRole('dialog', { name: SEED_NAME })).toBeNull();
  const activity = within(activityRegion());
  expect(await activity.findByRole('button', { name: seedChip }, wait)).toBeEnabled();
  expect(activity.getByRole('textbox', { name: '댓글 작성' })).toHaveTextContent(draft);
  fireEvent.click(activity.getByRole('button', { name: '댓글 남기기' }));
  await waitFor(() => expect(host.actions.mock.calls.find(([request]) => request.action === 'logLifecycle.validationIssueComment')?.[0].input)
    .toMatchObject({ issueId: ITEM, references: [{ attachmentId: SEED_ID, rowFrom: 3, rowTo: 7 }] }), wait);
}

it.each(surfaces.flatMap(surface => (['forbidden', 'too_large'] as const).map(loss => [surface, loss] as const)))(
  'withdraws the open preview and the cited name when the attachment list is refused (%s, %s)', async (surface, loss) => {
    const host = mount('admin', ITEM, undefined, surface);
    const draft = 'Keep this text through the refusal';
    await citeFile(SEED_NAME);
    await pasteComment(draft);
    expect(within(activityRegion()).getByRole('button', { name: seedChip })).toBeEnabled();

    const list = deferred<ApiResponse<never>>();
    host.queries.mockImplementation((request, signal) => attachmentRoute(request) ? list.promise : host.query(request, signal));
    const previews = holdPreviews(host);
    const region = await attachmentRegion();
    await openHeldPreview(region, previews.signals);
    await act(async () => host.refreshActivity());
    // Re-reading alone leaves the preview open.
    expect(screen.getByRole('dialog', { name: SEED_NAME })).toBeVisible();

    await act(async () => list.resolve(refusedLists[loss]));
    await expectFilesWithdrawn(host, previews.signals, draft);
    await act(async () => previews.answer());
    expect(screen.queryByRole('dialog', { name: SEED_NAME })).toBeNull();
    await expectFilesRestored(host, draft);
  },
);

it.each(['forbidden', 'too_large'] as const)('withdraws the open preview and the cited name when a later attachment page is refused (%s)', async loss => {
  const host = mount('admin');
  const later = deferred<ApiResponse<never>>();
  host.queries.mockImplementation(async (request, signal) => {
    const route = attachmentRoute(request);
    if (route?.cursor) return later.promise;
    const result = await host.query(request, signal);
    return route ? ok({ ...(result.data as object), olderCursor: earlierCursor }) : result;
  });
  const draft = 'Keep this text through the later refusal';
  await citeFile(SEED_NAME);
  await pasteComment(draft);
  const previews = holdPreviews(host);
  fireEvent.click(await screen.findByRole('button', { name: '이전 첨부 보기' }, wait));
  await openHeldPreview(await attachmentRegion(), previews.signals);

  await act(async () => later.resolve(refusedLists[loss]));
  await expectFilesWithdrawn(host, previews.signals, draft);
  await act(async () => previews.answer());
  await expectFilesRestored(host, draft);
});

it('sends the comment without references once its citation is removed under a refused list', async () => {
  const host = mount('admin');
  const draft = 'Send this without the cited rows';
  await citeFile(SEED_NAME);
  await pasteComment(draft);
  host.queries.mockImplementation((request, signal) => attachmentRoute(request)
    ? Promise.resolve(refusedLists.too_large) : host.query(request, signal));
  await act(async () => host.refreshActivity());
  await expectFilesWithdrawn(host, [], draft);

  const activity = within(activityRegion());
  fireEvent.click(activity.getByRole('button', { name: '인용 제거' }));
  expect(activity.queryByText('이름 없는 파일')).toBeNull();
  const send = activity.getByRole('button', { name: '댓글 남기기' });
  expect(send).toBeEnabled();
  fireEvent.click(send);
  await waitFor(() => expect(within(activityRegion()).getByText(draft).closest('li')).not.toBeNull(), wait);
  const sent = host.actions.mock.calls.filter(([request]) => request.action === 'logLifecycle.validationIssueComment');
  expect(sent).toHaveLength(1);
  expect((sent[0]![0].input as { references?: unknown[] }).references ?? []).toEqual([]);
  expectPickerLocked(await attachmentRegion(), unavailableFiles);
});

it('hides posted citations and their openers while the attachment list is refused', async () => {
  const host = mount('admin');
  await citeFile(SEED_NAME);
  await pasteComment('Posted with cited rows');
  fireEvent.click(within(activityRegion()).getByRole('button', { name: '댓글 남기기' }));
  const posted = () => waitFor(() => {
    const entry = within(activityRegion()).getByText('Posted with cited rows').closest('li');
    expect(entry).not.toBeNull();
    return within(entry!);
  }, wait);
  // The fixture names every posted reference after the uploaded file.
  const chip = /rows-0412\.csv.*3.*7/;
  await (await posted()).findByRole('button', { name: chip }, wait);

  host.queries.mockImplementation((request, signal) => attachmentRoute(request)
    ? Promise.resolve(refusedLists.forbidden) : host.query(request, signal));
  await act(async () => host.refreshActivity());
  expectPickerLocked(await attachmentRegion(), unavailableFiles);
  expect((await posted()).queryByRole('button', { name: chip })).toBeNull();
  expect(within(activityRegion()).queryByRole('button', { name: seedPreview })).toBeNull();

  host.queries.mockImplementation(host.query);
  await act(async () => host.refreshActivity());
  expect(await (await posted()).findByRole('button', { name: chip }, wait)).toBeEnabled();
});

describe('keyboard focus after a refusal closes the preview', () => {
  // The fixture names every posted reference after the uploaded file.
  const postedChip = /rows-0412\.csv.*3.*7/;
  const openers = {
    'activity entry': () => within(activityRegion()).getByRole('button', { name: seedPreview }),
    'attachment row': () => within(screen.getByRole('region', { name: '첨부' })).getByRole('button', { name: seedPreview }),
    'draft citation': () => within(activityRegion()).getByRole('button', { name: seedChip }),
    'posted citation': () => within(activityRegion()).getByRole('button', { name: postedChip }),
  };
  const prepare = {
    'activity entry': async () => {},
    'attachment row': async () => {},
    'draft citation': () => citeFile(SEED_NAME),
    'posted citation': async () => {
      await citeFile(SEED_NAME);
      await pasteComment('Posted with cited rows');
      fireEvent.click(within(activityRegion()).getByRole('button', { name: '댓글 남기기' }));
      await waitFor(() => expect(within(activityRegion()).getByText('Posted with cited rows').closest('li')).not.toBeNull(), wait);
    },
  };
  const names = ['activity entry', 'attachment row', 'draft citation', 'posted citation'] as const;
  const drawer = () => activityRegion().closest<HTMLElement>('[role="dialog"]')!;
  async function openFrom(name: typeof names[number]) {
    await within(await attachmentRegion()).findByRole('button', { name: seedPreview }, wait);
    await prepare[name]();
    // A re-read after posting conceals the drawer, so take the opener once it can hold focus.
    const opener = await waitFor(() => {
      const control = openers[name]();
      act(() => control.focus());
      expect(control).toHaveFocus();
      return control;
    }, wait);
    fireEvent.click(opener);
    const dialog = await screen.findByRole('dialog', { name: /\.(log|csv)$/ }, wait);
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement), wait);
    return { opener, dialog };
  }

  it.each(names)('stays in the drawer when the %s that opened it is gone', async name => {
    const user = userEvent.setup();
    const host = mount('admin');
    const { opener, dialog } = await openFrom(name);
    host.queries.mockImplementation((request, signal) => attachmentRoute(request)
      ? Promise.resolve(refusedLists.forbidden) : host.query(request, signal));
    await act(async () => host.refreshActivity());
    await waitFor(() => expect(dialog).not.toBeInTheDocument(), wait);
    expect(opener).not.toBeInTheDocument();

    await waitFor(() => expect(drawer()).toContainElement(document.activeElement as HTMLElement), wait);
    await user.tab();
    expect(drawer()).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('button', { name: '상세 닫기' })).toBeNull(), wait);
  });

  it.each(names)('returns to the %s when it is closed by hand', async name => {
    const user = userEvent.setup();
    mount('admin');
    const { opener, dialog } = await openFrom(name);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toBeInTheDocument(), wait);
    await waitFor(() => expect(opener).toHaveFocus(), wait);
    expect(screen.getByRole('button', { name: '상세 닫기' })).toBeVisible();
  });
});

describe('a withdrawn attachment list', () => {
  const SHEET = 'Synthetic-Sheet';
  const postedText = 'Posted with cited rows';
  const draft = 'Draft kept through the withdrawal';
  const postedChip = /rows-0412\.csv.*3.*7/;
  const transientError = { ...ok(null), outcome: 'error', recovery: { retryable: true } } as ApiResponse<never>;
  const transientTimeout = { ...ok(null), outcome: 'timeout', recovery: { retryable: true } } as ApiResponse<never>;
  const lost = {
    ...refusedLists,
    'non-retryable error': { ...ok(null), outcome: 'error', recovery: { retryable: false } } as ApiResponse<never>,
  } as const;
  const losses = ['forbidden', 'too_large', 'non-retryable error'] as const;
  type AttachmentAnswer = (cursor: string | undefined) => ApiResponse<never> | Promise<ApiResponse<never>> | undefined;

  /** Serve sheet windows, and let a case answer the attachment list; every other read keeps the fixture's answer. */
  function answerList(host: FilesHost, attachments: AttachmentAnswer = () => undefined) {
    host.queries.mockImplementation(async (request, signal) => {
      const route = attachmentRoute(request);
      const listed = route && attachments(route.cursor);
      if (listed) return listed;
      const response = await host.query(request, signal);
      if (request.endpoint !== 'logLifecycle.issueAttachmentPreview') return response;
      return ok({ ...(response.data as object), format: 'sheet', encoding: null, delimiter: null, sheet: SHEET, sheets: [{ name: SHEET }] });
    });
  }
  const paged = async (host: FilesHost, attachments: AttachmentAnswer) => {
    const first = ok({ rows: [{ kind: 'attachment', id: SEED_ID, attachmentId: SEED_ID, fileName: SEED_NAME, sizeBytes: 1,
      action: 'attached', reason: null, actorId: ACTOR, at: AT }], olderCursor: earlierCursor });
    answerList(host, cursor => cursor ? attachments(cursor) : first);
    await act(async () => host.refreshActivity());
  };
  const sendButton = () => within(activityRegion()).getByRole('button', { name: '댓글 남기기' });
  const postedEntry = () => within(within(activityRegion()).getByText(postedText).closest('li')!);
  const commentCalls = (host: FilesHost) => host.actions.mock.calls.filter(([request]) => request.action === 'logLifecycle.validationIssueComment');

  /** Leave one posted citation and one cited draft on the open issue. */
  async function citeAndDraft(host: FilesHost) {
    answerList(host);
    await citeFile(SEED_NAME);
    await pasteComment(postedText);
    fireEvent.click(sendButton());
    await waitFor(() => expect(postedEntry().getByRole('button', { name: postedChip })).toBeEnabled(), wait);
    await within(await attachmentRegion()).findByRole('button', { name: seedPreview }, wait);
    await citeFile(SEED_NAME);
    await pasteComment(draft);
    await expectNamed();
  }
  async function expectNamed() {
    const chip = await within(activityRegion()).findByRole('button', { name: seedChip }, wait);
    expect(chip).toHaveAccessibleName(expect.stringContaining(SHEET));
    expect(sendButton()).toBeEnabled();
    expect(await postedEntry().findByRole('button', { name: postedChip }, wait)).toBeEnabled();
    expect(within(activityRegion()).getByRole('button', { name: seedPreview })).toBeEnabled();
  }
  async function expectWithdrawn(host: FilesHost) {
    // The activity answers on its own read, so wait for it: its openers return only with its rows.
    await waitFor(() => expect(within(activityRegion()).getByText(postedText)).toBeVisible(), wait);
    await within(activityRegion()).findByRole('link', { name: SEED_NAME }, wait);
    const activity = within(activityRegion());
    expect(activity.queryByRole('button', { name: seedChip })).toBeNull();
    expect(activity.getByText('이름 없는 파일').parentElement).toHaveTextContent(/^이름 없는 파일 · 3–7행$/);
    expect(activityRegion()).not.toHaveTextContent(SHEET);
    expect(activity.getByRole('button', { name: '인용 제거' })).toBeEnabled();
    expect(sendButton()).toBeDisabled();
    expect(sendButton()).toHaveAccessibleDescription(/^인용한 파일을 열 수 없습니다\./);
    expect(postedEntry().queryByRole('button', { name: postedChip })).toBeNull();
    expect(activity.queryByRole('button', { name: seedPreview })).toBeNull();
    const sent = commentCalls(host).length;
    fireEvent.keyDown(activity.getByRole('textbox', { name: '댓글 작성' }), { key: 'Enter', ctrlKey: true });
    expect(commentCalls(host)).toHaveLength(sent);
    expect(activity.getByRole('textbox', { name: '댓글 작성' })).toHaveTextContent(draft);
  }

  async function expectHeldUntilReadable(host: FilesHost) {
    await expectWithdrawn(host);

    const rereading = deferred<ApiResponse<never>>();
    answerList(host, () => rereading.promise);
    await act(async () => host.refreshActivity());
    await expectWithdrawn(host);

    await act(async () => rereading.resolve(transientError));
    await within(await attachmentRegion()).findByRole('button', { name: '다시 시도' }, wait);
    await expectWithdrawn(host);

    answerList(host, () => transientTimeout);
    await act(async () => host.refreshActivity());
    const retry = await within(await attachmentRegion()).findByRole('button', { name: '다시 시도' }, wait);
    await expectWithdrawn(host);

    answerList(host);
    fireEvent.click(retry);
    await expectNamed();
  }

  it.each(losses)('stays withdrawn through a re-read and a transient failure until a readable answer (%s)', async loss => {
    const host = mount('admin');
    await citeAndDraft(host);
    answerList(host, () => lost[loss]);
    await act(async () => host.refreshActivity());
    await expectHeldUntilReadable(host);
  });

  it.each(losses)('stays withdrawn after a later page is lost until a readable answer (%s)', async loss => {
    const host = mount('admin');
    await citeAndDraft(host);
    await paged(host, () => lost[loss]);
    fireEvent.click(await screen.findByRole('button', { name: '이전 첨부 보기' }, wait));
    await waitFor(() => expectPickerLocked(screen.getByRole('region', { name: '첨부' }), unavailableFiles), wait);
    await expectHeldUntilReadable(host);
  });

  it.each(surfaces)('stays withdrawn when the same issue is closed and reopened, and leaves another issue alone (%s)', async surface => {
    const host = mount('admin', ITEM, undefined, surface);
    await citeAndDraft(host);
    answerList(host, () => lost.forbidden);
    await act(async () => host.refreshActivity());
    await expectWithdrawn(host);
    await closeIssue();

    // The other issue never lost its list, so a transient failure there keeps its openers.
    answerList(host, () => transientError);
    changeIssueUrl({ issue: OTHER_ITEM });
    await screen.findByText('Other validation issue', {}, wait);
    await within(await attachmentRegion()).findByRole('button', { name: '다시 시도' }, wait);
    expect(await within(activityRegion()).findByRole('button', { name: seedPreview }, wait)).toBeEnabled();
    await closeIssue();

    const reopened = deferred<ApiResponse<never>>();
    answerList(host, () => reopened.promise);
    changeIssueUrl({ issue: ITEM });
    await screen.findByText('Synthetic validation issue', {}, wait);
    await expectWithdrawn(host);
    await act(async () => reopened.resolve(transientError));
    await within(await attachmentRegion()).findByRole('button', { name: '다시 시도' }, wait);
    await expectWithdrawn(host);

    answerList(host);
    await act(async () => host.refreshActivity());
    await expectNamed();
  });

  it('does not carry the withdrawal into a new session', async () => {
    const host = mount('admin');
    await citeAndDraft(host);
    answerList(host, () => lost.forbidden);
    await act(async () => host.refreshActivity());
    await expectWithdrawn(host);

    answerList(host, () => transientError);
    host.changeSession();
    await within(await attachmentRegion()).findByRole('button', { name: '다시 시도' }, wait);
    expect(await within(activityRegion()).findByRole('button', { name: seedPreview }, wait)).toBeEnabled();
  });

  it('keeps the names through a transient failure when no list was lost', async () => {
    const host = mount('admin');
    await citeAndDraft(host);
    answerList(host, () => transientError);
    await act(async () => host.refreshActivity());
    await within(await attachmentRegion()).findByRole('button', { name: '다시 시도' }, wait);
    await expectNamed();
  });
});

const chooseActivity = (name: string) => fireEvent.click(within(activityRegion()).getByRole('radio', { name }));

it.each(['forbidden', 'hidden'] as const)('keeps the composer under the attachment filter when both attachment reads answer %s', async loss => {
  const host = mount('admin');
  const draft = 'Send this under the attachment filter';
  await citeFile(SEED_NAME);
  await pasteComment(draft);
  chooseActivity('첨부');
  await within(activityRegion()).findByRole('link', { name: SEED_NAME }, wait);
  host.queries.mockImplementation((request, signal) => attachmentRoute(request)
    ? Promise.resolve(terminalFiles[loss]) : host.query(request, signal));
  await act(async () => host.refreshActivity());
  await waitFor(() => expect(within(activityRegion()).queryByRole('link', { name: SEED_NAME })).toBeNull(), wait);
  expect(await within(activityRegion()).findByText(loss === 'forbidden'
    ? '이 Scope에 접근 권한이 없습니다' : '이 항목의 활동을 찾을 수 없거나 읽을 수 없습니다.', {}, wait)).toBeVisible();

  const activity = within(activityRegion());
  expect(activity.getByRole('textbox', { name: '댓글 작성' })).toHaveTextContent(draft);
  expect(activity.getByText('이름 없는 파일')).toBeVisible();
  const send = activity.getByRole('button', { name: '댓글 남기기' });
  expect(send).toBeDisabled();
  expect(send).toHaveAccessibleDescription(/^인용한 파일을 열 수 없습니다\./);
  fireEvent.click(activity.getByRole('button', { name: '인용 제거' }));
  expect(send).toBeEnabled();
  fireEvent.click(send);
  await waitFor(() => expect(host.actions.mock.calls.filter(([request]) => request.action === 'logLifecycle.validationIssueComment')
    .map(([request]) => (request.input as { references?: unknown[] }).references ?? [])).toEqual([[]]), wait);
});

it('removes the composer when another activity filter is refused', async () => {
  const host = mount('admin');
  await attachmentRegion();
  await pasteComment('Text kept by the issue host');
  host.queries.mockImplementation((request, signal) => {
    const { categories } = request.params as { categories?: string[] };
    return request.endpoint === 'logLifecycle.validationIssueActivity' && categories?.[0] === 'comment'
      ? Promise.resolve(terminalFiles.forbidden) : host.query(request, signal);
  });
  chooseActivity('댓글');
  expect(await within(activityRegion()).findByText('이 Scope에 접근 권한이 없습니다', {}, wait)).toBeVisible();
  expect(within(activityRegion()).queryByRole('textbox', { name: '댓글 작성' })).toBeNull();
});

describe('a cited draft when the activity is refused too', () => {
  const draft = 'Keep this under every filter';
  const refusalText = {
    forbidden: '이 Scope에 접근 권한이 없습니다',
    hidden: '이 항목의 활동을 찾을 수 없거나 읽을 수 없습니다.',
  } as const;
  const isActivity = (request: Parameters<FilesHost['query']>[0]) => request.endpoint === 'logLifecycle.validationIssueActivity';
  const refuseAll = async (host: FilesHost, loss: keyof typeof refusalText) => {
    host.queries.mockImplementation((request, signal) => isActivity(request)
      ? Promise.resolve(terminalFiles[loss]) : host.query(request, signal));
    await act(async () => host.refreshActivity());
  };
  const expectRefused = async (loss: keyof typeof refusalText) => {
    expect(await within(activityRegion()).findByText(refusalText[loss], {}, wait)).toBeVisible();
    expectPickerLocked(await attachmentRegion(), unavailableFiles);
  };
  const expectText = () => expect(within(activityRegion()).getByRole('textbox', { name: '댓글 작성' })).toHaveTextContent(draft);

  it.each((['전체', '댓글', '이력'] as const).flatMap(name => (['forbidden', 'hidden'] as const).map(loss => [name, loss] as const)))(
    'keeps the composer through the citation removal under %s when both reads answer %s', async (name, loss) => {
      const host = mount('admin');
      await citeFile(SEED_NAME);
      await pasteComment(draft);
      if (name !== '전체') chooseActivity(name);
      await within(activityRegion()).findByRole('link', { name: SEED_NAME }, wait);
      await refuseAll(host, loss);
      await expectRefused(loss);

      expectText();
      const activity = within(activityRegion());
      expect(activity.getByText('이름 없는 파일').parentElement).toHaveTextContent(/^이름 없는 파일 · 3–7행$/);
      const send = () => within(activityRegion()).getByRole('button', { name: '댓글 남기기' });
      expect(send()).toBeDisabled();
      expect(send()).toHaveAccessibleDescription(/^인용한 파일을 열 수 없습니다\./);

      fireEvent.click(activity.getByRole('button', { name: '인용 제거' }));
      expect(activity.queryByText('이름 없는 파일')).toBeNull();
      expectText();
      // The removal does not end the withdrawal, so another refused read keeps the composer too.
      await act(async () => host.refreshActivity());
      await expectRefused(loss);
      expectText();
      expect(send()).toBeEnabled();
      fireEvent.click(send());
      await waitFor(() => expect(host.actions.mock.calls.filter(([request]) => request.action === 'logLifecycle.validationIssueComment')
        .map(([request]) => (request.input as { references?: unknown[] }).references ?? [])).toEqual([[]]), wait);
    },
  );

  it('keeps the uncited text when the issue is reopened, and carries nothing into a new session', async () => {
    const host = mount('admin');
    await citeFile(SEED_NAME);
    await pasteComment(draft);
    await refuseAll(host, 'forbidden');
    await expectRefused('forbidden');
    fireEvent.click(within(activityRegion()).getByRole('button', { name: '인용 제거' }));
    await closeIssue();
    changeIssueUrl({ issue: ITEM });
    await screen.findByText('Synthetic validation issue', {}, wait);
    await expectRefused('forbidden');
    expectText();

    host.changeSession();
    await waitFor(() => expect(activityRegion()?.querySelector('[role="textbox"]') ?? null).toBeNull(), wait);
    await expectRefused('forbidden');
    expect(within(activityRegion()).queryByRole('textbox', { name: '댓글 작성' })).toBeNull();
  });

  it('removes the composer of a cited draft when only the activity is refused', async () => {
    const host = mount('admin');
    await citeFile(SEED_NAME);
    await pasteComment(draft);
    host.queries.mockImplementation((request, signal) => isActivity(request) && !attachmentRoute(request)
      ? Promise.resolve(terminalFiles.forbidden) : host.query(request, signal));
    await act(async () => host.refreshActivity());
    expect(await within(activityRegion()).findByText(refusalText.forbidden, {}, wait)).toBeVisible();
    expect(await within(await attachmentRegion()).findByRole('link', { name: SEED_NAME }, wait)).toBeVisible();
    expect(within(activityRegion()).queryByRole('textbox', { name: '댓글 작성' })).toBeNull();
  });
});

const listFailures = [
  ['unmarked error', { ...ok(null), outcome: 'error' }, false],
  ['unmarked timeout', { ...ok(null), outcome: 'timeout' }, false],
  ['retryable error', { ...ok(null), outcome: 'error', recovery: { retryable: true } }, true],
] as const;
it.each((['first', 'later'] as const).flatMap(page => listFailures.map(([name, response, offered]) => [page, name, offered, response] as const)))(
  'offers Retry for a failed %s attachment page only on an explicit flag (%s: %s)', async (page, _name, offered, response) => {
    const host = mount('admin');
    await within(await attachmentRegion()).findByRole('link', { name: SEED_NAME }, wait);
    host.queries.mockImplementation(async (request, signal) => {
      const route = attachmentRoute(request);
      if (route && (page === 'first' || route.cursor)) return response as ApiResponse<never>;
      const result = await host.query(request, signal);
      return route ? ok({ ...(result.data as object), olderCursor: earlierCursor }) : result;
    });
    await act(async () => host.refreshActivity());
    if (page === 'later') fireEvent.click(await screen.findByRole('button', { name: '이전 첨부 보기' }, wait));
    const region = within(await attachmentRegion());
    expect(await region.findByText('첨부 목록을 불러오지 못했습니다.', {}, wait)).toBeVisible();
    expect(region.queryAllByRole('button', { name: '다시 시도' })).toHaveLength(offered ? 1 : 0);
    if (page === 'later') expect(region.getByRole('link', { name: SEED_NAME })).toBeVisible();
  },
);
