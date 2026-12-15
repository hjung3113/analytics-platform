import { cleanup, render as renderBase, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import type { GateDecision, LifecycleApi, Opinion, Project, ReadState, RequestRow, RoundDetail, ScreenProps } from '../contracts';
import { ActorName } from '../Discussion';
import { GatePanel } from '../GatePanel';
import { OpinionHistory } from '../Opinions';
import { RequestsScreen } from '../RequestsScreen';
import { VfReviewPanel } from '../VfReviewPanel';
import type { VfReview, VfRow } from '../VfReview.types';
import { fakeUi, protectedFixtures, ProjectScreen } from './presentation';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACTOR_ID = '11111111-1111-4111-8111-111111111111';
const DECIDER_ID = '22222222-2222-4222-8222-222222222222';
const BARE_UUID = '99999999-9999-4999-8999-999999999999';
const AT = '2026-11-08T12:00:00Z';

const INVALID_NAMES = [
  ['blank', ''],
  ['whitespace-only', '   '],
  ['own ID', ACTOR_ID],
  ['bare UUID', BARE_UUID],
] as const;

const ui = fakeUi({ timeline: () => null, trust: () => null, sourceView: undefined });

function renderHost(node: ReactNode, lang: 'ko' | 'en' = 'ko') {
  return renderBase(
    <MenuQueryHost navigate={vi.fn()} lang={lang}>
      {node}
    </MenuQueryHost>,
  );
}

function makeProps(
  data: Record<string, unknown> = {},
  extraApi: Partial<LifecycleApi> = {},
): ScreenProps {
  const api: LifecycleApi = {
    useRead: <T,>(name: string): ReadState<T> => ({
      status: 'done',
      data: (data[name] ?? null) as T | null,
      retry: vi.fn(),
    }),
    useAction: () => ({
      pending: false,
      run: vi.fn().mockResolvedValue({ outcome: 'ok', data: {}, fieldErrors: [], version: '2' }),
    }),
    ...extraApi,
  };
  return { api, ui, canProject: true, canRound: true, actorId: ID, setSelection: vi.fn() };
}

afterEach(cleanup);

describe('log-lifecycle people labels (#4085 rows 27 & 28)', () => {
  describe('Row 27 — ActorName fallback and host labels', () => {
    it('shows «이름 확인 불가» (ko) and «Name unavailable» (en) when useActorLabels is omitted', () => {
      const ko = renderHost(<ActorName api={makeProps().api} id={ACTOR_ID} />, 'ko');
      expect(ko.container.textContent).toBe('이름 확인 불가');
      expect(ko.container.textContent).not.toContain('11111111');
      ko.unmount();

      const en = renderHost(<ActorName api={makeProps().api} id={ACTOR_ID} />, 'en');
      expect(en.container.textContent).toBe('Name unavailable');
      expect(en.container.textContent).not.toContain('11111111');
    });

    it('shows «…» while pending and updates on late response, blocking unusable names', () => {
      const view = renderHost(
        <ActorName api={makeProps({}, { useActorLabels: () => (id) => (id === ACTOR_ID ? '…' : 'UNEXPECTED_ID') }).api} id={ACTOR_ID} />,
      );
      expect(view.container.textContent).toBe('…');

      view.rerender(
        <MenuQueryHost navigate={vi.fn()} lang="ko">
          <ActorName api={makeProps({}, { useActorLabels: () => (id) => (id === ACTOR_ID ? '김토론' : 'UNEXPECTED_ID') }).api} id={ACTOR_ID} />
        </MenuQueryHost>,
      );
      expect(view.container.textContent).toBe('김토론');

      view.rerender(
        <MenuQueryHost navigate={vi.fn()} lang="ko">
          <ActorName api={makeProps({}, { useActorLabels: () => (id) => (id === ACTOR_ID ? BARE_UUID : 'UNEXPECTED_ID') }).api} id={ACTOR_ID} />
        </MenuQueryHost>,
      );
      expect(view.container.textContent).toBe('이름 확인 불가');
      expect(view.container.textContent).not.toContain(BARE_UUID);
    });
  });

  describe('Row 28 — ProjectScreen header owner', () => {
    it.each(INVALID_NAMES)('replaces %s owner displayName with «이름 확인 불가»', (_kind, rawName) => {
      const project: Project = {
        id: ID,
        modelId: ID,
        model: { code: 'ETCH-300', name: '식각', vendorName: '설비사' },
        softwareId: null,
        stage: 'alpha',
        kind: 'new',
        owner: { id: ACTOR_ID, displayName: rawName },
        targetDate: null,
        nextStages: [],
        reopenTo: null,
        openRound: null,
        gateTarget: null,
        gate: { latest: null },
        version: '1',
      };
      const workspace = { project: { ...project, softwareLabel: null }, materials: { rows: [] }, rounds: [] };
      const { container } = renderHost(
        <ProjectScreen {...makeProps({ projectDetail: project, roundWorkspace: workspace })} projectId={ID} />,
      );
      const summary = screen.getByTestId('workspace-summary');
      expect(summary.textContent).toContain('이름 확인 불가');
      expect(container.textContent).not.toContain(BARE_UUID);
      expect(container.textContent).not.toContain(ACTOR_ID);
    });
  });

  describe('Row 28 — GatePanel decidedBy and riskAcceptedBy', () => {
    const makeRound = (decidedByName: string): RoundDetail => ({
      id: ID,
      projectId: ID,
      seq: 3,
      stage: 'alpha',
      status: 'open',
      version: '1',
      createdAt: AT,
      specPin: null,
      sampleManifestDigest: '',
      note: null,
      sampleSet: { sourceOwner: 'team', files: [] },
      gateDecisions: [
        {
          id: 'gd-1',
          decision: 'exception',
          targetStage: 'beta',
          reason: '예외 승인 사유',
          selfApproved: false,
          decidedBy: { id: DECIDER_ID, displayName: decidedByName },
          at: AT,
          exception: { scope: '이 차수 한정', riskAcceptedBy: ACTOR_ID },
          basis: {},
          basisSummary: { attemptCount: 0, decisiveVerdict: null, evidenceLinkCount: 0 },
        } satisfies GateDecision,
      ],
      gateAvailability: {
        targetStage: 'beta',
        projectVersion: '1',
        reasons: [],
        decisions: {
          approved: { allowed: true, reasons: [] },
          rejected: { allowed: true, reasons: [] },
          exception: { allowed: true, reasons: [] },
        },
        basis: {},
      },
    });

    it.each([
      ['blank', '', ''],
      ['whitespace-only', '   ', '   '],
      ['own ID', DECIDER_ID, ACTOR_ID],
      ['bare UUID', BARE_UUID, BARE_UUID],
    ] as const)('replaces %s decidedBy and unresolved riskAcceptedBy with «이름 확인 불가» while keeping title', (_kind, deciderRawName, riskRawName) => {
      const round = makeRound(deciderRawName);
      const { container } = renderHost(
        <GatePanel
          {...makeProps({}, { useActorNames: () => new Map([[ACTOR_ID, riskRawName]]) })}
          round={round}
        />,
      );
      expect(
        screen.getByText((_, el) => el?.tagName === 'P' && /^이름 확인 불가 · /.test(el.textContent ?? '')),
      ).toBeInTheDocument();
      expect(screen.getByText(/위험 수용자 이름 확인 불가/)).toHaveAttribute('title', ACTOR_ID);
      expect(container.textContent).not.toContain(DECIDER_ID);
      expect(container.textContent).not.toContain(ACTOR_ID);
      expect(container.textContent).not.toContain(BARE_UUID);
    });

    it('shows «…» for riskAcceptedBy while host useActorLabels is pending and updates on late response by ID', async () => {
      const round = makeRound('김결정');
      const user = userEvent.setup();
      const pendingById: Record<string, string> = { [ACTOR_ID]: '…', [ID]: '…' };
      const resolvedById: Record<string, string> = { [ACTOR_ID]: '박수용', [ID]: '최확인' };
      const view = renderHost(
        <GatePanel
          {...makeProps({}, { useActorLabels: () => (id) => pendingById[id] ?? 'UNEXPECTED_ID' })}
          round={round}
        />,
      );
      expect(screen.getByText(/위험 수용자 …/)).toHaveAttribute('title', ACTOR_ID);

      view.rerender(
        <MenuQueryHost navigate={vi.fn()} lang="ko">
          <GatePanel
            {...makeProps({}, { useActorLabels: () => (id) => resolvedById[id] ?? 'UNEXPECTED_ID' })}
            round={round}
          />
        </MenuQueryHost>,
      );
      expect(screen.getByText(/위험 수용자 박수용/)).toHaveAttribute('title', ACTOR_ID);

      // Confirmation dialog also resolves riskActor by its own ID without printing raw UUID.
      await user.click(screen.getByRole('radio', { name: '예외' }));
      await user.type(screen.getByRole('textbox', { name: '결정 사유 (한 줄)' }), '일정상 예외');
      await user.type(screen.getByRole('textbox', { name: '예외 범위' }), '이 차수 한정');
      await user.click(screen.getByRole('button', { name: 'Gate 결정 기록' }));
      expect(within(screen.getByRole('alertdialog')).getByText(/위험 수용자 최확인/)).toHaveAttribute('title', ID);
    });
  });

  describe('Row 28 — RequestsScreen requester', () => {
    it.each(INVALID_NAMES)('replaces %s requestedBy displayName with «이름 확인 불가»', (_kind, rawName) => {
      const row: RequestRow = {
        id: ID,
        roundId: ID,
        roundSeq: 1,
        projectId: ID,
        modelId: ID,
        modelCode: 'ETCH-300',
        softwareLabel: null,
        priority: 1,
        immediate: false,
        state: 'queued',
        attemptCount: 0,
        maxAttempts: 3,
        leaseExpiresAt: null,
        lastHeartbeatAt: null,
        requestedBy: { id: ACTOR_ID, displayName: rawName },
        createdAt: AT,
        endedAt: null,
        latestVerdict: null,
        version: '1',
      };
      const { container } = renderHost(
        <RequestsScreen {...protectedFixtures(makeProps({ requests: { rows: [row], total: 1 } }))} />,
      );
      expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
      expect(container.textContent).not.toContain(ACTOR_ID);
      expect(container.textContent).not.toContain(BARE_UUID);
    });
  });

  describe('Row 28 — Opinions author', () => {
    it.each(INVALID_NAMES)('replaces %s opinion author displayName with «이름 확인 불가»', (_kind, rawName) => {
      const opinion: Opinion = {
        id: 'op-1',
        itemKey: 'SYN-01',
        grade: { key: 'g1', label: '정상' },
        mark: null,
        at: AT,
        ruleResultId: null,
        note: '의견 내용',
        evidence: [],
        inputRevision: 'rev-1',
        producer: 'prod-1',
        author: { id: ACTOR_ID, displayName: rawName },
      };
      const { container } = renderHost(
        <OpinionHistory
          {...protectedFixtures(makeProps({ opinions: { rows: [opinion], total: 1 } }))}
          itemKey="SYN-01"
          attemptId="att-1"
          onClose={vi.fn()}
        />,
      );
      expect(screen.getByText('이름 확인 불가')).toBeInTheDocument();
      expect(container.textContent).not.toContain(ACTOR_ID);
      expect(container.textContent).not.toContain(BARE_UUID);
    });
  });

  describe('Row 28 — VfReviewPanel decidedBy actor', () => {
    const baseVfRow: Omit<VfRow, 'itemId' | 'currentDecision' | 'previousDecision'> = {
      roundId: ID,
      requestId: ID,
      attemptId: ID,
      itemKind: 'single',
      reviewKind: 'defect_candidate',
      projectId: ID,
      modelId: ID,
      modelCode: 'ETCH-300',
      softwareLabel: null,
      roundSeq: 1,
      reviewState: 'decidable',
      stale: false,
      pending: false,
      waitingReason: null,
      reasonReentryRequired: false,
      decisionVersion: 1,
      validationIssueId: null,
      confirmedDefect: false,
      staleReconfirmEligible: false,
      applyState: 'unapplied',
    };

    it.each(INVALID_NAMES)('replaces %s decision actor displayName with «이름 확인 불가» while keeping «—» when no decision exists', (_kind, rawName) => {
      const list: VfReview = {
        verdictRevision: 'rev-1',
        decisionSetDigest: null,
        counts: {
          all: 2,
          pending: 1,
          stale: 0,
          hold: 0,
          missing: 0,
        },
        selected: null,
        nextCursor: null,
        followups: {
          open: null,
          lastSuccessfulApply: null,
          history: [],
          hasMoreHistory: false,
          updateNeeded: false,
        },
        apply: { included: [], excluded: [], missingCount: 0 },
        canDecide: false,
        canRequestFollowup: false,
        rows: [
          {
            ...baseVfRow,
            itemId: 'item-decided',
            currentDecision: {
              decisionId: 'd-1',
              choice: 'confirm',
              actor: { id: ACTOR_ID, displayName: rawName },
              recordedAt: AT,
              version: 1,
            },
            previousDecision: null,
          },
          {
            ...baseVfRow,
            itemId: 'item-undecided',
            reviewState: 'decidable',
            pending: true,
            currentDecision: null,
            previousDecision: null,
          },
        ],
      };
      const writes = {
        reads: 0,
        postSave: null,
        followup: null,
        observeRead: vi.fn(),
        clearFollowup: vi.fn(),
        dismiss: vi.fn(),
        scanFound: vi.fn(),
        scanEmpty: vi.fn(),
        scanFailed: vi.fn(),
      } as unknown as Parameters<typeof VfReviewPanel>[0]['writes'];
      const { container } = renderHost(
        <VfReviewPanel
          api={makeProps({ vfReviewItems: list }).api}
          ui={ui}
          writes={writes}
          projectId={ID}
          target={{ roundId: ID, requestId: ID, attemptId: ID }}
          itemId=""
          roundSeq={1}
          roundOpen
          ruleLabels={{}}
          issueLabels={{}}
          drawerAvailable={false}
          onItem={vi.fn()}
          onOpenRule={vi.fn()}
          onOpenIssue={vi.fn()}
          onIssueChanged={vi.fn()}
          onAnswer={vi.fn()}
          onWithdraw={vi.fn()}
        />,
      );
      const [, decidedRow, undecidedRow] = screen.getAllByRole('row');
      if (!decidedRow || !undecidedRow) throw new Error('Expected two VF review rows');
      expect(within(decidedRow).getByText('이름 확인 불가')).toBeInTheDocument();
      const undecidedCells = within(undecidedRow).getAllByRole('cell');
      expect(undecidedCells[3]?.textContent).toBe('—');
      expect(container.textContent).not.toContain(ACTOR_ID);
      expect(container.textContent).not.toContain(BARE_UUID);
    });
  });
});
