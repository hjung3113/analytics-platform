// @vitest-environment jsdom
// Moved from @ap/feature-screens `log-lifecycle/__tests__/VfReviewFollowup.test.tsx` (#3809): the after-save tests and the
// review-final tests that decide in the item detail, which now ships in the menu's VfItemDetail. Only the harness changed
// (the Round through `ProjectScreen`, the real detail in the platform frame); every assertion is the original one.
import { useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type Project, type ReadState, type RoundDetail, type ScreenProps, type VfBinding, type VfChoice, type VfDetail, type VfFollowup, type VfReference, type VfReview, type VfRow, type WriteResult,
} from '@ap/feature-screens/operator-screens/log-lifecycle';
import { drawer, installVfDom, vfUi, VfProviders, ProjectScreen } from './test-support';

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
    confirmedDefect: false, staleReconfirmEligible: false, applyState: 'unapplied', reasonReentryRequired: false,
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
  sessionGeneration?: string;
};

function setup(options: HarnessOptions) {
  const vfRead = vi.fn(options.read);
  const itemDecide = vi.fn(options.decide ?? (async () => okWrite({ decisionVersion: 1 })));
  const vfFollowupCreate = vi.fn(options.followupCreate ?? (async () => okWrite({ followupId: 'followup-new', state: 'queued' })));
  const vfFollowupCancel = vi.fn(options.followupCancel ?? (async () => okWrite({ followupId: 'followup-1', state: 'cancelled' })));
  let currentApi: ScreenProps['api'] | undefined;
  const ui = vfUi(() => { if (!currentApi) throw new Error('api before render'); return currentApi; });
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
        useRead: <T,>(name: string, params: Record<string, unknown>, enabled = true, readKey?: string): ReadState<T> => {
          const values: Record<string, unknown> = { projectDetail: project, roundDetail: round, requests: { rows: [request], total: 1 }, requestDetail: request, ruleResults: { rows: [], total: 0 }, validationIssues: { rows: [] } };
          const key = enabled && name === 'vfReviewItems' ? `${readGen}:${JSON.stringify([params, readKey])}` : null;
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
    currentApi = props.api;
    return <ProjectScreen {...props} roundId={round.id} projectId={project.id} />;
  }
  const rendered = render(<Host />, { wrapper: VfProviders });
  return { ...rendered, vfRead, itemDecide, vfFollowupCreate, vfFollowupCancel, rerender: () => act(() => forceRerender?.()), refreshReads: () => act(() => forceReRead?.()) };
}

const panel = () => within(screen.getByRole('tabpanel', { name: /로그 검증 항목/ }));
const followups = () => within(screen.getByTestId('vf-followups'));
const dialog = () => within(screen.getByRole('alertdialog'));
const fillAndSave = (choice: string, reason: string) => {
  fireEvent.click(drawer().getByRole('radio', { name: choice }));
  fireEvent.change(drawer().getByLabelText(/사유 \(한 줄\)/), { target: { value: reason } });
  fireEvent.click(drawer().getByRole('button', { name: '결정 기록' }));
};

