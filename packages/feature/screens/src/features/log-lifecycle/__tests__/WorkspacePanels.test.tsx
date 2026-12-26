import { ProjectScreen } from './presentation';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import { WorkspaceSendPanel } from '../WorkspaceSendPanel';
import type { GateDecision, Presentation, RoundDetail, RoundWorkspace, RuleResult, ScreenProps } from '../contracts';

const { copy } = vi.hoisted(() => ({ copy: vi.fn() }));
vi.mock('@ap/ui', async importOriginal => ({ ...await importOriginal<typeof import('@ap/ui')>(), copyText: copy }));

const id = '14470000-0000-4000-8000-000000000393';
const project = { id, modelId: id, model: null, softwareId: null, softwareLabel: null, kind: 'new', stage: 'alpha',
  owner: { id, displayName: '합성 담당자' }, targetDate: null, version: '1', openRound: { id, seq: 1 } };
const newerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const olderId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const at = '2026-11-03T00:00:00Z';
const round: RoundWorkspace['rounds'][number] = {
  id, seq: 1, stage: 'alpha', status: 'open', sampleCount: 1, validation: 'none', gateDecision: null,
  latestRequestCreatedAt: null, latestAttempt: null, latestOpinions: [], vfSnapshot: null, ruleChanges: null, failureCount: 0,
  roundLogFiles: { seq: 1, roundId: id, rows: [{ seq: 1, fileRef: 'file', entryName: '합성.gz',
    attachmentId: id, contentSha256: 'a'.repeat(64), lineCount: 3, byteCount: 20, result: 'fail', deleted: false,
    change: null, firstFailure: { line: 2, ruleId: 'SYN-01' } }] },
};
const material = { id, name: '합성 명세서', sizeBytes: 1, mimeType: 'text/plain', linkedAt: at, uploadedByActorId: id };
const latestAttempt = { id, outcome: 'succeeded', verdict: 'fail', startedAt: at, endedAt: at, workerKind: 'validator', workerName: 'SYNTHETIC', executorVersion: '1.0' };
const ui: Presentation = {
  page: parts => <main>{parts.children}</main>, timeline: () => null, trust: () => null,
  table: parts => <table aria-label={typeof parts.title === 'string' ? parts.title : undefined}><tbody>{parts.rows.map(row => <tr key={row.id}>{parts.columns.map(col => <td key={col.id}>{col.cell(row)}</td>)}</tr>)}</tbody></table>,
  drawer: parts => <div role="dialog" aria-label={typeof parts.title === 'string' ? parts.title : undefined}>{parts.subtitle}{parts.body}</div>,
};
const rule: RuleResult = { id, ruleId: 'SYN-01', expected: '합성 규칙', observed: null, result: 'FAIL', required: true,
  hasExcerpt: false, evidence: [{ fileRef: 'file', fileSha256: 'a'.repeat(64), line: 2, hasExcerpt: false }] };
const decision: GateDecision = { id, decision: 'approved', targetStage: 'beta', reason: '합성 검수 완료', decidedBy: project.owner, at,
  selfApproved: false, exception: null, basis: null, basisSummary: { attemptCount: 1, decisiveVerdict: 'fail', evidenceLinkCount: 1 } };
const detail = { ...round, projectId: id, sampleSet: { files: [{ fileRef: 'file', order: 1, sha256: 'a'.repeat(64) }] } };
function open(selected: typeof round, files?: NonNullable<Parameters<typeof ProjectScreen>[0]['files']>, failure = rule, lang?: 'ko' | 'en',
  { canRound = true, detailLoading = false, snapshotAttempt = selected.vfSnapshot?.attemptId }: {
    canRound?: boolean; detailLoading?: boolean; snapshotAttempt?: string;
  } = {}) {
  const navigate = vi.fn();
  const completed = selected.latestCompletedVerdict ?? (selected.latestAttempt?.outcome === 'succeeded' ? selected.latestAttempt.verdict : null);
  const basis = completed !== null ? { decisiveAttemptId: id, decisiveVerdict: completed,
    attempts: [{ requestId: id, attemptId: id, verdict: completed }] } : null;
  const candidates = [
    { attemptId: id, rule: failure },
    { attemptId: id, rule: { ...rule, id: newerId, ruleId: 'SYN-PASS', result: 'PASS' } },
    { attemptId: olderId, rule: { ...rule, id: olderId, ruleId: 'SYN-STALE' } },
  ];
  const snapshot = selected.vfSnapshot;
  const values: Record<string, unknown> = {
    roundWorkspace: { project, rounds: [selected], materials: { rows: [material] } },
    roundDetail: { ...detail, gateAvailability: { basis, reasons: [], decisions: {
      approved: { allowed: false, reasons: [] }, rejected: { allowed: false, reasons: [] }, exception: { allowed: false, reasons: [] },
    } }, gateDecisions: selected.gateDecision ? [decision] : [] },
    requests: { rows: [], total: 0 },
    requestDetail: snapshot && { id: snapshot.requestId, roundId: selected.id, projectId: project.id,
      attempts: [{ ...latestAttempt, id: snapshotAttempt, attemptNo: 1 }] },
    vfReviewItems: { verdictRevision: null },
    evidenceStates: { rows: [{ evidenceIndex: 0, evidenceRef: failure.evidence[0], sourceState: 'not_checked', excerptState: 'not_submitted' }] },
  };
  const api: ScreenProps['api'] = { useRead: <T,>(name: string, params: Record<string, unknown>) => {
    if (name === 'roundDetail' && detailLoading) return { status: 'loading', data: null, retry: vi.fn() };
    const results = Array.isArray(params.results) ? params.results : null;
    const rows = candidates.filter(row => (!params.attemptId || row.attemptId === params.attemptId) &&
      (!results || results.includes(row.rule.result))).map(row => row.rule);
    const data = name === 'ruleResults' ? { rows, total: rows.length } : values[name] ?? null;
    return { status: 'done', data: data as T | null, retry: vi.fn() };
  }, useAction: () => ({ pending: false, run: vi.fn() }) };
  render(<MenuQueryHost navigate={navigate} lang={lang}><ProjectScreen projectId={id} api={api} ui={ui} actorId={id} {...(files ? { files } : {})} canRound={canRound} canProject canGate setSelection={vi.fn()} /></MenuQueryHost>);
  return navigate;
}
function stage(name: string) {
  return within(screen.getByRole('list', { name: '작업 진행' })).getByRole('button', { name });
}

