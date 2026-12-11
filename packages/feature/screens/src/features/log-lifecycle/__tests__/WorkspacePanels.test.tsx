import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import { ProjectScreen } from '../ProjectScreen';
import type { GateDecision, Presentation, RoundWorkspace, ScreenProps } from '../contracts';

const { copy } = vi.hoisted(() => ({ copy: vi.fn() }));
vi.mock('@ap/ui', async importOriginal => ({ ...await importOriginal<typeof import('@ap/ui')>(), copyText: copy }));

const id = '14470000-0000-4000-8000-000000000393';
const project = { id, modelId: id, model: null, softwareId: null, softwareLabel: null, kind: 'new', stage: 'alpha',
  owner: { id, displayName: '합성 담당자' }, targetDate: null, version: '1', openRound: { id, seq: 1 } };
const at = '2026-11-03T00:00:00Z';
const round: RoundWorkspace['rounds'][number] = {
  id, seq: 1, stage: 'alpha', status: 'open', sampleCount: 1, validation: 'none', gateDecision: null,
  latestRequestCreatedAt: at, latestAttempt: null, latestOpinions: [], vfSnapshot: null, ruleChanges: null, failureCount: 0,
  roundLogFiles: { seq: 1, roundId: id, rows: [{ seq: 1, fileRef: 'file', entryName: '합성.gz',
    attachmentId: id, contentSha256: 'a'.repeat(64), lineCount: 3, byteCount: 20, result: 'fail', deleted: false,
    change: null, firstFailure: { line: 2, ruleId: 'SYN-01' } }] },
};
const material = { id, name: '합성 명세서', sizeBytes: 1, mimeType: 'text/plain', linkedAt: at, uploadedByActorId: id };
const latestAttempt = { id, outcome: 'succeeded', verdict: 'fail', startedAt: at, endedAt: at, workerKind: 'validator', workerName: 'SYNTHETIC', executorVersion: '1.0' };
const ui: Presentation = {
  page: parts => <main>{parts.children}</main>, timeline: () => null, trust: () => null,
  table: parts => <table aria-label={typeof parts.title === 'string' ? parts.title : undefined}><tbody>{parts.rows.map(row => <tr key={row.id}>{parts.columns.map(col => <td key={col.id}>{col.cell(row)}</td>)}</tr>)}</tbody></table>,
  drawer: parts => <div role="dialog" aria-label={typeof parts.title === 'string' ? parts.title : undefined}>{parts.body}</div>,
};
const rule = { id, ruleId: 'SYN-01', expected: '합성 규칙', result: 'FAIL', required: true, evidence: [{ fileRef: 'file', fileSha256: 'a'.repeat(64), line: 2 }] };
const decision: GateDecision = { id, decision: 'approved', targetStage: 'beta', reason: '합성 검수 완료', decidedBy: project.owner, at,
  selfApproved: false, exception: null, basis: null, basisSummary: { attemptCount: 1, decisiveVerdict: 'fail', evidenceLinkCount: 1 } };
const detail = { ...round, projectId: id, gateAvailability: { basis: null }, sampleSet: { files: [{ fileRef: 'file', order: 1, sha256: 'a'.repeat(64) }] } };
function open(selected: typeof round, files?: NonNullable<Parameters<typeof ProjectScreen>[0]['files']>) {
  const navigate = vi.fn();
  const values: Record<string, unknown> = {
    roundWorkspace: { project, rounds: [selected], materials: { rows: [material] } },
    roundDetail: { ...detail, gateDecisions: selected.gateDecision ? [decision] : [] },
    ruleResults: { rows: [rule], total: 1 }, requests: { rows: [], total: 0 },
    vfReviewItems: { verdictRevision: null },
    evidenceStates: { rows: [{ evidenceIndex: 0, evidenceRef: rule.evidence[0], sourceState: 'not_checked', excerptState: 'not_submitted' }] },
  };
  const api: ScreenProps['api'] = { useRead: <T,>(name: string) => ({ status: 'done', data: (values[name] ?? null) as T | null, retry: vi.fn() }), useAction: () => ({ pending: false, run: vi.fn() }) };
  render(<MenuQueryHost navigate={navigate}><ProjectScreen projectId={id} api={api} ui={ui} actorId={id} {...(files ? { files } : {})} canRound canProject setSelection={vi.fn()} /></MenuQueryHost>);
  return navigate;
}
function stage(name: string) {
  return within(screen.getByRole('list', { name: '작업 진행' })).getByRole('button', { name });
}

