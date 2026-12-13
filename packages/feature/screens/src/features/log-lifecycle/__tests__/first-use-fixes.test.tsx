import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import { ModelsScreen } from '../ModelsScreen';
import { ProjectScreen } from '../ProjectScreen';
import { RequestRegister } from '../RequestsScreen';
import { RoundFrame } from '../RoundScreen';
import { WorkspaceAction } from '../WorkspaceStages';
import { workspaceNext, workspaceStages } from '../workspace-stages';
import type { Model, Presentation, RoundDetail, RoundWorkspace, ScreenProps } from '../contracts';

const id = '14470000-0000-4000-8000-000000000393';
const at = '2026-11-03T00:00:00Z';
const baseProject: RoundWorkspace['project'] = {
  id, modelId: id, model: { code: 'MX-100', name: 'MX-100', vendorName: '한빛설비' },
  softwareId: null, softwareLabel: null, kind: 'new', stage: 'alpha',
  owner: { id, displayName: '합성 담당자' }, targetDate: null, version: '1', openRound: null,
};
const openRound: RoundWorkspace['rounds'][number] = {
  id, seq: 1, stage: 'alpha', status: 'open', sampleCount: 1, validation: 'none', gateDecision: null,
  latestRequestCreatedAt: at, latestAttempt: null, latestOpinions: [], vfSnapshot: null, ruleChanges: null, failureCount: 0,
  roundLogFiles: {
    seq: 1, roundId: id, rows: [{
      seq: 1, fileRef: 'file', entryName: 'syn.gz', attachmentId: id,
      contentSha256: 'a'.repeat(64), lineCount: 3, byteCount: 20, result: 'pass', deleted: false, change: null, firstFailure: null,
    }],
  },
};
const ui: Presentation = {
  page: parts => <main>{parts.children}</main>,
  timeline: () => null,
  trust: () => null,
  table: parts => <table aria-label={typeof parts.title === 'string' ? parts.title : undefined}><tbody>{parts.rows.map(row => <tr key={row.id}>{parts.columns.map(col => <td key={col.id}>{col.cell(row)}</td>)}</tr>)}</tbody></table>,
  drawer: parts => <div role="dialog" aria-label={typeof parts.title === 'string' ? parts.title : undefined}>{parts.subtitle}{parts.body}</div>,
};

function makeApi(values: Record<string, unknown>): ScreenProps['api'] {
  return {
    useRead: <T,>(name: string) => ({ status: 'done', data: (values[name] ?? null) as T | null, retry: vi.fn() }),
    useAction: () => ({ pending: false, run: vi.fn() }),
  };
}

afterEach(cleanup);

