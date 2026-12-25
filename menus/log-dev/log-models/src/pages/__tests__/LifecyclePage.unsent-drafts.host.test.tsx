// @vitest-environment jsdom
// Unsent text of the VF item's new-issue form and of an issue comment (#4798): it stays with its Scope and target, leaving the page
// asks for it, and only a refusal, a send, clearing it or another session drops it.
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu, Inbox } from 'lucide-react';
import { contextCapabilities, groupId, NO_FEATURES, spaceId, type ActionResponse, type ApiResponse, type MenuAction } from '@ap/contracts';
import { KernelFormSurfaceHost } from '@ap/components';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform, type MenuEntry } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, useLeaveRequest } from '@ap/kernel/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import {
  FOLLOWUP_REQUEST, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE,
  type Project, type RequestDetail, type RoundDetail, type VfDetail, type VfReview, type VfRow,
} from '../../endpoints';
import { manifests } from '../../index';
import { VfItemView, type VfItemSelection } from '../../vf-item-view';
import LifecyclePage from '../LifecyclePage';
import { loadCommentEditor } from './comment-editor-support';

vi.setConfig({ testTimeout: 30_000 });
const wait = { timeout: 8000 };
const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', OTHER_USER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ISSUE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', FILE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const FILE = 'synthetic-rows.csv', AT = '2026-12-01T00:20:00Z';
const project = {
  id: ID, modelId: ID, model: { code: 'SYN-300', name: '식각', vendorName: '설비사' }, kind: 'new', stage: 'alpha',
  softwareId: null, owner: { id: ID, displayName: '김개발' }, targetDate: null, nextStages: ['beta'], reopenTo: null,
  openRound: { id: ID, seq: 3 }, version: '7', gateTarget: 'beta', gate: { latest: null },
} as Project;
const round = {
  id: ID, projectId: ID, seq: 3, stage: 'alpha', status: 'open', version: '1', createdAt: AT, specPin: null,
  sampleManifestDigest: '', note: null, sampleSet: { sourceOwner: 'team', files: [] }, gateDecisions: [],
  gateAvailability: { targetStage: 'beta', projectVersion: '7', reasons: [], decisions: {}, basis: {} },
} as unknown as RoundDetail;
const request = {
  id: ID, roundId: ID, roundSeq: 3, projectId: ID, modelId: ID, modelCode: 'SYN-300', softwareLabel: null, priority: 1,
  immediate: false, state: 'succeeded', attemptCount: 1, maxAttempts: 3, leaseExpiresAt: null, lastHeartbeatAt: null,
  requestedBy: { id: ID, displayName: '김개발' }, createdAt: AT, endedAt: AT, latestVerdict: 'fail', version: '9', cancelReason: null,
  attempts: [{ id: ID, attemptNo: 1, outcome: 'succeeded', workerActorId: ID, verdict: 'fail', manifestMatches: true, counts: { FAIL: 1 }, requiredUnchecked: 0, ruleCount: 1, startedAt: AT, endedAt: AT, ruleSetRevision: 'r1', inputManifestDigest: '' }],
} as RequestDetail;
const row = (itemId: string): VfRow => ({
  roundId: ID, requestId: ID, attemptId: ID, projectId: ID, modelId: ID, modelCode: 'SYN-300', softwareLabel: null, roundSeq: 3,
  itemId, itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', stale: false, pending: true,
  waitingReason: 'undecided', currentDecision: null, previousDecision: null, decisionVersion: 0, validationIssueId: null, issueLink: 'none',
  confirmedDefect: false, staleReconfirmEligible: false, applyState: 'unapplied', reasonReentryRequired: false,
});
const digests = {
  verdictRevision: 'rev-1', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
  membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64),
};
const review = (itemId: unknown, linked: boolean): VfReview => ({
  verdictRevision: 'rev-1', decisionSetDigest: 'f'.repeat(64), counts: { all: 2, pending: 2, stale: 0, hold: 0, missing: 0 },
  rows: [row('VF-001'), row('VF-002')], nextCursor: null, canDecide: true, canRequestFollowup: true,
  followups: { open: null, lastSuccessfulApply: null, history: [], hasMoreHistory: false, updateNeeded: false },
  apply: { included: [], excluded: [], missingCount: 0 },
  selected: typeof itemId === 'string' ? {
    ...row(itemId), ...(linked ? { issueLink: 'visible', validationIssueId: ISSUE } : {}), binding: digests, reason: null, evidenceRefs: [],
    ruleResultIds: [], checkIds: [itemId], memberCount: 1, decisions: [], hasMoreDecisions: false,
  } as VfDetail : null,
});

