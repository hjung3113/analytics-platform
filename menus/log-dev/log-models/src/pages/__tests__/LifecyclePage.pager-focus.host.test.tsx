// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cpu } from 'lucide-react';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { groupId, spaceId, type ApiResponse, type MenuQuery } from '@ap/contracts';
import type { Project, RequestDetail, RoundDetail } from '../../endpoints';
import { GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, PROJECT_MANAGE, ROUND_MANAGE } from '../../endpoints';
import { manifests } from '../../index';
import LifecyclePage from '../LifecyclePage';

vi.setConfig({ testTimeout: 30_000 });

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AT = '2026-11-07T00:00:00Z';
const project: Project = {
  id: ID, modelId: ID, model: { code: 'ETCH-300', name: '식각', vendorName: '설비사' },
  kind: 'new', stage: 'alpha', softwareId: null, owner: { id: ID, displayName: '김개발' },
  targetDate: null, nextStages: ['beta'], reopenTo: null, openRound: { id: ID, seq: 3 },
  version: '7', gateTarget: 'beta', gate: { latest: null },
};
const round: RoundDetail = {
  id: ID, projectId: ID, seq: 3, stage: 'alpha', status: 'open', version: '1', createdAt: AT,
  specPin: null, sampleManifestDigest: '', note: null, sampleSet: { sourceOwner: 'team', files: [] },
  gateDecisions: [],
  gateAvailability: {
    targetStage: 'beta', projectVersion: '7', reasons: [],
    decisions: {
      approved: { allowed: true, reasons: [] },
      rejected: { allowed: true, reasons: [] },
      exception: { allowed: true, reasons: [] },
    },
    basis: {},
  },
};
const requestDetail: RequestDetail = {
  id: ID, roundId: ID, roundSeq: 3, projectId: ID, modelId: ID, modelCode: 'ETCH-300',
  softwareLabel: null, priority: 1, immediate: false, state: 'succeeded', attemptCount: 1,
  maxAttempts: 3, leaseExpiresAt: null, lastHeartbeatAt: null,
  requestedBy: { id: ID, displayName: '김개발' }, createdAt: AT, endedAt: AT,
  latestVerdict: 'fail', version: '9', cancelReason: null,
  attempts: [{
    id: ID, attemptNo: 1, outcome: 'succeeded', workerActorId: ID, verdict: 'fail',
    manifestMatches: true, counts: { FAIL: 1, PASS: 0 }, requiredUnchecked: 0, ruleCount: 1,
    startedAt: AT, endedAt: AT, ruleSetRevision: 'r1', inputManifestDigest: '',
  }],
};
const ok = (data: unknown): ApiResponse<never> => ({
  outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture',
}) as ApiResponse<never>;
const serverError = (): ApiResponse<never> => ({
  outcome: 'error',
  data: null,
  error: { kind: 'server_error', message: 'server error', retryable: true },
  assessments: [],
  trust: null,
  correlationId: 'fixture',
}) as ApiResponse<never>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const registry = createRegistry({
  permissions: [PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK],
  spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '개발 모델 관리', en: 'Model development' }, homeMenuId: 'log-models' }],
  groups: [{ id: groupId('logModels'), label: { ko: '모델', en: 'Models' }, icon: Cpu, space: spaceId('logDev') }],
  menus: manifests,
});
function DetailHost() { const slot = useDetailPanelSlotHost(); return <aside ref={slot.ref} />; }

const issueRow = (id: string, title: string) => ({
  id, projectId: ID, firstRoundId: ID, title, state: 'open',
  assigneeActorId: null, occurrenceCount: 1, roundCount: 1, commentCount: 0,
  lastActivityAt: AT, createdAt: AT,
});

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

async function waitFor(assertion: () => void) {
  for (let i = 0; i < 60; i++) {
    await act(async () => { await settleQueries(); });
    try { assertion(); return; } catch (error) { if (i === 59) throw error; }
  }
}

