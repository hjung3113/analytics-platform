import { useRef, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project, ReadState, RoundDetail, ScreenProps, WriteResult } from '../contracts';
import { RoundFrame } from '../RoundScreen';
import type { VfBinding, VfChoice, VfDetail, VfFollowup, VfReference, VfReview, VfRow } from '../VfReview.types';
import { fakeUi } from './presentation';

const project = { id: 'project', model: { code: 'SYN-300' } } as Project;
const openRound = (status: 'open' | 'closed' = 'open') => ({
  id: 'round', projectId: 'project', seq: 3, status, gateDecisions: [],
  sampleSet: { files: [] }, gateAvailability: {
    projectVersion: '1', targetStage: null, reasons: [], basis: null,
    decisions: { approved: { allowed: false, reasons: [] }, rejected: { allowed: false, reasons: [] }, exception: { allowed: false, reasons: [] } },
  },
}) as unknown as RoundDetail;
const attempt = { id: 'attempt', attemptNo: 1, outcome: 'succeeded', counts: {}, manifestMatches: true };
const request = { id: 'request', roundId: 'round', attempts: [attempt] };
const bindingV1: VfBinding = {
  verdictRevision: 'revision-1', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
  membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64),
};
const DIGEST_1 = '1'.repeat(64);
const DIGEST_2 = '2'.repeat(64);
const AT = '2026-12-01T00:20:00Z';

const decision = (choice: VfChoice, actorName: string, version: number, id = `dec-${version}`) => ({
  decisionId: id, choice, actor: { id: 'actor-a', displayName: actorName }, recordedAt: AT, version,
});

function makeRow(itemId: string, overrides: Partial<VfRow> = {}): VfRow {
  return {
    roundId: 'round', requestId: request.id, attemptId: attempt.id, projectId: project.id,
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
    binding: bindingV1, reason: null, evidenceRefs: [], ruleResultIds: [],
    checkIds: [itemId], memberCount: 1, decisions: [], hasMoreDecisions: false,
    ...overrides,
  };
}

function makeFollowup(overrides: Partial<VfFollowup> = {}): VfFollowup {
  return {
    followupId: 'followup-1', kind: 'apply', state: 'queued', verdictRevision: 'revision-1',
    decisionSetDigest: DIGEST_1, createdAt: AT, requestedByActorId: 'actor-1',
    cancelledAt: null, cancelledByActorId: null, attemptNo: 0, failureCode: null,
    unchanged: false, late: false, exportDigest: null, reportRef: null, frozenDecisions: null,
    ...overrides,
  };
}

function makeReportRef(id = 'rep-1'): VfReference {
  return {
    artifactId: id, sha256: '9'.repeat(64), mediaType: 'text/html',
    locator: `artifact:${id}`, contentClass: 'synthetic',
  };
}

function makeReview(overrides: Partial<VfReview> = {}): VfReview {
  return {
    verdictRevision: 'revision-1', decisionSetDigest: DIGEST_1,
    counts: { all: 3, pending: 2, stale: 0, hold: 1, missing: 0 },
    rows: [makeRow('VF-001', { pending: false, waitingReason: null, currentDecision: decision('confirm', '김검토', 1), decisionVersion: 1 }), makeRow('VF-002'), makeRow('VF-003', { reviewState: 'hold', pending: false, waitingReason: null })],
    selected: null, nextCursor: null,
    followups: { open: null, lastSuccessfulApply: null, history: [], hasMoreHistory: false, updateNeeded: false },
    apply: {
      included: [{ itemId: 'VF-001', itemKind: 'single', reviewKind: 'defect_candidate', decision: decision('confirm', '김검토', 1) }],
      excluded: [
        { itemId: 'VF-002', itemKind: 'single', reviewKind: 'defect_candidate', reason: 'pending' },
        { itemId: 'VF-003', itemKind: 'single', reviewKind: 'defect_candidate', reason: 'hold' },
      ],
      missingCount: 0,
    },
    canDecide: true, canRequestFollowup: true,
    ...overrides,
  };
}

type ReadAnswer = { status: 'done' | 'error' | 'loading'; data: unknown; denied?: boolean; code?: string };
const done = (data: unknown): ReadAnswer => ({ status: 'done', data });
const okWrite = (data: Record<string, unknown> = {}): WriteResult => ({ outcome: 'ok', data, version: null, fieldErrors: [] });
const invalidWrite = (path: string, code: string): WriteResult => ({ outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: [path], code }] });

type ActionHandler = (input: Record<string, unknown>, options?: { expectedVersion?: string }) => Promise<WriteResult>;

type HarnessOptions = {
  initial?: Record<string, string>;
  roundStatus?: 'open' | 'closed';
  read: (params: Record<string, unknown>) => ReadAnswer;
  decide?: ActionHandler;
  followupCreate?: ActionHandler;
  followupCancel?: ActionHandler;
  resolveVfReport?: ScreenProps['resolveVfReport'];
  QueueReturnLink?: (p: { children: ReactNode }) => ReactNode;
  sessionGeneration?: string;
};

function setup(options: HarnessOptions) {
  const vfRead = vi.fn(options.read);
  const itemDecide = vi.fn(options.decide ?? (async () => okWrite({ decisionVersion: 1 })));
  const vfFollowupCreate = vi.fn(options.followupCreate ?? (async () => okWrite({ followupId: 'followup-new', state: 'queued' })));
  const vfFollowupCancel = vi.fn(options.followupCancel ?? (async () => okWrite({ followupId: 'followup-1', state: 'cancelled' })));
  const ui = fakeUi();
  const round = openRound(options.roundStatus ?? 'open');
  let forceRerender: (() => void) | undefined;
  let forceReRead: (() => void) | undefined;
  function Host() {
    const [state, setState] = useState<Record<string, string>>(options.initial ?? { view: 'vf-review', request: request.id, attempt: attempt.id });
    const [, setTick] = useState(0);
    const [readGen, setReadGen] = useState(0);
    forceRerender = () => setTick(n => n + 1);
    forceReRead = () => setReadGen(n => n + 1);
    const props: ScreenProps = {
      ui, state, actorId: 'actor-1', sessionGeneration: options.sessionGeneration ?? 'gen-c', workspaceId: 'ws-1',
      ...(options.QueueReturnLink ? { QueueReturnLink: options.QueueReturnLink } : {}),
      ...(options.resolveVfReport ? { resolveVfReport: options.resolveVfReport } : {}),
      canProject: false, canRound: false, canGate: true, setSelection: vi.fn(),
      setState: patch => setState(old => Object.fromEntries(Object.entries({ ...old, ...patch }).filter((entry): entry is [string, string] => entry[1] !== undefined))),
      api: {
        useRead: <T,>(name: string, params: Record<string, unknown>, enabled = true): ReadState<T> => {
          const values: Record<string, unknown> = { roundDetail: round, requests: { rows: [request], total: 1 }, requestDetail: request, ruleResults: { rows: [], total: 0 }, validationIssues: { rows: [] } };
          const key = enabled && name === 'vfReviewItems' ? `${readGen}:${JSON.stringify(params)}` : null;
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
          run: name === 'itemDecide' ? itemDecide
            : name === 'vfFollowupCreate' ? vfFollowupCreate
            : name === 'vfFollowupCancel' ? vfFollowupCancel
            : vi.fn(async () => okWrite()),
        }),
      },
    };
    return <RoundFrame {...props} roundId={round.id} projectId={project.id} projectQuery={{ status: 'done', data: project, retry: vi.fn() }} />;
  }
  const rendered = render(<Host />);
  return { ...rendered, vfRead, itemDecide, vfFollowupCreate, vfFollowupCancel, rerender: () => act(() => forceRerender?.()), refreshReads: () => act(() => forceReRead?.()) };
}

const panel = () => within(screen.getByRole('tabpanel', { name: /VF 검토 항목/ }));
const followups = () => within(screen.getByTestId('vf-followups'));
const drawer = () => within(screen.getByRole('dialog', { name: 'VF 항목 상세' }));
const dialog = () => within(screen.getByRole('alertdialog'));
const fillAndSave = (choice: string, reason: string) => {
  fireEvent.click(drawer().getByRole('radio', { name: choice }));
  fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: reason } });
  fireEvent.click(drawer().getByRole('button', { name: '결정 기록' }));
};

