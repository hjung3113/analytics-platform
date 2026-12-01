import { useRef, useState, type ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project, ReadState, RoundDetail, ScreenProps, WriteResult } from '../contracts';
import { RoundFrame } from '../RoundScreen';
import { clearAllVfDrafts } from '../VfReviewDrafts';
import type { VfBinding, VfChoice, VfDetail, VfReview, VfRow } from '../VfReview.types';
import { fakeUi } from './presentation';

const project = { id: 'project', model: { code: 'SYN-300' } } as Project;
const round = {
  id: 'round', projectId: 'project', seq: 3, status: 'open', gateDecisions: [],
  sampleSet: { files: [] }, gateAvailability: {
    projectVersion: '1', targetStage: null, reasons: [], basis: null,
    decisions: { approved: { allowed: false, reasons: [] }, rejected: { allowed: false, reasons: [] }, exception: { allowed: false, reasons: [] } },
  },
} as unknown as RoundDetail;
const attempt = { id: 'attempt', attemptNo: 1, outcome: 'succeeded', counts: {}, manifestMatches: true };
const request = { id: 'request', roundId: round.id, attempts: [attempt] };
const bindingV1: VfBinding = {
  verdictRevision: 'revision-1', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
  membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64),
};
const bindingV2: VfBinding = {
  verdictRevision: 'revision-2', snapshotDigest: '1'.repeat(64), claimDigest: '2'.repeat(64),
  membershipDigest: '3'.repeat(64), evidenceDigest: '4'.repeat(64), ruleDigest: '5'.repeat(64),
};
const decision = (choice: VfChoice, actorName: string, version: number, id = `dec-${version}`) => ({
  decisionId: id, choice, actor: { id: 'other-actor', displayName: actorName }, recordedAt: '2026-12-01T00:20:00Z', version,
});
function makeRow(itemId: string, overrides: Partial<VfRow> = {}): VfRow {
  return {
    roundId: round.id, requestId: request.id, attemptId: attempt.id, projectId: project.id,
    modelId: 'model-1', modelCode: 'SYN-300', softwareLabel: '1.0', roundSeq: 3,
    itemId, itemKind: 'single', reviewKind: 'defect_candidate', reviewState: 'decidable',
    stale: false, pending: true, waitingReason: 'undecided',
    currentDecision: null, previousDecision: null, decisionVersion: 0, validationIssueId: null,
    confirmedDefect: false, staleReconfirmEligible: false, applyState: 'unapplied',
    ...overrides,
  };
}
function makeDetail(itemId: string, overrides: Partial<VfDetail> = {}): VfDetail {
  return {
    ...makeRow(itemId, overrides),
    binding: bindingV1, reason: null, evidenceRefs: [], ruleResultIds: ['rule-1'],
    checkIds: [itemId], memberCount: 1, decisions: [], hasMoreDecisions: false,
    ...overrides,
  };
}
function makeReview(overrides: Partial<VfReview> = {}): VfReview {
  return {
    verdictRevision: 'revision-1', decisionSetDigest: 'f'.repeat(64),
    counts: { all: 3, pending: 2, stale: 0, hold: 1, missing: 0 },
    rows: [makeRow('VF-002'), makeRow('VF-003', { reviewState: 'hold', pending: false, waitingReason: null }), makeRow('VF-005')],
    selected: null, nextCursor: null,
    followups: { open: null, lastSuccessfulApply: null, history: [], hasMoreHistory: false, updateNeeded: false },
    apply: { included: [], excluded: [], missingCount: 0 },
    canDecide: true, canRequestFollowup: true,
    ...overrides,
  };
}

type ReadAnswer = { status: 'done' | 'error' | 'loading'; data: unknown; denied?: boolean; code?: string };
const done = (data: unknown): ReadAnswer => ({ status: 'done', data });
const okWrite = (data: Record<string, unknown> = {}): WriteResult => ({ outcome: 'ok', data, version: null, fieldErrors: [] });
const invalidWrite = (path: string, code: string): WriteResult => ({ outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: [path], code }] });

type HarnessOptions = {
  initial?: Record<string, string>;
  read: (params: Record<string, unknown>) => ReadAnswer;
  write?: (input: Record<string, unknown>, options?: { expectedVersion?: string }) => Promise<WriteResult>;
  sessionGeneration?: string;
  workspaceId?: string;
  QueueReturnLink?: (p: { children: ReactNode }) => ReactNode;
};

