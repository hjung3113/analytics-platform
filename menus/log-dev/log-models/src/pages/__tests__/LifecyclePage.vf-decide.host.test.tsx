// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu, Inbox } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction, type MenuEntry } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import {
  NO_FEATURES, contextCapabilities, groupId, spaceId,
  type ActionResponse, type ApiResponse, type MenuAction, type MenuQuery, type RoundWorkspace,
} from '@ap/contracts';
import {
  actionNamed, FOLLOWUP_REQUEST, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE,
  type Project, type RequestDetail, type RoundDetail, type VfBinding, type VfDetail, type VfReview, type VfRow,
} from '../../endpoints';
import { manifests } from '../../index';
import LifecyclePage from '../LifecyclePage';
import { protectedLifecycleApi } from '../lifecycleApi';
import { VfItemView } from '../../vf-item-view';

vi.setConfig({ testTimeout: 30_000 });

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_USER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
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
function review(overrides: Partial<VfReview> = {}): VfReview {
  return {
    verdictRevision: 'rev-1', decisionSetDigest: 'f'.repeat(64),
    counts: { all: 1, pending: 1, stale: 0, hold: 0, missing: 0 },
    rows: [row('VF-002')], selected: null, nextCursor: null,
    followups: { open: null, lastSuccessfulApply: null, history: [], hasMoreHistory: false, updateNeeded: false },
    apply: { included: [], excluded: [], missingCount: 0 },
    canDecide: true, canRequestFollowup: true,
    ...overrides,
  };
}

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

function mountRound(search: string, onVfRead: (q: MenuQuery<Record<string, unknown>>) => ApiResponse<never> | Promise<ApiResponse<never>>, onAction: (req: MenuAction) => ActionResponse<unknown> | Promise<ActionResponse<unknown>>, options?: {
  extra: ReactNode;
  workspaceRead: () => Promise<ApiResponse<never>>;
}) {
  const queries: MenuQuery<Record<string, unknown>>[] = [];
  const actions: MenuAction[] = [];
  const listeners = new Set<() => void>();
  const permissions = ['platform:view' as const, PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ITEM_DECIDE, FOLLOWUP_REQUEST];
  let session = testSession(permissions, { user: { id: ID } });
  const adapter = testAdapter({
    session: () => session,
    subscribe: l => { listeners.add(l); return () => listeners.delete(l); },
    menuQuery: async q => {
      queries.push(q as MenuQuery<Record<string, unknown>>);
      if (q.endpoint === 'logLifecycle.vfReviewItems') return onVfRead(q as MenuQuery<Record<string, unknown>>);
      if (q.endpoint === 'logLifecycle.roundWorkspace' && options) return options.workspaceRead();
      if (q.endpoint === 'logLifecycle.projectDetail') return ok(project);
      if (q.endpoint === 'logLifecycle.roundDetail') return ok(round);
      if (q.endpoint === 'logLifecycle.requests') return ok({ rows: [request], total: 1 });
      if (q.endpoint === 'logLifecycle.requestDetail') return ok(request);
      if (q.endpoint === 'logLifecycle.ruleResults') return ok({ rows: [], total: 0 });
      if (q.endpoint === 'logLifecycle.validationIssues') return ok({ rows: [] });
      return ok(null);
    },
    menuAction: async req => {
      actions.push(req);
      return onAction(req);
    },
  });
  window.history.replaceState(null, '', `/logDev/log-model-round/${ID}/${ID}?v=1${search}`);
  act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider><LifecyclePage params={{ projectId: ID, roundId: ID }} /><DetailHost /></DetailPanelSlotProvider>{options?.extra}</PlatformProvider></I18nProvider>));
  return {
    queries, actions,
    switchSession: () => act(() => { session = testSession(permissions, { user: { id: OTHER_USER } }); listeners.forEach(l => l()); }),
  };
}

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

