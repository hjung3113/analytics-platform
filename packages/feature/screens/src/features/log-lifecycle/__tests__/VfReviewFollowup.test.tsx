import { useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project, ReadState, RoundDetail, ScreenProps, WriteResult } from '../contracts';
import type { VfChoice, VfFollowup, VfReference, VfReview, VfRow } from '../VfReview.types';
import { fakeUi, RoundFrame } from './presentation';

const project = { id: 'project', model: { code: 'SYN-300' } } as Project;
const openRound = (status: 'open' | 'closed' = 'open') => ({
  id: 'round', projectId: 'project', seq: 3, status, gateDecisions: [],
  sampleSet: { files: [] }, gateAvailability: {
    projectVersion: '1', targetStage: null, reasons: [], basis: null,
    decisions: { approved: { allowed: false, reasons: [] }, rejected: { allowed: false, reasons: [] }, exception: { allowed: false, reasons: [] } },
  },
}) as unknown as RoundDetail;
const attempt = { id: 'attempt', attemptNo: 1, outcome: 'succeeded', counts: {}, manifestMatches: true };
const request = { id: 'request', roundId: 'round', projectId: project.id, attempts: [attempt] };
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
    confirmedDefect: false, staleReconfirmEligible: false, applyState: 'unapplied', reasonReentryRequired: false,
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