function setup(options: HarnessOptions) {
  const vfRead = vi.fn(options.read);
  const itemDecide = vi.fn(options.write ?? (async () => okWrite()));
  const ui = fakeUi();
  let setSessionGen: ((value: string) => void) | undefined;
  let forceRerender: (() => void) | undefined;
  function Host() {
    const [state, setState] = useState<Record<string, string>>(options.initial ?? { request: request.id, attempt: attempt.id, vfItem: 'VF-002' });
    const [sessionGeneration, setGen] = useState(options.sessionGeneration ?? 'gen-1');
    const [, setTick] = useState(0);
    setSessionGen = setGen;
    forceRerender = () => setTick(n => n + 1);
    const props: ScreenProps = {
      ui, state, actorId: 'actor-1', sessionGeneration, workspaceId: options.workspaceId ?? 'ws-1',
      ...(options.QueueReturnLink ? { QueueReturnLink: options.QueueReturnLink } : {}),
      canProject: false, canRound: false, canGate: true, setSelection: vi.fn(),
      setState: patch => setState(old => Object.fromEntries(Object.entries({ ...old, ...patch }).filter((entry): entry is [string, string] => entry[1] !== undefined))),
      api: {
        useRead: <T,>(name: string, params: Record<string, unknown>, enabled = true): ReadState<T> => {
          const values: Record<string, unknown> = { roundDetail: round, requests: { rows: [request], total: 1 }, requestDetail: request, ruleResults: { rows: [], total: 0 }, validationIssues: { rows: [] } };
          // Per-instance memoization matching LifecyclePage's protected `usePlatformQuery`: a same-instance re-render does not re-fetch unless params change or the reader remounts.
          const key = enabled && name === 'vfReviewItems' ? JSON.stringify(params) : null;
          const cached = useRef<{ key: string | null; result: ReadAnswer } | null>(null);
          if (key === null) {
            cached.current = null;
            const fallback = done(values[name] ?? null);
            return { ...fallback, data: fallback.data as T | null, retry: vi.fn() };
          }
          if (!cached.current || cached.current.key !== key) {
            cached.current = { key, result: vfRead(params) };
          }
          return { ...cached.current.result, data: cached.current.result.data as T | null, retry: vi.fn() };
        },
        useAction: (name: string) => ({
          pending: false,
          run: name === 'itemDecide' ? itemDecide : vi.fn(async () => okWrite()),
        }),
      },
    };
    return <RoundFrame {...props} roundId={round.id} projectId={project.id} projectQuery={{ status: 'done', data: project, retry: vi.fn() }} />;
  }
  const rendered = render(<Host />);
  return { ...rendered, vfRead, itemDecide, setSessionGen: (v: string) => setSessionGen?.(v), rerender: () => forceRerender?.() };
}

const drawer = () => within(screen.getByRole('dialog', { name: 'VF 항목 상세' }));
const tab = (name: string | RegExp) => screen.getByRole('tab', { name });
const panel = () => within(screen.getByRole('tabpanel', { name: /VF 검토 항목/ }));

afterEach(() => {
  cleanup();
  clearAllVfDrafts();
});