describe('VF item decisions on the real Kernel host (#3426 part b)', () => {
  it('draws no second return link when arrived via accepted log-my-queue returnTo, and none for other returnTo (#3728)', async () => {
    let decided = false;
    const targetReturnTo = encodeURIComponent('/logDev/log-my-queue');
    mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002&returnTo=${targetReturnTo}`,
      q => {
        const current = detail('VF-002', {
          pending: !decided, waitingReason: decided ? null : 'undecided',
          decisionVersion: decided ? 1 : 0,
          currentDecision: decided ? { decisionId: ID, choice: 'confirm', actor: { id: ID, displayName: '합성 검토자' }, recordedAt: AT, version: 1 } : null,
          reason: decided ? '확인 완료' : null,
        });
        return ok(review({
          counts: { all: 1, pending: decided ? 0 : 1, stale: 0, hold: 0, missing: 0 },
          rows: decided ? [] : [current],
          selected: q.params.itemId ? current : null,
        }));
      },
      () => {
        decided = true;
        return { outcome: 'ok', data: { decisionVersion: 1 }, version: null, fieldErrors: [], replayed: false, correlationId: 'c1' };
      },
    );

    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    act(() => radio('확인').click());
    setInput(reasonInput(), '확인 완료');
    act(() => button('결정 기록').click());

    // After the save the same item shows its decided summary (after-save automation is part c).
    await waitFor(() => expect(button('결정 바꾸기')).toBeTruthy());
    // #3728: the tab used to add its own link beside the shell's return row. The shell row is the one way back.
    const links = [...document.querySelectorAll<HTMLAnchorElement>('a')].filter(a => a.textContent?.trim() === '내 로그 검증 대기로 돌아가기');
    expect(links).toHaveLength(0);
  });

  it('hides 내 로그 검증 대기로 돌아가기 when returnTo is another screen', async () => {
    mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002&returnTo=${encodeURIComponent('/logDev/log-models')}`,
      q => ok(review({ selected: q.params.itemId ? detail('VF-002') : null })),
      () => ({ outcome: 'ok', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c1' }),
    );
    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    expect(document.body.textContent).not.toContain('내 로그 검증 대기로 돌아가기');
  });

  it('C2 (review 3): a conflict reply that arrives after the summary read withdrew access recreates no draft, conflict or write state', async () => {
    let hidden = false;
    let answer: ((response: ActionResponse<unknown>) => void) | undefined;
    const host = mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002`,
      q => {
        // The tab-external summary (limit 1, no item) reports the target gone while access is withdrawn.
        if (hidden && !q.params.itemId) return ok(null);
        return ok(review({ selected: q.params.itemId ? detail('VF-002') : null }));
      },
      () => new Promise<ActionResponse<unknown>>(resolve => { answer = resolve; }),
    );
    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    act(() => radio('확인').click());
    setInput(reasonInput(), '철회 전 초안');
    act(() => button('결정 기록').click());
    await waitFor(() => expect(answer).toBeDefined());

    hidden = true;
    activateTab('결과·결함');
    await waitFor(() => expect(document.body.textContent).not.toContain('로그 검증 결정 필요'));
    expect(document.querySelector('[data-testid="vf-review-drawer"]')).toBeNull();

    await act(async () => {
      answer?.({ outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['expectedVersion'], code: 'supersedes_mismatch' }], replayed: false, correlationId: 'late' });
    });
    hidden = false;
    activateTab('로그 검증 항목');
    await waitFor(() => expect(button('VF-002')).toBeTruthy());
    act(() => button('VF-002').click());
    await waitFor(() => expect(reasonInput().value).toBe(''));
    expect(document.body.textContent).not.toContain('내가 고른 결정');
    expect(document.body.textContent).not.toContain('같은 요청 다시 확인');
    expect(host.actions).toHaveLength(1);
  });

  it('withdraws the item and shows the SDK refusal, with no Retry, when only the item detail read is refused', async () => {
    let refuseDetail = false;
    mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002`,
      q => {
        if (q.params.itemId && refuseDetail) return forbidden;
        const current = detail('VF-002', { decisionVersion: 0 });
        return ok(review({ rows: [current], selected: q.params.itemId ? current : null }));
      },
      () => ({ outcome: 'ok', data: {}, version: null, fieldErrors: [], replayed: false, correlationId: 'c1' }),
    );
    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    refuseDetail = true;
    // Opening the item again starts a fresh read instance of its detail.
    activateTab('결과·결함');
    activateTab('로그 검증 항목');
    await waitFor(() => expect(button('VF-002')).toBeTruthy());
    act(() => button('VF-002').click());
    await waitFor(() => expect(document.body.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
    expect(() => button('결정 기록')).toThrow();
    expect(() => button('다시 시도')).toThrow();
  });

  it('retains draft across tab switch, drops on session change and forbidden, and re-reads explicitly on conflict with a new idempotencyKey', async () => {
    let phase: 'initial' | 'conflict' | 'saved' | 'forbidden' = 'initial';
    const host = mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002`,
      q => {
        if (phase === 'forbidden') return forbidden;
        const current = phase === 'initial'
          ? detail('VF-002', { decisionVersion: 0 })
          : phase === 'conflict'
            ? detail('VF-002', {
              pending: false, waitingReason: null, decisionVersion: 1,
              currentDecision: { decisionId: ID, choice: 'reject', actor: { id: OTHER_USER, displayName: '이검토' }, recordedAt: AT, version: 1 },
              reason: '먼저 거절',
            })
            : detail('VF-002', {
              pending: false, waitingReason: null, decisionVersion: 2,
              currentDecision: { decisionId: ID, choice: 'confirm', actor: { id: ID, displayName: '김개발' }, recordedAt: AT, version: 2 },
              reason: '내 확인 사유',
            });
        return ok(review({ rows: [current], selected: q.params.itemId ? current : null }));
      },
      req => {
        if (phase === 'initial') {
          phase = 'conflict';
          return { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['expectedVersion'], code: 'supersedes_mismatch' }], replayed: false, correlationId: 'c1' };
        }
        phase = 'saved';
        return { outcome: 'ok', data: { decisionId: req.idempotencyKey, decisionVersion: 2 }, version: null, fieldErrors: [], replayed: false, correlationId: 'c2' };
      },
    );

    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    act(() => radio('확인').click());
    setInput(reasonInput(), '내 확인 사유');

    // Tab switch preserves draft.
    activateTab('결과·결함');
    activateTab('로그 검증 항목');
    await waitFor(() => expect(button('VF-002')).toBeTruthy());
    act(() => button('VF-002').click());
    await waitFor(() => expect(reasonInput().value).toBe('내 확인 사유'));

    // Conflict triggers explicit re-read and keeps draft; re-record sends fresh expectedVersion + new idempotencyKey.
    const readsBeforeConflict = host.queries.filter(q => q.endpoint === 'logLifecycle.vfReviewItems' && q.params.itemId === 'VF-002').length;
    act(() => button('결정 기록').click());
    await waitFor(() => expect(document.body.textContent).toContain('이검토가 먼저 ‘거절’로 결정했습니다.'));
    expect(document.body.textContent).toContain('내가 고른 결정 확인 · 사유 내 확인 사유');
    const readsAfterConflict = host.queries.filter(q => q.endpoint === 'logLifecycle.vfReviewItems' && q.params.itemId === 'VF-002').length;
    expect(readsAfterConflict).toBeGreaterThan(readsBeforeConflict);

    act(() => button('내 결정으로 다시 기록').click());
    await waitFor(() => expect(host.actions).toHaveLength(2));
    expect(host.actions[0]?.input).toMatchObject({ expectedVersion: 0 });
    expect(host.actions[1]?.input).toMatchObject({ expectedVersion: 1, choice: 'confirm', reason: '내 확인 사유' });
    expect(host.actions[1]?.idempotencyKey).not.toBe(host.actions[0]?.idempotencyKey);

    // Type a new draft via 결정 바꾸기, then switch session -> draft is dropped.
    await waitFor(() => expect(button('결정 바꾸기')).toBeTruthy());
    act(() => button('결정 바꾸기').click());
    setInput(reasonInput(), '세션 전환 전 초안');
    expect(reasonInput().value).toBe('세션 전환 전 초안');
    host.switchSession();
    await waitFor(() => expect(button('결정 바꾸기')).toBeTruthy());
    act(() => button('결정 바꾸기').click());
    expect(reasonInput().value).toBe('');

    // Type another draft, then revoke read access -> draft is dropped even after recovery.
    setInput(reasonInput(), '권한 회수 전 초안');
    phase = 'forbidden';
    activateTab('결과·결함');
    activateTab('로그 검증 항목');
    await waitFor(() => expect(document.body.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
    phase = 'saved';
    // A refusal offers no Retry (SDK outcome contract); opening the tab again starts a fresh read.
    activateTab('결과·결함');
    activateTab('로그 검증 항목');
    await waitFor(() => expect(button('VF-002')).toBeTruthy());
    act(() => button('VF-002').click());
    await waitFor(() => expect(button('결정 바꾸기')).toBeTruthy());
    act(() => button('결정 바꾸기').click());
    expect(reasonInput().value).toBe('');
  });

  it('F1: a write answered unknown/http_404 hides every VF surface of the target and discards its drafts', async () => {
    mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002`,
      q => ok(review({ selected: q.params.itemId ? detail('VF-002') : null })),
      () => ({ outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c1', message: 'http_404' }),
    );
    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    act(() => radio('확인').click());
    setInput(reasonInput(), '대상 접근 상실 전 초안');
    act(() => button('결정 기록').click());

    await waitFor(() => expect(document.body.textContent).toContain('로그 검증 항목을 찾을 수 없거나 읽을 수 없습니다.'));
    expect(document.querySelector('[data-testid="vf-review-drawer"]')).toBeNull();
    expect(document.body.textContent).not.toContain('로그 검증 결정 필요');
    expect(document.body.textContent).not.toContain('같은 요청 다시 확인');

    act(() => button('다시 시도').click());
    await waitFor(() => expect(reasonInput().value).toBe(''));
  });

  it.each([
    { lang: 'ko', actor: 'the signed-in reader', actorId: ID, recordedChoice: 'confirm' as const, decisionId: ID, notice: '내 ‘확인’ 결정이 이미 기록되어 있습니다.' },
    { lang: 'ko', actor: 'another reader with the same name', actorId: OTHER_USER, recordedChoice: 'confirm' as const, decisionId: ID, notice: 'u1가 먼저 ‘확인’로 결정했습니다.' },
    { lang: 'ko', actor: 'the signed-in reader with a different choice and decision id', actorId: ID, recordedChoice: 'reject' as const, decisionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', notice: '내 ‘거절’ 결정이 이미 기록되어 있습니다.' },
    { lang: 'en', actor: 'the signed-in reader', actorId: ID, recordedChoice: 'confirm' as const, decisionId: ID, notice: 'Your decision ‘Confirm’ is already recorded.' },
  ])('attributes a newer decision after a lost reply to $actor ($lang)', async ({ lang, actorId, recordedChoice, decisionId, notice }) => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', lang);
    vi.stubGlobal('localStorage', storage);
    const controls = lang === 'ko'
      ? { confirm: '확인', record: '결정 기록', recheck: '같은 요청 다시 확인', reRecord: '내 결정으로 다시 기록', edit: '결정 바꾸기', draftChoice: '내가 고른 결정 확인', saved: '결정을 기록했습니다' }
      : { confirm: 'Confirm', record: 'Record decision', recheck: 'Re-check same request', reRecord: 'Re-record my decision', edit: 'Change decision', draftChoice: 'Your selection: Confirm', saved: 'Decision recorded' };
    let newer = false;
    const host = mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002`,
      q => {
        const current = detail('VF-002', newer ? {
          pending: false, waitingReason: null, decisionVersion: 1,
          currentDecision: { decisionId, choice: recordedChoice, actor: { id: actorId, displayName: 'u1' }, recordedAt: AT, version: 1 },
          reason: recordedChoice === 'confirm' ? '확인 사유' : '다른 거절 사유',
        } : {});
        return ok(review({ rows: [current], selected: q.params.itemId ? current : null }));
      },
      () => {
        newer = true;
        return { outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'lost', message: 'timeout' };
      },
    );

    await waitFor(() => expect(button(controls.record)).toBeTruthy());
    act(() => radio(controls.confirm).click());
    setInput(reasonInput(), '확인 사유');
    act(() => button(controls.record).click());

    await waitFor(() => expect(document.body.textContent).toContain(notice));
    expect(document.body.textContent).toContain(controls.draftChoice);
    expect(button(controls.recheck)).toBeTruthy();
    expect(() => button(controls.reRecord)).toThrow();
    expect(() => button(controls.record)).toThrow();
    expect(() => button(controls.edit)).toThrow();
    expect(document.body.textContent).not.toContain(controls.saved);
    expect(host.actions).toHaveLength(1);
    expect(decisionId).not.toBe(host.actions[0]?.idempotencyKey);
  });

  it('F2: a re-record whose reply is lost offers only the same-request retry once the detail version rises', async () => {
    let phase: 'initial' | 'conflict' | 'landed' = 'initial';
    let sends = 0;
    const host = mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002`,
      q => {
        const current = phase === 'initial'
          ? detail('VF-002')
          : phase === 'conflict'
            ? detail('VF-002', {
              pending: false, waitingReason: null, decisionVersion: 1,
              currentDecision: { decisionId: OTHER_USER, choice: 'reject', actor: { id: OTHER_USER, displayName: '이검토' }, recordedAt: AT, version: 1 },
              reason: '먼저 거절',
            })
            : detail('VF-002', {
              pending: false, waitingReason: null, decisionVersion: 2,
              currentDecision: { decisionId: ID, choice: 'confirm', actor: { id: ID, displayName: '김개발' }, recordedAt: AT, version: 2 },
              reason: '내 확인 사유',
            });
        return ok(review({ rows: [current], selected: q.params.itemId ? current : null }));
      },
      req => {
        sends++;
        if (sends === 1) {
          phase = 'conflict';
          return { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['expectedVersion'], code: 'supersedes_mismatch' }], replayed: false, correlationId: 'c1' };
        }
        if (sends === 2) {
          // The re-record lands on the server, but its reply is lost.
          phase = 'landed';
          return { outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c2', message: 'timeout' };
        }
        return { outcome: 'ok', data: { decisionId: req.idempotencyKey, decisionVersion: 2 }, version: null, fieldErrors: [], replayed: true, correlationId: 'c3' };
      },
    );

    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    act(() => radio('확인').click());
    setInput(reasonInput(), '내 확인 사유');
    act(() => button('결정 기록').click());
    await waitFor(() => expect(document.body.textContent).toContain('이검토가 먼저 ‘거절’로 결정했습니다.'));
    act(() => button('내 결정으로 다시 기록').click());

    // The Kernel re-reads after `unknown`: the detail now shows version 2 (the lost re-record).
    await waitFor(() => expect(document.body.textContent).toContain('최신 결정 확인 · 김개발'));
    await waitFor(() => expect(button('같은 요청 다시 확인')).toBeTruthy());
    expect(() => button('내 결정으로 다시 기록')).toThrow();
    expect(() => button('결정 기록')).toThrow();

    act(() => button('같은 요청 다시 확인').click());
    await waitFor(() => expect(host.actions).toHaveLength(3));
    expect(host.actions[2]?.idempotencyKey).toBe(host.actions[1]?.idempotencyKey);
    expect(host.actions[2]?.input).toEqual(host.actions[1]?.input);
    expect(host.actions[1]?.input).toMatchObject({ expectedVersion: 1, choice: 'confirm', reason: '내 확인 사유' });
  });

  it('F2 (review 2): after a lost re-record reply, a tab round-trip still offers only the same-key, same-body retry', async () => {
    let phase: 'initial' | 'conflict' | 'landed' | 'retried' = 'initial';
    let sends = 0;
    let version = 0;
    const host = mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002`,
      q => {
        const current = phase === 'initial'
          ? detail('VF-002')
          : phase === 'conflict'
            ? detail('VF-002', {
              pending: false, waitingReason: null, decisionVersion: 1,
              currentDecision: { decisionId: OTHER_USER, choice: 'reject', actor: { id: OTHER_USER, displayName: '이검토' }, recordedAt: AT, version: 1 },
              reason: '먼저 거절',
            })
            : detail('VF-002', {
              pending: false, waitingReason: null, decisionVersion: 2,
              currentDecision: { decisionId: ID, choice: 'confirm', actor: { id: ID, displayName: '김개발' }, recordedAt: AT, version: 2 },
              reason: '내 확인 사유',
            });
        return ok(review({ counts: { all: 1, pending: phase === 'initial' ? 1 : 0, stale: 0, hold: 0, missing: 0 }, rows: [current], selected: q.params.itemId ? current : null }));
      },
      req => {
        sends++;
        if (sends === 1) {
          phase = 'conflict';
          version = 1;
          return { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['expectedVersion'], code: 'supersedes_mismatch' }], replayed: false, correlationId: 'c1' };
        }
        if (sends === 2) {
          phase = 'landed';
          version = 2;
          return { outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c2', message: 'timeout' };
        }
        phase = 'retried';
        if (req.idempotencyKey !== host.actions[1]?.idempotencyKey) version++;
        return { outcome: 'ok', data: { decisionId: req.idempotencyKey, decisionVersion: version }, version: null, fieldErrors: [], replayed: true, correlationId: 'c3' };
      },
    );

    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    act(() => radio('확인').click());
    setInput(reasonInput(), '내 확인 사유');
    act(() => button('결정 기록').click());
    await waitFor(() => expect(document.body.textContent).toContain('이검토가 먼저 ‘거절’로 결정했습니다.'));
    act(() => button('내 결정으로 다시 기록').click());
    await waitFor(() => expect(button('같은 요청 다시 확인')).toBeTruthy());

    // Leave the VF tab (its panel unmounts) and come back to the same target.
    activateTab('결과·결함');
    activateTab('로그 검증 항목');
    await waitFor(() => expect(button('VF-002')).toBeTruthy());
    act(() => button('VF-002').click());
    await waitFor(() => expect(document.body.textContent).toContain('최신 결정 확인 · 김개발'));
    await waitFor(() => expect(button('같은 요청 다시 확인')).toBeTruthy());
    expect(() => button('내 결정으로 다시 기록')).toThrow();
    expect(() => button('결정 기록')).toThrow();
    expect(host.actions).toHaveLength(2);
    expect(version).toBe(2);

    act(() => button('같은 요청 다시 확인').click());
    await waitFor(() => expect(host.actions).toHaveLength(3));
    expect(host.actions[2]?.idempotencyKey).toBe(host.actions[1]?.idempotencyKey);
    expect(host.actions[2]?.input).toEqual(host.actions[1]?.input);
    expect(version).toBe(2);
  });
});

describe('VF item decisions on the real Kernel host — review 4 (#3426 part b)', () => {
  const unknownReply: ActionResponse<unknown> = { outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'lost', message: 'timeout' } as ActionResponse<unknown>;
  const conflictReply: ActionResponse<unknown> = { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['expectedVersion'], code: 'supersedes_mismatch' }], replayed: false, correlationId: 'c1' };
  const forbiddenReply = { outcome: 'forbidden', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'refused' } as unknown as ActionResponse<unknown>;
  const drawerHost = () => document.querySelector('aside') as HTMLElement;
  // #3809: the item detail's title is the item id (it was «로그 검증 항목 상세» before the detail moved into the item frame).
  const detailTitle = () => document.getElementById(drawerHost().querySelector('[role="dialog"]')?.getAttribute('aria-labelledby') ?? '')?.textContent;

  it('C6: a write still in flight from an ended generation neither locks nor settles into the next one', async () => {
    let hidden = false;
    let answer: ((response: ActionResponse<unknown>) => void) | undefined;
    const host = mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002`,
      q => {
        if (hidden && !q.params.itemId) return ok(null);
        return ok(review({ selected: q.params.itemId ? detail('VF-002') : null }));
      },
      () => host.actions.length === 1
        ? new Promise<ActionResponse<unknown>>(resolve => { answer = resolve; })
        : { outcome: 'ok', data: { decisionVersion: 1 }, version: null, fieldErrors: [], replayed: false, correlationId: 'c2' },
    );
    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    act(() => radio('확인').click());
    setInput(reasonInput(), '첫 세대 결정');
    act(() => button('결정 기록').click());
    await waitFor(() => expect(answer).toBeDefined());
    expect(button('기록 중…').disabled).toBe(true);

    // The summary read withdraws access (the first reply is still held), then access is restored and the item reopened.
    hidden = true;
    activateTab('결과·결함');
    await waitFor(() => expect(document.body.textContent).not.toContain('로그 검증 결정 필요'));
    hidden = false;
    activateTab('로그 검증 항목');
    await waitFor(() => expect(button('VF-002')).toBeTruthy());
    act(() => button('VF-002').click());
    await waitFor(() => expect(button('결정 기록').disabled).toBe(false));
    expect(document.body.textContent).not.toContain('기록 중…');
    expect(reasonInput().disabled).toBe(false);

    act(() => radio('거절').click());
    setInput(reasonInput(), '새 세대 결정');
    act(() => button('결정 기록').click());
    await waitFor(() => expect(host.actions).toHaveLength(2));
    expect(host.actions[1]?.input).toMatchObject({ choice: 'reject', reason: '새 세대 결정' });
    expect(host.actions[1]?.idempotencyKey).not.toBe(host.actions[0]?.idempotencyKey);

    // The ended generation's reply arrives late: no draft, conflict or write state appears.
    await act(async () => { answer?.(conflictReply); });
    await waitFor(() => expect(document.querySelector('[data-testid="vf-review-drawer"]')).not.toBeNull());
    expect(document.body.textContent).not.toContain('내가 고른 결정');
    expect(document.body.textContent).not.toContain('같은 요청 다시 확인');
    expect(document.body.textContent).not.toContain('기록 중…');
    expect(host.actions).toHaveLength(2);
  });

  it('C8: a same-key recheck refused for the write right keeps the lost re-record unconfirmed; once the right returns only that request replays', async () => {
    let phase: 'initial' | 'conflict' | 'landed' = 'initial';
    let rightLost = false;
    let version = 0;
    const host = mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002`,
      q => {
        const current = phase === 'initial'
          ? detail('VF-002')
          : phase === 'conflict'
            ? detail('VF-002', {
              pending: false, waitingReason: null, decisionVersion: 1,
              currentDecision: { decisionId: OTHER_USER, choice: 'reject', actor: { id: OTHER_USER, displayName: '이검토' }, recordedAt: AT, version: 1 },
              reason: '먼저 거절',
            })
            : detail('VF-002', {
              pending: false, waitingReason: null, decisionVersion: 2,
              currentDecision: { decisionId: ID, choice: 'confirm', actor: { id: ID, displayName: '김개발' }, recordedAt: AT, version: 2 },
              reason: '내 확인 사유',
            });
        return ok(review({ counts: { all: 1, pending: phase === 'initial' ? 1 : 0, stale: 0, hold: 0, missing: 0 }, rows: [current], selected: q.params.itemId ? current : null, canDecide: !rightLost }));
      },
      req => {
        if (host.actions.length === 1) { phase = 'conflict'; version = 1; return conflictReply; }
        if (host.actions.length === 2) { phase = 'landed'; version = 2; return unknownReply; }
        // The right check runs before the receipt lookup.
        if (rightLost) return forbiddenReply;
        if (req.idempotencyKey !== host.actions[1]?.idempotencyKey) version++;
        return { outcome: 'ok', data: { decisionId: req.idempotencyKey, decisionVersion: version }, version: null, fieldErrors: [], replayed: true, correlationId: 'c3' };
      },
    );

    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    act(() => radio('확인').click());
    setInput(reasonInput(), '내 확인 사유');
    act(() => button('결정 기록').click());
    await waitFor(() => expect(document.body.textContent).toContain('이검토가 먼저 ‘거절’로 결정했습니다.'));
    act(() => button('내 결정으로 다시 기록').click());
    await waitFor(() => expect(button('같은 요청 다시 확인')).toBeTruthy());

    rightLost = true;
    act(() => button('같은 요청 다시 확인').click());
    await waitFor(() => expect(document.body.textContent).toContain('이 동작의 권한이 없습니다. 관리자에게 요청해 주세요.'));
    expect(host.actions).toHaveLength(3);
    expect(document.body.textContent).toContain('처리 결과를 확인하지 못했습니다.');
    expect(button('같은 요청 다시 확인').getAttribute('aria-disabled')).toBe('true');
    expect(() => button('결정 기록')).toThrow();
    expect(() => button('결정 바꾸기')).toThrow();

    // The right returns in the same generation (a tab round-trip re-reads it): still no new key, only the same request.
    rightLost = false;
    activateTab('결과·결함');
    activateTab('로그 검증 항목');
    await waitFor(() => expect(button('VF-002')).toBeTruthy());
    act(() => button('VF-002').click());
    await waitFor(() => expect(button('같은 요청 다시 확인').getAttribute('aria-disabled')).toBeNull());
    act(() => button('결정 바꾸기').click());
    await waitFor(() => expect(button('결정 기록').disabled).toBe(true));
    act(() => button('결정 기록').click());
    expect(host.actions).toHaveLength(3);

    act(() => button('같은 요청 다시 확인').click());
    await waitFor(() => expect(host.actions).toHaveLength(4));
    await waitFor(() => expect(() => button('같은 요청 다시 확인')).toThrow());
    expect(host.actions[2]?.idempotencyKey).toBe(host.actions[1]?.idempotencyKey);
    expect(host.actions[3]?.idempotencyKey).toBe(host.actions[1]?.idempotencyKey);
    expect(host.actions[3]?.input).toEqual(host.actions[1]?.input);
    expect(version).toBe(2);
  });

  it('C7: after a save the same item drawer stays open while its detail re-read is held, fails and is retried inside it', async () => {
    let saved = false;
    let mode: 'answer' | 'hold' = 'answer';
    const held: ((response: ApiResponse<never>) => void)[] = [];
    // A read that times out, as the http adapter answers it (`calls.ts`: timeout, `client_timeout`, retryable).
    const failed = { outcome: 'timeout', data: null, assessments: [], trust: null, correlationId: 'read-timeout', message: 'client_timeout', recovery: { retryable: true } } as unknown as ApiResponse<never>;
    const savedDecision = { decisionId: ID, choice: 'confirm', actor: { id: ID, displayName: '김개발' }, recordedAt: AT, version: 1 } as const;
    // The server's history always holds the current decision, with its reason, newest first.
    const current = () => saved
      ? detail('VF-002', { pending: false, waitingReason: null, decisionVersion: 1, currentDecision: savedDecision, reason: '저장한 사유', decisions: [{ ...savedDecision, reason: '저장한 사유' }] })
      : detail('VF-002');
    mountRound(
      `&request=${ID}&attempt=${ID}&vfItem=VF-002`,
      q => {
        if (q.params.itemId && mode === 'hold') return new Promise<ApiResponse<never>>(resolve => { held.push(resolve); }) as unknown as ApiResponse<never>;
        return ok(review({ counts: { all: 1, pending: saved ? 0 : 1, stale: 0, hold: 0, missing: 0 }, rows: [current()], selected: q.params.itemId ? current() : null }));
      },
      () => { saved = true; mode = 'hold'; return { outcome: 'ok', data: { decisionVersion: 1 }, version: null, fieldErrors: [], replayed: false, correlationId: 'c1' }; },
    );
    await waitFor(() => expect(button('결정 기록')).toBeTruthy());
    act(() => radio('확인').click());
    setInput(reasonInput(), '저장한 사유');
    act(() => button('결정 기록').click());

    // Held: the drawer stays, with its loading inside. The item it drew stays mounted behind the loading, hidden (SDK
    // `regions.reading`), so no item content shows.
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    await waitFor(() => expect(drawerHost().textContent).toContain('불러오는 중…'));
    expect(detailTitle()).toBe('로그 검증 항목 상세');
    expect([...drawerHost().querySelectorAll('[data-testid="vf-review-drawer"]')].filter(node => !node.closest('[hidden]'))).toEqual([]);

    // Failed: the read error and its retry stay inside the same drawer.
    mode = 'answer';
    await act(async () => { held.splice(0).forEach(resolve => resolve(failed)); });
    await waitFor(() => expect(drawerHost().textContent).toContain('조회 시간이 초과되었습니다'));
    expect(detailTitle()).toBe('로그 검증 항목 상세');
    act(() => button('다시 시도', drawerHost()).click());
    await waitFor(() => expect(button('결정 바꾸기', drawerHost())).toBeTruthy());
    expect(drawerHost().querySelector('[data-testid="vf-review-drawer"]')?.getAttribute('data-vf-item')).toBe('VF-002');
    expect(drawerHost().textContent).toContain('저장한 사유');
  });
});

it('standalone and nested protected VF retain their drafts and independent reads during invalidation', async () => {
  let invalidate!: () => Promise<unknown>;
  let holding = false;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const nested = 'VF-002';
  const standalone = 'VF-005';
  function Standalone() {
    const { run } = useMenuAction(actionNamed('itemDecide'));
    invalidate = () => run({ requestId: ID, itemId: 'VF-006', expectedVersion: 0, choice: 'confirm', reason: '합성 기록', ...binding });
    return <section data-testid="standalone-owner"><DetailPanelSlotProvider>
      <VfItemView selection={{ projectId: ID, roundId: ID, requestId: ID, attemptId: ID, itemId: standalone }}
        onClose={() => {}} returnFocusRef={{ current: null }} /><DetailHost />
    </DetailPanelSlotProvider></section>;
  }
  function LegacyProjectRead() {
    // Use the Project Workspace's production reader on the same provider without sharing its route-owned tab state.
    const read = protectedLifecycleApi.useRead<RoundWorkspace>('roundWorkspace', { projectId: ID });
    return <output data-testid="legacy-project-read">{read.data?.project.model?.code ?? read.status}</output>;
  }
  const search = '&' + new URLSearchParams({ request: ID, attempt: ID, vfItem: nested }).toString();
  const host = mountRound(search, async q => {
    if (holding) await held;
    return ok(review({ selected: typeof q.params.itemId === 'string' ? detail(q.params.itemId) : null }));
  }, () => ({ outcome: 'ok', data: {}, version: null, fieldErrors: [], replayed: false, correlationId: 'fixture' }), {
    extra: <><Standalone /><LegacyProjectRead /></>,
    workspaceRead: async () => {
      if (holding) await held;
      return ok({ project, materials: { rows: [] }, rounds: [] });
    },
  });
  const own = () => container.querySelector('[data-testid="standalone-owner"]')!;
  const projectRead = () => container.querySelector('[data-testid="legacy-project-read"]')?.textContent;
  const legacy = () => [...container.querySelectorAll('aside')].find(node => !own().contains(node))!;
  await waitFor(() => {
    expect(button('결정 기록', legacy())).toBeTruthy();
    expect(button('결정 기록', own())).toBeTruthy();
    expect(projectRead()).toBe('SYN-300');
  });
  const legacyReason = '중첩 VF 검토 사유';
  const standaloneReason = '별도 VF 검토 사유';
  act(() => radio('확인', legacy()).click());
  setInput(reasonInput(legacy()), legacyReason);
  act(() => radio('확인', own()).click());
  setInput(reasonInput(own()), standaloneReason);
  const before = host.queries.length;

  holding = true;
  await act(async () => { await invalidate(); });
  await waitFor(() => {
    expect(host.queries.slice(before).some(q => q.params.itemId === standalone)).toBe(true);
    expect(host.queries.slice(before).filter(q => q.endpoint === 'logLifecycle.roundWorkspace').map(q => q.params)).toEqual([{ projectId: ID }]);
  });
  expect(legacy().querySelector('[title="VF-002"]')).toBeNull();
  expect(own().querySelector('[title="VF-005"]')).toBeNull();
  expect(projectRead()).toBe('loading');
  const reads = host.queries.slice(before).filter(q => q.endpoint === 'logLifecycle.vfReviewItems');
  expect(reads.filter(q => q.params.itemId === standalone)).toHaveLength(1);
  expect(reads.filter(q => q.params.itemId === nested)).toHaveLength(1);
  expect(reads.filter(q => !q.params.itemId)).toHaveLength(1);

  await act(async () => release());
  await waitFor(() => {
    expect(reasonInput(legacy()).value).toBe(legacyReason);
    expect(reasonInput(own()).value).toBe(standaloneReason);
    expect(projectRead()).toBe('SYN-300');
  });
});