afterEach(cleanup);
it('opens the next stage by default', () => {
  open(round);
  expect(stage('자동 검증')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('heading', { name: '1차 자동 검증' })).toBeVisible();
});
it.each([
  { lang: 'ko', validation: 'queued', latest: '최신 실행', label: '요청 대기', hint: '검증이 실행되면 결과가 여기 나옵니다.' },
  { lang: 'ko', validation: 'claimed', latest: '최신 실행', label: '실행 중', hint: '검증이 끝나면 결과가 여기 나옵니다.' },
  { lang: 'en', validation: 'queued', latest: 'Latest execution', label: 'Queued', hint: 'Results will appear here when validation runs.' },
  { lang: 'en', validation: 'claimed', latest: 'Latest execution', label: 'Running', hint: 'Results will appear here when validation finishes.' },
] as const)('shows $validation validation as a read-only next step in $lang', ({ lang, validation, latest, label, hint }) => {
  const requestAt = '2026-11-02T00:00:00Z';
  open({ ...round, validation, latestRequestCreatedAt: requestAt,
    latestAttempt: validation === 'queued' ? latestAttempt : { ...latestAttempt, outcome: 'running', endedAt: null, verdict: null },
  }, undefined, rule, lang);
  const nextBlock = screen.getByText(hint).closest<HTMLElement>('[role="status"]');
  const latestValue = screen.getByText(latest).nextElementSibling;
  if (!nextBlock || !(latestValue instanceof HTMLElement)) throw new Error('Expected next action and latest execution containers');
  const latestBadge = within(latestValue).getByText(label);
  expect.soft(within(nextBlock).queryByRole('button')).toBeNull();
  expect.soft(within(nextBlock).queryByText(label)?.isEqualNode(latestBadge)).toBe(true);
  expect.soft([...nextBlock.querySelectorAll('time')].map(time => time.dateTime)).toEqual([validation === 'queued' ? requestAt : at]);
  expect.soft(within(nextBlock).queryByText(hint)).toBeVisible();
});
it.each([
  [latestAttempt, ['validator', 'SYNTHETIC', '1.0']],
  [{ ...latestAttempt, workerKind: null, workerName: null, executorVersion: null }, ['알 수 없음', '알 수 없음', '알 수 없음']],
])('shows the attempt worker identity or fallback (%j)', (attempt, labels) => {
  open({ ...round, latestAttempt: attempt });
  fireEvent.click(stage('자동 검증'));
  ['작업자 종류', '작업자 이름', '작업자 버전'].forEach((field, index) => {
    expect(screen.getByText(field).nextElementSibling?.textContent).toBe(labels[index]);
  });
});
it('opens a failed rule through its file and line evidence', () => {
  const navigate = open({ ...round, latestAttempt, failureCount: 1 });
  fireEvent.click(stage('자동 검증'));
  fireEvent.click(screen.getByRole('button', { name: /SYN-01/ }));
  fireEvent.click(screen.getByRole('button', { name: /file:2/ }));
  expect(navigate).toHaveBeenCalledWith(expect.stringContaining('sourceFocus=1%3A2'));
});
it.each(['claimed', 'failed'])('shows only the completed attempt’s failures during a newer %s attempt', outcome => {
  open({ ...round, validation: outcome, latestCompletedVerdict: 'fail', failureCount: 1,
    latestAttempt: { ...latestAttempt, id: newerId, outcome, verdict: null } });
  fireEvent.click(stage('자동 검증'));
  expect(screen.getByText('완료 시도 판정').nextElementSibling).toHaveTextContent('실패');
  const table = within(screen.getByRole('table', { name: '실패 규칙' }));
  expect(table.getAllByRole('row')).toHaveLength(1);
  expect(table.getByRole('button', { name: /SYN-01/ })).toBeVisible();
});
it('embeds the existing VF review panel in the workspace', () => {
  open({ ...round, vfSnapshot: { requestId: id, attemptId: id, itemCount: 0, pendingCount: 0, verdictRevision: '1', recordedAt: at } });
  fireEvent.click(stage('검수'));
  expect(screen.getByRole('heading', { name: '1차 검수' })).toBeVisible();
  expect(within(screen.getByTestId('vf-review-items')).getByText('이 시도의 로그 검증 항목이 없습니다.')).toBeVisible();
});

it('withholds the VF review panel when the snapshot attempt is absent from the request', () => {
  open({ ...round, vfSnapshot: { requestId: id, attemptId: id, itemCount: 0, pendingCount: 0, verdictRevision: '1', recordedAt: at } },
    undefined, rule, undefined, { snapshotAttempt: newerId });
  fireEvent.click(stage('검수'));
  expect(screen.getByRole('heading', { name: '1차 검수' })).toBeVisible();
  expect(screen.queryByTestId('vf-review-items')).toBeNull();
});

