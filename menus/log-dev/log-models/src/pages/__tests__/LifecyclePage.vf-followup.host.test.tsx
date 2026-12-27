// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu, Inbox } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction, type MenuEntry } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import {
  defineAction, NO_FEATURES, contextCapabilities, groupId, spaceId,
  type ActionResponse, type ApiResponse, type MenuAction, type MenuQuery,
} from '@ap/contracts';
import {
  endpoints, FOLLOWUP_REQUEST, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE,
  type Project, type RequestDetail, type RoundDetail, type VfBinding, type VfDetail, type VfFollowup, type VfReview, type VfRow,
} from '../../endpoints';
import { manifests } from '../../index';
import LifecyclePage from '../LifecyclePage';

vi.setConfig({ testTimeout: 30_000 });

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DIGEST_1 = '1'.repeat(64);
const DIGEST_2 = '2'.repeat(64);
const AT = '2026-12-01T00:20:00Z';

const project: Project = {
  id: ID, modelId: ID, model: { code: 'SYN-300', name: '식각', vendorName: '설비사' }, kind: 'new', stage: 'alpha',
  softwareId: null, owner: { id: ID, displayName: '김개발' }, targetDate: null, nextStages: ['beta'], reopenTo: null,
  openRound: { id: ID, seq: 3 }, version: '7', gateTarget: 'beta', gate: { latest: null },
};
const round: RoundDetail = {
  id: ID, projectId: ID, seq: 3, stage: 'alpha', status: 'open', version: '1', createdAt: AT, specPin: null,
  sampleManifestDigest: '', note: null, sampleSet: { sourceOwner: 'team', files: [] }, gateDecisions: [],
  gateAvailability: { targetStage: 'beta', projectVersion: '7', reasons: [], decisions: { approved: { allowed: true, reasons: [] }, rejected: { allowed: true, reasons: [] }, exception: { allowed: true, reasons: [] } }, basis: {} },
};
const request: RequestDetail = {
  id: ID, roundId: ID, roundSeq: 3, projectId: ID, modelId: ID, modelCode: 'SYN-300', softwareLabel: null, priority: 1,
  immediate: false, state: 'succeeded', attemptCount: 1, maxAttempts: 3, leaseExpiresAt: null, lastHeartbeatAt: null,
  requestedBy: { id: ID, displayName: '김개발' }, createdAt: AT, endedAt: AT, latestVerdict: 'fail', version: '9', cancelReason: null,
  attempts: [{ id: ID, attemptNo: 1, outcome: 'succeeded', workerActorId: ID, verdict: 'fail', manifestMatches: true, counts: { FAIL: 1 }, requiredUnchecked: 0, ruleCount: 1, startedAt: AT, endedAt: AT, ruleSetRevision: 'r1', inputManifestDigest: '' }],
};
const binding: VfBinding = {
  verdictRevision: 'rev-1', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
  membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64),
};

function row(itemId: string, overrides: Partial<VfRow> = {}): VfRow {
  return {
    roundId: ID, requestId: ID, attemptId: ID, projectId: ID, modelId: ID, modelCode: 'SYN-300', softwareLabel: null, roundSeq: 3,
    itemId, itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable', stale: false, pending: true,
    waitingReason: 'undecided', currentDecision: null, previousDecision: null, decisionVersion: 0, validationIssueId: null, issueLink: 'none',
    confirmedDefect: false, staleReconfirmEligible: false, applyState: 'unapplied', reasonReentryRequired: false,
    ...overrides,
  };
}

function detail(itemId: string, overrides: Partial<VfDetail> = {}): VfDetail {
  return {
    ...row(itemId, overrides), binding, reason: null, evidenceRefs: [], ruleResultIds: [], checkIds: [itemId],
    memberCount: 1, decisions: [], hasMoreDecisions: false, ...overrides,
  };
}

function followup(overrides: Partial<VfFollowup> = {}): VfFollowup {
  return {
    followupId: '14470000-0000-4000-8000-000000342699', kind: 'apply', state: 'queued', verdictRevision: 'rev-1',
    decisionSetDigest: DIGEST_1, createdAt: AT, requestedByActorId: ID,
    cancelledAt: null, cancelledByActorId: null, attemptNo: 0, failureCode: null,
    unchanged: false, late: false, exportDigest: null, reportRef: null, frozenDecisions: null,
    ...overrides,
  };
}