afterEach(cleanup);

describe('VF follow-up area (#3426 part c)', () => {
  it('shows open request state first, history with hasMoreHistory, failureCode and unchanged badge', () => {
    const open = makeFollowup({ followupId: 'f-open', kind: 'remerge', state: 'claimed', requestedByActorId: 'actor-req' });
    const failed = makeFollowup({ followupId: 'f-fail', kind: 'apply', state: 'failed', failureCode: 'worker_export_io', requestedByActorId: 'actor-old' });
    const unchanged = makeFollowup({ followupId: 'f-unch', kind: 'remerge', state: 'succeeded', unchanged: true, requestedByActorId: 'actor-old' });
    setup({
      read: () => done(makeReview({
        followups: { open, lastSuccessfulApply: null, history: [open, failed, unchanged], hasMoreHistory: true, updateNeeded: false },
      })),
    });
    const section = followups();
    expect(section.getByRole('status')).toHaveTextContent(/재병합.*작업 중.*actor-req/);
    expect(section.getByRole('button', { name: '요청 취소' })).toBeEnabled();
    expect(section.getByText(/worker_export_io/)).toBeVisible();
    expect(section.getByText(/변경 없음/)).toBeVisible();
    expect(section.getByText('이전 후속 처리 이력이 더 있습니다.')).toBeVisible();
    // Blocked open reason sits next to disabled create buttons.
    expect(section.getByRole('button', { name: '검토 묶음 적용' })).toBeDisabled();
    expect(section.getByRole('button', { name: '재병합 요청' })).toBeDisabled();
    expect(section.getByText('열린 요청이 끝나거나 취소되면 새 요청을 만들 수 있습니다.')).toBeVisible();
  });

  it('shows last successful apply with update-needed badge when no open request exists', () => {
    const lastApply = makeFollowup({ followupId: 'f-apply', kind: 'apply', state: 'succeeded', reportRef: makeReportRef() });
    setup({
      read: () => done(makeReview({
        followups: { open: null, lastSuccessfulApply: lastApply, history: [lastApply], hasMoreHistory: false, updateNeeded: true },
      })),
    });
    expect(followups().getByRole('status')).toHaveTextContent(/마지막 적용.*완료/);
    expect(followups().getByText('적용 뒤 결정 변경 · 다시 적용 필요')).toBeVisible();
    // Without an approved resolver, no report link is drawn; locator/unavailable is shown as plain text.
    expect(followups().queryByRole('link', { name: '보고서 열기' })).toBeNull();
    expect(followups().getAllByText(/artifact:rep-1.*보고서 이용 불가/).length).toBeGreaterThan(0);
  });

  it('draws report link only through an approved resolver and rejects unsafe schemes', () => {
    const lastApply = makeFollowup({ followupId: 'f-apply', kind: 'apply', state: 'succeeded', reportRef: makeReportRef('rep-ok') });
    const r1 = setup({
      resolveVfReport: ref => `https://reports.internal.example/vf/${ref.artifactId}`,
      read: () => done(makeReview({
        followups: { open: null, lastSuccessfulApply: lastApply, history: [lastApply], hasMoreHistory: false, updateNeeded: false },
      })),
    });
    const links = followups().getAllByRole('link', { name: '보고서 열기' });
    expect(links.length).toBeGreaterThan(0);
    expect(links[0]).toHaveAttribute('href', 'https://reports.internal.example/vf/rep-ok');
    r1.unmount();

    // Unsafe schemes (javascript:, artifact:) or null produce no link.
    for (const bad of ['javascript:alert(1)', 'artifact:rep-ok', null]) {
      const r2 = setup({
        resolveVfReport: () => bad,
        read: () => done(makeReview({
          followups: { open: null, lastSuccessfulApply: lastApply, history: [lastApply], hasMoreHistory: false, updateNeeded: false },
        })),
      });
      expect(followups().queryByRole('link', { name: '보고서 열기' })).toBeNull();
      r2.unmount();
    }
  });

  it('blocks empty apply set with blockedNoDecisions while keeping remerge enabled', () => {
    const { vfFollowupCreate } = setup({
      read: () => done(makeReview({
        apply: { included: [], excluded: [{ itemId: 'VF-002', itemKind: 'single', reviewKind: 'defect_candidate', reason: 'pending' }], missingCount: 0 },
      })),
    });
    expect(followups().getByRole('button', { name: '검토 묶음 적용' })).toBeDisabled();
    expect(followups().getByText('적용할 유효한 결정이 없습니다.')).toBeVisible();
    expect(followups().getByRole('button', { name: '재병합 요청' })).toBeEnabled();
    expect(vfFollowupCreate).not.toHaveBeenCalled();
  });

  it('hides all follow-up write buttons when canRequestFollowup is false', () => {
    const open = makeFollowup({ followupId: 'f-open', kind: 'apply', state: 'queued' });
    setup({
      read: () => done(makeReview({
        canRequestFollowup: false,
        followups: { open, lastSuccessfulApply: null, history: [open], hasMoreHistory: false, updateNeeded: false },
      })),
    });
    expect(followups().queryByRole('button', { name: '검토 묶음 적용' })).toBeNull();
    expect(followups().queryByRole('button', { name: '재병합 요청' })).toBeNull();
    expect(followups().queryByRole('button', { name: '요청 취소' })).toBeNull();
  });

  it('blocks create buttons on a closed Round while still allowing cancel of an open request', () => {
    const open = makeFollowup({ followupId: 'f-open', kind: 'apply', state: 'queued' });
    setup({
      roundStatus: 'closed',
      read: () => done(makeReview({
        canDecide: false, canRequestFollowup: true,
        followups: { open, lastSuccessfulApply: null, history: [open], hasMoreHistory: false, updateNeeded: false },
      })),
    });
    expect(followups().getByRole('button', { name: '검토 묶음 적용' })).toBeDisabled();
    expect(followups().getByRole('button', { name: '재병합 요청' })).toBeDisabled();
    expect(followups().getByText('종료된 Round에서는 새 후속 처리 요청을 만들 수 없습니다.')).toBeVisible();
    expect(followups().getByRole('button', { name: '요청 취소' })).toBeEnabled();
  });

  it('lists included, excluded and missing items in apply confirm and submits exact apply payload', async () => {
    const missingRow = makeRow('VF-006', { reviewKind: 'review_candidate', reviewState: 'missing', pending: false, waitingReason: null });
    const { vfFollowupCreate } = setup({
      read: params => {
        if (Array.isArray(params.exceptions) && params.exceptions.includes('missing')) {
          return done(makeReview({ rows: [missingRow] }));
        }
        return done(makeReview({
          apply: {
            included: [{ itemId: 'VF-001', itemKind: 'single', reviewKind: 'defect_candidate', decision: decision('confirm', '김검토', 1) }],
            excluded: [
              { itemId: 'VF-002', itemKind: 'single', reviewKind: 'defect_candidate', reason: 'pending' },
              { itemId: 'VF-003', itemKind: 'single', reviewKind: 'defect_candidate', reason: 'hold' },
            ],
            missingCount: 1,
          },
        }));
      },
    });
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    const confirm = dialog();
    expect(confirm.getByText('포함 결정 1건')).toBeVisible();
    expect(confirm.getByText('제외 항목 3건')).toBeVisible();
    await waitFor(() => {
      const items = confirm.getAllByRole('listitem').map(node => node.textContent ?? '');
      expect(items).toContainEqual(expect.stringMatching(/VF-001.*결함 후보.*확인/));
      expect(items).toContainEqual(expect.stringMatching(/VF-002.*결함 후보.*결정 필요/));
      expect(items).toContainEqual(expect.stringMatching(/VF-003.*결함 후보.*보류/));
      expect(items).toContainEqual(expect.stringMatching(/VF-006.*검토 후보.*빠진 항목/));
    });

    fireEvent.click(confirm.getByRole('button', { name: '요청 만들기' }));
    await waitFor(() => expect(vfFollowupCreate).toHaveBeenCalledTimes(1));
    expect(vfFollowupCreate).toHaveBeenCalledWith({
      requestId: request.id, kind: 'apply', verdictRevision: 'revision-1', decisionSetDigest: DIGEST_1,
    });
  });

  it('refreshes and forces a new confirm on projection_changed without auto-resubmitting', async () => {
    let phase: 'v1' | 'v2' = 'v1';
    const { vfFollowupCreate, vfRead } = setup({
      read: () => done(makeReview({
        verdictRevision: phase === 'v1' ? 'revision-1' : 'revision-2',
        decisionSetDigest: phase === 'v1' ? DIGEST_1 : DIGEST_2,
        apply: {
          included: phase === 'v1'
            ? [{ itemId: 'VF-001', itemKind: 'single', reviewKind: 'defect_candidate', decision: decision('confirm', '김검토', 1) }]
            : [
              { itemId: 'VF-001', itemKind: 'single', reviewKind: 'defect_candidate', decision: decision('confirm', '김검토', 1) },
              { itemId: 'VF-002', itemKind: 'single', reviewKind: 'defect_candidate', decision: decision('reject', '박검토', 1) },
            ],
          excluded: [], missingCount: 0,
        },
      })),
      followupCreate: async () => {
        if (phase === 'v1') {
          phase = 'v2';
          return invalidWrite('decisionSetDigest', 'projection_changed');
        }
        return okWrite({ followupId: 'f-2', state: 'queued' });
      },
    });
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    expect(dialog().getByText('포함 결정 1건')).toBeVisible();
    const readsBefore = vfRead.mock.calls.length;
    fireEvent.click(dialog().getByRole('button', { name: '요청 만들기' }));

    await waitFor(() => expect(followups().getByText('결정이 바뀌었습니다. 포함할 결정을 다시 확인해 주세요.')).toBeVisible());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(vfFollowupCreate).toHaveBeenCalledTimes(1);
    expect(vfRead.mock.calls.length).toBeGreaterThan(readsBefore);

    // User opens confirm again and sees the refreshed 2-item set and submits fresh digest/revision.
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    expect(dialog().getByText('포함 결정 2건')).toBeVisible();
    fireEvent.click(dialog().getByRole('button', { name: '요청 만들기' }));
    await waitFor(() => expect(vfFollowupCreate).toHaveBeenCalledTimes(2));
    expect(vfFollowupCreate).toHaveBeenLastCalledWith({
      requestId: request.id, kind: 'apply', verdictRevision: 'revision-2', decisionSetDigest: DIGEST_2,
    });
  });

  it('shows remerge warning and submits remerge without decisionSetDigest', async () => {
    const { vfFollowupCreate } = setup({
      read: () => done(makeReview()),
    });
    fireEvent.click(followups().getByRole('button', { name: '재병합 요청' }));
    expect(dialog().getByText('새 VF 결과가 오면 기존 결정 일부가 ‘근거 변경’이 될 수 있습니다.')).toBeVisible();
    fireEvent.click(dialog().getByRole('button', { name: '요청 만들기' }));
    await waitFor(() => expect(vfFollowupCreate).toHaveBeenCalledTimes(1));
    const payload = vfFollowupCreate.mock.calls[0]?.[0];
    expect(payload).toEqual({ requestId: request.id, kind: 'remerge', verdictRevision: 'revision-1' });
    expect('decisionSetDigest' in (payload ?? {})).toBe(false);
  });

  it('requires a one-line reason to cancel and shows illegal_transition after re-read hides the open request', async () => {
    let open: VfFollowup | null = makeFollowup({ followupId: 'f-open', kind: 'apply', state: 'claimed' });
    const { vfFollowupCancel } = setup({
      read: () => done(makeReview({
        followups: { open, lastSuccessfulApply: null, history: open ? [open] : [makeFollowup({ followupId: 'f-open', state: 'succeeded' })], hasMoreHistory: false, updateNeeded: false },
      })),
      followupCancel: async () => {
        open = null;
        return invalidWrite('followupId', 'illegal_transition');
      },
    });
    fireEvent.click(followups().getByRole('button', { name: '요청 취소' }));
    const confirm = dialog();
    // Blank reason is rejected.
    fireEvent.click(confirm.getByRole('button', { name: '요청 취소' }));
    expect(confirm.getByText('결정 사유를 입력해 주세요.')).toBeVisible();
    expect(vfFollowupCancel).not.toHaveBeenCalled();

    // Valid reason submits; server answers illegal_transition and re-read drops open request, yet error stays visible.
    fireEvent.change(confirm.getByLabelText(/취소 사유 \(한 줄\)/), { target: { value: '  재검토로 취소  ' } });
    fireEvent.click(confirm.getByRole('button', { name: '요청 취소' }));
    await waitFor(() => expect(vfFollowupCancel).toHaveBeenCalledTimes(1));
    expect(vfFollowupCancel).toHaveBeenCalledWith({ followupId: 'f-open', reason: '재검토로 취소' });
    await waitFor(() => expect(followups().getByText('이미 끝난 요청은 취소할 수 없습니다.')).toBeVisible());
    expect(followups().queryByRole('button', { name: '요청 취소' })).toBeNull();
  });

  it('keeps an unconfirmed follow-up write locked with same-request retry and gates refused recheck on canRequestFollowup', async () => {
    let rightLost = false;
    const retry = vi.fn(async (): Promise<WriteResult> => rightLost
      ? { outcome: 'forbidden', data: null, version: null, fieldErrors: [] }
      : okWrite({ followupId: 'f-replayed', state: 'queued' }));
    const { vfFollowupCreate } = setup({
      read: () => done(makeReview({ canRequestFollowup: !rightLost })),
      followupCreate: async () => ({ outcome: 'unknown', data: null, version: null, fieldErrors: [], message: 'timeout', retry }),
    });
    fireEvent.click(followups().getByRole('button', { name: '재병합 요청' }));
    fireEvent.click(dialog().getByRole('button', { name: '요청 만들기' }));
    await waitFor(() => expect(followups().getByRole('button', { name: '같은 요청 다시 확인' })).toBeEnabled());
    expect(followups().getByRole('button', { name: '재병합 요청' })).toBeDisabled();
    expect(followups().getByRole('button', { name: '검토 묶음 적용' })).toBeDisabled();

    // Recheck refused -> keeps unknown + disabled recheck until right returns.
    rightLost = true;
    fireEvent.click(followups().getByRole('button', { name: '같은 요청 다시 확인' }));
    await waitFor(() => expect(followups().getByText('이 동작의 권한이 없습니다. 관리자에게 요청해 주세요.')).toBeVisible());
    expect(followups().getByRole('button', { name: '같은 요청 다시 확인' })).toBeDisabled();
    expect(vfFollowupCreate).toHaveBeenCalledTimes(1);

    // Right returns via tab switch -> recheck enabled -> replays same request.
    rightLost = false;
    fireEvent.mouseDown(screen.getByRole('tab', { name: '결과·결함' }), { button: 0 });
    fireEvent.mouseDown(screen.getByRole('tab', { name: /VF 검토 항목/ }), { button: 0 });
    await waitFor(() => expect(followups().getByRole('button', { name: '같은 요청 다시 확인' })).toBeEnabled());
    fireEvent.click(followups().getByRole('button', { name: '같은 요청 다시 확인' }));
    await waitFor(() => expect(followups().queryByRole('button', { name: '같은 요청 다시 확인' })).toBeNull());
    expect(retry).toHaveBeenCalledTimes(2);
    expect(vfFollowupCreate).toHaveBeenCalledTimes(1);
  });

  it('closes confirm and forces refreshed confirmation when revision or digest changes while confirm is open', async () => {
    let phase: 'v1' | 'v2' = 'v1';
    const { vfFollowupCreate, refreshReads } = setup({
      read: () => done(makeReview({
        verdictRevision: phase === 'v1' ? 'revision-1' : 'revision-2',
        decisionSetDigest: phase === 'v1' ? DIGEST_1 : DIGEST_2,
      })),
    });
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    expect(dialog().getByText('포함 결정 1건')).toBeVisible();

    // A refreshed read delivers a newer revision/digest while the confirmation dialog is open.
    phase = 'v2';
    refreshReads();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(followups().getByText('결정이 바뀌었습니다. 포함할 결정을 다시 확인해 주세요.')).toBeVisible();
    expect(vfFollowupCreate).not.toHaveBeenCalled();
  });

  it.each([
    { code: 'followup_already_open', path: 'kind', expected: '열린 요청이 끝나거나 취소되면 새 요청을 만들 수 있습니다.' },
    { code: 'proposal_pending', path: 'verdictRevision', expected: '이 시도의 VF 검토 항목이 없습니다.' },
    { code: 'round_closed', path: 'requestId', expected: '종료된 Round에서는 새 후속 처리 요청을 만들 수 없습니다.' },
    { code: 'no_applicable_decisions', path: 'decisionSetDigest', expected: '적용할 유효한 결정이 없습니다.' },
    { code: 'idempotency_key_reuse', path: 'idempotencyKey', expected: '같은 요청 식별자가 다른 요청에 이미 사용되었습니다. 최신 상태를 확인한 뒤 다시 요청해 주세요.' },
  ])('maps follow-up create invalid code $code to its user message and re-reads', async ({ code, path, expected }) => {
    const { vfRead } = setup({
      read: () => done(makeReview()),
      followupCreate: async () => invalidWrite(path, code),
    });
    const before = vfRead.mock.calls.length;
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    fireEvent.click(dialog().getByRole('button', { name: '요청 만들기' }));
    await waitFor(() => expect(followups().getByText(expected)).toBeVisible());
    expect(vfRead.mock.calls.length).toBeGreaterThan(before);
  });

  it.each([
    { label: 'unknown/http_404', response: { outcome: 'unknown', data: null, version: null, fieldErrors: [], message: 'http_404' } as WriteResult },
    { label: 'not_found', response: { outcome: 'not_found', data: null, version: null, fieldErrors: [] } as WriteResult },
  ])('F1: follow-up write answered $label withdraws every VF surface of the target', async ({ response }) => {
    setup({
      read: () => done(makeReview()),
      followupCreate: async () => response,
    });
    fireEvent.click(followups().getByRole('button', { name: '재병합 요청' }));
    fireEvent.click(dialog().getByRole('button', { name: '요청 만들기' }));
    await waitFor(() => expect(panel().getByText('VF 검토 항목을 찾을 수 없거나 읽을 수 없습니다.')).toBeVisible());
    expect(screen.queryByTestId('vf-followups')).toBeNull();
  });

  it('validates cancel reason with the shared code-point and control-character rule', async () => {
    const open = makeFollowup({ followupId: 'f-open', kind: 'remerge', state: 'queued' });
    const { vfFollowupCancel } = setup({
      read: () => done(makeReview({ followups: { open, lastSuccessfulApply: null, history: [open], hasMoreHistory: false, updateNeeded: false } })),
    });
    fireEvent.click(followups().getByRole('button', { name: '요청 취소' }));
    const confirm = dialog();
    const input = confirm.getByLabelText(/취소 사유 \(한 줄\)/);

    fireEvent.change(input, { target: { value: '가'.repeat(1001) } });
    expect(confirm.getByText('사유는 1000자 이하로 입력해 주세요.')).toBeVisible();
    fireEvent.click(confirm.getByRole('button', { name: '요청 취소' }));
    expect(vfFollowupCancel).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '제어\t문자' } });
    fireEvent.click(confirm.getByRole('button', { name: '요청 취소' }));
    expect(confirm.getByText('사유는 한 줄 일반 텍스트로 입력해 주세요.')).toBeVisible();
    expect(vfFollowupCancel).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '😀'.repeat(1000) } });
    fireEvent.click(confirm.getByRole('button', { name: '요청 취소' }));
    await waitFor(() => expect(vfFollowupCancel).toHaveBeenCalledWith({ followupId: 'f-open', reason: '😀'.repeat(1000) }));
  });
});