it('copies the results and review opinion as a plain-text email summary', async () => {
  copy.mockResolvedValue(true);
  open({ ...round, latestAttempt, failureCount: 1, gateDecision: decision.decision });
  fireEvent.click(stage('결과 정리'));
  fireEvent.click(screen.getByRole('button', { name: '메일 요약 복사' }));
  await waitFor(() => expect(screen.getByText('복사했습니다.')).toBeVisible());
  expect(copy.mock.calls[0]?.[0]).toContain('완료 시도 판정: 실패\nGate: 승인\n실패 근거 수: 1');
  expect(screen.getByText('Gate', { selector: 'dt' }).nextElementSibling?.textContent).toBe('승인');
  expect(screen.getByText('VF 검토 스냅샷').nextElementSibling).toHaveTextContent('스냅샷 없음');
  expect(copy.mock.calls[0]?.[0]).toContain('VF 검토 스냅샷: 스냅샷 없음');
  expect(copy.mock.calls[0]?.[0]).toContain('검수 의견: 합성 검수 완료');
});

it('shows a recorded snapshot with zero counts as zeros on screen, in the mail and in the workbook', async () => {
  copy.mockClear().mockResolvedValue(true);
  const exportResults = vi.fn().mockResolvedValue(undefined);
  open({ ...round, latestAttempt, failureCount: 1, gateDecision: decision.decision,
    vfSnapshot: { requestId: id, attemptId: id, itemCount: 0, pendingCount: 0, verdictRevision: '1', recordedAt: at },
  }, {
    materials: () => null, materialUpload: () => null, logUpload: () => null, logs: () => null,
    resultSend: { exportResults, sendForm: () => null },
  });
  fireEvent.click(stage('결과 정리'));
  expect.soft(screen.queryByText('검토 항목')?.nextElementSibling?.textContent).toBe('0');
  expect.soft(screen.queryByText('결정 필요')?.nextElementSibling?.textContent).toBe('0');
  expect.soft(screen.queryByText('스냅샷 없음')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '메일 요약 복사' }));
  await waitFor(() => expect(screen.getByText('복사했습니다.')).toBeVisible());
  expect.soft(copy.mock.lastCall?.[0]).toContain('검토 항목: 0\n결정 필요: 0');
  expect.soft(copy.mock.lastCall?.[0]).not.toContain('스냅샷 없음');

  const xlsx = screen.getByRole('button', { name: 'XLSX 내려받기' });
  fireEvent.click(xlsx);
  await waitFor(() => expect(xlsx).toBeEnabled());
  const info = exportResults.mock.lastCall?.[3];
  expect.soft(info).toEqual(expect.arrayContaining([['검토 항목', '0'], ['결정 필요', '0']]));
  expect.soft(info).not.toEqual(expect.arrayContaining([['VF 검토 스냅샷', expect.anything()]]));
});

it('exports visible files, first failures and review summary from the stage Round', async () => {
  const exportResults = vi.fn().mockResolvedValue(undefined);
  const [file] = round.roundLogFiles.rows;
  if (!file) throw new Error('Expected a received-file fixture');
  open({ ...round, latestAttempt, failureCount: 1, gateDecision: decision.decision,
    roundLogFiles: { ...round.roundLogFiles, rows: [file, { ...file, seq: 2, entryName: '삭제.gz', deleted: true }] },
  }, {
    materials: () => null, materialUpload: () => null, logUpload: () => null, logs: () => null,
    resultSend: { exportResults, sendForm: () => null },
  });
  fireEvent.click(stage('결과 정리'));
  const button = screen.getByRole('button', { name: 'XLSX 내려받기' });
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeEnabled());
  expect(exportResults).toHaveBeenCalledWith(1, ['파일', '판정', '첫 실패'],
    [['합성.gz', '실패', 'SYN-01 · 2']], expect.arrayContaining([['Gate', '승인'], ['VF 검토 스냅샷', '스냅샷 없음'], ['검수 의견', decision.reason]]), 'ko', expect.any(AbortSignal));
});