function review(overrides: Partial<VfReview> = {}): VfReview {
  return {
    verdictRevision: 'rev-1', decisionSetDigest: DIGEST_1,
    counts: { all: 1, pending: 1, stale: 0, hold: 0, missing: 0 },
    rows: [row('VF-002')], selected: null, nextCursor: null,
    followups: { open: null, lastSuccessfulApply: null, history: [], hasMoreHistory: false, updateNeeded: false },
    apply: {
      included: [{
        itemId: 'VF-001', itemKind: 'single', reviewKind: 'defect_candidate',
        decision: { decisionId: ID, choice: 'confirm', actor: { id: ID, displayName: '보호 검토자' }, recordedAt: AT, version: 1 },
      }],
      excluded: [], missingCount: 0,
    },
    canDecide: true, canRequestFollowup: true,
    ...overrides,
  };
}

const testInvalidateVf = defineAction<Record<string, unknown>, Record<string, unknown>>({
  id: 'logLifecycle.testRefreshVfReview',
  menuId: 'log-model-round',
  permission: 'platform:view',
  requiresScope: false,
  inputKeys: {},
  concurrency: 'none',
  invalidates: [endpoints.vfReviewItems!],
});

const myQueueMenu: MenuEntry = {
  id: 'log-my-queue', primary: false, group: groupId('logModels'), label: { ko: '내 로그 검증 대기', en: 'My log validation queue' },
  description: { ko: '내 로그 검증 대기', en: 'My log validation queue' }, path: '/log/my-queue', icon: Inbox,
  permission: 'platform:view', requiresScope: false, pageType: 'overview', context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
};

const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;
const forbidden = { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' } as unknown as ApiResponse<never>;
const registry = createRegistry({
  permissions: [PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ITEM_DECIDE, FOLLOWUP_REQUEST],
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '개발 모델 관리', en: 'Model development' }, homeMenuId: 'log-models' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: [...manifests, myQueueMenu],
});

function DetailHost() { const slot = useDetailPanelSlotHost(); return <aside ref={slot.ref} />; }

let restoreGeometry: () => void;
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  restoreGeometry = stubCompactTableGeometry(900);
  Element.prototype.scrollIntoView = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  restoreGeometry();
  vi.restoreAllMocks();
});

function mountRound(
  search: string,
  onVfRead: (q: MenuQuery<Record<string, unknown>>) => ApiResponse<never> | Promise<ApiResponse<never>>,
  onAction: (req: MenuAction) => ActionResponse<unknown> | Promise<ActionResponse<unknown>>,
) {
  const queries: MenuQuery<Record<string, unknown>>[] = [];
  const actions: MenuAction[] = [];
  const listeners = new Set<() => void>();
  const permissions = ['platform:view' as const, PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ITEM_DECIDE, FOLLOWUP_REQUEST];
  const session = testSession(permissions, { user: { id: ID } });
  const adapter = testAdapter({
    session: () => session,
    subscribe: l => { listeners.add(l); return () => listeners.delete(l); },
    menuQuery: async q => {
      queries.push(q as MenuQuery<Record<string, unknown>>);
      if (q.endpoint === 'logLifecycle.vfReviewItems') return onVfRead(q as MenuQuery<Record<string, unknown>>);
      if (q.endpoint === 'logLifecycle.projectDetail') return ok(project);
      if (q.endpoint === 'logLifecycle.roundDetail') return ok(round);
      if (q.endpoint === 'logLifecycle.requests') return ok({ rows: [request], total: 1 });
      if (q.endpoint === 'logLifecycle.requestDetail') return ok(request);
      if (q.endpoint === 'logLifecycle.ruleResults') return ok({ rows: [], total: 0 });
      if (q.endpoint === 'logLifecycle.validationIssues') return ok({ rows: [] });
      return ok(null);
    },
    menuAction: async req => {
      if (req.action === 'logLifecycle.testRefreshVfReview') {
        return { outcome: 'ok', data: {}, version: null, fieldErrors: [], replayed: false, correlationId: 'refresh' };
      }
      actions.push(req);
      return onAction(req);
    },
  });
  let triggerRefresh: () => Promise<unknown> = async () => undefined;
  function RefreshDriver() {
    const action = useMenuAction(testInvalidateVf);
    triggerRefresh = () => action.run({});
    return null;
  }
  window.history.replaceState(null, '', `/logDev/log-model-round/${ID}/${ID}?v=1${search}`);
  act(() => root.render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        <DetailPanelSlotProvider>
          <RefreshDriver />
          <LifecyclePage params={{ projectId: ID, roundId: ID }} />
          <DetailHost />
        </DetailPanelSlotProvider>
      </PlatformProvider>
    </I18nProvider>,
  ));
  return { queries, actions, triggerRefresh: () => triggerRefresh() };
}