function mountRound(
  onIssues: (q: MenuQuery<Record<string, unknown>>) => ApiResponse<never> | Promise<ApiResponse<never>>,
  options?: {
    url?: string;
    onQuery?: (q: MenuQuery<Record<string, unknown>>) => ApiResponse<never> | Promise<ApiResponse<never>> | undefined;
  },
) {
  const session = testSession(['platform:view', PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK], { user: { id: ID } });
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async q => {
      const custom = options?.onQuery?.(q as MenuQuery<Record<string, unknown>>);
      if (custom !== undefined) return custom;
      if (q.endpoint === 'logLifecycle.projectDetail') return ok(project);
      if (q.endpoint === 'logLifecycle.roundDetail') return ok(round);
      if (q.endpoint === 'logLifecycle.requests') return ok({ rows: [requestDetail], total: 1 });
      if (q.endpoint === 'logLifecycle.requestDetail') return ok(requestDetail);
      if (q.endpoint === 'logLifecycle.ruleResults') return ok({ rows: [], total: 0 });
      if (q.endpoint === 'logLifecycle.validationIssues') return onIssues(q as MenuQuery<Record<string, unknown>>);
      return ok(null);
    },
  });
  window.history.replaceState(null, '', options?.url ?? `/logDev/log-model-round/${ID}/${ID}?v=1`);
  act(() => root.render(
    <I18nProvider>
      <PlatformProvider registry={registry} adapter={adapter}>
        <DetailPanelSlotProvider>
          <LifecyclePage params={{ projectId: ID, roundId: ID }} />
          <DetailHost />
        </DetailPanelSlotProvider>
      </PlatformProvider>
    </I18nProvider>,
  ));
}