describe('VF item decisions (#3426 part b)', () => {
  it('requires a choice and one-line reason before calling itemDecide, and displays choice help text', () => {
    const detail = makeDetail('VF-002');
    const { itemDecide } = setup({
      sessionGeneration: 'gen-reason',
      read: params => done(makeReview({ selected: params.itemId ? detail : null })),
    });
    const d = drawer();
    expect(d.getByText('결함이 맞음(결함 큐에 표시)')).toBeVisible();
    expect(d.getByText('결함 아님')).toBeVisible();
    expect(d.getByText('판단하지 않고 닫음')).toBeVisible();

    // Submit with neither choice nor reason.
    fireEvent.click(d.getByRole('button', { name: '결정 기록' }));
    expect(d.getByText('결정을 선택해 주세요.')).toBeVisible();
    expect(d.getByText('결정 사유를 입력해 주세요.')).toBeVisible();
    expect(itemDecide).not.toHaveBeenCalled();

    // Pick a choice, leave reason blank/whitespace.
    fireEvent.click(d.getByRole('radio', { name: '확인' }));
    fireEvent.change(d.getByLabelText(/사유 \(한 줄\)/), { target: { value: '   ' } });
    fireEvent.click(d.getByRole('button', { name: '결정 기록' }));
    expect(d.getByText('결정 사유를 입력해 주세요.')).toBeVisible();
    expect(itemDecide).not.toHaveBeenCalled();
  });

  it('hides decide form and edit buttons when canDecide is false, and on hold/missing items', () => {
    const pendingDetail = makeDetail('VF-002');
    const { unmount } = setup({
      sessionGeneration: 'gen-no-decide-1',
      read: params => done(makeReview({ canDecide: false, selected: params.itemId ? pendingDetail : null })),
    });
    expect(drawer().queryByRole('button', { name: '결정 기록' })).toBeNull();
    expect(drawer().queryByRole('button', { name: '결정 바꾸기' })).toBeNull();
    expect(drawer().queryByRole('radio', { name: '확인' })).toBeNull();
    unmount();

    const decidedDetail = makeDetail('VF-001', {
      pending: false, waitingReason: null, decisionVersion: 1,
      currentDecision: decision('confirm', '검토자 A', 1), reason: '기존 사유',
    });
    const r2 = setup({
      sessionGeneration: 'gen-no-decide-2',
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-001' },
      read: params => done(makeReview({ canDecide: false, selected: params.itemId ? decidedDetail : null })),
    });
    expect(drawer().queryByRole('button', { name: '결정 바꾸기' })).toBeNull();
    expect(drawer().queryByRole('button', { name: '결정 기록' })).toBeNull();
    r2.unmount();

    const holdDetail = makeDetail('VF-003', { reviewState: 'hold', pending: false, waitingReason: null, holdReasonCode: 'format_evidence_insufficient' });
    setup({
      sessionGeneration: 'gen-no-decide-3',
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-003' },
      read: params => done(makeReview({ canDecide: true, selected: params.itemId ? holdDetail : null })),
    });
    expect(drawer().getByText(/format_evidence_insufficient.*지금은 결정할 수 없습니다\. VF 재병합 뒤 다시 판단할 수 있습니다\./)).toBeVisible();
    expect(drawer().queryByRole('button', { name: '결정 기록' })).toBeNull();
  });

  it('shows summary first for an existing valid decision and opens the form on 결정 바꾸기', () => {
    const decidedDetail = makeDetail('VF-001', {
      pending: false, waitingReason: null, decisionVersion: 1,
      currentDecision: decision('confirm', '검토자 A', 1), reason: '기존 확인 사유',
    });
    setup({
      sessionGeneration: 'gen-edit',
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-001' },
      read: params => done(makeReview({ selected: params.itemId ? decidedDetail : null })),
    });
    expect(drawer().getByText('기존 확인 사유')).toBeVisible();
    expect(drawer().queryByRole('button', { name: '결정 기록' })).toBeNull();
    fireEvent.click(drawer().getByRole('button', { name: '결정 바꾸기' }));
    expect(drawer().getByRole('button', { name: '결정 기록' })).toBeVisible();
  });

  it('submits itemDecide with all binding digests and expectedVersion from the read (concurrency none)', async () => {
    const detail = makeDetail('VF-004', {
      stale: true, pending: true, waitingReason: 'binding_changed', decisionVersion: 2,
      previousDecision: decision('reject', '검토자 A', 2), reason: '이전 거절',
    });
    const { itemDecide } = setup({
      sessionGeneration: 'gen-submit',
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-004' },
      read: params => done(makeReview({ rows: [], counts: { all: 1, pending: 0, stale: 0, hold: 0, missing: 0 }, selected: params.itemId ? detail : null })),
    });
    fireEvent.click(drawer().getByRole('radio', { name: '확인' }));
    fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: '  명세와 순서가 다릅니다.  ' } });
    fireEvent.click(drawer().getByRole('button', { name: '결정 기록' }));
    await waitFor(() => expect(itemDecide).toHaveBeenCalledTimes(1));
    expect(itemDecide).toHaveBeenCalledWith({
      requestId: request.id,
      itemId: 'VF-004',
      ...bindingV1,
      expectedVersion: 2,
      choice: 'confirm',
      reason: '명세와 순서가 다릅니다.',
    });
  });

  it.each([
    {
      label: 'supersedes_mismatch',
      response: invalidWrite('expectedVersion', 'supersedes_mismatch'),
      refreshed: () => makeDetail('VF-002', {
        pending: false, waitingReason: null, decisionVersion: 1,
        currentDecision: decision('reject', '박검토', 1), reason: '먼저 거절함',
      }),
      expectedMessage: /박검토가 먼저 ‘거절’로 결정했습니다\./,
      canReRecord: true,
      expectedFreshVersion: 1,
      expectedFreshBinding: bindingV1,
    },
    {
      label: 'binding_stale',
      response: invalidWrite('verdictRevision', 'binding_stale'),
      refreshed: () => makeDetail('VF-002', { binding: bindingV2, decisionVersion: 1 }),
      expectedMessage: /항목 근거가 바뀌어/,
      canReRecord: true,
      expectedFreshVersion: 1,
      expectedFreshBinding: bindingV2,
    },
    {
      label: 'decision_id_reused (handler invalid)',
      response: invalidWrite('idempotencyKey', 'decision_id_reused'),
      refreshed: () => makeDetail('VF-002', { decisionVersion: 1, currentDecision: decision('confirm', '김검토', 1), pending: false, reason: '이미 처리됨' }),
      expectedMessage: /같은 요청 식별자/,
      canReRecord: true,
      expectedFreshVersion: 1,
      expectedFreshBinding: bindingV1,
    },
    {
      label: 'decision_id_reused (port error/idempotency_key_reuse)',
      response: { outcome: 'error', data: null, version: null, message: 'idempotency_key_reuse', fieldErrors: [{ path: ['idempotencyKey'], code: 'idempotency_key_reuse' }] } as WriteResult,
      refreshed: () => makeDetail('VF-002', { decisionVersion: 1 }),
      expectedMessage: /같은 요청 식별자/,
      canReRecord: true,
      expectedFreshVersion: 1,
      expectedFreshBinding: bindingV1,
    },
    {
      label: 'item_not_decidable',
      response: invalidWrite('itemId', 'item_not_decidable'),
      refreshed: () => makeDetail('VF-002', { reviewState: 'hold', pending: false, waitingReason: null, holdReasonCode: 'hold_after_remerge' }),
      expectedMessage: /현재 상태에서는 이 항목을 결정할 수 없습니다\./,
      canReRecord: false,
      expectedFreshVersion: 0,
      expectedFreshBinding: bindingV1,
    },
  ])('handles conflict $label with explicit re-read, keeps draft, and re-records with fresh version/binding when decidable', async ({
    label, response, refreshed, expectedMessage, canReRecord, expectedFreshVersion, expectedFreshBinding,
  }) => {
    let phase: 'initial' | 'refreshed' = 'initial';
    let calls = 0;
    const initialDetail = makeDetail('VF-002', { decisionVersion: 0, binding: bindingV1 });
    const { vfRead, itemDecide } = setup({
      sessionGeneration: `gen-conflict-${label}`,
      read: params => {
        const current = phase === 'initial' ? initialDetail : refreshed();
        return done(makeReview({ rows: [current], selected: params.itemId ? current : null }));
      },
      write: async () => {
        calls++;
        if (calls === 1) {
          phase = 'refreshed';
          return response;
        }
        return okWrite({ decisionVersion: expectedFreshVersion + 1 });
      },
    });
    const readsBefore = vfRead.mock.calls.filter(([p]) => p.itemId === 'VF-002').length;

    fireEvent.click(drawer().getByRole('radio', { name: '확인' }));
    fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: '내 확인 사유' } });
    fireEvent.click(drawer().getByRole('button', { name: '결정 기록' }));

    await waitFor(() => expect(drawer().getByText(expectedMessage)).toBeVisible());
    // Explicit re-read happened after the conflict.
    const readsAfter = vfRead.mock.calls.filter(([p]) => p.itemId === 'VF-002').length;
    expect(readsAfter).toBeGreaterThan(readsBefore);
    // User's draft is preserved alongside the conflict message.
    expect(drawer().getByText(/내가 고른 결정 확인 · 사유 내 확인 사유/)).toBeVisible();

    if (canReRecord) {
      fireEvent.click(drawer().getByRole('button', { name: '내 결정으로 다시 기록' }));
      await waitFor(() => expect(itemDecide).toHaveBeenCalledTimes(2));
      expect(itemDecide).toHaveBeenLastCalledWith(expect.objectContaining({
        itemId: 'VF-002',
        ...expectedFreshBinding,
        expectedVersion: expectedFreshVersion,
        choice: 'confirm',
        reason: '내 확인 사유',
      }));
    } else {
      expect(drawer().queryByRole('button', { name: '내 결정으로 다시 기록' })).toBeNull();
      fireEvent.click(drawer().getByRole('button', { name: '취소' }));
      expect(drawer().queryByText(/내가 고른 결정/)).toBeNull();
    }
  });

  it('retains draft across tab switch, rule drawer round-trip and reopen, and drops it on forbidden or session change', async () => {
    let denied = false;
    const detail = makeDetail('VF-002');
    const storageBefore = window.localStorage.length;
    const { setSessionGen, rerender } = setup({
      sessionGeneration: 'gen-draft-1',
      read: params => denied
        ? { status: 'error', denied: true, data: null }
        : done(makeReview({ rows: [detail], selected: params.itemId ? detail : null })),
    });

    fireEvent.click(drawer().getByRole('radio', { name: '거절' }));
    fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: '탭 전환 후 유지될 초안' } });
    // Draft is never written to localStorage.
    expect(window.localStorage.length).toBe(storageBefore);

    // Round-trip via rule link -> switches to 결과·결함 tab, closes VF drawer.
    fireEvent.click(drawer().getByRole('button', { name: 'rule-1 열기' }));
    expect(tab('결과·결함')).toHaveAttribute('aria-selected', 'true');
    // Return to VF tab and reopen VF-002.
    fireEvent.mouseDown(tab(/VF 검토 항목/), { button: 0 });
    fireEvent.click(panel().getByRole('button', { name: 'VF-002' }));
    expect(drawer().getByRole('radio', { name: '거절' })).toHaveAttribute('aria-checked', 'true');
    expect(drawer().getByLabelText(/사유 \(한 줄\)/)).toHaveValue('탭 전환 후 유지될 초안');

    // Close and reopen drawer: still retained.
    fireEvent.click(drawer().getByRole('button', { name: '상세 닫기' }));
    fireEvent.click(panel().getByRole('button', { name: 'VF-002' }));
    expect(drawer().getByLabelText(/사유 \(한 줄\)/)).toHaveValue('탭 전환 후 유지될 초안');

    // Forbidden read clears the draft.
    denied = true;
    fireEvent.click(drawer().getByRole('button', { name: '상세 닫기' }));
    fireEvent.click(panel().getByRole('button', { name: 'VF-002' }));
    await waitFor(() => expect(panel().getByText(/읽기 권한이 없습니다/)).toBeVisible());

    // Recover access and reopen VF-002: draft was dropped.
    denied = false;
    fireEvent.click(panel().getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(panel().getByRole('button', { name: 'VF-002' })).toBeVisible());
    fireEvent.click(panel().getByRole('button', { name: 'VF-002' }));
    expect(drawer().getByLabelText(/사유 \(한 줄\)/)).toHaveValue('');

    // Type a new draft, then change sessionGeneration: draft must drop.
    fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: '세션 바뀌면 폐기' } });
    expect(drawer().getByLabelText(/사유 \(한 줄\)/)).toHaveValue('세션 바뀌면 폐기');
    setSessionGen('gen-draft-2');
    rerender();
    await waitFor(() => expect(drawer().getByLabelText(/사유 \(한 줄\)/)).toHaveValue(''));
  });

  it('opens the next pending item after save, wraps once from the end, and offers apply and returnTo when none remain', async () => {
    const pendingSet = new Set(['VF-002', 'VF-005']);
    const allIds = ['VF-001', 'VF-002', 'VF-003', 'VF-005'];
    const buildRows = (): VfRow[] => allIds.map(id => {
      if (id === 'VF-003') return makeRow(id, { reviewState: 'hold', pending: false, waitingReason: null });
      const isPending = pendingSet.has(id);
      return makeRow(id, {
        pending: isPending,
        waitingReason: isPending ? 'undecided' : null,
        decisionVersion: isPending ? 0 : 1,
        currentDecision: isPending ? null : decision('confirm', '합성 검토자', 1),
      });
    });

    setup({
      sessionGeneration: 'gen-next-wrap',
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-005' },
      QueueReturnLink: ({ children }) => <a href="/log-dev/log-my-queue">{children}</a>,
      read: params => {
        const rows = buildRows();
        const filteredRows = params.filter === 'pending' ? rows.filter(r => r.pending) : rows;
        const selectedRow = params.itemId ? rows.find(r => r.itemId === params.itemId) : undefined;
        return done(makeReview({
          counts: { all: rows.length, pending: pendingSet.size, stale: 0, hold: 1, missing: 0 },
          rows: filteredRows,
          selected: selectedRow ? makeDetail(selectedRow.itemId, { ...selectedRow, reason: selectedRow.pending ? null : '저장 사유' }) : null,
        }));
      },
      write: async input => {
        pendingSet.delete(String(input.itemId));
        return okWrite({ itemId: input.itemId, decisionVersion: 1 });
      },
    });

    // Starting at VF-005 (the last item), saving wraps once to VF-002!
    expect(drawer().getByText('VF-005')).toBeVisible();
    fireEvent.click(drawer().getByRole('radio', { name: '확인' }));
    fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: 'VF-005 확인' } });
    fireEvent.click(drawer().getByRole('button', { name: '결정 기록' }));

    await waitFor(() => expect(drawer().getByText('VF-002')).toBeVisible());
    expect(drawer().getByText('결정을 기록했습니다. 다음 항목입니다.')).toBeVisible();
    expect(drawer().queryByRole('link', { name: '내 검증 대기로 돌아가기' })).toBeNull();

    // Now save VF-002 (the last remaining pending item): stays on VF-002, shows completion + apply + returnTo link!
    fireEvent.click(drawer().getByRole('radio', { name: '미확인 종료' }));
    fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: 'VF-002 미확인 종료' } });
    fireEvent.click(drawer().getByRole('button', { name: '결정 기록' }));

    await waitFor(() => expect(drawer().getByText('결정을 기록했습니다. 이 Round에서 결정할 항목을 모두 처리했습니다.')).toBeVisible());
    expect(drawer().getByText('VF-002')).toBeVisible();
    expect(drawer().getByRole('button', { name: '검토 묶음 적용' })).toBeVisible();
    expect(drawer().getByRole('link', { name: '내 검증 대기로 돌아가기' })).toHaveAttribute('href', '/log-dev/log-my-queue');
  });

  it('hides 검토 묶음 적용 in the completion banner when canRequestFollowup is false', async () => {
    const pendingSet = new Set(['VF-002']);
    setup({
      sessionGeneration: 'gen-no-followup',
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      read: params => {
        const isPending = pendingSet.has('VF-002');
        const row = makeRow('VF-002', { pending: isPending, waitingReason: isPending ? 'undecided' : null, decisionVersion: isPending ? 0 : 1, currentDecision: isPending ? null : decision('reject', '합성 검토자', 1) });
        return done(makeReview({
          canRequestFollowup: false,
          counts: { all: 1, pending: pendingSet.size, stale: 0, hold: 0, missing: 0 },
          rows: params.filter === 'pending' ? (isPending ? [row] : []) : [row],
          selected: params.itemId ? makeDetail('VF-002', { ...row, reason: isPending ? null : '거절 사유' }) : null,
        }));
      },
      write: async () => { pendingSet.clear(); return okWrite({ itemId: 'VF-002', decisionVersion: 1 }); },
    });

    fireEvent.click(drawer().getByRole('radio', { name: '거절' }));
    fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: '거절 사유' } });
    fireEvent.click(drawer().getByRole('button', { name: '결정 기록' }));

    await waitFor(() => expect(drawer().getByText('결정을 기록했습니다. 이 Round에서 결정할 항목을 모두 처리했습니다.')).toBeVisible());
    expect(drawer().queryByRole('button', { name: '검토 묶음 적용' })).toBeNull();
  });

  it('isolates drafts by workspaceId and clears draft on missing item read', () => {
    const detail = makeDetail('VF-002');
    const first = setup({
      sessionGeneration: 'gen-ws', workspaceId: 'ws-1',
      read: params => done(makeReview({ rows: [detail], selected: params.itemId ? detail : null })),
    });
    fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: 'ws-1 전용 초안' } });
    expect(drawer().getByLabelText(/사유 \(한 줄\)/)).toHaveValue('ws-1 전용 초안');
    first.unmount();

    const second = setup({
      sessionGeneration: 'gen-ws', workspaceId: 'ws-2',
      read: params => done(makeReview({ rows: [detail], selected: params.itemId ? detail : null })),
    });
    expect(drawer().getByLabelText(/사유 \(한 줄\)/)).toHaveValue('');
    second.unmount();

    // Missing item (`selected: null`) clears the ws-1 draft.
    const missing = setup({
      sessionGeneration: 'gen-ws', workspaceId: 'ws-1',
      read: () => done(makeReview({ rows: [], selected: null })),
    });
    expect(panel().getByText('VF 검토 항목을 찾을 수 없거나 읽을 수 없습니다.')).toBeVisible();
    missing.unmount();

    setup({
      sessionGeneration: 'gen-ws', workspaceId: 'ws-1',
      read: params => done(makeReview({ rows: [detail], selected: params.itemId ? detail : null })),
    });
    expect(drawer().getByLabelText(/사유 \(한 줄\)/)).toHaveValue('');
  });

  it('scans paginated pending pages after save and focuses the follow-up anchor on 검토 묶음 적용', async () => {
    const pendingSet = new Set(['VF-001', 'VF-003', 'VF-005']);
    const page1 = () => ['VF-001', 'VF-003'].filter(id => pendingSet.has(id)).map(id => makeRow(id));
    const page2 = () => ['VF-005'].filter(id => pendingSet.has(id)).map(id => makeRow(id));
    const detailOf = (id: string) => {
      const isPending = pendingSet.has(id);
      return makeDetail(id, {
        pending: isPending, waitingReason: isPending ? 'undecided' : null,
        decisionVersion: isPending ? 0 : 1,
        currentDecision: isPending ? null : decision('confirm', '합성 검토자', 1),
      });
    };
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    setup({
      sessionGeneration: 'gen-paged-next',
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-003' },
      read: params => {
        if (params.itemId) return done(makeReview({ selected: detailOf(String(params.itemId)) }));
        if (params.cursor === 'p2') return done(makeReview({ rows: page2(), nextCursor: null }));
        return done(makeReview({ rows: page1(), nextCursor: page2().length > 0 ? 'p2' : null }));
      },
      write: async input => { pendingSet.delete(String(input.itemId)); return okWrite({ itemId: input.itemId, decisionVersion: 1 }); },
    });

    // Save VF-003 -> page 1 only has VF-001 (< VF-003), so scan follows nextCursor p2 and opens VF-005!
    fireEvent.click(drawer().getByRole('radio', { name: '확인' }));
    fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: 'VF-003 확인' } });
    fireEvent.click(drawer().getByRole('button', { name: '결정 기록' }));
    await waitFor(() => expect(drawer().getByText('VF-005')).toBeVisible());

    // Save VF-005 -> wraps once back to VF-001!
    fireEvent.click(drawer().getByRole('radio', { name: '확인' }));
    fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: 'VF-005 확인' } });
    fireEvent.click(drawer().getByRole('button', { name: '결정 기록' }));
    await waitFor(() => expect(drawer().getByText('VF-001')).toBeVisible());

    // Save VF-001 -> all done -> click 검토 묶음 적용 -> closes drawer and focuses follow-up anchor!
    fireEvent.click(drawer().getByRole('radio', { name: '확인' }));
    fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: 'VF-001 확인' } });
    fireEvent.click(drawer().getByRole('button', { name: '결정 기록' }));
    await waitFor(() => expect(drawer().getByRole('button', { name: '검토 묶음 적용' })).toBeVisible());
    fireEvent.click(drawer().getByRole('button', { name: '검토 묶음 적용' }));
    expect(screen.queryByRole('dialog', { name: 'VF 항목 상세' })).toBeNull();
    expect(panel().getByTestId('vf-followup-anchor')).toHaveFocus();
  });

  it('keeps draft on unknown write outcome and retries the same request', async () => {
    const detail = makeDetail('VF-002');
    const retry = vi.fn(async () => okWrite({ itemId: 'VF-002', decisionVersion: 1 }));
    setup({
      sessionGeneration: 'gen-unknown-retry',
      read: params => done(makeReview({ rows: [], counts: { all: 1, pending: 0, stale: 0, hold: 0, missing: 0 }, selected: params.itemId ? detail : null })),
      write: async () => ({ outcome: 'unknown', data: null, version: null, fieldErrors: [], retry }),
    });
    fireEvent.click(drawer().getByRole('radio', { name: '확인' }));
    fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: '네트워크 오류 재시도' } });
    fireEvent.click(drawer().getByRole('button', { name: '결정 기록' }));
    await waitFor(() => expect(drawer().getByRole('button', { name: '같은 요청 다시 확인' })).toBeVisible());
    expect(drawer().getByLabelText(/사유 \(한 줄\)/)).toHaveValue('네트워크 오류 재시도');
    fireEvent.click(drawer().getByRole('button', { name: '같은 요청 다시 확인' }));
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
  });
});
