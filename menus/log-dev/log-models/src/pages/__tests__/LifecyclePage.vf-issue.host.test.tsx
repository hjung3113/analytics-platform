// @vitest-environment jsdom
// #3809 (real-server capture): «사람 등록 항목으로 토론» on the real Kernel host. A create or link answered `ok` or
// `conflict` bumps `vfReviewItems`; its re-read unmounts the detail's properties while it loads. The writes must survive
// that (their owner sits above the protected regions), the new link must take focus, and the Round's issue list re-reads.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu, Inbox } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider, useMenuAction, usePlatform, type MenuEntry } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import {
  NO_FEATURES, defineAction, contextCapabilities, groupId, spaceId,
  type ActionResponse, type ApiResponse, type MenuAction, type MenuQuery,
} from '@ap/contracts';
import {
  endpointNamed, FOLLOWUP_REQUEST, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE,
  type Project, type RequestDetail, type RoundDetail, type VfBinding, type VfDetail, type VfReview, type VfRow,
} from '../../endpoints';
import { manifests } from '../../index';
import LifecyclePage from '../LifecyclePage';
import { assertNoExposedSentinels, deferred, errorResponse } from './criteria-support';
import { fireEvent, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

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

function mountRound(search: string, onVfRead: (q: MenuQuery<Record<string, unknown>>) => ApiResponse<never> | Promise<ApiResponse<never>>, onAction: (req: MenuAction) => ActionResponse<unknown> | Promise<ActionResponse<unknown>>, issues: () => unknown | Promise<unknown>, options: {
  createOnly?: boolean;
  labelRead?: (query: MenuQuery<Record<string, unknown>>) => ApiResponse<never> | Promise<ApiResponse<never>> | undefined;
} = {}) {
  const queries: MenuQuery<Record<string, unknown>>[] = [];
  const actions: MenuAction[] = [];
  const listeners = new Set<() => void>();
  const permissions = ['platform:view' as const, PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ITEM_DECIDE, FOLLOWUP_REQUEST, ISSUE_CONTRIBUTE, ...(options.createOnly ? [] : [ISSUE_LINK])];
  let session = testSession(permissions, { user: { id: ID } });
  const adapter = testAdapter({
    session: () => session,
    subscribe: l => { listeners.add(l); return () => listeners.delete(l); },
    menuQuery: async q => {
      queries.push(q as MenuQuery<Record<string, unknown>>);
      const labelAnswer = options.labelRead?.(q as MenuQuery<Record<string, unknown>>);
      if (labelAnswer) return labelAnswer;
      if (q.endpoint === 'logLifecycle.vfReviewItems') return onVfRead(q as MenuQuery<Record<string, unknown>>);
      if (q.endpoint === 'logLifecycle.projectDetail') return ok(project);
      if (q.endpoint === 'logLifecycle.roundDetail') return ok(round);
      if (q.endpoint === 'logLifecycle.requests') return ok({ rows: [request], total: 1 });
      if (q.endpoint === 'logLifecycle.requestDetail') return ok(request);
      if (q.endpoint === 'logLifecycle.ruleResults') return ok({ rows: [], total: 0 });
      if (q.endpoint === 'logLifecycle.validationIssues') {
        const value = issues();
        return ok(value instanceof Promise ? await value : value);
      }
      return ok(null);
    },
    menuAction: async req => {
      actions.push(req);
      return onAction(req);
    },
  });
  function openRound(roundId: string, pageSearch = search) {
    window.history.replaceState(null, '', `/logDev/log-model-round/${ID}/${roundId}?v=1${pageSearch}`);
    act(() => {
      if (roundId !== ID) window.dispatchEvent(new PopStateEvent('popstate'));
      root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><DetailPanelSlotProvider>{options.labelRead && <LabelControls />}<LifecyclePage params={{ projectId: ID, roundId }} /><DetailHost /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
    });
  }
  openRound(ID);
  return {
    queries, actions, openRound,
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

const ISSUE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const issueRow = {
  id: ISSUE, displayNo: 4, projectId: ID, firstRoundId: ID, title: '합성 연결 후보 항목', reporterActorId: ID, createdAt: AT,
  lastActivityAt: AT, commentCount: 0, occurrenceCount: 0, roundCount: 1, state: 'reported', assigneeActorId: null,
};
const answer = (outcome: 'ok' | 'conflict' | 'not_found'): ActionResponse<unknown> => ({
  outcome, data: outcome === 'ok' ? { issueId: ISSUE } : null, version: outcome === 'ok' ? ISSUE : outcome === 'conflict' ? 'linked' : null, fieldErrors: [], replayed: false, correlationId: 'c1',
});
/** The text input a visible label names (`FormField` ties them by id). */
function field(label: string): HTMLInputElement {
  const node = [...document.querySelectorAll('label')].find(l => l.textContent?.includes(label));
  const input = node?.htmlFor ? document.getElementById(node.htmlFor) : null;
  if (!(input instanceof HTMLInputElement)) throw new Error(`Missing field ${label}`);
  return input;
}
/** Reads of the Round's 사람 등록 항목 table (the VI-n lookup reads by project, the Gate by limit 10). */
const tableReads = (queries: MenuQuery<Record<string, unknown>>[]) => queries.filter(q => q.endpoint === 'logLifecycle.validationIssues' && q.params.roundId === ID && q.params.limit === 50).length;

describe('사람 등록 항목으로 토론 on the real Kernel host (#3809 real-server capture)', () => {
  it.each([
    { label: 'link by VI-n', action: 'logLifecycle.vfItemLinkIssue', form: '기존 항목 번호', value: 'VI-4', submit: '연결' },
    { label: 'create with a title', action: 'logLifecycle.vfItemCreateIssue', form: '새 항목 제목', value: '합성 연결 후보 항목', submit: '만들어 연결' },
  ])('after $label answers ok, the new link holds focus and the Round re-reads its issue table', async ({ action, form, value, submit }) => {
    let linked = false;
    const { queries, actions } = mountRound(`&request=${ID}&attempt=${ID}&vfItem=VF-001`,
      q => ok(review({ rows: [row('VF-001')], selected: q.params.itemId ? detail('VF-001', linked ? { issueLink: 'visible', validationIssueId: ISSUE } : {}) : null })),
      req => { if (req.action === action) linked = true; return answer('ok'); },
      () => ({ rows: [issueRow] }));
    await waitFor(() => expect(button('사람 등록 항목으로 토론')).toBeTruthy());
    act(() => button('사람 등록 항목으로 토론').click());
    setInput(field(form), value);
    const before = tableReads(queries);
    act(() => { button(submit).focus(); button(submit).click(); });

    await waitFor(() => expect(document.activeElement?.textContent).toBe('VI-4 합성 연결 후보 항목'));
    expect(actions.map(a => a.action)).toEqual([action]);
    expect(actions[0]?.expectedVersion).toBe('unlinked');
    expect(tableReads(queries)).toBeGreaterThan(before);
  });

  const detailReads = (queries: MenuQuery<Record<string, unknown>>[]) =>
    queries.filter(q => q.endpoint === 'logLifecycle.vfReviewItems' && q.params.itemId === 'VF-001').length;
  const readItem = (q: MenuQuery<Record<string, unknown>>) =>
    ok(review({ rows: [row('VF-001')], selected: q.params.itemId ? detail('VF-001') : null }));
  const missingReason = '찾을 수 없거나 볼 수 없는 항목입니다.';

  it('shows and retains the create-only refusal across the protected reread', async () => {
    const { queries, actions } = mountRound(`&request=${ID}&attempt=${ID}&vfItem=VF-001`,
      readItem, () => answer('not_found'), () => ({ rows: [] }), { createOnly: true });
    await waitFor(() => expect(button('사람 등록 항목으로 토론')).toBeTruthy());
    act(() => button('사람 등록 항목으로 토론').click());
    setInput(field('새 항목 제목'), 'Synthetic title');
    const before = detailReads(queries);
    const beforeTable = tableReads(queries);
    act(() => button('만들어 연결').click());

    await waitFor(() => {
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(missingReason);
      expect(detailReads(queries)).toBeGreaterThan(before);
      expect(tableReads(queries)).toBeGreaterThan(beforeTable);
    });
    expect(field('새 항목 제목').value).toBe('Synthetic title');
    expect(() => field('기존 항목 번호')).toThrow();
    expect(actions.map(a => a.action)).toEqual(['logLifecycle.vfItemCreateIssue']);
  });

  it('refreshes after the link refusal and withdraws a stale VF item with its refused text', async () => {
    const uuid = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    let denyReread = false;
    const { queries, actions } = mountRound(`&request=${ID}&attempt=${ID}&vfItem=VF-001`,
      q => q.params.itemId && denyReread ? forbidden : readItem(q), () => answer('not_found'), () => ({ rows: [] }));
    await waitFor(() => expect(button('사람 등록 항목으로 토론')).toBeTruthy());
    act(() => button('사람 등록 항목으로 토론').click());
    setInput(field('기존 항목 번호'), uuid);
    const submit = () => act(() => { button('연결').focus(); button('연결').click(); });
    const before = detailReads(queries);
    submit();
    await waitFor(() => {
      expect(detailReads(queries)).toBeGreaterThan(before);
      const input = field('기존 항목 번호');
      expect(input.value).toBe(uuid);
      expect(input.closest('[hidden]')).toBeNull();
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(document.body.textContent).toContain(missingReason);
      expect(document.activeElement).toBe(input);
    });
    expect(actions[0]?.input).toMatchObject({ issueId: uuid });

    denyReread = true;
    submit();
    await waitFor(() => expect(document.body.textContent).toContain('이 Scope에 접근 권한이 없습니다'));
    expect(document.querySelector('[data-testid="vf-review-drawer"]')).toBeNull();
    expect(() => field('기존 항목 번호')).toThrow();

    denyReread = false;
    activateTab('결과·결함');
    activateTab('로그 검증 항목');
    await waitFor(() => expect(button('VF-001')).toBeTruthy());
    act(() => button('VF-001').click());
    // The refused send was answered for certain, so its text counted as unsent and went with the item.
    await waitFor(() => expect(button('사람 등록 항목으로 토론').getAttribute('aria-expanded')).toBe('false'));
    act(() => button('사람 등록 항목으로 토론').click());
    expect(field('기존 항목 번호').value).toBe('');
    expect(actions).toHaveLength(2);
  });

  it.each(['after', 'before'] as const)('shows the refusal beneath the link when the reread replaces the form %s action delivery', async timing => {
    const uuid = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const linkName = 'VI-4 합성 연결 후보 항목';
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    let deliver!: (result: ActionResponse<unknown>) => void;
    const delivery = new Promise<ActionResponse<unknown>>(resolve => { deliver = resolve; });
    let linkedElsewhere = false;
    const { actions } = mountRound(`&request=${ID}&attempt=${ID}&vfItem=VF-001`,
      q => linkedElsewhere
        ? ok(review({ rows: [row('VF-001')], selected: q.params.itemId ? detail('VF-001', { issueLink: 'visible', validationIssueId: ISSUE }) : null }))
        : readItem(q),
      req => {
        if (req.action === 'logLifecycle.vfItemLinkIssue') {
          if (timing === 'before') return delivery;
          linkedElsewhere = true;
          return answer('not_found');
        }
        expect(req.action).toBe('logLifecycle.itemDecide');
        linkedElsewhere = true;
        return { outcome: 'ok', data: { decisionVersion: 1 }, version: null, fieldErrors: [], replayed: false, correlationId: 'c2' };
      },
      () => ({ rows: [issueRow] }));
    await waitFor(() => expect(button('사람 등록 항목으로 토론')).toBeTruthy());
    act(() => button('사람 등록 항목으로 토론').click());
    setInput(field('기존 항목 번호'), uuid);
    act(() => { button('연결').focus(); button('연결').click(); });

    await waitFor(() => expect(actions[0]?.input).toMatchObject({ issueId: uuid }));
    if (timing === 'before') {
      // A decision independently refreshes the item while the link action's answer is still in flight.
      act(() => radio('확인').click());
      setInput(field('사유 (한 줄)'), '결정 사유');
      act(() => button('결정 기록').click());
      await waitFor(() => expect(button(linkName).closest('[hidden]')).toBeNull());
      expect(focus.mock.contexts).not.toContain(button(linkName));
      await act(async () => { deliver(answer('not_found')); });
    }

    await waitFor(() => {
      const opener = button(linkName);
      const alerts = [...document.querySelectorAll('[role="alert"]')].filter(alert => alert.textContent === missingReason);
      expect(alerts).toHaveLength(1);
      expect(opener.nextElementSibling).toBe(alerts[0]);
      expect(opener.closest('[hidden]')).toBeNull();
      expect(focus.mock.contexts).not.toContain(opener);
    });
    expect(() => field('기존 항목 번호')).toThrow();
    expect(actions.filter(action => action.action === 'logLifecycle.vfItemLinkIssue')).toHaveLength(1);
  });

  it.each(['reproof', 'retired', 'retarget'] as const)('preserves typed VF link fields while an awaited lookup loses its send window (%s)', async disposition => {
    let finishLookup!: () => void;
    let revealItem!: () => void;
    const lookup = new Promise<void>(resolve => { finishLookup = resolve; });
    const itemHold = new Promise<void>(resolve => { revealItem = resolve; });
    let holding = false;
    const { queries, actions, switchSession } = mountRound(`&request=${ID}&attempt=${ID}&vfItem=VF-001`,
      async q => {
        if (q.params.itemId && holding) await itemHold;
        if (disposition !== 'retarget') return readItem(q);
        const selected = q.params.itemId === 'VF-002' ? detail('VF-002') : detail('VF-001');
        return ok(review({ rows: [row('VF-001'), row('VF-002')], selected: q.params.itemId ? selected : null }));
      },
      req => req.action === 'logLifecycle.itemDecide'
        ? { ...answer('ok'), data: { decisionVersion: 1 } }
        : answer('ok'),
      async () => { await lookup; return { rows: [issueRow] }; });
    await waitFor(() => expect(button('사람 등록 항목으로 토론')).toBeTruthy());
    act(() => button('사람 등록 항목으로 토론').click());
    setInput(field('새 항목 제목'), 'Synthetic draft title');
    setInput(field('기존 항목 번호'), 'VI-4');
    act(() => button('연결').click());
    await waitFor(() => expect(queries.some(q => q.endpoint === 'logLifecycle.validationIssues' && q.params.projectId === ID && q.params.limit === 100)).toBe(true));
    if (disposition === 'retired') {
      switchSession();
    } else if (disposition === 'retarget') {
      act(() => {
        window.history.pushState(null, '', `?v=1&request=${ID}&attempt=${ID}&vfItem=VF-002`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await waitFor(() => expect(document.querySelector('[data-vf-item="VF-002"]')).not.toBeNull());
    } else {
      holding = true;
      act(() => radio('확인').click());
      setInput(field('사유 (한 줄)'), 'Synthetic reproof trigger');
      act(() => button('결정 기록').click());
      await waitFor(() => expect(field('기존 항목 번호').closest('[hidden]')).not.toBeNull());
    }
    await act(async () => finishLookup());
    expect(actions.filter(action => action.action === 'logLifecycle.vfItemLinkIssue')).toEqual([]);
    await act(async () => revealItem());
    if (disposition === 'retarget') {
      act(() => button('사람 등록 항목으로 토론').click());
      expect(field('기존 항목 번호').value).toBe('');
      expect(field('새 항목 제목').value).toBe('');
    } else if (disposition === 'reproof') {
      await waitFor(() => expect(field('기존 항목 번호').closest('[hidden]')).toBeNull());
      expect(field('새 항목 제목').value).toBe('Synthetic draft title');
      expect(field('기존 항목 번호').value).toBe('VI-4');
      act(() => button('연결').click());
      await waitFor(() => expect(actions.at(-1)).toMatchObject({
        action: 'logLifecycle.vfItemLinkIssue', expectedVersion: 'unlinked', input: { requestId: ID, itemId: 'VF-001', issueId: ISSUE },
      }));
    }
  });

  it('missing local VI lookup does not refresh a submitted action', async () => {
    const { queries, actions } = mountRound(`&request=${ID}&attempt=${ID}&vfItem=VF-001`,
      readItem, () => answer('ok'), () => ({ rows: [] }));
    await waitFor(() => expect(button('사람 등록 항목으로 토론')).toBeTruthy());
    act(() => button('사람 등록 항목으로 토론').click());
    setInput(field('기존 항목 번호'), 'VI-42');
    const before = detailReads(queries);
    const beforeTable = tableReads(queries);
    act(() => button('연결').click());
    await waitFor(() => expect(document.body.textContent).toContain(missingReason));
    expect(field('기존 항목 번호').value).toBe('VI-42');
    expect(document.activeElement).toBe(field('기존 항목 번호'));
    expect(detailReads(queries)).toBe(before);
    expect(tableReads(queries)).toBe(beforeTable);
    expect(actions).toEqual([]);
  });

  it('lands focus on the new link in the narrow drawer and keeps it in view when the reader\'s place would scroll it away', async () => {
    // jsdom has no layout. The body scroll shows 400 px and has a room of 900 once the item shows; the new link sits at 100 in its content.
    const offsets = new Map<Element, number>();
    const isMain = (element: Element) => element.hasAttribute('data-detail-main-scroll');
    const visibleItem = (element: Element) => [...element.querySelectorAll('[data-detail-regions]')].some(grid => !grid.hasAttribute('hidden') && grid.textContent?.includes('로그 검증 근거'));
    const roomOf = (element: Element) => (isMain(element) && visibleItem(element) ? 900 : 0);
    const box = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 100, width: 100, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const mainScroll = () => document.querySelector<HTMLElement>('[data-detail-main-scroll]')!;
    const linkName = 'VI-4 합성 연결 후보 항목';
    vi.spyOn(HTMLElement.prototype, 'scrollTop', 'get').mockImplementation(function (this: HTMLElement) { const top = Math.min(offsets.get(this) ?? 0, roomOf(this)); offsets.set(this, top); return top; });
    vi.spyOn(HTMLElement.prototype, 'scrollTop', 'set').mockImplementation(function (this: HTMLElement, value: number) { offsets.set(this, Math.max(0, Math.min(value, roomOf(this)))); });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return isMain(this) ? 400 : 0; });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (isMain(this)) return box(0, 400);
      if (this.tagName === 'BUTTON' && this.textContent === linkName) return box(100 - mainScroll().scrollTop, 30);
      return box(0, 0);
    });
    let linked = false;
    mountRound(`&request=${ID}&attempt=${ID}&vfItem=VF-001`,
      q => ok(review({ rows: [row('VF-001')], selected: q.params.itemId ? detail('VF-001', linked ? { issueLink: 'visible', validationIssueId: ISSUE } : {}) : null })),
      () => { linked = true; return answer('ok'); },
      () => ({ rows: [issueRow] }));
    await waitFor(() => expect(button('사람 등록 항목으로 토론')).toBeTruthy());
    act(() => button('사람 등록 항목으로 토론').click());
    setInput(field('기존 항목 번호'), 'VI-4');
    // The reader is further down the body when they link.
    act(() => { mainScroll().scrollTop = 600; mainScroll().dispatchEvent(new Event('scroll')); });
    act(() => { button('연결').focus(); button('연결').click(); });

    await waitFor(() => expect(document.activeElement?.textContent).toBe(linkName));
    await waitFor(() => {
      const rect = button(linkName).getBoundingClientRect();
      expect(rect.bottom > 0 && rect.top < 400).toBe(true);
    });
    expect(mainScroll().scrollTop).toBe(100);
  });

  it('after a link answered conflict (someone linked first), the Round re-reads its issue table (recheck R2-2)', async () => {
    let linkedElsewhere = false;
    const { queries, actions } = mountRound(`&request=${ID}&attempt=${ID}&vfItem=VF-001`,
      q => ok(review({ rows: [row('VF-001')], selected: q.params.itemId ? detail('VF-001', linkedElsewhere ? { issueLink: 'visible', validationIssueId: ISSUE } : {}) : null })),
      () => { linkedElsewhere = true; return answer('conflict'); },
      () => ({ rows: [issueRow] }));
    await waitFor(() => expect(button('사람 등록 항목으로 토론')).toBeTruthy());
    act(() => button('사람 등록 항목으로 토론').click());
    setInput(field('기존 항목 번호'), 'VI-4');
    const before = tableReads(queries);
    act(() => button('연결').click());

    await waitFor(() => expect(button('VI-4 합성 연결 후보 항목')).toBeTruthy());
    expect(actions.map(a => a.action)).toEqual(['logLifecycle.vfItemLinkIssue']);
    await waitFor(() => expect(tableReads(queries)).toBeGreaterThan(before));
  });

  it('keeps a refused link local and leaves focus alone when a later legacy answer finds the link', async () => {
    const linkName = 'VI-4 합성 연결 후보 항목';
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    let linked = false;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const { queries, actions } = mountRound(`&request=${ID}&attempt=${ID}&vfItem=VF-001`,
      async q => {
        const itemId = q.params.itemId;
        if (linked && itemId) await held;
        return ok(review({ rows: [row('VF-001')], selected: itemId
          ? detail('VF-001', linked ? { issueLink: 'visible', validationIssueId: ISSUE } : {}) : null }));
      },
      req => {
        if (req.action === 'logLifecycle.vfItemLinkIssue') {
          return { ...answer('not_found'), outcome: 'invalid', fieldErrors: [{ path: ['expectedVersion'], code: 'already_linked' }] };
        }
        linked = true;
        return { ...answer('ok'), data: { decisionVersion: 1 }, version: null };
      },
      () => ({ rows: [issueRow] }));
    const itemReads = () => queries.filter(q => q.endpoint === 'logLifecycle.vfReviewItems' && q.params.itemId === 'VF-001').length;
    await waitFor(() => expect(button('사람 등록 항목으로 토론')).toBeTruthy());
    act(() => button('사람 등록 항목으로 토론').click());
    setInput(field('기존 항목 번호'), ISSUE);
    const before = itemReads();
    act(() => { button('연결').focus(); button('연결').click(); });
    await waitFor(() => {
      expect(actions.map(action => action.action)).toEqual(['logLifecycle.vfItemLinkIssue']);
      expect(button('연결').disabled).toBe(false);
    });
    expect(itemReads()).toBe(before);

    act(() => radio('확인').click());
    setInput(reasonInput(), '결정 사유');
    act(() => button('결정 기록').click());
    await waitFor(() => expect(itemReads()).toBeGreaterThan(before));
    expect(container.textContent).not.toContain(linkName);
    await act(async () => release());
    await waitFor(() => expect(button(linkName)).toBeTruthy());
    expect(focus.mock.contexts).not.toContain(button(linkName));
    expect(actions.map(action => action.action)).toEqual(['logLifecycle.vfItemLinkIssue', 'logLifecycle.itemDecide']);
  });

  it('after an ok whose re-read still reads the item unlinked, the link a later re-read draws does not take focus', async () => {
    let linked = false;
    const { queries } = mountRound(`&request=${ID}&attempt=${ID}&vfItem=VF-001`,
      q => ok(review({ rows: [row('VF-001')], selected: q.params.itemId ? detail('VF-001', linked ? { issueLink: 'visible', validationIssueId: ISSUE } : {}) : null })),
      req => req.action === 'logLifecycle.vfItemLinkIssue' ? answer('ok')
        : { outcome: 'ok', data: { decisionVersion: 1 }, version: null, fieldErrors: [], replayed: false, correlationId: 'c2' },
      () => ({ rows: [issueRow] }));
    const itemReads = () => queries.filter(q => q.endpoint === 'logLifecycle.vfReviewItems' && q.params.itemId === 'VF-001').length;
    /** The offer's toggle, once the detail shows it (not while the drawer keeps it hidden behind a re-read). */
    const shownOffer = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === '사람 등록 항목으로 토론' && !b.closest('[hidden]'));
    await waitFor(() => expect(shownOffer()).toBeTruthy());
    act(() => shownOffer()!.click());
    setInput(field('기존 항목 번호'), 'VI-4');
    const before = itemReads();
    act(() => { button('연결').focus(); button('연결').click(); });
    // The answer's re-read reads the item still unlinked (a lagging read): the closed offer shows again.
    await waitFor(() => {
      expect(itemReads()).toBeGreaterThan(before);
      expect(shownOffer()?.getAttribute('aria-expanded')).toBe('false');
    });

    // Someone else links the item; a decision re-reads it.
    linked = true;
    act(() => radio('확인').click());
    setInput(reasonInput(), '결정 사유');
    act(() => button('결정 기록').click());
    await waitFor(() => expect(button('VI-4 합성 연결 후보 항목')).toBeTruthy());
    expect(document.activeElement).not.toBe(button('VI-4 합성 연결 후보 항목'));
  });

  it('after a link answered conflict, the other person\'s link the re-read draws does not take focus', async () => {
    let linkedElsewhere = false;
    mountRound(`&request=${ID}&attempt=${ID}&vfItem=VF-001`,
      q => ok(review({ rows: [row('VF-001')], selected: q.params.itemId ? detail('VF-001', linkedElsewhere ? { issueLink: 'visible', validationIssueId: ISSUE } : {}) : null })),
      () => { linkedElsewhere = true; return answer('conflict'); },
      () => ({ rows: [issueRow] }));
    await waitFor(() => expect(button('사람 등록 항목으로 토론')).toBeTruthy());
    act(() => button('사람 등록 항목으로 토론').click());
    setInput(field('기존 항목 번호'), 'VI-4');
    act(() => { button('연결').focus(); button('연결').click(); });

    await waitFor(() => expect(button('VI-4 합성 연결 후보 항목')).toBeTruthy());
    expect(document.activeElement).not.toBe(button('VI-4 합성 연결 후보 항목'));
  });
});


const RULE_RESULT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const RULE_CODE = 'SNTL-D-RULE';
const RULE_TITLE = 'SNTL-D-EXPECTATION';
const ISSUE_TITLE = 'SNTL-D-ISSUE';
const DIAGNOSTIC_TITLE = 'Independent diagnostic body';
const diagnostic = {
  producer: 'fixture', itemKey: 'diagnostic', origin: 'rule', ruleResultId: RULE_RESULT, bodyState: 'live',
  title: DIAGNOSTIC_TITLE, evidenceCount: 0, tableCount: 0, rowCounts: [],
};
const labelAction = (name: 'ruleResults' | 'validationIssues') => defineAction({
  id: `fixture.refresh.${name}`, menuId: 'log-model-round', permission: 'platform:view',
  requiresScope: false, concurrency: 'none', inputKeys: {}, invalidates: [endpointNamed(name)],
});
const refreshRules = labelAction('ruleResults');
const refreshIssues = labelAction('validationIssues');
function LabelControls() {
  const rules = useMenuAction(refreshRules);
  const issues = useMenuAction(refreshIssues);
  const { setPage } = usePlatform();
  return <>
    <button type="button" onClick={() => void rules.run({})}>Refresh rules</button>
    <button type="button" onClick={() => void issues.run({})}>Refresh issues</button>
    <button type="button" onClick={() => setPage({ rulesPage: '2' })}>Next rules fixture</button>
    <button type="button" onClick={() => setPage({ attempt: OTHER_USER })}>Next attempt fixture</button>
    <button type="button" onClick={() => setPage({ view: 'vf-review', vfItem: 'VF-001' })}>Review fixture</button>
    <button type="button" onClick={() => setPage({ view: 'verify', vfItem: null })}>Results fixture</button>
    <button type="button" onClick={() => setPage({ view: 'diagnostics', vfItem: null, diagnosticRule: RULE_RESULT })}>Diagnostics fixture</button>
  </>;
}

const ruleAnswer = (code = RULE_CODE) => ok({ rows: [{
  id: RULE_RESULT, ruleId: code, result: 'FAIL', required: true, expected: RULE_TITLE, observed: null, evidence: [], hasExcerpt: false,
}], total: 51 });
const linkedItem = (q: MenuQuery<Record<string, unknown>>) =>
  ok(review({ rows: [row('VF-001')], selected: q.params.itemId ? detail('VF-001', {
    ruleResultIds: [RULE_RESULT], issueLink: 'visible', validationIssueId: ISSUE,
  }) : null }));

it('derives Round rule names for VF and Diagnostics from the current results page', async () => {
  let response: ApiResponse<never> | Promise<ApiResponse<never>> = ruleAnswer();
  const { queries } = mountRound(`&request=${ID}&attempt=${ID}&view=vf-review&vfItem=VF-001`, linkedItem,
    () => answer('ok'), () => ({ rows: [issueRow] }), {
      labelRead: q => {
        if (q.endpoint === 'logLifecycle.ruleResults') {
          if (q.params.page === 1 || q.params.attemptId !== ID) return ok({ rows: [], total: 51 });
          return response;
        }
        if (q.endpoint === 'logLifecycle.requestDetail') return ok({ ...request, attempts: [...request.attempts, { ...request.attempts[0], id: OTHER_USER, attemptNo: 2 }] });
        if (q.endpoint === 'logLifecycle.diagnostics') return ok({ access: 'granted', rows: [diagnostic], documents: [], total: 1 });
        if (q.endpoint === 'logLifecycle.diagnosticItem') return ok({ item: { ...diagnostic, explanation: DIAGNOSTIC_TITLE, evidenceRefs: [], tables: [] } });
        return undefined;
      },
    });
  const reads = () => queries.filter(q => q.endpoint === 'logLifecycle.ruleResults').length;
  await waitFor(() => expect(screen.getByRole('button', { name: /SNTL-D-RULE.*SNTL-D-EXPECTATION/ })).toBeVisible());
  expect(reads()).toBe(1);
  const diagnostics = () => fireEvent.click(screen.getByRole('button', { name: 'Diagnostics fixture' }));
  const vf = () => fireEvent.click(screen.getByRole('button', { name: 'Review fixture' }));
  diagnostics();
  await waitFor(() => expect(screen.getAllByTitle(RULE_CODE).some(node => !node.closest('[hidden]'))).toBe(true));
  await waitFor(() => expect(screen.getByTestId('diagnostic-detail-frame')).toHaveTextContent(DIAGNOSTIC_TITLE));
  expect(reads()).toBe(1);

  const held = deferred<ApiResponse<never>>();
  response = held.promise;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh rules' }));
  await waitFor(() => expect(reads()).toBe(2));
  expect(screen.getAllByTitle(RULE_RESULT).find(node => node.textContent?.includes('출처 규칙'))).toBeVisible();
  assertNoExposedSentinels([RULE_CODE, RULE_TITLE]);
  expect(screen.getByTestId('diagnostic-detail-frame')).toHaveTextContent(DIAGNOSTIC_TITLE);
  vf();
  await waitFor(() => expect(screen.getByRole('button', { name: '규칙 결과 열기' })).toBeEnabled());
  expect(reads()).toBe(2);
  held.resolve(errorResponse('error'));
  await waitFor(() => expect(screen.getByRole('button', { name: '규칙 결과 열기' })).toBeVisible());
  assertNoExposedSentinels([RULE_CODE, RULE_TITLE]);

  for (const next of [errorResponse('forbidden'), ok({ rows: [], total: 0 })]) {
    const count = reads();
    response = next;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh rules' }));
    await waitFor(() => expect(reads()).toBe(count + 1));
    assertNoExposedSentinels([RULE_CODE, RULE_TITLE]);
    expect(screen.getByRole('button', { name: '규칙 결과 열기' })).toBeEnabled();
  }
  response = ruleAnswer('SNTL-D-FRESH');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh rules' }));
  await waitFor(() => expect(screen.getByRole('button', { name: /SNTL-D-FRESH/ })).toBeVisible());
  expect(reads()).toBe(5);
  fireEvent.click(screen.getByRole('button', { name: 'Next rules fixture' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '규칙 결과 열기' })).toBeVisible());
  expect(reads()).toBe(6);
  fireEvent.click(screen.getByRole('button', { name: 'Next attempt fixture' }));
  await waitFor(() => expect(reads()).toBe(7));
  assertNoExposedSentinels(['SNTL-D-FRESH', RULE_TITLE]);
});