const network = (online: boolean) => act(() => { window.dispatchEvent(new Event(online ? 'online' : 'offline')); });

async function waitFor(assertion: () => void) {
  for (let i = 0; i < 60; i++) {
    await act(async () => { await settleQueries(); });
    try { assertion(); return; } catch (error) { if (i === 59) throw error; }
  }
}

function button(name: string | RegExp, parent: ParentNode = document): HTMLButtonElement {
  const found = [...parent.querySelectorAll<HTMLButtonElement>('button')].find(b => typeof name === 'string' ? b.textContent?.trim() === name : name.test(b.textContent ?? ''));
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}

function radio(label: string, parent: ParentNode = document): HTMLElement {
  const found = [...parent.querySelectorAll<HTMLElement>('[role="radio"]')].find(r => r.getAttribute('aria-label') === label);
  if (!found) throw new Error(`Missing radio ${label}`);
  return found;
}

function reasonInput(parent: ParentNode = document): HTMLInputElement {
  const found = parent.querySelector<HTMLInputElement>('input[type="text"]');
  if (!found) throw new Error('Missing reason input');
  return found;
}

function setInput(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function activateTab(name: string) {
  const node = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(n => n.textContent?.startsWith(name));
  if (!node) throw new Error(`Missing tab ${name}`);
  act(() => { node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); });
}