describe('VF after-save automation (#3426 part c — moved from part b)', () => {
  it('opens the next pending item after save, wraps once from the end, and offers apply when none remain', async () => {
    const pendingSet = new Set(['VF-001', 'VF-002', 'VF-005']);
    const makeAll = () => ['VF-001', 'VF-002', 'VF-005'].map(id => makeDetail(id, {
      pending: pendingSet.has(id), waitingReason: pendingSet.has(id) ? 'undecided' : null,
      decisionVersion: pendingSet.has(id) ? 0 : 1,
      currentDecision: pendingSet.has(id) ? null : decision('confirm', '나검토', 1),
      reason: pendingSet.has(id) ? null : '처리 완료',
    }));
    setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      read: params => {
        const all = makeAll();
        const rows = params.filter === 'pending' ? all.filter(r => r.pending) : all;
        const selected = params.itemId ? all.find(r => r.itemId === params.itemId) ?? null : null;
        return done(makeReview({
          counts: { all: all.length, pending: pendingSet.size, stale: 0, hold: 0, missing: 0 },
          rows, selected,
          apply: {
            included: all.filter(r => !r.pending).map(r => ({ itemId: r.itemId, itemKind: r.itemKind, reviewKind: r.reviewKind, decision: r.currentDecision })),
            excluded: all.filter(r => r.pending).map(r => ({ itemId: r.itemId, itemKind: r.itemKind, reviewKind: r.reviewKind, reason: 'pending' as const })),
            missingCount: 0,
          },
        }));
      },
      decide: async input => { pendingSet.delete(String(input.itemId)); return okWrite({ decisionVersion: 1 }); },
    });

    // VF-002 -> VF-005
    fillAndSave('확인', '첫 저장');
    await waitFor(() => expect(drawer().getByTestId('vf-review-drawer')).toHaveAttribute('data-vf-item', 'VF-005'));
    expect(drawer().getByText('결정을 기록했습니다. 다음 항목입니다.')).toBeVisible();

    // VF-005 (end) -> wraps once to VF-001
    fillAndSave('거절', '끝에서 순환');
    await waitFor(() => expect(drawer().getByTestId('vf-review-drawer')).toHaveAttribute('data-vf-item', 'VF-001'));
    expect(drawer().getByText('결정을 기록했습니다. 다음 항목입니다.')).toBeVisible();

    // VF-001 (last) -> stays on VF-001 with completion banner and 검토 묶음 적용 shortcut (opens confirm dialog).
    fillAndSave('확인', '마지막 저장');
    await waitFor(() => expect(drawer().getByText('결정을 기록했습니다. 이 시도에서 결정할 항목을 모두 처리했습니다.')).toBeVisible());
    expect(drawer().getByTestId('vf-review-drawer')).toHaveAttribute('data-vf-item', 'VF-001');
    fireEvent.click(drawer().getByRole('button', { name: '검토 묶음 적용' }));
    await waitFor(() => expect(dialog().getByText('포함 결정 3건')).toBeVisible());
  });

  it('hides 검토 묶음 적용 in the completion banner when canRequestFollowup is false and does not duplicate returnTo', async () => {
    let saved = false;
    setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      QueueReturnLink: ({ children }) => <a href="/logDev/log-my-queue">{children}</a>,
      read: params => {
        const item = makeDetail('VF-002', {
          pending: !saved, waitingReason: saved ? null : 'undecided',
          decisionVersion: saved ? 1 : 0, currentDecision: saved ? decision('confirm', '나검토', 1) : null, reason: saved ? '끝' : null,
        });
        return done(makeReview({
          canRequestFollowup: false,
          counts: { all: 1, pending: saved ? 0 : 1, stale: 0, hold: 0, missing: 0 },
          rows: saved ? [] : [item], selected: params.itemId ? item : null,
        }));
      },
      decide: async () => { saved = true; return okWrite({ decisionVersion: 1 }); },
    });
    fillAndSave('확인', '권한 없음 완료');
    await waitFor(() => expect(drawer().getByText('결정을 기록했습니다. 이 시도에서 결정할 항목을 모두 처리했습니다.')).toBeVisible());
    expect(drawer().queryByRole('button', { name: '검토 묶음 적용' })).toBeNull();
    // Standing link in tab only; completion banner must not add a duplicate link (D4).
    expect(drawer().queryByRole('link', { name: '내 VF 검토 대기로 돌아가기' })).toBeNull();
    expect(panel().getAllByRole('link', { name: '내 VF 검토 대기로 돌아가기' })).toHaveLength(1);
  });

  it('scans paginated pending pages after save to find the next item across cursor pages', async () => {
    let saved = false;
    setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      read: params => {
        const vf1 = makeDetail('VF-001');
        const vf2 = makeDetail('VF-002', { pending: !saved, decisionVersion: saved ? 1 : 0, currentDecision: saved ? decision('confirm', '나검토', 1) : null });
        const vf99 = makeDetail('VF-099');
        const items: Record<string, VfDetail> = { 'VF-001': vf1, 'VF-002': vf2, 'VF-099': vf99 };
        if (params.itemId) {
          return done(makeReview({ counts: { all: 3, pending: saved ? 2 : 3, stale: 0, hold: 0, missing: 0 }, rows: [], selected: items[String(params.itemId)] ?? null }));
        }
        if (params.limit === 100) {
          if (!params.cursor) return done(makeReview({ counts: { all: 3, pending: 2, stale: 0, hold: 0, missing: 0 }, rows: [vf1], nextCursor: 'scan-p2' }));
          return done(makeReview({ counts: { all: 3, pending: 2, stale: 0, hold: 0, missing: 0 }, rows: [vf99], nextCursor: null }));
        }
        return done(makeReview({ counts: { all: 3, pending: saved ? 2 : 3, stale: 0, hold: 0, missing: 0 }, rows: [vf1, vf99] }));
      },
      decide: async () => { saved = true; return okWrite({ decisionVersion: 1 }); },
    });
    fillAndSave('확인', '페이지 탐색');
    await waitFor(() => expect(drawer().getByTestId('vf-review-drawer')).toHaveAttribute('data-vf-item', 'VF-099'));
    expect(drawer().getByText('결정을 기록했습니다. 다음 항목입니다.')).toBeVisible();
  });

  it('F3: reopens the just-decided item when a fresh pending read lists it again, without claiming completion', async () => {
    let saved = false;
    setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      read: params => {
        // After save, a concurrent remerge made VF-002 stale/pending again as the sole pending item.
        const item = makeDetail('VF-002', {
          stale: saved, pending: true, waitingReason: saved ? 'binding_changed' : 'undecided',
          decisionVersion: saved ? 1 : 0, previousDecision: saved ? decision('confirm', '나검토', 1) : null,
        });
        return done(makeReview({ counts: { all: 1, pending: 1, stale: saved ? 1 : 0, hold: 0, missing: 0 }, rows: [item], selected: params.itemId ? item : null }));
      },
      decide: async () => { saved = true; return okWrite({ decisionVersion: 1 }); },
    });
    fillAndSave('확인', '재병합 직전');
    await waitFor(() => expect(drawer().getByText('결정을 기록했습니다. 다음 항목입니다.')).toBeVisible());
    expect(drawer().getByTestId('vf-review-drawer')).toHaveAttribute('data-vf-item', 'VF-002');
    expect(drawer().queryByText(/모두 처리했습니다/)).toBeNull();
    expect(drawer().queryByRole('button', { name: '검토 묶음 적용' })).toBeNull();
  });

  it('F3: claims completion only when the latest response confirms counts.pending === 0', async () => {
    let saved = false;
    setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      read: params => {
        const item = makeDetail('VF-002', { pending: !saved, decisionVersion: saved ? 1 : 0, currentDecision: saved ? decision('confirm', '나검토', 1) : null });
        // Scan returns empty rows while counts.pending is still 1.
        return done(makeReview({ counts: { all: 2, pending: 1, stale: 0, hold: 0, missing: 0 }, rows: [], selected: params.itemId ? item : null }));
      },
      decide: async () => { saved = true; return okWrite({ decisionVersion: 1 }); },
    });
    fillAndSave('확인', '건수 불일치');
    await waitFor(() => expect(drawer().getByText('결정을 기록했습니다.')).toBeVisible());
    expect(drawer().queryByText(/모두 처리했습니다/)).toBeNull();
    expect(drawer().queryByRole('button', { name: '검토 묶음 적용' })).toBeNull();
  });

  it('F3: a scan answering 0 pending does not claim completion when the newer detail reports 1 pending, and starts a fresh scan that opens it', async () => {
    let saved = false;
    let scanCalls = 0;
    const vf5 = makeDetail('VF-005');
    setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      read: params => {
        const vf2 = makeDetail('VF-002', { pending: !saved, decisionVersion: saved ? 1 : 0, currentDecision: saved ? decision('confirm', '나검토', 1) : null });
        if (params.limit === 100) {
          scanCalls++;
          // First scan sees 0 pending; second scan (triggered by newer detail reporting 1 pending) sees VF-005.
          if (scanCalls === 1) return done(makeReview({ counts: { all: 2, pending: 0, stale: 0, hold: 0, missing: 0 }, rows: [] }));
          return done(makeReview({ counts: { all: 2, pending: 1, stale: 0, hold: 0, missing: 0 }, rows: [vf5] }));
        }
        return done(makeReview({
          counts: { all: 2, pending: saved ? 1 : 2, stale: 0, hold: 0, missing: 0 },
          rows: saved ? [vf2, vf5] : [vf2],
          selected: params.itemId === 'VF-005' ? vf5 : params.itemId === 'VF-002' ? vf2 : null,
        }));
      },
      decide: async () => { saved = true; return okWrite({ decisionVersion: 1 }); },
    });
    fillAndSave('확인', '상세 1건 역전');
    await waitFor(() => expect(drawer().getByTestId('vf-review-drawer')).toHaveAttribute('data-vf-item', 'VF-005'));
    expect(scanCalls).toBe(2);
    expect(drawer().queryByText(/모두 처리했습니다/)).toBeNull();
  });

  it('F5 & C5: a failed scan keeps receipt and scan-only retry even when detail fails and after closing/reopening the same item (no second write)', async () => {
    let saved = false;
    let failScan = true;
    let failDetail = true;
    const vf5 = makeDetail('VF-005');
    const { itemDecide } = setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      read: params => {
        const vf2 = makeDetail('VF-002', { pending: !saved, decisionVersion: saved ? 1 : 0, currentDecision: saved ? decision('confirm', '나검토', 1) : null });
        if (params.limit === 100) {
          if (failScan) return { status: 'error', data: null, code: 'client_timeout' };
          return done(makeReview({ counts: { all: 2, pending: 1, stale: 0, hold: 0, missing: 0 }, rows: [vf5] }));
        }
        if (params.itemId === 'VF-002' && saved && failDetail) {
          return { status: 'error', data: null, code: 'client_timeout' };
        }
        return done(makeReview({
          counts: { all: 2, pending: saved ? 1 : 2, stale: 0, hold: 0, missing: 0 },
          rows: [vf2, vf5],
          selected: params.itemId === 'VF-005' ? vf5 : params.itemId === 'VF-002' ? vf2 : null,
        }));
      },
      decide: async () => { saved = true; return okWrite({ decisionVersion: 1 }); },
    });

    fillAndSave('확인', '탐색과 상세 동시 실패');
    await waitFor(() => expect(drawer().getByText('다음 결정 필요 항목을 찾지 못했습니다.')).toBeVisible());
    expect(drawer().getByText('결정을 기록했습니다.')).toBeVisible();
    expect(drawer().getByText('데이터를 불러오지 못했습니다.')).toBeVisible();
    expect(drawer().getByRole('button', { name: '다음 항목 다시 찾기' })).toBeVisible();

    // C5: close drawer and reopen the SAME item VF-002 -> receipt and scan retry survive.
    failDetail = false;
    fireEvent.click(drawer().getByRole('button', { name: '상세 닫기' }));
    fireEvent.click(panel().getByRole('button', { name: 'VF-002' }));
    await waitFor(() => expect(drawer().getByText('다음 결정 필요 항목을 찾지 못했습니다.')).toBeVisible());
    expect(drawer().getByText('결정을 기록했습니다.')).toBeVisible();

    // Retry only runs the scan and opens VF-005; itemDecide was called only once.
    failScan = false;
    fireEvent.click(drawer().getByRole('button', { name: '다음 항목 다시 찾기' }));
    await waitFor(() => expect(drawer().getByTestId('vf-review-drawer')).toHaveAttribute('data-vf-item', 'VF-005'));
    expect(itemDecide).toHaveBeenCalledTimes(1);
  });

  it('F5 & C5: keeps receipt and scan retry when the saved item vanishes (selected: null), and clears it when opening a different item', async () => {
    let saved = false;
    const vf5 = makeDetail('VF-005');
    setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      read: params => {
        if (params.limit === 100) return { status: 'error', data: null, code: 'client_timeout' };
        const selected = params.itemId === 'VF-005' ? vf5 : params.itemId === 'VF-002' && !saved ? makeDetail('VF-002') : null;
        return done(makeReview({ rows: [vf5], selected }));
      },
      decide: async () => { saved = true; return okWrite({ decisionVersion: 1 }); },
    });
    fillAndSave('확인', '사라진 항목');
    await waitFor(() => expect(drawer().getByText('다음 결정 필요 항목을 찾지 못했습니다.')).toBeVisible());
    expect(drawer().getByText('결정을 기록했습니다.')).toBeVisible();
    expect(drawer().getByText('VF 검토 항목을 찾을 수 없거나 읽을 수 없습니다.')).toBeVisible();

    // Opening a DIFFERENT item clears the prior post-save receipt.
    fireEvent.click(drawer().getByRole('button', { name: '상세 닫기' }));
    fireEvent.click(panel().getByRole('button', { name: 'VF-005' }));
    await waitFor(() => expect(drawer().getByTestId('vf-review-drawer')).toHaveAttribute('data-vf-item', 'VF-005'));
    expect(drawer().queryByText('다음 결정 필요 항목을 찾지 못했습니다.')).toBeNull();
  });

  it('restarts next-item scan once on cursor_invalid and opens the next item', async () => {
    let saved = false;
    let expiredOnce = false;
    const vf9 = makeDetail('VF-009');
    setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      read: params => {
        const vf2 = makeDetail('VF-002', { pending: !saved, decisionVersion: saved ? 1 : 0, currentDecision: saved ? decision('confirm', '나검토', 1) : null });
        if (params.limit === 100) {
          if (!params.cursor && !expiredOnce) return done(makeReview({ rows: [makeDetail('VF-001')], nextCursor: 'stale-cur' }));
          if (params.cursor === 'stale-cur') {
            expiredOnce = true;
            return { status: 'error', data: null, code: 'cursor_invalid' };
          }
          return done(makeReview({ rows: [vf9], nextCursor: null }));
        }
        return done(makeReview({ rows: [vf2, vf9], selected: params.itemId === 'VF-009' ? vf9 : params.itemId === 'VF-002' ? vf2 : null }));
      },
      decide: async () => { saved = true; return okWrite({ decisionVersion: 1 }); },
    });
    fillAndSave('확인', '커서 만료 재시작');
    await waitFor(() => expect(drawer().getByTestId('vf-review-drawer')).toHaveAttribute('data-vf-item', 'VF-009'));
    expect(expiredOnce).toBe(true);
  });
});