it('opens received-file evidence at the rule’s recorded line', () => {
  const previewEvidence = vi.fn(() => <div role="dialog">합성 실패 줄</div>);
  open({ ...round, latestAttempt, failureCount: 1 }, {
    materials: () => null, materialUpload: () => null, logUpload: () => null, logs: () => null, previewEvidence,
  });
  fireEvent.click(stage('자동 검증'));
  fireEvent.click(screen.getByRole('button', { name: '합성.gz · 2번째 줄' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('합성 실패 줄');
  expect(previewEvidence).toHaveBeenCalledWith(id, expect.objectContaining({ fileRef: 'file' }), 2, expect.any(Object), expect.any(Function));
});

it('shortens opinion and failed-rule UUID labels while keeping the source location', () => {
  const opinion = { itemKey: olderId, grade: { key: 'synthetic', label: '합성' }, mark: null, hasNote: false, at, count: 1 };
  open({ ...round, latestAttempt, latestOpinions: [opinion] }, undefined, { ...rule, ruleId: newerId });
  fireEvent.click(stage('자동 검증'));
  expect(screen.getByText(/^cccccccc/)).toBeVisible();
  expect(screen.queryByText(olderId)).toBeNull();
  const failure = screen.getByRole('button', { name: /^bbbbbbbb/ });
  expect(failure).not.toHaveTextContent(newerId);
  fireEvent.click(failure);
  const drawer = screen.getByRole('dialog', { name: '규칙 상세' });
  expect(drawer).not.toHaveTextContent(newerId);
  expect(within(drawer).getByRole('button', { name: /file:2/ })).toBeVisible();
});

it('marks the selected workspace Round view with the shared active tab style', () => {
  open({ ...round, latestAttempt });
  fireEvent.click(stage('자동 검증'));
  const views = within(screen.getByRole('tablist', { name: '차수 상세 보기' }));
  const execution = views.getByRole('tab', { name: '실행 정보' });
  const results = views.getByRole('tab', { name: '결과·결함' });
  expect(execution).toHaveAttribute('aria-selected', 'true');
  expect(execution).toHaveAttribute('data-state', 'active');
  expect(execution).toHaveClass('data-[state=active]:after:block');
  expect(results).toHaveAttribute('aria-selected', 'false');
  fireEvent.mouseDown(results, { button: 0 });
  expect(results).toHaveAttribute('aria-selected', 'true');
  expect(execution).toHaveAttribute('aria-selected', 'false');
});

it('groups and orders failure line numbers per file and keeps each preview link', () => {
  const previewEvidence = vi.fn(() => <div role="dialog">합성 실패 줄</div>);
  const [first] = rule.evidence;
  if (!first) throw new Error('Expected a failure evidence fixture');
  open({ ...round, latestAttempt, failureCount: 1 }, {
    materials: () => null, materialUpload: () => null, logUpload: () => null, logs: () => null, previewEvidence,
  }, { ...rule, evidence: [first, { ...first, line: 1 }, first, { ...first, fileRef: 'other' }] });
  fireEvent.click(stage('자동 검증'));
  const table = within(screen.getByRole('table', { name: '실패 규칙' }));
  const files = within(table.getByRole('cell', { name: /합성.gz/ }));
  expect(files.getAllByRole('listitem').map(item => item.textContent)).toEqual([
    '합성.gz · 1, 2번째 줄', 'other · 2번째 줄',
  ]);
  const firstLine = files.getByRole('button', { name: '합성.gz · 1번째 줄' });
  const secondLine = files.getByRole('button', { name: '합성.gz · 2번째 줄' });
  for (const link of [firstLine, secondLine]) expect(link).toHaveClass('p-0', 'w-auto');
  fireEvent.click(firstLine);
  expect(previewEvidence).toHaveBeenCalledWith(id, expect.objectContaining({ fileRef: 'file' }), 1, expect.any(Object), expect.any(Function));
});

it('shows the failed rule code alone when it has no detail', () => {
  open({ ...round, latestAttempt, failureCount: 1 }, undefined, { ...rule, expected: null });
  fireEvent.click(stage('자동 검증'));
  const table = within(screen.getByRole('table', { name: '실패 규칙' }));
  expect(table.getByRole('button', { name: 'SYN-01' })).toBeVisible();
});

it.each([false, true])('shows the send receipt and matching action for recorded=%s', recorded => {
  const recipient = '합성 검증팀';
  const resultSent = recorded ? { at, recipient, actorId: id } : null;
  open({ ...round, latestAttempt, resultSent }, {
    materials: () => null, materialUpload: () => null, logUpload: () => null, logs: () => null,
    resultSend: { exportResults: vi.fn(), sendForm: (_id, _reason, _reasonId, labels) => <button type="button">{labels.submit}</button> },
  });
  fireEvent.click(stage('결과 정리'));
  const receipt = screen.queryByText('1차 보낸 기록');
  if (recorded) {
    expect(receipt?.closest('dl')).not.toBeNull();
    expect(receipt?.nextElementSibling).toHaveTextContent(new RegExp(`^.+ · ${recipient}$`));
  } else expect(receipt).toBeNull();
  expect(screen.getByRole('button', { name: recorded ? '1차 보냄 다시 기록' : '1차 보냄 기록' })).toBeVisible();
});

it('omits early record-send guidance when Round management is unavailable', () => {
  const api: ScreenProps['api'] = {
    useRead: <T,>() => ({ status: 'done', data: { ...detail, gateDecisions: [] } as T, retry: vi.fn() }),
    useAction: () => ({ pending: false, run: vi.fn() }),
  };
  render(<WorkspaceSendPanel api={api} round={round} project={project} canRound={false} formatCount={String} suspended={false} />);
  expect(screen.getByText('완료 시도 판정')).toBeVisible();
  expect(screen.queryByText(/검수까지 마치면/)).toBeNull();
});

it.each(['admitted', 'loading'] as const)('shows one Round permission paragraph in the unsent workspace (%s)', detailState => {
  const reason = '차수 관리 권한이 없습니다.';
  open({ ...round, latestAttempt, gateDecision: 'approved', resultSent: null }, {
    materials: () => null, materialUpload: () => null, logUpload: () => null, logs: () => null,
    resultSend: { exportResults: vi.fn(), sendForm: (_id, disabledReason, reasonId, labels, { suspended }) => suspended ? null
      : <button type="button" disabled={!!disabledReason} aria-describedby={reasonId}>{labels.submit}</button> },
  }, rule, 'ko', { canRound: false, detailLoading: detailState === 'loading' });
  const card = screen.getByRole('heading', { name: detailState === 'loading' ? '결과 정리' : '1차 결과 정리' }).closest('section');
  if (!card) throw new Error('Expected the send card in a section');
  const permission = within(card).getByText(reason, { selector: 'p' });
  expect(permission).toBeVisible();
  expect(screen.queryByText('1차 보낸 기록')).not.toBeInTheDocument();
  for (const name of ['XLSX 내려받기', '메일 요약 복사', '1차 보냄 기록']) {
    if (detailState === 'loading') expect(within(card).queryByRole('button', { name })).not.toBeInTheDocument();
    else {
      const button = within(card).getByRole('button', { name });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('aria-describedby', permission.id);
      expect(button).toHaveAccessibleDescription(reason);
    }
  }
});

it('explains why a send cannot be recorded for a cancelled project', () => {
  const api: ScreenProps['api'] = {
    useRead: <T,>() => ({ status: 'done', data: { ...detail, gateDecisions: [] } as T, retry: vi.fn() }),
    useAction: () => ({ pending: false, run: vi.fn() }),
  };
  const sendForm = vi.fn(() => null);
  render(<WorkspaceSendPanel api={api} round={round} project={{ ...project, stage: 'cancelled' }}
    canRound formatCount={String} suspended={false} slots={{ sendForm, exportResults: vi.fn() }} />);

  const reason = screen.getByText('취소된 개발 건은 보냄을 기록할 수 없습니다.', { selector: 'p' });
  expect(reason).toBeVisible();
  expect(reason.id).not.toBe('');
  expect(sendForm).toHaveBeenLastCalledWith(round.id, '취소된 개발 건은 보냄을 기록할 수 없습니다.',
    reason.id, expect.objectContaining({ submit: '1차 보냄 기록' }), { active: true, suspended: false });
});

it('applies the shared selected-stage surface separately from the current step', () => {
  open(round);
  fireEvent.click(stage('결과 정리'));
  expect(stage('결과 정리')).toHaveAttribute('aria-pressed', 'true');
  expect(stage('결과 정리')).toHaveClass('aria-pressed:bg-surface-row-selected');
  expect(stage('결과 정리').closest('li')).not.toHaveAttribute('aria-current');
  expect(stage('자동 검증').closest('li')).toHaveAttribute('aria-current', 'step');
  expect(stage('자동 검증')).toHaveAttribute('aria-pressed', 'false');
});

function selectRound(label: string) {
  fireEvent.click(screen.getByRole('combobox', { name: '차수 목록' }));
  fireEvent.click(screen.getByRole('option', { name: label }));
}

function roundSelection() {
  const current = { ...round, id: newerId, seq: 3 };
  const past = { ...round, id: olderId, seq: 2, status: 'closed', resultSent: { at, recipient: '합성 기록', actorId: id } };
  const writeAddress = vi.fn();
  const send = vi.fn();
  const run = vi.fn();
  function Host({ rounds, openRound }: { rounds: (typeof round)[]; openRound: typeof round }) {
    const [state, setState] = useState<Record<string, string>>({ stage: 'send' });
    const projectData = { ...project, openRound, softwareLabel: null };
    const values: Record<string, unknown> = {
      roundWorkspace: { project: projectData, rounds, materials: { rows: [] } },
      projectDetail: projectData, requests: { rows: [], total: 0 },
      queueStatus: { serverAt: at, withinWindow: false, runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 9, toHour: 18 } } },
    };
    const api: ScreenProps['api'] = {
      useRead: <T,>(name: string, params: Record<string, unknown>) => {
        const round = rounds.find(item => item.id === params.roundId);
        const reasons = round?.status === 'closed' ? ['round_not_current'] : [];
        const unavailable = { allowed: false, reasons };
        const gateAvailability: RoundDetail['gateAvailability'] = {
          targetStage: null, projectVersion: projectData.version, basis: null, reasons,
          decisions: { approved: unavailable, rejected: unavailable, exception: unavailable },
        };
        const data = name === 'roundDetail' ? round && { ...detail, ...round, gateDecisions: [], gateAvailability } : values[name];
        return { status: 'done', retry: vi.fn(), data: (data ?? null) as T };
      },
      useAction: () => ({ pending: false, run }),
    };
    return <MenuQueryHost><ProjectScreen api={api} ui={ui} actorId={id} projectId={id} canRound canProject canGate
      state={state} setState={(patch, options) => {
        writeAddress(patch);
        setState(old => Object.fromEntries(Object.entries({ ...old, ...patch }).filter((entry): entry is [string, string] => entry[1] !== undefined)));
        options?.onWritten?.();
      }} setSelection={vi.fn()} files={{
        materials: () => null, materialUpload: () => null, logUpload: () => null, logs: () => null,
        resultSend: { exportResults: vi.fn(), sendForm: (target, _reason, _reasonId, labels, { suspended }) => suspended ? null
          : <><input aria-label="받는 사람" /><button type="button" onClick={() => send(target)}>{labels.submit}</button></> },
      }} /></MenuQueryHost>;
  }
  const view = (rounds = [past, current], openRound = current) => <Host rounds={rounds} openRound={openRound} />;
  return { current, past, writeAddress, send, run, view };
}

it('opens the visible open round from a legacy send URL and restores the selected round from round detail', () => {
  const { view, past, writeAddress } = roundSelection();
  render(view());
  expect(screen.getByRole('heading', { name: '3차 결과 정리' })).toBeVisible();
  const selector = screen.getByRole('combobox', { name: '차수 목록' });
  expect(selector.compareDocumentPosition(stage('로그')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  selectRound('2차 종료');
  fireEvent.click(stage('로그'));
  fireEvent.click(screen.getByRole('button', { name: '차수 상세' }));
  expect(writeAddress).toHaveBeenLastCalledWith(expect.objectContaining({ round: past.id, stage: 'validate', view: 'verify' }));
  fireEvent.click(stage('결과 정리'));
  expect(writeAddress).toHaveBeenLastCalledWith(expect.objectContaining({ round: past.id, stage: 'send', view: undefined }));
  expect(stage('결과 정리')).toHaveAttribute('aria-pressed', 'true');
  expect(stage('로그')).toBeVisible();
  expect(screen.getByRole('heading', { name: '2차 결과 정리' })).toBeVisible();
});

it('records a send for the selected historical round and returns to the open round without writing', () => {
  const { view, past, send } = roundSelection();
  render(view());
  selectRound('2차 종료');
  expect.soft(screen.getByRole('combobox', { name: '차수 목록' })).toHaveTextContent('2차 종료');
  expect.soft(screen.getByRole('list', { name: '작업 진행' }).querySelector('[aria-current="step"]')).toBeNull();
  expect(stage('로그')).toBeVisible();
  expect(screen.getByRole('heading', { name: '2차 결과 정리' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '2차 보냄 다시 기록' }));
  expect(send).toHaveBeenCalledExactlyOnceWith(past.id);
  fireEvent.click(screen.getByRole('button', { name: '3차 보기' }));
  expect(screen.getByRole('heading', { name: '3차 결과 정리' })).toBeVisible();
  expect(send).toHaveBeenCalledTimes(1);
});

it('drops the draft and receipt when a selected round disappears and does not revive them on refresh', () => {
  const { view, current } = roundSelection();
  const page = render(view());
  selectRound('2차 종료');
  fireEvent.change(screen.getByRole('textbox', { name: '받는 사람' }), { target: { value: '합성 초안' } });
  page.rerender(view([current]));
  expect(screen.getByText('주소의 차수를 찾을 수 없습니다.', { selector: '[role="alert"]' })).toBeVisible();
  expect(screen.queryByRole('heading', { name: '3차 결과 정리' })).toBeNull();
  expect(screen.queryByRole('textbox', { name: '받는 사람' })).toBeNull();
  expect(screen.queryByText(/합성 기록/)).toBeNull();
  selectRound('3차 열림');
  expect(screen.getByRole('heading', { name: '3차 결과 정리' })).toBeVisible();
  expect(screen.getByRole('textbox', { name: '받는 사람' })).toHaveValue('');
  expect(screen.queryByText(/합성 기록/)).toBeNull();
  page.rerender(view());
  expect(screen.getByRole('heading', { name: '3차 결과 정리' })).toBeVisible();
  expect(screen.getByRole('textbox', { name: '받는 사람' })).toHaveValue('');
  expect(screen.queryByText(/합성 기록/)).toBeNull();
});

it('clears the send recipient when the unpinned default moves to a new open Round', () => {
  const { view, current, send } = roundSelection();
  const page = render(view([current]));
  expect(screen.getByRole('heading', { name: '3차 결과 정리' })).toBeVisible();
  const recipient = screen.getByRole('textbox', { name: '받는 사람' });
  fireEvent.change(recipient, { target: { value: '합성 검증팀' } });
  expect(recipient).toHaveValue('합성 검증팀');

  const opened = { ...round, seq: 4, roundLogFiles: { ...round.roundLogFiles, seq: 4 } };
  page.rerender(view([opened, { ...current, status: 'closed' }], opened));

  expect(screen.getByRole('heading', { name: '4차 결과 정리' })).toBeVisible();
  expect(screen.getByRole('textbox', { name: '받는 사람' })).toHaveValue('');
  expect(send).not.toHaveBeenCalled();
});

it('discards the request draft when the unpinned default moves to a new open Round', () => {
  const { view, current, run } = roundSelection();
  const page = render(view([current]));
  fireEvent.click(stage('자동 검증'));
  fireEvent.click(screen.getByRole('button', { name: '자동 검증 시작' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByDisplayValue('3차')).toBeDisabled();
  fireEvent.click(dialog.getByRole('checkbox'));
  expect(dialog.getByRole('checkbox')).toBeChecked();

  const opened = { ...round, seq: 4, roundLogFiles: { ...round.roundLogFiles, seq: 4 } };
  page.rerender(view([opened, { ...current, status: 'closed' }], opened));

  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(stage('자동 검증'));
  fireEvent.click(screen.getByRole('button', { name: '자동 검증 시작' }));
  const newDialog = within(screen.getByRole('dialog'));
  expect(newDialog.getByDisplayValue('4차')).toBeDisabled();
  expect(newDialog.getByRole('checkbox')).not.toBeChecked();
  expect(run).not.toHaveBeenCalled();
});

it('registers validation for round 2 when open and offers no request or Gate decision when closed', () => {
  const { view, past, run } = roundSelection();
  const earlier = { ...past, status: 'open' };
  const page = render(view([earlier], earlier));
  fireEvent.click(stage('자동 검증'));
  fireEvent.click(screen.getByRole('button', { name: '자동 검증 시작' }));
  expect(screen.getByDisplayValue('2차')).toBeDisabled();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '요청 등록' }));
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ roundId: past.id }));
  page.rerender(view());
  selectRound('2차 종료');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: '자동 검증 시작' })).toBeNull();
  fireEvent.click(stage('검수'));
  expect(screen.queryByRole('button', { name: 'Gate 결정' })).toBeNull();
  expect(screen.getByRole('heading', { name: '2차 검수' })).toBeVisible();
});