describe('VF follow-ups, C3 and #3477 on the real Kernel host (#3426 part c)', () => {
  it('#3477: ok -> offline -> same-target invalidation sends zero requests and hides every VF surface, then shows forbidden on reconnect', async () => {
    let revoked = false;
    const host = mountRound(
      `&request=${ID}&attempt=${ID}&view=vf-review`,
      () => revoked ? forbidden : ok(review({
        counts: { all: 2, pending: 1, stale: 0, hold: 0, missing: 0 },
        rows: [row('VF-002', { currentDecision: { decisionId: ID, choice: 'confirm', actor: { id: ID, displayName: '오프라인 보호 검토자' }, recordedAt: AT, version: 1 } })],
        followups: { open: followup({ requestedByActorId: '오프라인 보호 요청자' }), lastSuccessfulApply: null, history: [], hasMoreHistory: false, updateNeeded: false },
      })),
      () => ({ outcome: 'ok', data: {}, version: null, fieldErrors: [], replayed: false, correlationId: 'c1' }),
    );

    await waitFor(() => expect(document.body.textContent).toContain('오프라인 보호 검토자'));
    expect(document.body.textContent).toContain('로그 검증 결정 필요 1');
    expect(document.body.textContent).toContain('오프라인 보호 요청자');

    revoked = true;
    network(false);
    try {
      const before = host.queries.filter(q => q.endpoint === 'logLifecycle.vfReviewItems').length;
      await act(async () => {
        void host.triggerRefresh();
        await settleQueries();
      });
      await act(async () => { await settleQueries(); });

      // Zero requests sent while offline and every VF surface hidden immediately.
      expect(host.queries.filter(q => q.endpoint === 'logLifecycle.vfReviewItems')).toHaveLength(before);
      const text = document.body.textContent ?? '';
      expect(text).not.toContain('오프라인 보호 검토자');
      expect(text).not.toContain('오프라인 보호 요청자');
      expect(text).not.toContain('로그 검증 결정 필요');
      expect(document.querySelector('[data-testid="vf-followups"]')).toBeNull();

      // On reconnect, the paused read runs and surfaces the forbidden denied state.
      network(true);
      await waitFor(() => expect(document.body.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
      expect(host.queries.filter(q => q.endpoint === 'logLifecycle.vfReviewItems').length).toBeGreaterThan(before);
      expect(document.body.textContent).not.toContain('오프라인 보호 검토자');
    } finally {
      network(true);
    }
  });

  it('C3: after summary outside the tab sees pending 1, browser back to saved item drawer hides completion and apply while re-reading', async () => {
    let phase: 'initial' | 'done' | 'remerged' = 'initial';
    let holdBackReads = false;
    const held: ((response: ApiResponse<never>) => void)[] = [];
    const drawerHost = () => document.querySelector('aside') as HTMLElement;

    mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002`,
      q => {
        if (holdBackReads) {
          return new Promise<ApiResponse<never>>(resolve => { held.push(resolve); });
        }
        const vf2 = detail('VF-002', {
          pending: phase === 'initial', waitingReason: phase === 'initial' ? 'undecided' : null,
          decisionVersion: phase === 'initial' ? 0 : 1,
          currentDecision: phase === 'initial' ? null : { decisionId: ID, choice: 'confirm', actor: { id: ID, displayName: '김개발' }, recordedAt: AT, version: 1 },
          reason: phase === 'initial' ? null : '저장 사유',
        });
        const vf5 = detail('VF-005');
        const pendingCount = phase === 'done' ? 0 : 1;
        const rows = phase === 'remerged' ? [vf2, vf5] : phase === 'done' ? [] : [vf2];
        return ok(review({
          counts: { all: phase === 'remerged' ? 2 : 1, pending: pendingCount, stale: 0, hold: 0, missing: 0 },
          rows,
          selected: q.params.itemId === 'VF-005' ? vf5 : q.params.itemId === 'VF-002' ? vf2 : null,
        }));
      },
      () => {
        phase = 'done';
        return { outcome: 'ok', data: { decisionVersion: 1 }, version: null, fieldErrors: [], replayed: false, correlationId: 'c1' };
      },
    );

    // Save the last pending item -> completion & 검토 묶음 적용 appear.
    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    act(() => radio('확인').click());
    setInput(reasonInput(), '저장 사유');
    act(() => button('결정 기록').click());
    await waitFor(() => expect(drawerHost().textContent).toContain('모두 처리했습니다'));
    expect(button('검토 묶음 적용', drawerHost())).toBeTruthy();

    // Another session remerges (1 pending item); user moves to 결과·결함 tab where summary sees 1 pending.
    phase = 'remerged';
    activateTab('결과·결함');
    await waitFor(() => expect(document.body.textContent).toContain('로그 검증 결정 필요 1'));

    // Browser back restores the saved item's drawer URL while the new VF list/detail reads are held.
    holdBackReads = true;
    await act(async () => {
      window.history.back();
      window.dispatchEvent(new PopStateEvent('popstate'));
      await settleQueries();
    });
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    // While re-reading, show only the receipt — never 모두 처리했습니다 or 검토 묶음 적용!
    expect(drawerHost().textContent).toContain('결정을 기록했습니다.');
    expect(drawerHost().textContent).not.toContain('모두 처리했습니다');
    expect(() => button('검토 묶음 적용', drawerHost())).toThrow();
  });

  it('refreshes projection_changed on apply with a new idempotency key and handles cancel with reason', async () => {
    let phase: 'v1' | 'v2' | 'open' | 'cancelled' = 'v1';
    const openEntry = followup({ followupId: '14470000-0000-4000-8000-000000342699', kind: 'apply', state: 'queued', verdictRevision: 'rev-2', decisionSetDigest: DIGEST_2 });
    const host = mountRound(
      `&request=${ID}&attempt=${ID}&view=vf-review`,
      () => ok(review({
        verdictRevision: phase === 'v1' ? 'rev-1' : 'rev-2',
        decisionSetDigest: phase === 'v1' ? DIGEST_1 : DIGEST_2,
        followups: {
          open: phase === 'open' ? openEntry : null,
          lastSuccessfulApply: null,
          history: phase === 'open' ? [openEntry] : phase === 'cancelled' ? [{ ...openEntry, state: 'cancelled' }] : [],
          hasMoreHistory: false, updateNeeded: false,
        },
      })),
      req => {
        if (req.action === 'logLifecycle.vfFollowupCreate' && phase === 'v1') {
          phase = 'v2';
          return { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['decisionSetDigest'], code: 'projection_changed' }], replayed: false, correlationId: 'c1' };
        }
        if (req.action === 'logLifecycle.vfFollowupCreate') {
          phase = 'open';
          return { outcome: 'ok', data: { followupId: openEntry.followupId, state: 'queued' }, version: null, fieldErrors: [], replayed: false, correlationId: 'c2' };
        }
        phase = 'cancelled';
        return { outcome: 'ok', data: { followupId: openEntry.followupId, state: 'cancelled' }, version: null, fieldErrors: [], replayed: false, correlationId: 'c3' };
      },
    );

    await waitFor(() => expect(button('검토 묶음 적용')).toBeTruthy());
    act(() => button('검토 묶음 적용').click());
    await waitFor(() => expect(button('요청 만들기')).toBeTruthy());
    act(() => button('요청 만들기').click());

    await waitFor(() => expect(document.body.textContent).toContain('결정이 바뀌었습니다. 포함할 결정을 다시 확인해 주세요.'));
    expect(host.actions).toHaveLength(1);

    // Re-open confirm and submit refreshed digest with a new idempotency key.
    act(() => button('검토 묶음 적용').click());
    await waitFor(() => expect(button('요청 만들기')).toBeTruthy());
    act(() => button('요청 만들기').click());
    await waitFor(() => expect(host.actions).toHaveLength(2));
    expect(host.actions[1]?.idempotencyKey).not.toBe(host.actions[0]?.idempotencyKey);
    expect(host.actions[1]?.input).toEqual({ requestId: ID, kind: 'apply', verdictRevision: 'rev-2', decisionSetDigest: DIGEST_2 });

    // Open request appears; cancel with required reason.
    await waitFor(() => expect(button('요청 취소')).toBeTruthy());
    act(() => button('요청 취소').click());
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    const alertDialog = document.querySelector('[role="alertdialog"]') as HTMLElement;
    setInput(reasonInput(alertDialog), '우선순위 조정으로 취소');
    act(() => button('요청 취소', alertDialog).click());
    await waitFor(() => expect(host.actions).toHaveLength(3));
    expect(host.actions[2]?.input).toEqual({ followupId: openEntry.followupId, reason: '우선순위 조정으로 취소' });
    await waitFor(() => expect(document.body.textContent).toContain('취소됨'));
  });

  it('C6 & C8 on follow-up writes: ended generation neither locks nor settles into next, and unconfirmed follow-up keeps same-key retry across tab switch', async () => {
    let hidden = false;
    let rightLost = false;
    let answerFirst: ((response: ActionResponse<unknown>) => void) | undefined;
    const host = mountRound(
      `&request=${ID}&attempt=${ID}&view=vf-review`,
      q => {
        if (hidden && !q.params.itemId) return ok(null);
        return ok(review({ canRequestFollowup: !rightLost }));
      },
      req => {
        if (host.actions.length === 1) return new Promise<ActionResponse<unknown>>(resolve => { answerFirst = resolve; });
        if (host.actions.length === 2) {
          return { outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'lost', message: 'timeout' } as ActionResponse<unknown>;
        }
        if (rightLost) {
          return { outcome: 'forbidden', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'refused' } as unknown as ActionResponse<unknown>;
        }
        return { outcome: 'ok', data: { followupId: req.idempotencyKey, state: 'queued' }, version: null, fieldErrors: [], replayed: true, correlationId: 'replayed' };
      },
    );

    // Start a remerge request and hold its reply.
    await waitFor(() => expect(button('재병합 요청')).toBeTruthy());
    act(() => button('재병합 요청').click());
    await waitFor(() => expect(button('요청 만들기')).toBeTruthy());
    act(() => button('요청 만들기').click());
    await waitFor(() => expect(answerFirst).toBeDefined());

    // Withdraw access via summary read while first reply is still in flight, then restore.
    hidden = true;
    activateTab('결과·결함');
    await waitFor(() => expect(document.body.textContent).not.toContain('로그 검증 결정 필요'));
    hidden = false;
    activateTab('로그 검증 항목');
    await waitFor(() => expect(button('재병합 요청').disabled).toBe(false));

    // Send a second remerge in the new generation -> lands as unknown (timeout).
    act(() => button('재병합 요청').click());
    await waitFor(() => expect(button('요청 만들기')).toBeTruthy());
    act(() => button('요청 만들기').click());
    await waitFor(() => expect(button('같은 요청 다시 확인')).toBeTruthy());

    // Release the ended generation's reply late -> must not replace or disturb the new generation's unconfirmed state.
    await act(async () => {
      answerFirst?.({ outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['kind'], code: 'followup_already_open' }], replayed: false, correlationId: 'late' });
    });
    expect(button('같은 요청 다시 확인')).toBeTruthy();

    // Tab round-trip keeps unconfirmed follow-up; recheck refused disables retry until right returns; replay sends exact same key & input.
    activateTab('결과·결함');
    activateTab('로그 검증 항목');
    await waitFor(() => expect(button('같은 요청 다시 확인')).toBeTruthy());
    rightLost = true;
    act(() => button('같은 요청 다시 확인').click());
    await waitFor(() => expect(button('같은 요청 다시 확인').getAttribute('aria-disabled')).toBe('true'));

    rightLost = false;
    activateTab('결과·결함');
    activateTab('로그 검증 항목');
    await waitFor(() => expect(button('같은 요청 다시 확인').getAttribute('aria-disabled')).toBeNull());
    act(() => button('같은 요청 다시 확인').click());
    await waitFor(() => expect(host.actions).toHaveLength(4));
    expect(host.actions[2]?.idempotencyKey).toBe(host.actions[1]?.idempotencyKey);
    expect(host.actions[3]?.idempotencyKey).toBe(host.actions[1]?.idempotencyKey);
    expect(host.actions[3]?.input).toEqual(host.actions[1]?.input);
  });
});

describe('VF after-save scan on the real Kernel host — review-final F1 (#3426 part c FIX1)', () => {
  it('F1: a held 0-pending scan answer released after the list and detail showed a newer pending item still opens that item', async () => {
    let saved = false;
    let scans = 0;
    let releaseFirstScan: ((response: ApiResponse<never>) => void) | undefined;
    const drawerHost = () => document.querySelector('aside') as HTMLElement;
    const host = mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002`,
      q => {
        const vf2 = detail('VF-002', {
          pending: !saved, waitingReason: saved ? null : 'undecided', decisionVersion: saved ? 1 : 0,
          currentDecision: saved ? { decisionId: ID, choice: 'confirm', actor: { id: ID, displayName: '김개발' }, recordedAt: AT, version: 1 } : null,
          reason: saved ? '저장 사유' : null,
        });
        const vf5 = detail('VF-005');
        if (q.params.limit === 100) {
          scans++;
          // Revision A's scan answers late with 0 pending; revision B (VF-005 pending) is what every later read sees.
          if (scans === 1) return new Promise<ApiResponse<never>>(resolve => { releaseFirstScan = resolve; });
          return ok(review({ verdictRevision: 'rev-2', counts: { all: 2, pending: 1, stale: 0, hold: 0, missing: 0 }, rows: [vf5] }));
        }
        if (!saved) return ok(review({ rows: [vf2], selected: q.params.itemId ? vf2 : null }));
        return ok(review({
          verdictRevision: 'rev-2', counts: { all: 2, pending: 1, stale: 0, hold: 0, missing: 0 }, rows: [vf2, vf5],
          selected: q.params.itemId === 'VF-005' ? vf5 : q.params.itemId === 'VF-002' ? vf2 : null,
        }));
      },
      () => { saved = true; return { outcome: 'ok', data: { decisionVersion: 1 }, version: null, fieldErrors: [], replayed: false, correlationId: 'c1' }; },
    );
    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    act(() => radio('확인').click());
    setInput(reasonInput(), '저장 사유');
    act(() => button('결정 기록').click());

    // The list and detail of revision B answer (1 pending) while revision A's scan is held.
    await waitFor(() => expect(releaseFirstScan).toBeDefined());
    await waitFor(() => expect(button('결정 바꾸기', drawerHost())).toBeTruthy());
    expect(document.body.textContent).toContain('VF-005');

    await act(async () => {
      releaseFirstScan?.(ok(review({ counts: { all: 1, pending: 0, stale: 0, hold: 0, missing: 0 }, rows: [] })));
    });
    await waitFor(() => expect(drawerHost().querySelector('[data-testid="vf-review-drawer"]')?.getAttribute('data-vf-item')).toBe('VF-005'));
    expect(drawerHost().textContent).toContain('결정을 기록했습니다. 다음 항목입니다.');
    expect(host.actions).toHaveLength(1);
  });
  it('R2: the scan-only retry drops the stale pending count, so a 0 scan while the re-read list is held does not fail again', async () => {
    let saved = false;
    let otherDecided = false;
    const heldReads: Array<() => void> = [];
    const drawerHost = () => document.querySelector('aside') as HTMLElement;
    const host = mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002`,
      q => {
        const vf2 = detail('VF-002', {
          pending: !saved, waitingReason: saved ? null : 'undecided', decisionVersion: saved ? 1 : 0,
          currentDecision: saved ? { decisionId: ID, choice: 'confirm', actor: { id: ID, displayName: '김개발' }, recordedAt: AT, version: 1 } : null,
          reason: saved ? '저장 사유' : null,
        });
        const vf5 = detail('VF-005', otherDecided ? {
          pending: false, waitingReason: null, decisionVersion: 1,
          currentDecision: { decisionId: ID, choice: 'reject', actor: { id: ID, displayName: '다른검토' }, recordedAt: AT, version: 1 },
        } : {});
        const pending = (saved ? 0 : 1) + (otherDecided ? 0 : 1);
        if (q.params.limit === 100) return ok(review({ counts: { all: 2, pending: 0, stale: 0, hold: 0, missing: 0 }, rows: [] }));
        const answer = ok(review({
          counts: { all: 2, pending, stale: 0, hold: 0, missing: 0 }, rows: [vf2, vf5],
          selected: q.params.itemId === 'VF-002' ? vf2 : q.params.itemId === 'VF-005' ? vf5 : null,
        }));
        // After the other reviewer decides, the re-reads the retry starts are held until released.
        if (otherDecided) return new Promise<ApiResponse<never>>(resolve => { heldReads.push(() => resolve(answer)); });
        return answer;
      },
      () => { saved = true; return { outcome: 'ok', data: { decisionVersion: 1 }, version: null, fieldErrors: [], replayed: false, correlationId: 'c1' }; },
    );
    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    act(() => radio('확인').click());
    setInput(reasonInput(), '저장 사유');
    act(() => button('결정 기록').click());
    await waitFor(() => expect(button('다음 항목 다시 찾기', drawerHost())).toBeTruthy());

    otherDecided = true;
    act(() => button('다음 항목 다시 찾기', drawerHost()).click());
    await waitFor(() => expect(heldReads.length).toBeGreaterThan(0));
    await act(async () => {});
    // The fresh scan answered 0 while the list re-read is held: no contradiction with a stale count, no second failure. The
    // drawer keeps the item it drew hidden behind the detail's loading (SDK `regions.reading`): only what shows counts.
    const shown = drawerHost().cloneNode(true) as HTMLElement;
    for (const node of shown.querySelectorAll('[hidden]')) node.remove();
    expect(shown.textContent).not.toContain('다음 항목 다시 찾기');
    expect(shown.textContent).toContain('불러오는 중…');
    await act(async () => { for (const release of heldReads.splice(0)) release(); });
    await waitFor(() => expect(drawerHost().textContent).toContain('결정을 기록했습니다. 이 시도에서 결정할 항목을 모두 처리했습니다.'));
    expect(host.actions).toHaveLength(1);
  });
});