afterEach(cleanup);
it('opens the next stage by default', () => {
  open(round);
  expect(stage('자동 검증')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('heading', { name: '자동 검증' })).toBeVisible();
});
it.each([
  [latestAttempt, ['validator', 'SYNTHETIC', '1.0']],
  [{ ...latestAttempt, workerKind: null, workerName: null, executorVersion: null }, ['알 수 없음']],
])('shows the attempt worker identity or fallback (%j)', (attempt, labels) => {
  open({ ...round, latestAttempt: attempt });
  fireEvent.click(stage('자동 검증'));
  for (const label of labels) expect(screen.getAllByText(label).length).toBeGreaterThan(0);
});
it('opens a failed rule through its file and line evidence', () => {
  const navigate = open({ ...round, latestAttempt, failureCount: 1 });
  fireEvent.click(stage('자동 검증'));
  fireEvent.click(screen.getByRole('button', { name: /SYN-01/ }));
  fireEvent.click(screen.getByRole('button', { name: /file:2/ }));
  expect(navigate).toHaveBeenCalledWith(expect.stringContaining('sourceFocus=1%3A2'));
});
it('embeds the existing VF review panel in the workspace', () => {
  open({ ...round, vfSnapshot: { requestId: id, attemptId: id, itemCount: 0, pendingCount: 0, verdictRevision: '1', recordedAt: at } });
  fireEvent.click(stage('검수'));
  expect(screen.getByRole('heading', { name: '검수' })).toBeVisible();
  expect(within(screen.getByTestId('vf-review-items')).getByText('이 시도의 로그 검증 항목이 없습니다.')).toBeVisible();
});

it('copies the results and review opinion as a plain-text email summary', async () => {
  copy.mockResolvedValue(true);
  open({ ...round, latestAttempt, failureCount: 1, gateDecision: decision.decision });
  fireEvent.click(stage('결과 보내기'));
  fireEvent.click(screen.getByRole('button', { name: '메일 요약 복사' }));
  await waitFor(() => expect(screen.getByText('복사했습니다.')).toBeVisible());
  expect(copy.mock.calls[0]?.[0]).toContain('완료 시도 판정: 실패\nGATE: 승인\n실패 근거 수: 1');
  expect(copy.mock.calls[0]?.[0]).toContain('검수 의견: 합성 검수 완료');
});

it('exports visible files, first failures and review summary from the stage Round', async () => {
  const exportResults = vi.fn().mockResolvedValue(undefined);
  open({ ...round, latestAttempt, failureCount: 1, gateDecision: decision.decision }, {
    materials: () => null, materialUpload: () => null, logUpload: () => null, logs: () => null,
    resultSend: { exportResults, sendForm: () => null },
  });
  fireEvent.click(stage('결과 보내기'));
  const button = screen.getByRole('button', { name: 'XLSX 내려받기' });
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeEnabled());
  expect(exportResults).toHaveBeenCalledWith(1, ['파일', '판정', '첫 실패'],
    [['합성.gz', '실패', 'SYN-01 · 2']], expect.arrayContaining([['검수 의견', decision.reason]]), 'ko', expect.any(AbortSignal));
});

it('opens received-file evidence at the rule’s recorded line', () => {
  const previewEvidence = vi.fn(() => <div role="dialog">합성 실패 줄</div>);
  open({ ...round, latestAttempt, failureCount: 1 }, {
    materials: () => null, materialUpload: () => null, logUpload: () => null, logs: () => null, previewEvidence,
  });
  fireEvent.click(stage('자동 검증'));
  fireEvent.click(screen.getByRole('button', { name: '합성.gz · 2줄' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('합성 실패 줄');
  expect(previewEvidence).toHaveBeenCalledWith(id, expect.objectContaining({ fileRef: 'file' }), 2, expect.any(Object), expect.any(Function));
});
