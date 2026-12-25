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
  type Project, type RequestDetail, type RoundDetail, type ValidationIssueRow, type VfDetail, type VfReview, type VfRow,
} from '../../endpoints';
import { manifests } from '../../index';
import { VfItemView, type VfItemSelection } from '../../vf-item-view';
import LifecyclePage from '../LifecyclePage';
import { loadCommentEditor } from './comment-editor-support';
import { deferred } from './criteria-support';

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
  gateAvailability: { targetStage: 'beta', projectVersion: '7', reasons: [], decisions: { approved: { allowed: true, reasons: [] }, rejected: { allowed: true, reasons: [] }, exception: { allowed: true, reasons: [] } }, basis: {} },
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
const workspace = {
  project: { ...project, softwareLabel: null, gateAvailability: { allowed: true, reasons: [] } }, materials: { rows: [] },
  rounds: [{
    id: ID, seq: 3, stage: 'alpha', status: 'open', sampleCount: 1, validation: 'fail', gateDecision: null, latestRequestCreatedAt: AT,
    latestAttempt: null, latestOpinions: [], failureCount: 1, ruleChanges: null, roundLogFiles: { roundId: ID, seq: 3, rows: [] },
    vfSnapshot: { requestId: ID, attemptId: ID, verdictRevision: 'rev-1', itemCount: 2, pendingCount: 2, recordedAt: AT },
  }],
};
const issueRow = (displayNo: number, title: string): ValidationIssueRow => ({
  id: `${ISSUE.slice(0, -2)}${String(displayNo).padStart(2, '0')}`, displayNo, projectId: ID, firstRoundId: ID, title, reporterActorId: ID, createdAt: AT, lastActivityAt: AT,
  commentCount: 0, occurrenceCount: 0, roundCount: 1, state: 'reported', assigneeActorId: null,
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
let respond: () => ActionResponse<never> | Promise<ActionResponse<never>>;
let writes: MenuAction[];
/** The answer to a read of the Round's 사람 등록 항목; a refusal comes before the list. */
let issueRefusal: ApiResponse<never> | Promise<ApiResponse<never>> | null;
let issueList: (params: Record<string, unknown>) => { rows: ValidationIssueRow[]; nextCursor?: string } | Promise<{ rows: ValidationIssueRow[] }>;
/** Reads of the Round's 사람 등록 항목 lists. */
let tableReads: number;
/** Those of the Gate panel, which asks for ten. */
let gateIssueReads: number;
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
        case 'logLifecycle.validationIssues': tableReads += 1; if (params.limit === 10) gateIssueReads += 1; return (await issueRefusal) ?? ok(await issueList(params));
        case 'logLifecycle.roundWorkspace': return ok(workspace);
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
        case 'logLifecycle.diagnostics': return ok({ rows: [], total: 0, documents: [] });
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
  tableReads = 0;
  gateIssueReads = 0;
  issueList = () => ({ rows: [] });
  issueRefusal = null;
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

  /** Sends the title and leaves the answer open. */
  async function sendHeld() {
    const mounted = await openForm(host);
    fireEvent.change(await titleField(), { target: { value: TITLE } });
    const held = deferred<ActionResponse<never>>();
    respond = () => held.promise;
    press('만들어 연결');
    await waitFor(() => expect(writes).toHaveLength(1), wait);
    return { ...mounted, settle: (over: Partial<ActionResponse<unknown>> = {}) => act(async () => { held.resolve(answer(over)); await held.promise; }) };
  }
  const opened = (itemId: string) => waitFor(() => expect(document.querySelector(`[data-vf-item="${itemId}"]`)).not.toBeNull(), wait);

  it.each([
    ['the drawer closed', closeDrawer],
    ['the Scope changed', () => toScope('S2')],
    ['another item opened', async () => { item('VF-002'); await opened('VF-002'); }],
  ] as const)('does not ask about text whose send succeeds after %s', async (_name, move) => {
    const { settle } = await sendHeld();
    await move();
    expect(reloadAsks()).toBe(true);
    await settle();
    await waitFor(() => expect(reloadAsks()).toBe(false), wait);
    await expectSilentLeave();
  });

  it('shows a refusal that came while the drawer was closed, with the text', async () => {
    const { settle } = await sendHeld();
    await closeDrawer();
    await settle({ outcome: 'invalid', data: null, fieldErrors: [{ path: ['title'], code: 'too_long' }] });
    item('VF-001');
    expect(await titleField()).toHaveValue(TITLE);
    expect(screen.getByText('제목이 글자 수 제한을 넘었습니다.')).toBeVisible();
    expect(await titleField()).toBeEnabled();
    expect(reloadAsks()).toBe(true);
  });

  it('gives the answer to the drawer reopened while the send was in flight', async () => {
    const { settle } = await sendHeld();
    await closeDrawer();
    item('VF-001');
    expect(await titleField()).toHaveValue(TITLE);
    expect(await titleField()).toBeDisabled();
    expect(screen.getByRole('button', { name: '만드는 중…' })).toBeDisabled();
    await settle({ outcome: 'error', data: null });
    expect(await screen.findByText('연결하지 못했습니다. 다시 시도해 주세요.', {}, wait)).toBeVisible();
    expect(await titleField()).toBeEnabled();
    expect(await titleField()).toHaveValue(TITLE);
  });

  it('holds the send of another item, and says why, until the first answer', async () => {
    const { settle } = await sendHeld();
    item('VF-002');
    await opened('VF-002');
    fireEvent.click(await offer());
    fireEvent.change(await titleField(), { target: { value: '둘째 제목' } });
    const waiting = screen.getByRole('button', { name: '만드는 중…' });
    expect(waiting).toBeDisabled();
    fireEvent.submit(waiting.closest('form')!);
    expect(writes).toHaveLength(1);
    await settle();
    await waitFor(() => expect(screen.getByRole('button', { name: '만들어 연결' })).toBeEnabled(), wait);
    expect(await titleField()).toHaveValue('둘째 제목');
    respond = () => answer({ outcome: 'error', data: null });
    press('만들어 연결');
    await waitFor(() => expect(writes).toHaveLength(2), wait);
    expect(writes[1]?.input).toMatchObject({ itemId: 'VF-002', title: '둘째 제목' });
  });

  it('drops the text when the refused send is followed by a refused item', async () => {
    await openForm(host);
    await typeBoth();
    respond = () => { targetRead = refusals[403]; return answer({ outcome: 'forbidden', data: null }); };
    press('만들어 연결');
    await waitFor(() => expect(screen.queryByRole('button', { name: '상세 닫기' })).toBeNull(), wait);
    expect(writes).toHaveLength(1);
    await waitFor(() => expect(reloadAsks()).toBe(false), wait);
    await expectSilentLeave();
  });

  it('keeps the text of a send whose result is not known when the item is refused', async () => {
    await openForm(host);
    await typeBoth();
    respond = () => { targetRead = refusals[403]; return answer({ outcome: 'unknown', data: null }); };
    press('만들어 연결');
    await waitFor(() => expect(screen.queryByRole('button', { name: '상세 닫기' })).toBeNull(), wait);
    expect(reloadAsks()).toBe(true);
    targetRead = null;
    // The Round withholds a refused review until its tab is entered again.
    if (host === 'Round') act(() => { platform.setPage({ view: 'discussion', vfItem: null }); });
    item('VF-001');
    await expectBoth();
    expect(screen.getByText('연결 여부를 확인하지 못했습니다. 다시 읽은 항목에서 확인해 주세요.')).toBeVisible();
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

it('re-reads the Round’s issue table after an answer that comes once the drawer is closed', async () => {
  await openForm('Round');
  fireEvent.change(await titleField(), { target: { value: TITLE } });
  const held = deferred<ActionResponse<never>>();
  respond = () => held.promise;
  press('만들어 연결');
  await waitFor(() => expect(writes).toHaveLength(1), wait);
  await closeDrawer();
  const before = tableReads;
  await act(async () => { held.resolve(answer()); await held.promise; });
  await waitFor(() => expect(tableReads).toBeGreaterThan(before), wait);
});

describe('the Gate panel opened while a send of the closed drawer is in flight', () => {
  const REASON = '쓰던 결정 사유';
  /** Sends the title, closes the drawer and writes a Gate reason before the answer comes. */
  async function openGate() {
    await openForm('Round');
    fireEvent.change(await titleField(), { target: { value: TITLE } });
    const held = deferred<ActionResponse<never>>();
    respond = () => held.promise;
    press('만들어 연결');
    await waitFor(() => expect(writes).toHaveLength(1), wait);
    await closeDrawer();
    fireEvent.mouseDown(screen.getByRole('tab', { name: '결과·결함' }), { button: 0 });
    fireEvent.click(await screen.findByRole('button', { name: 'Gate 결정' }, wait));
    const reason = await screen.findByRole<HTMLInputElement>('textbox', { name: /결정 사유/ }, wait);
    await waitFor(() => expect(reason).toBeEnabled(), wait);
    fireEvent.click(screen.getByRole('radio', { name: '승인' }));
    reason.focus();
    fireEvent.change(reason, { target: { value: REASON } });
    await waitFor(() => expect(gateIssueReads).toBeGreaterThan(0), wait);
    const before = gateIssueReads;
    return {
      reason,
      settle: async () => {
        await act(async () => { held.resolve(answer()); await held.promise; });
        await waitFor(() => expect(gateIssueReads).toBe(before + 1), wait);
      },
    };
  }

  it('keeps the reason, its field and the focus, and re-reads its issues', async () => {
    const { reason, settle } = await openGate();
    await settle();
    expect(screen.getByRole('textbox', { name: /결정 사유/ })).toBe(reason);
    expect(reason).toHaveFocus();
    expect(reason).toHaveValue(REASON);
  });

  it('keeps the open confirmation', async () => {
    const { settle } = await openGate();
    press('Gate 결정 기록');
    const confirmation = await screen.findByRole('alertdialog', { name: 'Gate 결정 기록' }, wait);
    await settle();
    expect(screen.getByRole('alertdialog', { name: 'Gate 결정 기록' })).toBe(confirmation);
    expect(writes).toHaveLength(1);
  });
});

describe('the project workspace, whose Gate stage mounts a new Round view', () => {
  const EXISTING = '전부터 있던 항목', CREATED = '새로 만든 항목';
  const toStage = (page: Record<string, string>) =>
    act(() => { platform.navigate(platform.linkTo('log-model-project', { params: { projectId: ID }, page: { round: ID, ...page } })); });
  /** Sends the title of a VF item in the review stage and closes its drawer before the answer comes. */
  async function sendAndClose() {
    mount();
    toStage({ stage: 'review', view: 'vf-review', request: ID, attempt: ID, vfItem: 'VF-001' });
    fireEvent.click(await offer());
    fireEvent.change(await titleField(), { target: { value: CREATED } });
    const held = deferred<ActionResponse<never>>();
    respond = () => held.promise;
    press('만들어 연결');
    await waitFor(() => expect(writes).toHaveLength(1), wait);
    await closeDrawer();
    return () => act(async () => { held.resolve(answer()); await held.promise; });
  }

  it('shows the new item in the Gate opened before the answer, and keeps the reason and its focus meanwhile', async () => {
    issueList = () => ({ rows: [issueRow(1, EXISTING)] });
    const settle = await sendAndClose();
    fireEvent.click(await screen.findByRole('button', { name: 'Gate' }, wait));
    const reason = await screen.findByRole<HTMLInputElement>('textbox', { name: /결정 사유/ }, wait);
    await waitFor(() => expect(reason).toBeEnabled(), wait);
    await screen.findByText(EXISTING, {}, wait);
    reason.focus();
    fireEvent.change(reason, { target: { value: '쓰던 결정 사유' } });
    const reread = deferred<{ rows: ValidationIssueRow[] }>();
    issueList = () => reread.promise;
    const before = gateIssueReads;
    await settle();
    await waitFor(() => expect(gateIssueReads).toBe(before + 1), wait);
    await act(async () => { reread.resolve({ rows: [issueRow(2, CREATED), issueRow(1, EXISTING)] }); await reread.promise; });
    expect(await screen.findByText(CREATED, {}, wait)).toBeVisible();
    expect(screen.getByRole('textbox', { name: /결정 사유/ })).toBe(reason);
    expect(reason).toHaveValue('쓰던 결정 사유');
    expect(reason).toHaveFocus();
    expect(gateIssueReads).toBe(before + 1);
  });

  it('drops the shown list of the Gate when the re-read is refused', async () => {
    issueList = () => ({ rows: [issueRow(1, EXISTING)] });
    const settle = await sendAndClose();
    fireEvent.click(await screen.findByRole('button', { name: 'Gate' }, wait));
    await screen.findByText(EXISTING, {}, wait);
    const refusal = deferred<ApiResponse<never>>();
    issueRefusal = refusal.promise;
    const before = gateIssueReads;
    await settle();
    await waitFor(() => expect(gateIssueReads).toBe(before + 1), wait);
    // The row is hidden while the re-read runs, so only its absence after the refusal proves that the list is dropped.
    await act(async () => { refusal.resolve(refusals[403]); await refusal.promise; });
    expect(screen.queryByText(EXISTING)).toBeNull();
    expect(screen.getByRole('textbox', { name: /결정 사유/ })).toBeVisible();
  });

  it.each([['first', false], ['second', true]] as const)('shows the new item in the issue table opened before the answer, from its %s page', async (_name, turn) => {
    const NEXT = '둘째 페이지 항목';
    let created = false;
    issueList = ({ cursor }) => cursor ? { rows: [issueRow(1, NEXT)] }
      : { rows: [...(created ? [issueRow(3, CREATED)] : []), issueRow(2, EXISTING)], nextCursor: 'page-2' };
    const settle = await sendAndClose();
    toStage({ stage: 'validate', view: 'verify', request: ID, attempt: ID });
    await screen.findByRole('button', { name: EXISTING }, wait);
    const pager = (name: string) => within(screen.getAllByRole('region', { name: '사람 등록 항목' })[0]!).getByRole('button', { name });
    if (turn) {
      fireEvent.click(pager('다음'));
      await screen.findByRole('button', { name: NEXT }, wait);
    }
    created = true;
    await settle();
    expect(await screen.findByRole('button', { name: CREATED }, wait)).toBeVisible();
    expect(screen.getByRole('button', { name: EXISTING })).toBeVisible();
    expect(screen.queryByRole('button', { name: NEXT })).toBeNull();
    expect(pager('이전')).toBeDisabled();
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

const REASON = '보내지 않은 글';
const field = (name: RegExp) => screen.findByRole<HTMLInputElement>('textbox', { name }, wait);
const toProject = (page: Record<string, string>) =>
  act(() => { platform.navigate(platform.linkTo('log-model-project', { params: { projectId: ID }, page: { round: ID, request: ID, attempt: ID, ...page } })); });
/** jsdom delivers a traversal in later tasks, and a held Back adds the way forward again. */
const back = () => act(async () => { window.history.back(); for (let hop = 0; hop < 8; hop += 1) await new Promise(done => { setTimeout(done, 0); }); });
const openRegister = async () => fireEvent.click(await screen.findByRole('button', { name: '항목 등록' }, wait));
/** The Round forms whose text lives with the Round (#4801). */
const roundForms = {
  comment: {
    open: async () => toProject({ stage: 'review', view: 'discussion' }),
    text: () => field(/^차수 전체 댓글/),
    send: () => press('댓글 남기기'),
    away: () => toProject({ stage: 'validate', view: 'verify' }),
  },
  'item registration': {
    open: async () => { toProject({ stage: 'validate', view: 'verify' }); await openRegister(); },
    text: () => field(/^제목/),
    send: async () => { fireEvent.change(await field(/^설명/), { target: { value: REASON } }); fireEvent.submit((await field(/^제목/)).closest('form')!); },
    away: closeDrawer,
  },
  Gate: {
    open: async () => toProject({ stage: 'review', view: 'gate' }),
    text: () => field(/결정 사유/),
    send: async () => {
      fireEvent.click(screen.getByRole('radio', { name: '승인' }));
      press('Gate 결정 기록');
      fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Gate 결정 기록' }, wait)).getByRole('button', { name: '기록' }));
    },
    away: () => toProject({ stage: 'validate', view: 'verify' }),
  },
  'VF decision': {
    open: async () => toProject({ stage: 'review', view: 'vf-review', vfItem: 'VF-001' }),
    text: () => field(/^사유/),
    send: async () => { fireEvent.click(screen.getByRole('radio', { name: '확인' })); press('결정 기록'); },
    away: closeDrawer,
  },
};

describe.each(Object.entries(roundForms))('the text of a Round form (%s)', (_name, form) => {
  async function type() {
    mount();
    await form.open();
    const input = await form.text();
    await waitFor(() => expect(input).toBeEnabled(), wait);
    expect(reloadAsks()).toBe(false);
    fireEvent.change(input, { target: { value: REASON } });
  }

  it.each([
    ['another menu', toList],
    ['Back to another menu', async () => { await back(); if (!question().length) await back(); }],
    ['another Round', () => act(() => { platform.setPage({ round: OTHER_USER }); })],
  ] as const)('asks before %s, and staying keeps it', async (_move, move) => {
    await type();
    await move();
    expect(question()).toHaveLength(1);
    press('머무르기');
    expect(await form.text()).toHaveValue(REASON);
    expect(reloadAsks()).toBe(true);
  });

  it('is kept without a question when its surface closes', async () => {
    await type();
    await form.away();
    expect(question()).toHaveLength(0);
    // Out of sight, it is still lost with the page.
    expect(reloadAsks()).toBe(true);
    await form.open();
    expect(await form.text()).toHaveValue(REASON);
  });

  it('asks nothing once it is sent', async () => {
    await type();
    await form.send();
    await waitFor(() => expect(writes).toHaveLength(1), wait);
    await waitFor(() => expect(reloadAsks()).toBe(false), wait);
    await expectSilentLeave();
  });

  it('asks nothing when the Scope changes', async () => {
    await type();
    await toScope('S2');
    expect(question()).toHaveLength(0);
  });
});

it('asks nothing about a Gate exception once it is recorded', async () => {
  mount();
  await roundForms.Gate.open();
  await waitFor(async () => expect(await field(/결정 사유/)).toBeEnabled(), wait);
  fireEvent.click(screen.getByRole('radio', { name: '예외' }));
  fireEvent.change(await field(/예외 범위/), { target: { value: REASON } });
  expect(reloadAsks()).toBe(true);
  fireEvent.change(await field(/결정 사유/), { target: { value: REASON } });
  press('Gate 결정 기록');
  fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Gate 결정 기록' }, wait)).getByRole('button', { name: '기록' }));
  await waitFor(() => expect(writes).toHaveLength(1), wait);
  await waitFor(() => expect(reloadAsks()).toBe(false), wait);
});