it.each([
  { visibility: 'visible', expectedAddress: newerId, expectedRound: '2차 로그' },
  { visibility: 'hidden', expectedAddress: undefined, expectedRound: '1차 로그' },
])('waits for the refreshed workspace before selecting a $visibility receipt Round', ({ visibility, expectedAddress, expectedRound }) => {
  const previous = { ...round, status: 'closed' };
  const opened = { ...round, id: newerId, seq: 2, roundLogFiles: { roundId: newerId, seq: 2, rows: [] } };
  const writeAddress = vi.fn();
  function Host({ refreshed }: { refreshed: boolean }) {
    const [refreshing, setRefreshing] = useState(false);
    const [state, setState] = useState<Record<string, string | undefined>>({ stage: 'logs' });
    const rounds = refreshed && visibility === 'visible' ? [opened, previous] : [previous];
    const workspace = { project: { ...project, openRound: rounds.length === 2 ? opened : null }, rounds, materials: { rows: [] } };
    const api: ScreenProps['api'] = {
      useRead: <T,>(name: string) => ({
        status: refreshing && !refreshed ? 'loading' : 'done', refreshing: refreshing && !refreshed,
        data: (name === 'roundWorkspace' && (!refreshing || refreshed) ? workspace : null) as T | null,
        retry: () => setRefreshing(true),
      }),
      useAction: () => ({ pending: false, run: vi.fn() }),
    };
    return <MenuQueryHost navigate={vi.fn()}><ProjectScreen api={api} ui={ui} actorId={id} projectId={id} canRound canProject
      state={Object.fromEntries(Object.entries(state).filter((entry): entry is [string, string] => entry[1] !== undefined))} setState={patch => {
        writeAddress(patch);
        setState(old => ({ ...old, ...patch }));
      }} setSelection={vi.fn()} files={{ materials: () => null, materialUpload: () => null, logs: () => null,
        logUpload: (_id, _project, { onRoundOpened }) => {
          const confirm: (roundId: string) => void = onRoundOpened;
          return <button type="button" onClick={() => confirm(newerId)}>Confirm synthetic upload</button>;
        },
      }} /></MenuQueryHost>;
  }
  const page = render(<Host refreshed={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm synthetic upload' }));
  expect(writeAddress).not.toHaveBeenCalled();
  page.rerender(<Host refreshed />);
  expect(writeAddress).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ round: expectedAddress, stage: undefined, view: undefined }));
  expect(screen.getByRole('combobox', { name: '차수 목록' })).toHaveTextContent(
    expectedRound === '2차 로그' ? '2차 열림' : '다음 로그 올리기',
  );
});