it('derives VF Issue names from the current Issue page', async () => {
  let response: ApiResponse<never> | Promise<ApiResponse<never>> = ok({ rows: [{ ...issueRow, title: ISSUE_TITLE }], nextCursor: 'next-issue-page' });
  const heldRound = deferred<ApiResponse<never>>();
  const { queries, openRound } = mountRound(`&request=${ID}&attempt=${ID}&view=vf-review&vfItem=VF-001`, q =>
    q.params.roundId === OTHER_USER
      ? ok(review({ rows: [row('VF-001', { roundId: OTHER_USER, requestId: OTHER_USER })], selected: q.params.itemId ? detail('VF-001', { roundId: OTHER_USER, requestId: OTHER_USER, issueLink: 'visible', validationIssueId: ISSUE }) : null }))
      : linkedItem(q),
    () => answer('ok'), () => undefined, {
      labelRead: q => {
        const nextRound = q.params.roundId === OTHER_USER;
        if (q.endpoint === 'logLifecycle.roundDetail' && nextRound) return ok({ ...round, id: OTHER_USER });
        const nextRequest = { ...request, id: OTHER_USER, roundId: OTHER_USER };
        if (q.endpoint === 'logLifecycle.requests' && nextRound) return ok({ rows: [nextRequest], total: 1 });
        if (q.endpoint === 'logLifecycle.requestDetail' && q.params.requestId === OTHER_USER) return ok(nextRequest);
        if (q.endpoint !== 'logLifecycle.validationIssues') return undefined;
        if (nextRound) return heldRound.promise;
        return q.params.cursor ? ok({ rows: [] }) : response;
      },
    });
  await waitFor(() => expect(screen.getByRole('button', { name: `VI-4 ${ISSUE_TITLE}` })).toBeEnabled());
  expect(tableReads(queries)).toBe(1);
  const genericLink = () => screen.getByRole('button', { name: '연결된 항목 열기' });
  const held = deferred<ApiResponse<never>>();
  response = held.promise;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh issues' }));
  await waitFor(() => expect(tableReads(queries)).toBe(2));
  expect(genericLink()).toBeEnabled();
  assertNoExposedSentinels(['VI-4', ISSUE_TITLE]);
  held.resolve(errorResponse('forbidden'));
  await waitFor(() => expect(genericLink()).toBeEnabled());
  assertNoExposedSentinels(['VI-4', ISSUE_TITLE]);

  response = ok({ rows: [] });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh issues' }));
  await waitFor(() => expect(tableReads(queries)).toBe(3));
  expect(genericLink()).toBeEnabled();
  response = ok({ rows: [{ ...issueRow, displayNo: 5, title: 'SNTL-D-NEW-ISSUE' }], nextCursor: 'next-issue-page' });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh issues' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'VI-5 SNTL-D-NEW-ISSUE' })).toBeEnabled());
  expect(tableReads(queries)).toBe(4);
  fireEvent.click(screen.getByRole('button', { name: 'Results fixture' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '다음' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: '다음' }));
  fireEvent.click(screen.getByRole('button', { name: 'Review fixture' }));
  await waitFor(() => expect(genericLink()).toBeEnabled());
  assertNoExposedSentinels(['VI-5', 'SNTL-D-NEW-ISSUE']);
  expect(tableReads(queries)).toBe(5);
  openRound(OTHER_USER, `&request=${OTHER_USER}&attempt=${ID}&view=vf-review&vfItem=VF-001`);
  await waitFor(() => expect(queries.filter(q => q.endpoint === 'logLifecycle.validationIssues' && q.params.roundId === OTHER_USER)).toHaveLength(1));
  assertNoExposedSentinels(['VI-5', 'SNTL-D-NEW-ISSUE']);
  await waitFor(() => expect(genericLink()).toBeEnabled());
  heldRound.resolve(ok({ rows: [{ ...issueRow, displayNo: 6, title: 'SNTL-D-NEXT-ROUND' }] }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'VI-6 SNTL-D-NEXT-ROUND' })).toBeEnabled());
  expect(tableReads(queries)).toBe(5);
  expect(queries.filter(q => q.endpoint === 'logLifecycle.validationIssues' && q.params.roundId === OTHER_USER)).toHaveLength(1);
});