beforeEach(() => installVfDom());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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

  it('hides 검토 묶음 적용 in the completion banner when canRequestFollowup is false and draws no return link of its own (#3728)', async () => {
    let saved = false;
    setup({
      initial: { request: request.id, attempt: attempt.id, vfItem: 'VF-002' },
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
    expect(drawer().queryByRole('link', { name: '내 로그 검증 대기로 돌아가기' })).toBeNull();
    expect(panel().queryByRole('link', { name: '내 로그 검증 대기로 돌아가기' })).toBeNull();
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
    expect(drawer().getByText('로그 검증 항목을 찾을 수 없거나 읽을 수 없습니다.')).toBeVisible();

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
  const missingApply = (missingCount: number) => ({
    included: [{ itemId: 'VF-001', itemKind: 'single' as const, reviewKind: 'defect_candidate' as const, decision: decision('confirm', '김검토', 1) }],
    excluded: [], missingCount,
  });
  const isMissingRead = (params: Record<string, unknown>) => Array.isArray(params.exceptions) && params.exceptions.includes('missing');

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
    await waitFor(() => expect(drawer().getByRole('button', { name: '같은 요청 다시 확인' })).not.toHaveAttribute('aria-disabled'));
    rightLost = true;
    refreshReads();
    await waitFor(() => expect(drawer().getByRole('button', { name: '같은 요청 다시 확인' })).toHaveAttribute('aria-disabled', 'true'));
    expect(drawer().getByText('기록 권한이 다시 확인되면 같은 요청으로 결과를 확인할 수 있습니다.')).toBeVisible();
    fireEvent.click(drawer().getByRole('button', { name: '같은 요청 다시 확인' }));
    expect(retry).not.toHaveBeenCalled();
    rightLost = false;
    refreshReads();
    await waitFor(() => expect(drawer().getByRole('button', { name: '같은 요청 다시 확인' })).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(drawer().getByRole('button', { name: '같은 요청 다시 확인' }));
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    expect(itemDecide).toHaveBeenCalledTimes(1);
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
    await waitFor(() => expect(drawer().getByRole('button', { name: '같은 요청 다시 확인' })).not.toHaveAttribute('aria-disabled'));
    expect(drawer().queryByText('기록 권한이 다시 확인되면 같은 요청으로 결과를 확인할 수 있습니다.')).toBeNull();
    rightLost = true;
    refreshReads();
    await waitFor(() => expect(drawer().getByRole('button', { name: '같은 요청 다시 확인' })).toHaveAttribute('aria-disabled', 'true'));
    expect(drawer().getByText('기록 권한이 다시 확인되면 같은 요청으로 결과를 확인할 수 있습니다.')).toBeVisible();
    fireEvent.click(drawer().getByRole('button', { name: '같은 요청 다시 확인' }));
    expect(retry).not.toHaveBeenCalled();
    rightLost = false;
    refreshReads();
    await waitFor(() => expect(drawer().getByRole('button', { name: '같은 요청 다시 확인' })).not.toHaveAttribute('aria-disabled'));
    expect(drawer().queryByText('기록 권한이 다시 확인되면 같은 요청으로 결과를 확인할 수 있습니다.')).toBeNull();
    fireEvent.click(drawer().getByRole('button', { name: '같은 요청 다시 확인' }));
    await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    expect(itemDecide).toHaveBeenCalledTimes(1);
  });

  it('distinguishes repeated titles in missing items after loading the preview', async () => {
    const rows = ['signal-a', 'signal-b'].map(itemId => makeRow(itemId, {
      title: '합성 공정 검수', reviewState: 'missing', pending: false, waitingReason: null,
    }));
    setup({ read: params => done(makeReview({
      rows: isMissingRead(params) ? rows : [],
      apply: missingApply(2),
    })) });
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    for (const { itemId } of rows) {
      expect(await dialog().findByText(`합성 공정 검수 · ${itemId}`)).toHaveAttribute('title', itemId);
    }
  });

  it('keeps authored names reserved when disambiguating the missing-item preview', async () => {
    const rows = [
      ['signal-a', 'Seal check'], ['signal-b', 'Seal check'], ['signal-c', 'Seal check · signal-a'],
    ].map(([itemId, title]) => makeRow(itemId!, { title, reviewState: 'missing', pending: false, waitingReason: null }));
    setup({ read: params => done(makeReview({ rows: isMissingRead(params) ? rows : [], apply: missingApply(3) })) });
    fireEvent.click(followups().getByRole('button', { name: '검토 묶음 적용' }));
    expect(await dialog().findByText('Seal check · signal-a · 2')).toHaveAttribute('title', 'signal-a');
    expect(dialog().getByText('Seal check · signal-a')).toHaveAttribute('title', 'signal-c');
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