it('shows five steps and only the selected round panel', () => {
  open({ ...round, latestAttempt }, {
    materials: () => <p>Material fixture</p>, materialUpload: () => null,
    logs: () => <p>Received file fixture</p>, logUpload: () => <p>Upload fixture</p>,
  });
  const steps = within(screen.getByRole('list', { name: '작업 진행' }));
  expect(steps.getAllByRole('button').map(button => button.textContent)).toEqual([
    '로그', '자동 검증', '검수', 'Gate', '결과 정리',
  ]);
  expect(stage('Gate')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('heading', { name: '1차 Gate' })).toBeVisible();
  fireEvent.click(stage('로그'));
  expect(screen.getByText('Received file fixture')).toBeVisible();
  expect(screen.getByText('Upload fixture')).not.toBeVisible();
  expect(screen.queryByRole('heading', { name: '1차 Gate' })).toBeNull();
  expect(screen.queryByText('다음 할 일')).toBeNull();
});

it.each([undefined, 7])('uses only the server sequence for the next upload (%s)', nextRoundSeq => {
  const past = { ...round, status: 'closed' };
  const data = { project: { ...project, openRound: null, nextRoundSeq }, rounds: [past], materials: { rows: [] } };
  const api: ScreenProps['api'] = {
    useRead: <T,>(name: string) => ({ status: 'done', data: (name === 'roundWorkspace' ? data : null) as T | null, retry: vi.fn() }),
    useAction: () => ({ pending: false, run: vi.fn() }),
  };
  const files = {
    materials: () => null, materialUpload: () => null,
    logs: () => <p>Past file fixture</p>, logUpload: () => <p>Next upload fixture</p>,
  };
  function Host({ address }: { address?: string }) {
    return <MenuQueryHost navigate={vi.fn()}><ProjectScreen api={api} ui={ui} actorId={id} projectId={id}
      canRound canProject state={{ stage: 'logs', ...(address ? { round: address } : {}) }} setSelection={vi.fn()} files={files} /></MenuQueryHost>;
  }
  const page = render(<Host />);
  expect(screen.getByRole('combobox', { name: '차수 목록' })).toHaveTextContent(nextRoundSeq ? '7차 로그 올리기' : '다음 로그 올리기');
  expect(screen.getByText('Next upload fixture')).toBeVisible();
  expect(screen.queryByText('Past file fixture')).toBeNull();
  expect(screen.getByRole('button', { name: '지난 1차 파일 보기' })).toBeVisible();
  page.rerender(<Host address={id} />);
  expect(screen.getByText('Past file fixture')).toBeVisible();
  expect(screen.getByText('Next upload fixture')).not.toBeVisible();
});