describe('LifecyclePage real MetadataTable pager focus (#4819)', () => {
  it('keeps focus on 다음 in the issue table while the next page loads and after it settles', async () => {
    const page2 = deferred<ApiResponse<never>>();
    mountRound(q => {
      if (q.params.cursor === 'page-2') return page2.promise;
      return ok({ rows: [issueRow('issue-1', '첫째 항목')], nextCursor: 'page-2' });
    });

    const issuesRegion = () => {
      const region = container.querySelector<HTMLElement>('[role="region"][aria-label="사람 등록 항목"]');
      if (!region) throw new Error('Missing issues region');
      return region;
    };
    await waitFor(() => expect(issuesRegion().textContent).toContain('첫째 항목'));

    const user = userEvent.setup();
    const nextButton = within(issuesRegion()).getByRole('button', { name: '다음' });
    act(() => nextButton.focus());
    expect(document.activeElement).toBe(nextButton);

    await user.keyboard('{Enter}');
    await waitFor(() => expect(issuesRegion().textContent).not.toContain('첫째 항목'));

    // Real MetadataTable must keep pagination mounted while loading, with summary withheld.
    expect(nextButton).toBeInTheDocument();
    expect(document.activeElement).toBe(nextButton);
    expect(nextButton).toHaveAttribute('aria-disabled', 'true');
    expect(nextButton).not.toBeDisabled();
    expect(issuesRegion().textContent).not.toContain('사람 등록 항목 집계 불가');

    page2.resolve(ok({ rows: [issueRow('issue-2', '둘째 항목')], nextCursor: null }));
    await waitFor(() => expect(issuesRegion().textContent).toContain('둘째 항목'));
    expect(document.activeElement).toBe(nextButton);
  });

  it('removes the issue table on failed next page, announces error once, and focuses the issues region (#4819)', async () => {
    mountRound(q => {
      if (q.params.cursor === 'page-2') return serverError();
      return ok({ rows: [issueRow('issue-1', '첫째 항목')], nextCursor: 'page-2' });
    });

    const issuesRegion = () => {
      const region = container.querySelector<HTMLElement>('[role="region"][aria-label="사람 등록 항목"]');
      if (!region) throw new Error('Missing issues region');
      return region;
    };
    await waitFor(() => expect(issuesRegion().textContent).toContain('첫째 항목'));

    const user = userEvent.setup();
    const nextButton = within(issuesRegion()).getByRole('button', { name: '다음' });
    act(() => nextButton.focus());
    await user.keyboard('{Enter}');

    await waitFor(() => expect(issuesRegion().textContent).toContain('다음 페이지를 읽지 못했습니다.'));
    expect(within(issuesRegion()).queryByRole('table')).toBeNull();
    expect(within(issuesRegion()).getAllByText(/다음 페이지를 읽지 못했습니다\./)).toHaveLength(1);
    expect(issuesRegion().textContent).not.toContain('표시할 데이터가 없습니다');
    expect(issuesRegion().textContent).not.toContain('첫째 항목');
    await waitFor(() => expect(document.activeElement).toBe(issuesRegion()));

    // Activating «처음부터 다시 보기» removes the restart button and lands focus on the issues region.
    const restart = within(issuesRegion()).getByRole('button', { name: '처음부터 다시 보기' });
    act(() => restart.focus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(issuesRegion().textContent).toContain('첫째 항목'));
    await waitFor(() => expect(document.activeElement).toBe(issuesRegion()));
  });

  it('focuses the issues region when returning from page two to page one without a pager (#4819-R)', async () => {
    let page1Calls = 0;
    mountRound(q => {
      if (q.params.cursor === 'page-2') return ok({ rows: [issueRow('issue-2', '둘째 항목')], nextCursor: null });
      page1Calls += 1;
      // First load has page 2; returning to page 1 settles with no nextCursor so the pager disappears.
      return ok({ rows: [issueRow('issue-1', '첫째 항목')], nextCursor: page1Calls === 1 ? 'page-2' : null });
    });

    const issuesRegion = () => {
      const region = container.querySelector<HTMLElement>('[role="region"][aria-label="사람 등록 항목"]');
      if (!region) throw new Error('Missing issues region');
      return region;
    };
    await waitFor(() => expect(issuesRegion().textContent).toContain('첫째 항목'));

    const user = userEvent.setup();
    await user.click(within(issuesRegion()).getByRole('button', { name: '다음' }));
    await waitFor(() => expect(issuesRegion().textContent).toContain('둘째 항목'));

    const prevButton = within(issuesRegion()).getByRole('button', { name: '이전' });
    act(() => prevButton.focus());
    await user.keyboard('{Enter}');

    await waitFor(() => expect(within(issuesRegion()).queryByRole('button', { name: '이전' })).toBeNull());
    expect(issuesRegion().textContent).toContain('첫째 항목');
    await waitFor(() => expect(document.activeElement).toBe(issuesRegion()));
  });

  it('focuses the issues region when a write invalidation reloads page one and removes the pager (#4819-R)', async () => {
    let invalidated = false;
    mountRound(q => {
      if (!invalidated && q.params.cursor === 'page-2') return ok({ rows: [issueRow('issue-2', '둘째 항목')], nextCursor: null });
      if (!invalidated) return ok({ rows: [issueRow('issue-1', '첫째 항목')], nextCursor: 'page-2' });
      return ok({ rows: [issueRow('issue-1', '첫째 항목')], nextCursor: null });
    });

    const issuesRegion = () => {
      const region = container.querySelector<HTMLElement>('[role="region"][aria-label="사람 등록 항목"]');
      if (!region) throw new Error('Missing issues region');
      return region;
    };
    await waitFor(() => expect(issuesRegion().textContent).toContain('첫째 항목'));

    const user = userEvent.setup();
    await user.click(within(issuesRegion()).getByRole('button', { name: '다음' }));
    await waitFor(() => expect(issuesRegion().textContent).toContain('둘째 항목'));

    const prevButton = within(issuesRegion()).getByRole('button', { name: '이전' });
    act(() => prevButton.focus());
    expect(document.activeElement).toBe(prevButton);

    // Simulate a write completing that invalidates validationIssues and drops page 2.
    invalidated = true;
    await user.keyboard('{Enter}');
    await waitFor(() => expect(within(issuesRegion()).queryByRole('button', { name: '이전' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(issuesRegion()));
  });

  it('draws no table and focuses the diagnostic list region when a diagnostic page read fails (#4819)', async () => {
    const diagRow = {
      producer: 'synthetic-validator',
      itemKey: 'synthetic-timing',
      origin: 'rule',
      ruleResultId: ID,
      title: '이벤트 간격 차이',
      bodyState: 'live',
      tableCount: 1,
      rowCounts: [1],
      evidenceCount: 0,
    };
    mountRound(
      () => ok({ rows: [], nextCursor: null }),
      {
        url: `/logDev/log-model-round/${ID}/${ID}?v=1&view=diagnostics`,
        onQuery: q => {
          if (q.endpoint === 'logLifecycle.diagnostics') {
            if (q.params.page === 1) return serverError();
            return ok({ access: 'allowed', documents: ['doc-1'], rows: [diagRow], total: 30 });
          }
          if (q.endpoint === 'logLifecycle.diagnosticItem') {
            return ok({
              item: {
                producer: 'synthetic-validator',
                itemKey: 'synthetic-timing',
                origin: 'rule',
                ruleResultId: ID,
                title: '이벤트 간격 차이',
                bodyState: 'live',
                explanation: null,
                tables: [],
                evidenceRefs: [],
              },
            });
          }
          return undefined;
        },
      },
    );

    const listRegion = () => {
      const el = container.querySelector<HTMLElement>('[role="region"][aria-label="진단 목록"]');
      if (!el) throw new Error('Missing diagnostic list region');
      return el;
    };
    await waitFor(() => expect(listRegion().textContent).toContain('이벤트 간격 차이'));

    const user = userEvent.setup();
    const nextButton = within(listRegion()).getByRole('button', { name: '다음' });
    act(() => nextButton.focus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(listRegion().textContent).toContain('데이터를 불러오지 못했습니다'));
    expect(within(listRegion()).queryByRole('table')).toBeNull();
    expect(listRegion().textContent).not.toContain('0건');
    expect(listRegion().textContent).not.toContain('이벤트 간격 차이');
    await waitFor(() => expect(document.activeElement).toBe(listRegion()));
  });
});