describe('W-4030 first-use fixes in log-lifecycle', () => {
  it('09/10: explains how to open a round when none is open, and keeps send enabled before Gate with non-blocking guidance', () => {
    const workspaceNoRound: RoundWorkspace = { project: baseProject, rounds: [], materials: { rows: [] } };
    render(<MenuQueryHost navigate={vi.fn()}><ProjectScreen projectId={id} api={makeApi({ roundWorkspace: workspaceNoRound })} ui={ui} actorId={id} canRound canProject setSelection={vi.fn()} /></MenuQueryHost>);
    const list = screen.getByRole('list', { name: '작업 진행' });
    fireEvent.click(within(list).getByRole('button', { name: '자동 검증' }));
    expect(screen.getByText('받은 로그를 올리면 차수가 열립니다.')).toBeVisible();
    fireEvent.click(within(list).getByRole('button', { name: '결과 정리' }));
    expect(screen.getByText('받은 로그를 올리면 차수가 열립니다.')).toBeVisible();

    cleanup();
    const workspaceWithRound: RoundWorkspace = {
      project: { ...baseProject, openRound: { id, seq: 1 } },
      rounds: [openRound],
      materials: { rows: [] },
    };
    const onSend = vi.fn();
    const sendForm = vi.fn((_roundId: string, disabledReason: string, _reasonId: string, labels: { sent: string; submit: string }) => (
      <form onSubmit={e => { e.preventDefault(); if (!disabledReason) onSend(); }}>
        <button type="submit" disabled={!!disabledReason}>{labels.submit}</button>
        <p data-testid="send-reason">{disabledReason}</p>
      </form>
    ));
    render(<MenuQueryHost navigate={vi.fn()}>
      <ProjectScreen
        projectId={id}
        api={makeApi({
          roundWorkspace: workspaceWithRound,
          roundDetail: { ...openRound, projectId: id, sampleSet: { files: [] }, gateDecisions: [], gateAvailability: { basis: null } },
        })}
        ui={ui}
        actorId={id}
        canRound
        canProject
        setSelection={vi.fn()}
        files={{
          materials: () => null,
          materialUpload: () => null,
          logUpload: () => null,
          logs: () => null,
          resultSend: { sendForm, exportResults: vi.fn() },
        }}
      />
    </MenuQueryHost>);
    fireEvent.click(within(screen.getByRole('list', { name: '작업 진행' })).getByRole('button', { name: '결과 정리' }));
    expect(screen.getByText(/검수까지 마치면/)).toBeVisible();
    expect(screen.getByTestId('send-reason').textContent).toBe('');
    const submit = screen.getByRole('button', { name: '1차 보냄 기록' });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('04: keeps code · description for VF rule labels even when code equals description', async () => {
    const ruleId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const requestId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const attemptId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const attempt = { id: attemptId, attemptNo: 1, outcome: 'succeeded', counts: {}, manifestMatches: true };
    const request = { id: requestId, roundId: id, state: 'succeeded', attempts: [attempt] };
    const ruleRow = {
      id: ruleId, ruleId: 'SYN-01', expected: 'SYN-01', observed: null, result: 'FAIL', required: true,
      hasExcerpt: false, evidence: [],
    };
    const roundDetail = {
      ...openRound, projectId: id, sampleSet: { files: [] }, gateDecisions: [],
      gateAvailability: {
        projectVersion: '1', targetStage: null, reasons: [], basis: null,
        decisions: { approved: { allowed: false, reasons: [] }, rejected: { allowed: false, reasons: [] }, exception: { allowed: false, reasons: [] } },
      },
    } as unknown as RoundDetail;
    const vfUi: Presentation = {
      ...ui,
      vfItemDetail: parts => <p data-testid="vf-rule-label">{parts.ruleLabels[ruleId] ?? ''}</p>,
    };
    render(<MenuQueryHost navigate={vi.fn()}>
      <RoundFrame
        roundId={id}
        projectId={id}
        projectQuery={{ status: 'done', data: baseProject, retry: vi.fn() }}
        api={makeApi({
          roundDetail,
          requests: { rows: [request], total: 1 },
          requestDetail: request,
          ruleResults: { rows: [ruleRow], total: 1 },
          vfReviewItems: {
            verdictRevision: 'rev-1',
            counts: { all: 1, pending: 1, stale: 0, hold: 0, missing: 0 },
            rows: [],
            selected: null,
            nextCursor: null,
            followups: { updateNeeded: false },
          },
          validationIssues: { rows: [] },
        })}
        ui={vfUi}
        state={{ view: 'vf-review', vfItem: 'VF-1' }}
        setState={vi.fn()}
        actorId={id}
        canRound
        canProject
        setSelection={vi.fn()}
      />
    </MenuQueryHost>);
    await waitFor(() => expect(screen.getByTestId('vf-rule-label').textContent).toBe('SYN-01 · SYN-01'));
  });

  it('12: uses 차수 in RequestRegister and links to the project workspace when no round is open', () => {
    const navigate = vi.fn();
    const onClose = vi.fn();
    const model: Model = {
      id, code: 'MX-100', name: 'MX-100', vendorId: id, vendorName: '한빛설비', processes: [], active: true,
      validation: 'none', gateDecision: null, pendingRequests: 0, updatedAt: at,
      project: { projectId: id, stage: 'alpha', latestRound: null },
    };
    render(<MenuQueryHost navigate={navigate}>
      <RequestRegister
        api={makeApi({
          queueStatus: { engineProfiles: [], defaultEngineProfile: null, runWindow: { zone: 'Asia/Seoul', weekday: { fromHour: 9, toHour: 18 }, weekendAllDay: false }, serverTime: at, outsideWindow: false, immediateLimit: 1 },
          models: { rows: [model], total: 1 },
          rounds: { rows: [] },
        })}
        ui={ui}
        actorId={id}
        canRound
        canProject
        setSelection={vi.fn()}
        onClose={onClose}
      />
    </MenuQueryHost>);

    // 04: equal code and name shown once in project dropdown
    const projectSelect = screen.getByRole('combobox', { name: '개발 건 선택' });
    fireEvent.click(projectSelect);
    const option = screen.getByRole('option', { name: 'MX-100' });
    expect(option).toHaveTextContent('MX-100');
    expect(option).not.toHaveTextContent('MX-100 · MX-100');
    fireEvent.click(option);

    expect(screen.getByRole('combobox', { name: '차수' })).toHaveTextContent('열린 차수 선택');
    const link = screen.getByRole('button', { name: '개발 건 작업 공간으로 이동' });
    fireEvent.click(link);
    expect(onClose).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(`/log/models/${encodeURIComponent(id)}`);
  });

  it('02: filters models as you type without pressing Enter', async () => {
    const setState = vi.fn();
    render(<MenuQueryHost navigate={vi.fn()}>
      <ModelsScreen
        api={makeApi({ models: { rows: [], total: 0 }, vendors: { rows: [], total: 0 }, processes: { rows: [], total: 0 } })}
        ui={ui}
        actorId={id}
        canRound
        canProject
        setSelection={vi.fn()}
        state={{}}
        setState={setState}
      />
    </MenuQueryHost>);
    const search = screen.getByRole('searchbox', { name: '모델 코드·이름 검색' });
    fireEvent.change(search, { target: { value: 'MX-100' } });
    await waitFor(() => expect(setState).toHaveBeenCalledWith(expect.objectContaining({ q: 'MX-100' }), { replace: true }));
  });

  it('describes an overlength model query on the searchbox and clears the error after editing', () => {
    render(<MenuQueryHost navigate={vi.fn()}><ModelsScreen api={makeApi({ models: { rows: [], total: 0 } })}
      ui={ui} actorId={id} canRound canProject setSelection={vi.fn()} /></MenuQueryHost>);
    const search = screen.getByRole('searchbox', { name: '모델 코드·이름 검색' });
    fireEvent.change(search, { target: { value: '가'.repeat(201) } });
    expect(search).toHaveAttribute('aria-invalid', 'true');
    expect(search).toHaveAccessibleDescription('검색어를 200자 이내로 입력해 주세요.');
    fireEvent.change(search, { target: { value: 'MX-100' } });
    expect(search).not.toHaveAttribute('aria-invalid');
    expect(search).not.toHaveAccessibleDescription();
  });

  it('07: opens logs when both logs and materials are empty and keeps materials available', () => {
    const emptyWorkspace: RoundWorkspace = { project: baseProject, rounds: [], materials: { rows: [] } };
    expect(workspaceStages(emptyWorkspace).next).toBe('logs');
    render(<MenuQueryHost navigate={vi.fn()}><ProjectScreen projectId={id} api={makeApi({ roundWorkspace: emptyWorkspace })}
      ui={ui} actorId={id} canRound canProject setSelection={vi.fn()}
      files={{ materials: () => <p>Empty materials</p>, materialUpload: () => null, logs: () => null,
        logUpload: () => <button type="button">받은 로그 올리기</button> }} /></MenuQueryHost>);
    expect(screen.getByRole('button', { name: '받은 로그 올리기' })).toBeVisible();
    expect(screen.getByText('Empty materials')).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '설비 자료 0개' }));
    expect(screen.getByText('Empty materials')).toBeVisible();
  });

  it('07: offers validation for an open Round and upload after closure without materials', () => {
    const openEmptyLogsRound: RoundWorkspace['rounds'][number] = {
      ...openRound,
      seq: 3,
      sampleCount: 0,
      latestRequestCreatedAt: null,
      roundLogFiles: { seq: 3, roundId: id, rows: [] },
    };
    const openRoundWorkspace: RoundWorkspace = {
      project: { ...baseProject, openRound: { id, seq: 3 } },
      rounds: [openEmptyLogsRound],
      materials: { rows: [] },
    };
    expect(workspaceStages(openRoundWorkspace).next).toBe('validate');
    expect(workspaceNext(openRoundWorkspace, { canRound: true, canGate: false })).toEqual({ kind: 'validate', reason: null });

    const onSelect = vi.fn();
    render(<MenuQueryHost navigate={vi.fn()}>
      <WorkspaceAction workspace={openRoundWorkspace} progress={workspaceStages(openRoundWorkspace)} onRequest={onSelect} />
    </MenuQueryHost>);
    const primary = screen.getByRole('button', { name: '자동 검증 시작' });
    expect(primary).toBeVisible();
    expect(screen.queryByRole('button', { name: '받은 로그 올리기' })).toBeNull();
    fireEvent.click(primary);
    expect(onSelect).toHaveBeenCalledOnce();

    const closedRoundWorkspace: RoundWorkspace = {
      project: { ...baseProject, openRound: null },
      rounds: [{ ...openRound, status: 'closed' }],
      materials: { rows: [] },
    };
    expect(workspaceStages(closedRoundWorkspace).next).toBe('logs');
    expect(workspaceNext(closedRoundWorkspace, { canRound: true, canGate: false })).toEqual({ kind: 'logs', reason: null });
  });
});