it.each([
  {
    control: '개발 건 수정',
    action: 'projectUpdate',
    projectStage: 'alpha',
    nextStages: ['beta', 'cancelled'],
    reopenTo: null as string | null,
    fill: (dialog: HTMLElement) => fireEvent.change(within(dialog).getByLabelText('목표일'), { target: { value: '2027-03-20' } }),
    draftValue: (dialog: HTMLElement) => within(dialog).getByLabelText<HTMLInputElement>('목표일').value,
    expectedDraft: '2027-03-20',
  },
  {
    control: '베타로 이동',
    action: 'projectSetStage',
    projectStage: 'alpha',
    nextStages: ['beta', 'cancelled'],
    reopenTo: null as string | null,
    fill: (dialog: HTMLElement) => fireEvent.change(within(dialog).getByLabelText(/사유/), { target: { value: '단계 이동 사유' } }),
    draftValue: (dialog: HTMLElement) => within(dialog).getByLabelText<HTMLTextAreaElement>(/사유/).value,
    expectedDraft: '단계 이동 사유',
  },
  {
    control: '개발 건 취소',
    action: 'projectSetStage',
    projectStage: 'alpha',
    nextStages: ['beta', 'cancelled'],
    reopenTo: null as string | null,
    fill: (dialog: HTMLElement) => fireEvent.change(within(dialog).getByLabelText(/사유/), { target: { value: '취소 사유' } }),
    draftValue: (dialog: HTMLElement) => within(dialog).getByLabelText<HTMLTextAreaElement>(/사유/).value,
    expectedDraft: '취소 사유',
  },
  {
    control: '개발 건 재개',
    action: 'projectReopen',
    projectStage: 'cancelled',
    nextStages: [] as string[],
    reopenTo: 'alpha' as string | null,
    fill: (dialog: HTMLElement) => fireEvent.change(within(dialog).getByLabelText(/사유/), { target: { value: '재개 사유' } }),
    draftValue: (dialog: HTMLElement) => within(dialog).getByLabelText<HTMLTextAreaElement>(/사유/).value,
    expectedDraft: '재개 사유',
  },
])('keeps the opened version for $control across a project recheck until reopened', async ({ control, action, projectStage, nextStages, reopenTo, fill, draftValue, expectedDraft }) => {
  const otherOwner = { id: newerId, displayName: '다른 담당자' };
  let currentVersion = '1';
  const run = vi.fn(async (_payload: Record<string, unknown>, options?: { expectedVersion?: string }) => (
    options?.expectedVersion === currentVersion
      ? { outcome: 'ok' as const, data: { projectId: id }, version: String(Number(currentVersion) + 1), fieldErrors: [] }
      : { outcome: 'conflict' as const, data: null, version: currentVersion, fieldErrors: [] }
  ));

  function Host({ version, owner, refreshing }: { version: string; owner: typeof project.owner; refreshing: boolean }) {
    const projectSnapshot = { ...project, stage: projectStage, openRound: null, nextStages, reopenTo, owner, version, gateTarget: null, gate: { latest: null } };
    const workspaceData = { project: projectSnapshot, rounds: [], materials: { rows: [] } };
    const api: ScreenProps['api'] = {
      useRead: <T,>(name: string) => {
        if (name === 'roundWorkspace') {
          return { status: refreshing ? 'loading' : 'done', refreshing, data: (refreshing ? null : workspaceData) as T | null, retry: vi.fn() };
        }
        if (name === 'projectDetail') {
          return { status: 'done', refreshing, data: projectSnapshot as T | null, retry: vi.fn() };
        }
        return { status: 'done', data: null, retry: vi.fn() };
      },
      useAction: name => ({ pending: false, run: name === action ? run : vi.fn() }),
    };
    return <MenuQueryHost navigate={vi.fn()}><ProjectScreen api={api} ui={ui} actorId={id} projectId={id}
      canRound canProject setSelection={vi.fn()} /></MenuQueryHost>;
  }

  const page = render(<Host version="1" owner={project.owner} refreshing={false} />);
  fireEvent.click(screen.getByRole('button', { name: '개발 건 관리' }));
  fireEvent.click(screen.getByRole('button', { name: control }));
  const dialog = () => screen.getByRole('dialog', { name: control });
  fill(dialog());
  expect(draftValue(dialog())).toBe(expectedDraft);

  // Recheck holds both workspace and project detail reads, then answers with version 2 and another manager's owner.
  currentVersion = '2';
  page.rerender(<Host version="1" owner={project.owner} refreshing />);
  expect(within(dialog()).getByRole('button', { name: control })).toBeDisabled();
  page.rerender(<Host version="2" owner={otherOwner} refreshing={false} />);
  expect(within(dialog()).getByRole('button', { name: control })).toBeEnabled();
  expect(draftValue(dialog())).toBe(expectedDraft);

  fireEvent.click(within(dialog()).getByRole('button', { name: control }));
  await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  expect(run).toHaveBeenLastCalledWith(expect.anything(), { expectedVersion: '1' });
  expect(await within(dialog()).findByText(/다른 변경이 먼저 저장되었습니다/)).toBeVisible();
  expect(draftValue(dialog())).toBe(expectedDraft);

  // Closing and opening again picks up the newer values and version 2.
  fireEvent.click(within(dialog()).getByRole('button', { name: '닫기' }));
  fireEvent.click(screen.getByRole('button', { name: '버리기' }));
  expect(screen.queryByRole('dialog', { name: control })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '개발 건 관리' }));
  fireEvent.click(screen.getByRole('button', { name: control }));
  if (action === 'projectUpdate') {
    expect(within(dialog()).getByLabelText(/담당 Actor ID/)).toHaveValue(otherOwner.id);
  }
  fill(dialog());
  fireEvent.click(within(dialog()).getByRole('button', { name: control }));
  await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
  expect(run).toHaveBeenLastCalledWith(expect.anything(), { expectedVersion: '2' });
});