const panel = () => within(screen.getByRole('tabpanel', { name: /로그 검증 항목/ }));
const followups = () => within(screen.getByTestId('vf-followups'));
const dialog = () => within(screen.getByRole('alertdialog'));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('VF follow-up area (#3426 part c)', () => {
  it.each(['open request', 'history entry'])('uses the short request identifier in the %s when the requester has only a UUID', surface => {
    const actorId = '14470000-0000-4000-8000-000000342642';
    const followupId = 'd837a419-1833-4fe3-9e36-058c8730bed9';
    const open = makeFollowup({ followupId, requestedByActorId: actorId });
    const isOpen = surface === 'open request';
    setup({
      read: () => done(makeReview({
        followups: {
          open: isOpen ? open : null,
          lastSuccessfulApply: null,
          history: isOpen ? [] : [{ ...open, state: 'cancelled' }],
          hasMoreHistory: false,
          updateNeeded: false,
        },
      })),
    });
    expect(screen.getByTestId('vf-followups')).not.toHaveTextContent(actorId);
    expect(screen.getByTestId('vf-followups')).not.toHaveTextContent(followupId);
    expect(followups().getByText(/d837a419/)).toBeVisible();
  });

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

  it('shortens UUID item labels in the Round review and apply confirmation', async () => {
    const itemId = 'af038e23-68bd-4da9-b2f3-43cbe63a256c';
    const excludedId = 'd837a419-1833-4fe3-9e36-058c8730bed9';
    const missingId = 'c0b75f16-9f03-4344-97be-373b68c05522';
    const review = makeReview();
    setup({ read: params => done(Array.isArray(params.exceptions) && params.exceptions.includes('missing') ? makeReview({ rows: [makeRow(missingId, { reviewState: 'missing', pending: false })] }) : {
      ...review,
      rows: [makeRow(itemId)],
      apply: { ...review.apply, included: [{ itemId, itemKind: 'single', reviewKind: 'defect_candidate', decision: decision('confirm', '김검토', 1) }], excluded: [{ itemId: excludedId, itemKind: 'single', reviewKind: 'defect_candidate', reason: 'pending' }], missingCount: 1 },
    }) });
    expect(panel().getByRole('button', { name: 'af038e23…' })).toBeVisible();
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    for (const [id, label] of [[itemId, 'af038e23…'], [excludedId, 'd837a419…'], [missingId, 'c0b75f16…']] as const) {
      expect(await dialog().findByText(label)).toBeVisible();
      expect(screen.getByRole('alertdialog')).not.toHaveTextContent(id);
    }
  });

  it('names a retired apply and the item excluded for its reason in the history and the confirmation', async () => {
    const retired = makeFollowup({ followupId: 'f-retired', state: 'reason_reentry_required' });
    const row = makeRow('VF-LEGACY', { pending: false, waitingReason: null, currentDecision: decision('confirm', '김검토', 1), decisionVersion: 1, reasonReentryRequired: true });
    const review = makeReview();
    setup({ read: () => done({
      ...review, rows: [row],
      followups: { open: null, lastSuccessfulApply: null, history: [retired], hasMoreHistory: false, updateNeeded: false },
      apply: {
        included: review.apply.included,
        excluded: [{ itemId: 'VF-LEGACY', itemKind: 'single', reviewKind: 'defect_candidate', reason: 'reason_reentry_required' }],
        missingCount: 0,
      },
    }) });
    expect(panel().getByRole('table').querySelector('tbody')).toHaveTextContent('사유 다시 입력 필요');
    expect(followups().getByText('사유 다시 입력 필요')).toBeVisible();
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    const label = await dialog().findByText(/사유 다시 입력 필요/);
    expect(label.closest('li')).toHaveTextContent('VF-LEGACY');
  });

  it('shows and copies the exact unavailable report locator', async () => {
    const id = 'af038e23-68bd-4da9-b2f3-43cbe63a256c';
    const entry = makeFollowup({ state: 'succeeded', reportRef: makeReportRef(id) });
    setup({ read: () => done(makeReview({
      followups: { open: null, lastSuccessfulApply: entry, history: [entry], hasMoreHistory: false, updateNeeded: false },
    })) });
    const locator = `artifact:${id}`;
    const shown = followups().getAllByText(text => text.includes(locator));
    expect(shown).toHaveLength(2);
    expect(shown[0]).toHaveClass('break-all');
    vi.stubGlobal('isSecureContext', true);
    const user = userEvent.setup();
    for (const button of followups().getAllByRole('button', { name: '보고서 위치 복사' })) {
      await user.click(button);
      expect(await navigator.clipboard.readText()).toBe(locator);
      await navigator.clipboard.writeText('');
    }
    expect(followups().getAllByRole('button', { name: '보고서 위치 복사' })).toHaveLength(2);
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

  it('passes the original UUID reference to the resolver and keeps the location copyable', async () => {
    const reportRef = makeReportRef('af038e23-68bd-4da9-b2f3-43cbe63a256c');
    const entry = makeFollowup({ state: 'succeeded', reportRef });
    const resolveVfReport = vi.fn(() => 'https://reports.internal.example/report');
    setup({ resolveVfReport, read: () => done(makeReview({
      followups: { open: null, lastSuccessfulApply: entry, history: [entry], hasMoreHistory: false, updateNeeded: false },
    })) });
    expect(resolveVfReport).toHaveBeenCalledWith(reportRef);
    expect(followups().getAllByText(reportRef.locator)).toHaveLength(2);
    vi.stubGlobal('isSecureContext', true);
    const user = userEvent.setup();
    const buttons = followups().getAllByRole('button', { name: '보고서 위치 복사' });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      await user.click(button);
      expect(await navigator.clipboard.readText()).toBe(reportRef.locator);
      await navigator.clipboard.writeText('');
    }
    expect(followups().getAllByRole('link', { name: '보고서 열기' })[0]).toHaveAttribute('href', 'https://reports.internal.example/report');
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
    expect(followups().getByText('종료된 차수에서는 새 후속 처리 요청을 만들 수 없습니다.')).toBeVisible();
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
    expect(dialog().getByText('새 로그 검증 결과가 오면 기존 결정 일부가 ‘근거 변경’이 될 수 있습니다.')).toBeVisible();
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
    expect(followups().getByRole('button', { name: '같은 요청 다시 확인' })).toHaveAttribute('aria-disabled', 'true');
    expect(followups().getByRole('button', { name: '같은 요청 다시 확인' })).not.toBeDisabled();
    expect(vfFollowupCreate).toHaveBeenCalledTimes(1);

    // Right returns via tab switch -> recheck enabled -> replays same request.
    rightLost = false;
    fireEvent.mouseDown(screen.getByRole('tab', { name: '결과·결함' }), { button: 0 });
    fireEvent.mouseDown(screen.getByRole('tab', { name: /로그 검증 항목/ }), { button: 0 });
    await waitFor(() => expect(followups().getByRole('button', { name: '같은 요청 다시 확인' })).not.toHaveAttribute('aria-disabled', 'true'));
    fireEvent.click(followups().getByRole('button', { name: '같은 요청 다시 확인' }));
    await waitFor(() => expect(followups().queryByRole('button', { name: '같은 요청 다시 확인' })).toBeNull());
    expect(retry).toHaveBeenCalledTimes(2);
    expect(vfFollowupCreate).toHaveBeenCalledTimes(1);
  });

  it('hands focus to the review area when the recheck succeeds and its button leaves (#4819)', async () => {
    const retry = vi.fn(async (): Promise<WriteResult> => okWrite({ followupId: 'f-replayed', state: 'queued' }));
    setup({
      read: () => done(makeReview({ canRequestFollowup: true })),
      followupCreate: async () => ({ outcome: 'unknown', data: null, version: null, fieldErrors: [], message: 'timeout', retry }),
    });
    fireEvent.click(followups().getByRole('button', { name: '재병합 요청' }));
    fireEvent.click(dialog().getByRole('button', { name: '요청 만들기' }));
    const recheck = await followups().findByRole('button', { name: '같은 요청 다시 확인' });
    recheck.focus();
    fireEvent.click(recheck);
    await waitFor(() => expect(followups().queryByRole('button', { name: '같은 요청 다시 확인' })).toBeNull());
    expect(document.activeElement === screen.getByTestId('vf-review-items')).toBe(true);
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
    { code: 'proposal_pending', path: 'verdictRevision', expected: '이 시도의 로그 검증 항목이 없습니다.' },
    { code: 'round_closed', path: 'requestId', expected: '종료된 차수에서는 새 후속 처리 요청을 만들 수 없습니다.' },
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
    await waitFor(() => expect(panel().getByText('로그 검증 항목을 찾을 수 없거나 읽을 수 없습니다.')).toBeVisible());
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
    expect(followups().getByRole('button', { name: '같은 요청 다시 확인' })).toHaveAttribute('aria-disabled', 'true');
    expect(followups().getByRole('button', { name: '같은 요청 다시 확인' })).not.toBeDisabled();
    expect(followups().getByText('후속 처리 권한이 다시 확인되면 같은 요청으로 결과를 확인할 수 있습니다.')).toBeVisible();
    fireEvent.click(followups().getByRole('button', { name: '같은 요청 다시 확인' }));
    expect(retry).not.toHaveBeenCalled();

    rightLost = false;
    refreshReads();
    await waitFor(() => expect(followups().getByRole('button', { name: '같은 요청 다시 확인' })).not.toHaveAttribute('aria-disabled', 'true'));
    fireEvent.click(followups().getByRole('button', { name: '같은 요청 다시 확인' }));
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    expect(vfFollowupCreate).toHaveBeenCalledTimes(1);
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

});

describe('an unsent reason to cancel a follow-up request (#4801)', () => {
  const TEXT = '보내지 않은 글';
  const open = makeFollowup();
  const asking = () => screen.queryByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' });
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const reason = () => screen.getByLabelText(/취소 사유 \(한 줄\)/);
  const cancelDialog = () => screen.queryByLabelText(/취소 사유 \(한 줄\)/);
  const closeDialog = () => fireEvent.click(dialog().getByRole('button', { name: '취소' }));
  function openCancel(text?: string) {
    const harness = setup({ read: () => done(makeReview({ followups: { open, lastSuccessfulApply: null, history: [open], hasMoreHistory: false, updateNeeded: false } })) });
    fireEvent.click(followups().getByRole('button', { name: '요청 취소' }));
    if (text) fireEvent.change(reason(), { target: { value: text } });
    return harness;
  }

  it.each(['the close button', 'Escape'])('asks before %s closes the dialog', async way => {
    openCancel(TEXT);
    const close = () => { if (way === 'Escape') fireEvent.keyDown(reason(), { key: 'Escape' }); else closeDialog(); };
    close();
    expect(asking()).toBeVisible();
    fireEvent.click(within(screen.getByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' })).getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(asking()).toBeNull());
    expect(reason()).toHaveValue(TEXT);
    close();
    fireEvent.click(within(screen.getByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' })).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(cancelDialog()).toBeNull());
    expect(reloadAsks()).toBe(false);
  });

  it('asks before the page goes away', () => {
    openCancel(TEXT);
    expect(reloadAsks()).toBe(true);
  });

  it('asks nothing when nothing was typed', async () => {
    openCancel();
    expect(reloadAsks()).toBe(false);
    closeDialog();
    await waitFor(() => expect(cancelDialog()).toBeNull());
    expect(asking()).toBeNull();
  });

  it('asks nothing once the cancellation is sent', async () => {
    const { vfFollowupCancel } = openCancel(TEXT);
    fireEvent.click(dialog().getByRole('button', { name: '요청 취소' }));
    await waitFor(() => expect(vfFollowupCancel).toHaveBeenCalledOnce());
    await waitFor(() => expect(cancelDialog()).toBeNull());
    expect(asking()).toBeNull();
    expect(reloadAsks()).toBe(false);
  });
});