describe('VF part c — review-final fixes (#3426 part c FIX1)', () => {
  const lastApply = makeFollowup({ followupId: 'f-apply', kind: 'apply', state: 'succeeded', reportRef: makeReportRef('rep-ok') });
  const withReport = () => done(makeReview({
    followups: { open: null, lastSuccessfulApply: lastApply, history: [lastApply], hasMoreHistory: false, updateNeeded: false },
  }));

  it('F5: draws only same-origin relative paths and http(s) report links; relative-looking external addresses get no link', () => {
    const accepted = [
      { raw: '/logDev/reports/rep-ok?view=1', href: '/logDev/reports/rep-ok?view=1', external: false },
      { raw: 'https://reports.internal.example/vf/rep-ok', href: 'https://reports.internal.example/vf/rep-ok', external: true },
    ];
    for (const { raw, href, external } of accepted) {
      const r = setup({ resolveVfReport: () => raw, read: withReport });
      const link = followups().getAllByRole('link', { name: '보고서 열기' })[0];
      expect(link).toHaveAttribute('href', href);
      if (external) expect(link).toHaveAttribute('target', '_blank');
      else expect(link).not.toHaveAttribute('target');
      r.unmount();
    }
    for (const bad of ['/\\evil.example/x', '/\\/evil.example', '\\\\evil.example', '/\t/evil.example', '/\n/evil.example', '//evil.example/x', 'ftp://evil.example/x',
      // R1: dot segments fold to `//host` after parsing; a percent-encoded slash decodes to it.
      '/..//evil.example/x', '/.//evil.example', '/%2e%2e//evil.example', '/a/..//evil.example', '/%2F/evil.example']) {
      const r = setup({ resolveVfReport: () => bad, read: withReport });
      expect(followups().queryByRole('link', { name: '보고서 열기' })).toBeNull();
      r.unmount();
    }
  });

  it.each([
    { label: 'unknown', first: (retry: () => Promise<WriteResult>): WriteResult => ({ outcome: 'unknown', data: null, version: null, fieldErrors: [], message: 'timeout', retry }) },
    { label: 'general error', first: (retry: () => Promise<WriteResult>): WriteResult => ({ outcome: 'error', data: null, version: null, fieldErrors: [], message: 'http_503', retry }) },
  ])('F4: once a re-read answers canRequestFollowup false, the $label same-request recheck sends nothing until the right returns', async ({ first }) => {
    let rightLost = false;
    const retry = vi.fn(async (): Promise<WriteResult> => okWrite({ followupId: 'f-replayed', state: 'queued' }));
    const { vfFollowupCreate, refreshReads } = setup({
      read: () => done(makeReview({ canRequestFollowup: !rightLost })),
      followupCreate: async () => first(retry),
    });
    fireEvent.click(followups().getByRole('button', { name: '재병합 요청' }));
    fireEvent.click(dialog().getByRole('button', { name: '요청 만들기' }));
    await waitFor(() => expect(followups().getByRole('button', { name: '같은 요청 다시 확인' })).toBeEnabled());

    // A re-read reports the follow-up right lost before any recheck was sent.
    rightLost = true;
    refreshReads();
    await waitFor(() => expect(followups().queryByRole('button', { name: '재병합 요청' })).toBeNull());
    expect(followups().getByRole('button', { name: '같은 요청 다시 확인' })).toBeDisabled();
    expect(followups().getByText('후속 처리 권한이 다시 확인되면 같은 요청으로 결과를 확인할 수 있습니다.')).toBeVisible();
    fireEvent.click(followups().getByRole('button', { name: '같은 요청 다시 확인' }));
    expect(retry).not.toHaveBeenCalled();

    rightLost = false;
    refreshReads();
    await waitFor(() => expect(followups().getByRole('button', { name: '같은 요청 다시 확인' })).toBeEnabled());
    fireEvent.click(followups().getByRole('button', { name: '같은 요청 다시 확인' }));
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    expect(vfFollowupCreate).toHaveBeenCalledTimes(1);
  });

  it('F4 sibling: an unconfirmed item decision cannot be rechecked once a re-read answers canDecide false', async () => {
    let rightLost = false;
    const retry = vi.fn(async (): Promise<WriteResult> => okWrite({ decisionVersion: 1 }));
    const { itemDecide, refreshReads } = setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      read: params => {
        const item = makeDetail('VF-002');
        return done(makeReview({ canDecide: !rightLost, selected: params.itemId ? item : null }));
      },
      decide: async () => ({ outcome: 'unknown', data: null, version: null, fieldErrors: [], message: 'timeout', retry }),
    });
    fillAndSave('확인', '결과 모름');
    await waitFor(() => expect(drawer().getByRole('button', { name: '같은 요청 다시 확인' })).toBeEnabled());
    rightLost = true;
    refreshReads();
    await waitFor(() => expect(drawer().getByRole('button', { name: '같은 요청 다시 확인' })).toBeDisabled());
    expect(drawer().getByText('기록 권한이 다시 확인되면 같은 요청으로 결과를 확인할 수 있습니다.')).toBeVisible();
    fireEvent.click(drawer().getByRole('button', { name: '같은 요청 다시 확인' }));
    expect(retry).not.toHaveBeenCalled();
    rightLost = false;
    refreshReads();
    await waitFor(() => expect(drawer().getByRole('button', { name: '같은 요청 다시 확인' })).toBeEnabled());
    fireEvent.click(drawer().getByRole('button', { name: '같은 요청 다시 확인' }));
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    expect(itemDecide).toHaveBeenCalledTimes(1);
  });

  const missingApply = (missingCount: number) => ({
    included: [{ itemId: 'VF-001', itemKind: 'single' as const, reviewKind: 'defect_candidate' as const, decision: decision('confirm', '김검토', 1) }],
    excluded: [], missingCount,
  });
  const isMissingRead = (params: Record<string, unknown>) => Array.isArray(params.exceptions) && params.exceptions.includes('missing');

  it('F2: apply submit stays blocked while the missing-items page loads', () => {
    const { vfFollowupCreate } = setup({
      read: params => isMissingRead(params) ? { status: 'loading', data: null } : done(makeReview({ apply: missingApply(1) })),
    });
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    expect(dialog().getByText('빠진 항목을 불러오는 중…')).toBeVisible();
    expect(dialog().getByRole('button', { name: '요청 만들기' })).toBeDisabled();
    fireEvent.click(dialog().getByRole('button', { name: '요청 만들기' }));
    expect(vfFollowupCreate).not.toHaveBeenCalled();
  });

  it('F2: a failed missing-items page blocks submit and offers a page retry inside the confirm', async () => {
    let fail = true;
    const missingRow = makeRow('VF-006', { reviewState: 'missing', pending: false, waitingReason: null });
    const { vfFollowupCreate } = setup({
      read: params => {
        if (isMissingRead(params)) return fail ? { status: 'error', data: null, code: 'timeout' } : done(makeReview({ rows: [missingRow], apply: missingApply(1) }));
        return done(makeReview({ apply: missingApply(1) }));
      },
    });
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    await waitFor(() => expect(dialog().getByText('빠진 항목을 불러오지 못했습니다.')).toBeVisible());
    expect(dialog().getByRole('button', { name: '요청 만들기' })).toBeDisabled();
    fail = false;
    fireEvent.click(dialog().getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(dialog().getByText(/VF-006/)).toBeVisible());
    expect(dialog().getByRole('button', { name: '요청 만들기' })).toBeEnabled();
    fireEvent.click(dialog().getByRole('button', { name: '요청 만들기' }));
    await waitFor(() => expect(vfFollowupCreate).toHaveBeenCalledTimes(1));
  });

  it.each([
    { label: 'first page', page: 'first' as const },
    { label: 'next page', page: 'next' as const },
  ])('F2: a missing-items $label of another revision closes the confirm, re-reads the list and sends nothing', async ({ page }) => {
    let phase: 'v1' | 'v2' = 'v1';
    const { vfFollowupCreate, vfRead } = setup({
      read: params => {
        if (isMissingRead(params)) {
          const second = params.cursor === 'missing-p2';
          if (page === 'first' || second) phase = 'v2';
          return done(makeReview({
            verdictRevision: phase === 'v1' ? 'revision-1' : 'revision-2', decisionSetDigest: phase === 'v1' ? DIGEST_1 : DIGEST_2,
            rows: [makeRow(second ? 'VF-008' : 'VF-006', { reviewState: 'missing', pending: false, waitingReason: null })],
            nextCursor: page === 'next' && !second ? 'missing-p2' : null, apply: missingApply(2),
          }));
        }
        return done(makeReview({ verdictRevision: phase === 'v1' ? 'revision-1' : 'revision-2', decisionSetDigest: phase === 'v1' ? DIGEST_1 : DIGEST_2, apply: missingApply(2) }));
      },
    });
    const listReads = () => vfRead.mock.calls.filter(([params]) => !isMissingRead(params) && !params.itemId).length;
    const before = listReads();
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(followups().getByText('결정이 바뀌었습니다. 포함할 결정을 다시 확인해 주세요.')).toBeVisible();
    expect(listReads()).toBeGreaterThan(before);
    expect(vfFollowupCreate).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'the remembered first-page candidate was decided meanwhile', laterPending: ['VF-003'], expected: 'VF-003' },
    { label: 'the last page answers 0 pending', laterPending: [], expected: null },
  ])('F3: on wrap the scan re-reads the first pending page instead of opening a stale candidate ($label)', async ({ laterPending, expected }) => {
    let saved = false;
    let pending = new Set(['VF-001', 'VF-003', 'VF-150']);
    const rowOf = (id: string) => makeDetail(id, {
      pending: pending.has(id), waitingReason: pending.has(id) ? 'undecided' : null,
      decisionVersion: pending.has(id) ? 0 : 1, currentDecision: pending.has(id) ? null : decision('confirm', '다른검토', 1),
    });
    const ids = ['VF-001', 'VF-003', 'VF-150'];
    const counts = () => ({ all: 3, pending: pending.size, stale: 0, hold: 0, missing: 0 });
    setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-150' },
      read: params => {
        if (params.limit === 100) {
          if (params.cursor === 'scan-p2') {
            // Another reviewer decided page one's candidates before page two answers.
            pending = new Set(laterPending);
            return done(makeReview({ counts: counts(), rows: ['VF-150'].filter(id => pending.has(id)).map(rowOf), nextCursor: null }));
          }
          return done(makeReview({ counts: counts(), rows: ['VF-001', 'VF-003'].filter(id => pending.has(id)).map(rowOf), nextCursor: saved && pending.has('VF-001') ? 'scan-p2' : null }));
        }
        const all = ids.map(rowOf);
        return done(makeReview({ counts: counts(), rows: all, selected: params.itemId ? all.find(r => r.itemId === params.itemId) ?? null : null }));
      },
      decide: async () => { saved = true; pending.delete('VF-150'); return okWrite({ decisionVersion: 1 }); },
    });
    fillAndSave('확인', '끝 항목 저장');
    if (expected) {
      await waitFor(() => expect(drawer().getByTestId('vf-review-drawer')).toHaveAttribute('data-vf-item', expected));
      expect(drawer().getByText('결정을 기록했습니다. 다음 항목입니다.')).toBeVisible();
    } else {
      await waitFor(() => expect(drawer().getByText(/결정을 기록했습니다/)).toBeVisible());
      await act(async () => {});
      expect(drawer().getByTestId('vf-review-drawer')).toHaveAttribute('data-vf-item', 'VF-150');
      expect(drawer().queryByText('결정을 기록했습니다. 다음 항목입니다.')).toBeNull();
    }
    expect(drawer().getByTestId('vf-review-drawer')).not.toHaveAttribute('data-vf-item', 'VF-001');
  });

  it('F1: a scan that keeps answering 0 pending while list and detail report a pending item offers the scan-only retry', async () => {
    let saved = false;
    const { itemDecide } = setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      read: params => {
        const vf2 = makeDetail('VF-002', { pending: !saved, decisionVersion: saved ? 1 : 0, currentDecision: saved ? decision('confirm', '나검토', 1) : null });
        const vf5 = makeDetail('VF-005');
        if (params.limit === 100) return done(makeReview({ counts: { all: 2, pending: 0, stale: 0, hold: 0, missing: 0 }, rows: [] }));
        return done(makeReview({ counts: { all: 2, pending: 1, stale: 0, hold: 0, missing: 0 }, rows: [vf2, vf5], selected: params.itemId === 'VF-002' ? vf2 : null }));
      },
      decide: async () => { saved = true; return okWrite({ decisionVersion: 1 }); },
    });
    fillAndSave('확인', '늦은 0건');
    await waitFor(() => expect(drawer().getByRole('button', { name: '다음 항목 다시 찾기' })).toBeVisible());
    expect(drawer().queryByText(/모두 처리했습니다/)).toBeNull();
    expect(itemDecide).toHaveBeenCalledTimes(1);
  });
  it('R2: «다음 항목 다시 찾기» drops the stale pending count and re-reads, so it completes once another reviewer decided the item', async () => {
    let saved = false;
    let otherDecided = false;
    const { itemDecide } = setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      read: params => {
        const vf2 = makeDetail('VF-002', { pending: !saved, waitingReason: saved ? null : 'undecided', decisionVersion: saved ? 1 : 0, currentDecision: saved ? decision('confirm', '나검토', 1) : null });
        const vf5 = makeDetail('VF-005', { pending: !otherDecided, waitingReason: otherDecided ? null : 'undecided', decisionVersion: otherDecided ? 1 : 0, currentDecision: otherDecided ? decision('reject', '다른검토', 1) : null });
        const pendingCount = (saved ? 0 : 1) + (otherDecided ? 0 : 1);
        if (params.limit === 100) return done(makeReview({ counts: { all: 2, pending: 0, stale: 0, hold: 0, missing: 0 }, rows: [] }));
        return done(makeReview({ counts: { all: 2, pending: pendingCount, stale: 0, hold: 0, missing: 0 }, rows: [vf2, vf5], selected: params.itemId === 'VF-002' ? vf2 : null }));
      },
      decide: async () => { saved = true; return okWrite({ decisionVersion: 1 }); },
    });
    fillAndSave('확인', '낡은 관측');
    await waitFor(() => expect(drawer().getByRole('button', { name: '다음 항목 다시 찾기' })).toBeVisible());
    // Another reviewer decides VF-005; nothing re-reads the list until the retry does.
    otherDecided = true;
    fireEvent.click(drawer().getByRole('button', { name: '다음 항목 다시 찾기' }));
    await waitFor(() => expect(drawer().getByText('결정을 기록했습니다. 이 시도에서 결정할 항목을 모두 처리했습니다.')).toBeVisible());
    expect(drawer().queryByRole('button', { name: '다음 항목 다시 찾기' })).toBeNull();
    expect(itemDecide).toHaveBeenCalledTimes(1);
  });

  it('R3: a decision-error retry blocked by canDecide false says why, and sends nothing until the right returns', async () => {
    let rightLost = false;
    const retry = vi.fn(async (): Promise<WriteResult> => okWrite({ decisionVersion: 1 }));
    const { itemDecide, refreshReads } = setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
      read: params => {
        const item = makeDetail('VF-002');
        return done(makeReview({ canDecide: !rightLost, selected: params.itemId ? item : null }));
      },
      decide: async () => ({ outcome: 'error', data: null, version: null, fieldErrors: [], message: 'http_503', retry }),
    });
    fillAndSave('확인', '오류 뒤 권한 상실');
    await waitFor(() => expect(drawer().getByRole('button', { name: '같은 요청 다시 확인' })).toBeEnabled());
    expect(drawer().queryByText('기록 권한이 다시 확인되면 같은 요청으로 결과를 확인할 수 있습니다.')).toBeNull();
    rightLost = true;
    refreshReads();
    await waitFor(() => expect(drawer().getByRole('button', { name: '같은 요청 다시 확인' })).toBeDisabled());
    expect(drawer().getByText('기록 권한이 다시 확인되면 같은 요청으로 결과를 확인할 수 있습니다.')).toBeVisible();
    fireEvent.click(drawer().getByRole('button', { name: '같은 요청 다시 확인' }));
    expect(retry).not.toHaveBeenCalled();
    rightLost = false;
    refreshReads();
    await waitFor(() => expect(drawer().getByRole('button', { name: '같은 요청 다시 확인' })).toBeEnabled());
    expect(drawer().queryByText('기록 권한이 다시 확인되면 같은 요청으로 결과를 확인할 수 있습니다.')).toBeNull();
    fireEvent.click(drawer().getByRole('button', { name: '같은 요청 다시 확인' }));
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    expect(itemDecide).toHaveBeenCalledTimes(1);
  });

  it('R4: a second cursor_invalid drops the expired cursor, so the missing-items retry restarts from the first page', async () => {
    // Cursors issued while the store is churning expire before use; after it settles, page one issues a usable cursor.
    let churning = true;
    const missingRow = (id: string) => makeRow(id, { reviewState: 'missing', pending: false, waitingReason: null });
    const { vfFollowupCreate, vfRead } = setup({
      read: params => {
        if (isMissingRead(params)) {
          if (params.cursor === undefined) return done(makeReview({ rows: [missingRow('VF-006')], nextCursor: churning ? 'missing-expired' : 'missing-live', apply: missingApply(2) }));
          if (params.cursor === 'missing-live') return done(makeReview({ rows: [missingRow('VF-008')], nextCursor: null, apply: missingApply(2) }));
          return { status: 'error', data: null, code: 'cursor_invalid' };
        }
        return done(makeReview({ apply: missingApply(2) }));
      },
    });
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    await waitFor(() => expect(dialog().getByText('빠진 항목을 불러오지 못했습니다.')).toBeVisible());
    expect(dialog().getByRole('button', { name: '요청 만들기' })).toBeDisabled();
    churning = false;
    fireEvent.click(dialog().getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(dialog().getByText(/VF-008/)).toBeVisible());
    expect(dialog().getByText(/VF-006/)).toBeVisible();
    expect(dialog().getByRole('button', { name: '요청 만들기' })).toBeEnabled();
    const cursors = vfRead.mock.calls.filter(([params]) => isMissingRead(params)).map(([params]) => params.cursor ?? 'first');
    // Page one, expired cursor, one automatic restart, expired again (failed); the retry starts over from page one.
    expect(cursors).toEqual(['first', 'missing-expired', 'first', 'missing-expired', 'first', 'missing-live']);
    fireEvent.click(dialog().getByRole('button', { name: '요청 만들기' }));
    await waitFor(() => expect(vfFollowupCreate).toHaveBeenCalledTimes(1));
  });

  it('R5: opening the apply confirm from the completion banner clears an earlier «결정이 바뀌었습니다» notice', async () => {
    let phase: 'v1' | 'v2' = 'v1';
    let saved = false;
    const revision = () => (phase === 'v1' ? 'revision-1' : 'revision-2');
    const digest = () => (phase === 'v1' ? DIGEST_1 : DIGEST_2);
    setup({
      read: params => {
        if (isMissingRead(params)) {
          phase = 'v2';
          return done(makeReview({ verdictRevision: revision(), decisionSetDigest: digest(), rows: [makeRow('VF-006', { reviewState: 'missing', pending: false, waitingReason: null })], apply: missingApply(1) }));
        }
        const vf2 = makeDetail('VF-002', { pending: !saved, waitingReason: saved ? null : 'undecided', decisionVersion: saved ? 1 : 0, currentDecision: saved ? decision('confirm', '나검토', 1) : null });
        const vf1 = makeDetail('VF-001', { pending: false, waitingReason: null, decisionVersion: 1, currentDecision: decision('confirm', '김검토', 1) });
        return done(makeReview({
          verdictRevision: revision(), decisionSetDigest: digest(), apply: missingApply(1),
          counts: { all: 2, pending: saved ? 0 : 1, stale: 0, hold: 0, missing: 1 }, rows: [vf1, vf2],
          selected: params.itemId === 'VF-002' ? vf2 : null,
        }));
      },
      decide: async () => { saved = true; return okWrite({ decisionVersion: 1 }); },
    });
    const notice = '결정이 바뀌었습니다. 포함할 결정을 다시 확인해 주세요.';
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    await waitFor(() => expect(followups().getByText(notice)).toBeVisible());

    fireEvent.click(panel().getByRole('button', { name: 'VF-002' }));
    fillAndSave('확인', '마지막 저장');
    await waitFor(() => expect(drawer().getByText('결정을 기록했습니다. 이 시도에서 결정할 항목을 모두 처리했습니다.')).toBeVisible());
    fireEvent.click(drawer().getByRole('button', { name: '검토 묶음 적용' }));
    await waitFor(() => expect(dialog().getByText(/VF-006/)).toBeVisible());
    expect(screen.queryByText(notice)).toBeNull();
  });
});