it('puts the send actions in order in the result card title row', () => {
  open(round, {
    materials: () => null, materialUpload: () => null, logUpload: () => null, logs: () => null,
    resultSend: { exportResults: vi.fn(), sendForm: (_id, _reason, _reasonId, labels) => <button type="button">{labels.submit}</button> },
  });
  fireEvent.click(stage('결과 정리'));
  const header = screen.getByRole('heading', { name: '1차 결과 정리' }).closest('header');
  expect(header).not.toBeNull();
  if (!header) throw new Error('Expected the send card title in a header');
  expect(within(header).getAllByRole('button').map(button => button.textContent))
    .toEqual(['XLSX 내려받기', '메일 요약 복사', '1차 보냄 기록']);
});

it('keeps the copy permission explanation when the send slot is absent', () => {
  const api: ScreenProps['api'] = {
    useRead: <T,>() => ({ status: 'done', data: { ...detail, gateDecisions: [] } as T, retry: vi.fn() }),
    useAction: () => ({ pending: false, run: vi.fn() }),
  };
  render(<WorkspaceSendPanel api={api} round={round} project={project} canRound={false} formatCount={String} suspended={false} />);
  const copyButton = screen.getByRole('button', { name: '메일 요약 복사' });
  expect(copyButton).toBeDisabled();
  expect(screen.getByText('차수 관리 권한이 없습니다.')).toBeVisible();
  expect(copyButton).toHaveAccessibleDescription('차수 관리 권한이 없습니다.');
});