const queueMenu: MenuEntry = {
  id: 'log-my-queue', primary: false, group: groupId('logModels'), label: { ko: '검수 대기', en: 'Review queue' },
  description: { ko: '검수 대기', en: 'Review queue' }, path: '/log/my-queue', icon: Inbox,
  permission: 'platform:view', requiresScope: false, pageType: 'overview', context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
};
const rights = [PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ITEM_DECIDE, FOLLOWUP_REQUEST];
const registry = createRegistry({
  permissions: rights,
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-models' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: [...manifests, queueMenu],
});

const ok = (data: unknown) => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
const refusals = {
  403: { ...ok(null), outcome: 'forbidden' } as ApiResponse<never>,
  404: { ...ok(null), outcome: 'error', message: 'http_404' } as ApiResponse<never>,
  'hidden target': { ...ok(null), outcome: 'empty' } as ApiResponse<never>,
};
const unavailable = { ...ok(null), outcome: 'error', message: 'http_503', recovery: { retryable: true } } as ApiResponse<never>;
const answer = (over: Partial<ActionResponse<unknown>> = {}) =>
  ({ outcome: 'ok', data: { id: ISSUE, issueId: ISSUE }, fieldErrors: [], replayed: false, version: null, correlationId: 'test', ...over }) as ActionResponse<never>;

let targetRead: ApiResponse<never> | null;
let linked: boolean;
let respond: () => ActionResponse<never>;
let writes: MenuAction[];
let platform: ReturnType<typeof usePlatform>;
let restoreGeometry: () => void;

function Queue() {
  const [selection, setSelection] = useState<VfItemSelection | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  return <>
    {['VF-001', 'VF-002'].map(itemId => <button key={itemId} type="button"
      onClick={() => setSelection({ projectId: ID, roundId: ID, requestId: ID, attemptId: ID, itemId })}>{`대기 ${itemId}`}</button>)}
    <VfItemView selection={selection} onClose={() => setSelection(null)} returnFocusRef={returnFocusRef} />
  </>;
}
/** Mounts the screen by address the way the app's outlet does. */
function Outlet() {
  platform = usePlatform();
  const route = platform.route;
  if (route?.menu.id === 'log-my-queue') return <Queue />;
  return route && 'projectId' in route.params ? <LifecyclePage key={JSON.stringify([route.menu.id, route.params])} params={route.params} /> : <p>다른 화면</p>;
}
/** Stands in for the shell's one question. */
function Question() {
  const leave = useLeaveRequest();
  return leave && <div role="alertdialog" aria-label="이동 확인">
    <button type="button" onClick={leave.cancel}>머무르기</button>
    <button type="button" onClick={leave.confirm}>변경 버리고 이동</button>
  </div>;
}
function Slot() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} />;
}
function mount() {
  let session = testSession(['platform:view', ...rights], { user: { id: ID } });
  const listeners = new Set<() => void>();
  const adapter = testAdapter({
    session: () => session,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    menuQuery: async query => {
      const params = query.params as Record<string, unknown>;
      switch (query.endpoint) {
        case 'logLifecycle.vfReviewItems': return params.itemId && targetRead ? targetRead : ok(review(params.itemId, linked));
        case 'logLifecycle.projectDetail': return ok(project);
        case 'logLifecycle.roundDetail': return ok(round);
        case 'logLifecycle.requests': return ok({ rows: [request], total: 1 });
        case 'logLifecycle.requestDetail': return ok(request);
        case 'logLifecycle.issueAttachmentPreview': return ok({
          attachmentId: FILE_ID, sha256: 'a'.repeat(64), rows: [1, 2, 3].map(line => ({ row: line, cells: ['value', String(line)] })), format: 'text', encoding: 'utf-8', delimiter: 'comma',
          sheet: null, sheets: [], encodingReplaced: false, nextFrom: null, truncated: { columns: false, cells: false },
        });
        case 'logLifecycle.validationIssueActivity': return ok({ rows: [{
          kind: 'attachment', id: FILE_ID, attachmentId: FILE_ID, fileName: FILE, sizeBytes: 38, action: 'attached', reason: null, actorId: ID, at: AT,
        }] });
        case 'logLifecycle.validationIssueDetail': return targetRead ?? ok({
          id: params.issueId, projectId: ID, firstRoundId: ID, title: 'Synthetic validation issue', body: 'Details',
          expected: null, actual: null, repro: null, reporterActorId: ID, createdAt: AT, displayNo: 1,
          state: 'reported', assigneeActorId: null, lastTransition: null, stateVersion: '0', occurrences: { rows: [] }, allowedTransitions: [],
        });
        default: return ok({ rows: [], total: 0 });
      }
    },
    menuAction: async action => { writes.push(action); return respond(); },
  });
  window.history.replaceState(null, '', '/logDev/log-models?v=1');
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider>
    <KernelFormSurfaceHost><Outlet /><Question /></KernelFormSurfaceHost><Slot />
  </DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
  return {
    switchSession: () => act(() => {
      session = testSession(['platform:view', ...rights], { user: { id: OTHER_USER } });
      listeners.forEach(listener => listener());
    }),
  };
}

beforeAll(loadCommentEditor);
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  restoreGeometry = stubCompactTableGeometry(900);
  targetRead = null;
  linked = false;
  writes = [];
  respond = () => answer();
});
afterEach(() => { cleanup(); restoreGeometry(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const question = () => screen.queryAllByRole('alertdialog', { name: '이동 확인' });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const toList = () => act(() => { platform.navigate(platform.linkTo('log-models')); });
const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
/** The address alone names the Scope, as a link does. */
async function toScope(scopeId: string | null) {
  const url = new URL(window.location.href);
  if (scopeId) url.searchParams.set('scopeId', scopeId);
  else url.searchParams.delete('scopeId');
  act(() => {
    window.history.pushState(null, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await waitFor(() => { expect(platform.global.scopeId).toBe(scopeId); if (scopeId) expect(platform.scope.status).toBe('valid'); }, wait);
}
async function closeDrawer() {
  press('상세 닫기');
  await waitFor(() => expect(screen.queryByRole('button', { name: '상세 닫기' })).toBeNull(), wait);
}
async function expectSilentLeave() {
  expect(reloadAsks()).toBe(false);
  toList();
  await screen.findByText('다른 화면', {}, wait);
  expect(question()).toHaveLength(0);
}

const TITLE = '보내지 않은 제목', NUMBER = 'VI-42';
const offer = () => screen.findByRole('button', { name: '사람 등록 항목으로 토론' }, wait);
const titleField = () => screen.findByRole<HTMLInputElement>('textbox', { name: /새 항목 제목/ }, wait);
const numberField = () => screen.findByRole<HTMLInputElement>('textbox', { name: /기존 항목 번호/ }, wait);
const hosts = {
  Round: {
    start: () => act(() => { platform.navigate(platform.linkTo('log-model-round', { params: { projectId: ID, roundId: ID }, page: { request: ID, attempt: ID, view: 'vf-review', vfItem: 'VF-001' } })); }),
    item: (itemId: string) => act(() => { platform.setPage({ view: 'vf-review', vfItem: itemId }); }),
  },
  queue: {
    start: async () => { act(() => { platform.navigate(platform.linkTo('log-my-queue')); }); fireEvent.click(await screen.findByRole('button', { name: '대기 VF-001' })); },
    item: (itemId: string) => press(`대기 ${itemId}`),
  },
};
type HostName = keyof typeof hosts;
const hostNames = Object.keys(hosts) as HostName[];
async function openForm(host: HostName) {
  const mounted = mount();
  await hosts[host].start();
  fireEvent.click(await offer());
  return mounted;
}
async function typeBoth() {
  fireEvent.change(await titleField(), { target: { value: TITLE } });
  fireEvent.change(await numberField(), { target: { value: NUMBER } });
}
async function expectBoth() {
  expect(await titleField()).toHaveValue(TITLE);
  expect(await numberField()).toHaveValue(NUMBER);
}
async function expectUntouched() {
  expect(await offer()).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('textbox', { name: /새 항목 제목/ })).toBeNull();
}

describe.each(hostNames)('the new-issue form of a VF item (%s)', host => {
  const { item } = hosts[host];

  it('comes back open with its text after the drawer closes, without asking', async () => {
    await openForm(host);
    await typeBoth();
    await closeDrawer();
    expect(question()).toHaveLength(0);
    item('VF-001');
    await expectBoth();
  });

  it('stays with its item while another item is open, folded or not', async () => {
    await openForm(host);
    await typeBoth();
    fireEvent.click(await offer());
    item('VF-002');
    await waitFor(() => expect(document.querySelector('[data-vf-item="VF-002"]')).not.toBeNull(), wait);
    await expectUntouched();
    expect(question()).toHaveLength(0);
    item('VF-001');
    await expectBoth();
  });

  it('stays with its Scope', async () => {
    await openForm(host);
    await typeBoth();
    await toScope('S2');
    expect(question()).toHaveLength(0);
    item('VF-001');
    await expectUntouched();
    await toScope(null);
    item('VF-001');
    await expectBoth();
  });

  it.each([['title', titleField, TITLE], ['link number', numberField, NUMBER]] as const)('asks before leaving with an unsent %s, until it is cleared', async (_name, field, text) => {
    await openForm(host);
    expect(reloadAsks()).toBe(false);
    fireEvent.change(await field(), { target: { value: text } });
    expect(reloadAsks()).toBe(true);
    toList();
    expect(question()).toHaveLength(1);
    press('머무르기');
    expect(await field()).toHaveValue(text);
    // Also from the closed drawer, where the text is still kept.
    await closeDrawer();
    toList();
    expect(question()).toHaveLength(1);
    press('머무르기');
    item('VF-001');
    fireEvent.change(await field(), { target: { value: '' } });
    await expectSilentLeave();
  });

  it('does not ask once the issue is created', async () => {
    await openForm(host);
    fireEvent.change(await titleField(), { target: { value: TITLE } });
    respond = () => { linked = true; return answer(); };
    press('만들어 연결');
    await screen.findByRole('button', { name: '연결된 항목 열기' }, wait);
    expect(writes.map(write => write.action)).toEqual(['logLifecycle.vfItemCreateIssue']);
    await expectSilentLeave();
  });

  it('drops the text once the item is read with a link, which leaves no form to clear', async () => {
    await openForm(host);
    await typeBoth();
    await closeDrawer();
    linked = true;
    item('VF-001');
    await screen.findByRole('button', { name: '연결된 항목 열기' }, wait);
    await expectSilentLeave();
  });

  it.each(Object.keys(refusals) as (keyof typeof refusals)[])('drops the text when the item is refused (%s)', async refusal => {
    await openForm(host);
    await typeBoth();
    await closeDrawer();
    targetRead = refusals[refusal];
    item('VF-001');
    await waitFor(() => expect(reloadAsks()).toBe(false), wait);
    targetRead = null;
    await waitFor(() => expect(screen.queryByRole('button', { name: '상세 닫기' })).toBeNull(), wait);
    // The Round withholds a refused review until its tab is entered again.
    if (host === 'Round') act(() => { platform.setPage({ view: 'discussion', vfItem: null }); });
    item('VF-002');
    await expectUntouched();
    item('VF-001');
    await expectUntouched();
  });

  it('keeps the text through a passing failure', async () => {
    await openForm(host);
    await typeBoth();
    await closeDrawer();
    targetRead = unavailable;
    item('VF-001');
    const retry = await screen.findByRole('button', { name: '다시 시도' }, wait);
    expect(reloadAsks()).toBe(true);
    targetRead = null;
    fireEvent.click(retry);
    await expectBoth();
  });

  it('is gone in a new session', async () => {
    const { switchSession } = await openForm(host);
    await typeBoth();
    switchSession();
    await waitFor(() => expect(reloadAsks()).toBe(false), wait);
    item('VF-002');
    await expectUntouched();
    item('VF-001');
    await expectUntouched();
  });
});

it('keeps the new-issue form of a VF item across the Round tabs', async () => {
  await openForm('Round');
  await typeBoth();
  act(() => { platform.setPage({ view: 'discussion', vfItem: null }); });
  await waitFor(() => expect(screen.queryByRole('textbox', { name: /새 항목 제목/ })).toBeNull(), wait);
  expect(question()).toHaveLength(0);
  hosts.Round.item('VF-001');
  await expectBoth();
});

const COMMENT = '보내지 않은 댓글';
const editor = () => screen.findByRole('textbox', { name: '댓글 작성' }, wait);
const expectComment = (text: string) => waitFor(async () => expect((await editor()).textContent).toBe(text), wait);
const comments = () => writes.filter(write => write.action === 'logLifecycle.validationIssueComment');
const toIssue = (issue: string | null) => act(() => { platform.setPage({ issue }); });
async function paste(text: string) {
  fireEvent.paste(await editor(), { clipboardData: { files: [], items: [], getData: (kind: string) => (kind === 'text/plain' ? text : '') } });
  await expectComment(text);
}
async function cite() {
  fireEvent.click(await within(await screen.findByRole('region', { name: '첨부' }, wait)).findByRole('button', { name: `${FILE} 미리보기` }, wait));
  const dialog = within(await screen.findByRole('dialog', { name: FILE }, wait));
  fireEvent.click(await dialog.findByRole('button', { name: '2행' }, wait));
  fireEvent.click(dialog.getByRole('button', { name: '인용' }));
  await screen.findByRole('button', { name: '인용 제거' }, wait);
}
async function openIssue() {
  const mounted = mount();
  act(() => { platform.navigate(platform.linkTo('log-model-round', { params: { projectId: ID, roundId: ID }, page: { issue: ISSUE } })); });
  await editor();
  return mounted;
}

describe('an unsent issue comment', () => {
  it('is hidden under another Scope, never sent there, and back with its citation in its own', async () => {
    await openIssue();
    await paste(COMMENT);
    await cite();
    await toScope('S2');
    expect(question()).toHaveLength(0);
    await expectComment('');
    expect(screen.queryByRole('button', { name: '인용 제거' })).toBeNull();

    await paste('다른 Scope의 댓글');
    press('댓글 남기기');
    await waitFor(() => expect(comments()).toHaveLength(1), wait);
    expect(JSON.stringify(comments()[0]?.input)).toContain('다른 Scope의 댓글');
    expect(JSON.stringify(comments()[0]?.input)).not.toContain(COMMENT);
    expect(comments()[0]?.input).not.toHaveProperty('references');
    await expectComment('');

    await toScope(null);
    await expectComment(COMMENT);
    expect(await screen.findByRole('button', { name: '인용 제거' }, wait)).toBeEnabled();
  });

  it('keeps an unconfirmed send with its Scope, to be confirmed only there', async () => {
    respond = () => answer({ outcome: 'unknown', data: null });
    await openIssue();
    await paste(COMMENT);
    press('댓글 남기기');
    await screen.findByRole('button', { name: '같은 요청 다시 보내기' }, wait);
    await toScope('S2');
    await expectComment('');
    expect(screen.queryByRole('button', { name: '같은 요청 다시 보내기' })).toBeNull();

    await toScope(null);
    const replay = await screen.findByRole('button', { name: '같은 요청 다시 보내기' }, wait);
    await expectComment(COMMENT);
    respond = () => answer();
    fireEvent.click(replay);
    await expectComment('');
    expect(comments()).toHaveLength(2);
    expect(comments()[1]?.idempotencyKey).toBe(comments()[0]?.idempotencyKey);
    await expectSilentLeave();
  });

  it('is asked about from another Scope, and discarding drops every Scope’s', async () => {
    await openIssue();
    await paste(COMMENT);
    await toScope('S2');
    await expectComment('');
    expect(reloadAsks()).toBe(true);
    toList();
    expect(question()).toHaveLength(1);
    press('변경 버리고 이동');
    await screen.findByText('다른 화면', {}, wait);
    act(() => { platform.navigate(platform.linkTo('log-model-round', { params: { projectId: ID, roundId: ID }, page: { issue: ISSUE } })); });
    await expectComment('');
    await toScope(null);
    await expectComment('');
    expect(reloadAsks()).toBe(false);
  });

  it.each(Object.keys(refusals) as (keyof typeof refusals)[])('is dropped with its citation when the issue is refused (%s)', async refusal => {
    await openIssue();
    await paste(COMMENT);
    await cite();
    toIssue(null);
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '댓글 작성' })).toBeNull(), wait);
    targetRead = refusals[refusal];
    toIssue(ISSUE);
    await waitFor(() => expect(reloadAsks()).toBe(false), wait);
    toIssue(null);
    await waitFor(() => expect(screen.queryByRole('button', { name: '상세 닫기' })).toBeNull(), wait);
    targetRead = null;
    toIssue(ISSUE);
    await expectComment('');
    expect(screen.queryByRole('button', { name: '인용 제거' })).toBeNull();
  });

  it('stays through a passing failure', async () => {
    await openIssue();
    await paste(COMMENT);
    await cite();
    toIssue(null);
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '댓글 작성' })).toBeNull(), wait);
    targetRead = unavailable;
    toIssue(ISSUE);
    const retry = await screen.findByRole('button', { name: '다시 시도' }, wait);
    expect(reloadAsks()).toBe(true);
    targetRead = null;
    fireEvent.click(retry);
    await expectComment(COMMENT);
    expect(await screen.findByRole('button', { name: '인용 제거' }, wait)).toBeEnabled();
  });

  it('is gone in a new session, in every Scope', async () => {
    const { switchSession } = await openIssue();
    await paste(COMMENT);
    await toScope('S2');
    await paste('다른 Scope의 댓글');
    switchSession();
    await waitFor(() => expect(reloadAsks()).toBe(false), wait);
    await expectComment('');
    await toScope(null);
    await expectComment('');
  });
});
