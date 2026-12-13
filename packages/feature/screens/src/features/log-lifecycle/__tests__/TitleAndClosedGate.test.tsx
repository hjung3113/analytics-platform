import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import type { LifecycleApi, Presentation, Project, ReadState, RoundDetail, RoundWorkspace, ScreenProps } from '../contracts';
import { ProjectScreen } from '../ProjectScreen';
import { RoundScreen } from '../RoundScreen';
import { WorkspaceStages } from '../WorkspaceStages';
import { workspaceStages } from '../workspace-stages';

const PROJECT_ID = '14470000-0000-4000-8000-000000000101';
const ROUND_ID = '14470000-0000-4000-8000-000000000201';
const CLOSED_ROUND_ID = '14470000-0000-4000-8000-000000000202';
const OTHER_ID = '14470000-0000-4000-8000-000000000999';
const AT = '2026-11-07T00:30:00Z';

const baseProject: Project = {
  id: PROJECT_ID,
  modelId: '14470000-0000-4000-8000-000000000001',
  model: { code: 'ETCH-300', name: '식각 모델', vendorName: '한빛설비' },
  softwareId: null,
  softwareLabel: null,
  stage: 'alpha',
  kind: 'new',
  owner: { id: 'actor', displayName: '김개발' },
  targetDate: null,
  nextStages: ['beta', 'cancelled'],
  reopenTo: null,
  openRound: { id: ROUND_ID, seq: 3 },
  gateTarget: 'beta',
  gate: { latest: null },
  version: '1',
};

const baseRound: RoundDetail = {
  id: ROUND_ID,
  projectId: PROJECT_ID,
  seq: 3,
  stage: 'alpha',
  status: 'open',
  sampleManifestDigest: 'a'.repeat(64),
  specPin: null,
  note: null,
  version: '1',
  createdAt: AT,
  sampleSet: { sourceOwner: 'synthetic-team', files: [] },
  gateDecisions: [],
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
};

const workspaceRound: RoundWorkspace['rounds'][number] = {
  id: ROUND_ID,
  seq: 3,
  stage: 'alpha',
  status: 'open',
  sampleCount: 0,
  validation: 'none',
  gateDecision: null,
  latestRequestCreatedAt: null,
  latestAttempt: null,
  latestOpinions: [],
  vfSnapshot: null,
  failureCount: 0,
  ruleChanges: null,
  roundLogFiles: { roundId: ROUND_ID, seq: 3, rows: [] },
};

const baseWorkspace: RoundWorkspace = {
  project: { ...baseProject, softwareLabel: null, gateAvailability: { allowed: true, reasons: [] } },
  materials: { rows: [] },
  rounds: [workspaceRound],
};

const ui: Presentation = {
  page: parts => <main><h1>{parts.title}</h1>{parts.children}</main>,
  table: () => null,
  drawer: parts => <div role="dialog">{parts.body}</div>,
  timeline: () => null,
  trust: () => null,
};

function makeProps(reads: Record<string, ReadState<unknown>>): ScreenProps {
  const api: LifecycleApi = {
    useRead: <T,>(name: string): ReadState<T> => (reads[name] ?? { status: 'done', data: null, retry: vi.fn() }) as ReadState<T>,
    useAction: () => ({ pending: false, run: vi.fn() }),
  };
  return { api, ui, actorId: 'actor', canProject: true, canRound: true, canGate: true, setSelection: vi.fn() };
}

function read<T>(state: Partial<ReadState<T>> & Pick<ReadState<T>, 'status'>): ReadState<T> {
  return { data: null, retry: vi.fn(), ...state };
}

afterEach(cleanup);

describe('ProjectScreen page title across read and recheck states (#4133)', () => {
  it.each([
    { lang: 'ko', expectedLoading: '개발 건', expectedAnswered: 'ETCH-300 · 개발 건' },
    { lang: 'en', expectedLoading: 'Development project', expectedAnswered: 'ETCH-300 · Development project' },
  ] as const)('uses a neutral loading title while reading or rechecking and drops the previous model code ($lang)', ({ lang, expectedLoading, expectedAnswered }) => {
    const view = render(
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <ProjectScreen {...makeProps({ roundWorkspace: read({ status: 'loading' }) })} projectId={PROJECT_ID} />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedLoading);

    // Answered with model code
    view.rerender(
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <ProjectScreen {...makeProps({ roundWorkspace: read({ status: 'done', data: baseWorkspace }) })} projectId={PROJECT_ID} />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedAnswered);

    // Gated recheck: status loading, refreshing true, data null — must not keep previous model code or say unavailable
    view.rerender(
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <ProjectScreen {...makeProps({ roundWorkspace: read({ status: 'loading', refreshing: true, data: null }) })} projectId={PROJECT_ID} />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedLoading);

    // Non-gated recheck: status done, refreshing true, previous data still attached — must not leak previous model code
    view.rerender(
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <ProjectScreen {...makeProps({ roundWorkspace: read({ status: 'done', refreshing: true, data: baseWorkspace }) })} projectId={PROJECT_ID} />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedLoading);

    // Retrying a failed read
    view.rerender(
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <ProjectScreen {...makeProps({ roundWorkspace: read({ status: 'error', denied: false, refreshing: true, data: null }) })} projectId={PROJECT_ID} />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedLoading);

    // Refreshing a cached empty, mismatched or refused answer must also stay neutral until settled
    for (const cachedNegative of [
      read<RoundWorkspace>({ status: 'done', refreshing: true, data: null }),
      read<RoundWorkspace>({ status: 'done', refreshing: true, data: { ...baseWorkspace, project: { ...baseWorkspace.project, id: OTHER_ID } } }),
      read<RoundWorkspace>({ status: 'error', denied: true, refreshing: true, data: null }),
    ]) {
      view.rerender(
        <MenuQueryHost navigate={vi.fn()} lang={lang}>
          <ProjectScreen {...makeProps({ roundWorkspace: cachedNegative })} projectId={PROJECT_ID} />
        </MenuQueryHost>,
      );
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedLoading);
    }
  });

  it.each([
    { label: 'answered project with model: null', state: read({ status: 'done', data: { ...baseWorkspace, project: { ...baseWorkspace.project, model: null } } }) },
    { label: 'answered empty/missing project', state: read({ status: 'done', data: null }) },
    { label: 'answered mismatched project id', state: read({ status: 'done', data: { ...baseWorkspace, project: { ...baseWorkspace.project, id: OTHER_ID } } }) },
    { label: 'refused read', state: read({ status: 'error', denied: true, data: null }) },
    { label: 'failed read', state: read({ status: 'error', denied: false, data: null }) },
  ])('keeps «모델 확인 불가 · 개발 건» for $label', ({ state }) => {
    render(
      <MenuQueryHost navigate={vi.fn()}>
        <ProjectScreen {...makeProps({ roundWorkspace: state })} projectId={PROJECT_ID} />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('모델 확인 불가 · 개발 건');
  });
});

describe('RoundScreen page title across read and recheck states (#4133)', () => {
  it.each([
    { lang: 'ko', expectedLoading: '차수', expectedFull: 'ETCH-300 · 3차' },
    { lang: 'en', expectedLoading: 'Round', expectedFull: 'ETCH-300 · Round 3' },
  ] as const)('uses a neutral loading title while either read is loading or refreshing and drops cached model/round ($lang)', ({ lang, expectedLoading, expectedFull }) => {
    const view = render(
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <ProjectScreen
          {...makeProps({
            projectDetail: read({ status: 'loading' }),
            roundDetail: read({ status: 'loading' }),
            requests: read({ status: 'done', data: { rows: [], total: 0 } }),
            validationIssues: read({ status: 'done', data: { rows: [] } }),
          })}
          projectId={PROJECT_ID}
          roundId={ROUND_ID}
        />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedLoading);

    // Order A: projectDetail settles first while roundDetail is still loading — stay neutral
    view.rerender(
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <ProjectScreen
          {...makeProps({
            projectDetail: read({ status: 'done', data: baseProject }),
            roundDetail: read({ status: 'loading' }),
            requests: read({ status: 'done', data: { rows: [], total: 0 } }),
            validationIssues: read({ status: 'done', data: { rows: [] } }),
          })}
          projectId={PROJECT_ID}
          roundId={ROUND_ID}
        />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedLoading);

    // Order B: roundDetail settles first while projectDetail is still loading — stay neutral
    view.rerender(
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <ProjectScreen
          {...makeProps({
            projectDetail: read({ status: 'loading' }),
            roundDetail: read({ status: 'done', data: baseRound }),
            requests: read({ status: 'done', data: { rows: [], total: 0 } }),
            validationIssues: read({ status: 'done', data: { rows: [] } }),
          })}
          projectId={PROJECT_ID}
          roundId={ROUND_ID}
        />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedLoading);

    // Answered both
    view.rerender(
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <ProjectScreen
          {...makeProps({
            projectDetail: read({ status: 'done', data: baseProject }),
            roundDetail: read({ status: 'done', data: baseRound }),
            requests: read({ status: 'done', data: { rows: [], total: 0 } }),
            validationIssues: read({ status: 'done', data: { rows: [] } }),
          })}
          projectId={PROJECT_ID}
          roundId={ROUND_ID}
        />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedFull);

    // Project recheck with status: 'loading'
    view.rerender(
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <ProjectScreen
          {...makeProps({
            projectDetail: read({ status: 'loading', refreshing: true, data: null }),
            roundDetail: read({ status: 'done', data: baseRound }),
            requests: read({ status: 'done', data: { rows: [], total: 0 } }),
            validationIssues: read({ status: 'done', data: { rows: [] } }),
          })}
          projectId={PROJECT_ID}
          roundId={ROUND_ID}
        />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedLoading);

    // Project recheck with status: 'done', refreshing: true and previous project still attached (permission boundary)
    view.rerender(
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <ProjectScreen
          {...makeProps({
            projectDetail: read({ status: 'done', refreshing: true, data: baseProject }),
            roundDetail: read({ status: 'done', data: baseRound }),
            requests: read({ status: 'done', data: { rows: [], total: 0 } }),
            validationIssues: read({ status: 'done', data: { rows: [] } }),
          })}
          projectId={PROJECT_ID}
          roundId={ROUND_ID}
        />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedLoading);

    // Project held, round rechecking with stale round data — neutral (no model code or round number)
    view.rerender(
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <ProjectScreen
          {...makeProps({
            projectDetail: read({ status: 'done', data: baseProject }),
            roundDetail: read({ status: 'done', refreshing: true, data: baseRound }),
            requests: read({ status: 'done', data: { rows: [], total: 0 } }),
            validationIssues: read({ status: 'done', data: { rows: [] } }),
          })}
          projectId={PROJECT_ID}
          roundId={ROUND_ID}
        />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedLoading);

    // Refreshing cached empty, mismatched or refused projectDetail or roundDetail stays neutral
    const negativeProjects: ReadState<Project>[] = [
      read<Project>({ status: 'done', refreshing: true, data: null }),
      read<Project>({ status: 'done', refreshing: true, data: { ...baseProject, id: OTHER_ID } }),
      read<Project>({ status: 'error', denied: true, refreshing: true, data: null }),
    ];
    for (const projectDetail of negativeProjects) {
      view.rerender(
        <MenuQueryHost navigate={vi.fn()} lang={lang}>
          <ProjectScreen
            {...makeProps({
              projectDetail,
              roundDetail: read({ status: 'done', data: baseRound }),
              requests: read({ status: 'done', data: { rows: [], total: 0 } }),
              validationIssues: read({ status: 'done', data: { rows: [] } }),
            })}
            projectId={PROJECT_ID}
            roundId={ROUND_ID}
          />
        </MenuQueryHost>,
      );
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedLoading);
    }

    const negativeRounds: ReadState<RoundDetail>[] = [
      read<RoundDetail>({ status: 'done', refreshing: true, data: null }),
      read<RoundDetail>({ status: 'done', refreshing: true, data: { ...baseRound, id: OTHER_ID } }),
      read<RoundDetail>({ status: 'error', denied: true, refreshing: true, data: null }),
    ];
    for (const roundDetail of negativeRounds) {
      view.rerender(
        <MenuQueryHost navigate={vi.fn()} lang={lang}>
          <ProjectScreen
            {...makeProps({
              projectDetail: read({ status: 'done', data: baseProject }),
              roundDetail,
              requests: read({ status: 'done', data: { rows: [], total: 0 } }),
              validationIssues: read({ status: 'done', data: { rows: [] } }),
            })}
            projectId={PROJECT_ID}
            roundId={ROUND_ID}
          />
        </MenuQueryHost>,
      );
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expectedLoading);
    }
  });

  it.each([
    { label: 'answered project with model: null', projectDetail: read({ status: 'done', data: { ...baseProject, model: null } }), roundDetail: read({ status: 'done', data: baseRound }), expected: '모델 확인 불가 · 3차' },
    { label: 'refused project read', projectDetail: read({ status: 'error', denied: true }), roundDetail: read({ status: 'done', data: baseRound }), expected: '모델 확인 불가 · 차수' },
    { label: 'failed project read', projectDetail: read({ status: 'error', denied: false }), roundDetail: read({ status: 'done', data: baseRound }), expected: '모델 확인 불가 · 차수' },
    { label: 'answered missing project', projectDetail: read({ status: 'done', data: null }), roundDetail: read({ status: 'done', data: baseRound }), expected: '모델 확인 불가 · 차수' },
    { label: 'settled missing round with permitted project', projectDetail: read({ status: 'done', data: baseProject }), roundDetail: read({ status: 'done', data: null }), expected: 'ETCH-300 · 차수' },
    { label: 'settled refused round with permitted project', projectDetail: read({ status: 'done', data: baseProject }), roundDetail: read({ status: 'error', denied: true }), expected: 'ETCH-300 · 차수' },
    { label: 'settled failed round with permitted project', projectDetail: read({ status: 'done', data: baseProject }), roundDetail: read({ status: 'error', denied: false }), expected: 'ETCH-300 · 차수' },
  ])('keeps settled title on RoundScreen for $label', ({ projectDetail, roundDetail, expected }) => {
    render(
      <MenuQueryHost navigate={vi.fn()}>
        <ProjectScreen
          {...makeProps({
            projectDetail,
            roundDetail,
            requests: read({ status: 'done', data: { rows: [], total: 0 } }),
            validationIssues: read({ status: 'done', data: { rows: [] } }),
          })}
          projectId={PROJECT_ID}
          roundId={ROUND_ID}
        />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(expected);
  });

  it('keeps direct RoundScreen title neutral while roundDetail is loading or refreshing and shows model + seq once settled', () => {
    const view = render(
      <MenuQueryHost navigate={vi.fn()}>
        <RoundScreen
          {...makeProps({ roundDetail: read({ status: 'loading' }) })}
          project={baseProject}
          roundId={ROUND_ID}
        />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('차수');

    view.rerender(
      <MenuQueryHost navigate={vi.fn()}>
        <RoundScreen
          {...makeProps({ roundDetail: read({ status: 'done', refreshing: true, data: baseRound }) })}
          project={baseProject}
          roundId={ROUND_ID}
        />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('차수');

    view.rerender(
      <MenuQueryHost navigate={vi.fn()}>
        <RoundScreen
          {...makeProps({ roundDetail: read({ status: 'done', data: baseRound }) })}
          project={baseProject}
          roundId={ROUND_ID}
        />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('ETCH-300 · 3차');
  });
});

describe('WorkspaceStages Gate step status (#4133)', () => {
  function renderStages(workspace: RoundWorkspace, options: { selection?: string; upload?: boolean; lang?: 'ko' | 'en' } = {}) {
    const progress = workspaceStages(workspace, options.selection);
    render(
      <MenuQueryHost navigate={vi.fn()} lang={options.lang}>
        <WorkspaceStages
          workspace={workspace}
          progress={progress}
          selected="logs"
          upload={options.upload ?? false}
          onStage={vi.fn()}
        />
      </MenuQueryHost>,
    );
    const list = screen.getByRole('list', { name: options.lang === 'en' ? 'Workspace progress' : '작업 진행' });
    const gateButton = within(list).getByRole('button', { name: 'Gate' });
    const gateItem = gateButton.closest('li');
    if (!gateItem) throw new Error('Expected Gate step list item');
    return gateItem;
  }

  it.each([
    { lang: 'ko', expected: '미결정' },
    { lang: 'en', expected: 'Undecided' },
  ] as const)('shows the undecided Gate status for a round closed without a decision ($lang)', ({ lang, expected }) => {
    const closedRound: RoundWorkspace['rounds'][number] = {
      ...workspaceRound,
      id: CLOSED_ROUND_ID,
      seq: 2,
      status: 'closed',
      gateDecision: null,
    };
    const workspace: RoundWorkspace = {
      ...baseWorkspace,
      rounds: [workspaceRound, closedRound],
    };
    const gateItem = renderStages(workspace, { selection: CLOSED_ROUND_ID, lang });
    expect(within(gateItem).getByText(expected)).toBeVisible();
  });

  it.each([
    { decision: 'approved', status: 'closed', label: '승인' },
    { decision: 'rejected', status: 'closed', label: '거절' },
    { decision: 'exception', status: 'closed', label: '예외' },
    { decision: 'approved', status: 'open', label: '승인' },
  ] as const)('keeps recorded decision "$label" for a $status round', ({ decision, status, label }) => {
    const target: RoundWorkspace['rounds'][number] = {
      ...workspaceRound,
      id: status === 'closed' ? CLOSED_ROUND_ID : ROUND_ID,
      status,
      gateDecision: decision,
    };
    const workspace: RoundWorkspace = {
      ...baseWorkspace,
      project: { ...baseWorkspace.project, openRound: status === 'open' ? { id: target.id, seq: target.seq } : null },
      rounds: [target],
    };
    const gateItem = renderStages(workspace, { selection: target.id });
    expect(within(gateItem).getByText(label)).toBeVisible();
    expect(within(gateItem).queryByText('미결정')).toBeNull();
  });

  it.each([
    { allowed: true, expected: 'Gate 결정 가능' },
    { allowed: false, expected: 'Gate 결정 불가' },
  ])('keeps the open round availability text when allowed=$allowed', ({ allowed, expected }) => {
    const workspace: RoundWorkspace = {
      ...baseWorkspace,
      project: { ...baseWorkspace.project, gateAvailability: { allowed, reasons: allowed ? [] : ['verdict_not_pass'] } },
      rounds: [{ ...workspaceRound, status: 'open', gateDecision: null }],
    };
    const gateItem = renderStages(workspace);
    expect(within(gateItem).getByText(expected)).toBeVisible();
    expect(within(gateItem).queryByText('미결정')).toBeNull();
  });

  it.each([
    {
      label: 'open round with gateAvailability unavailable (null)',
      workspace: { ...baseWorkspace, project: { ...baseWorkspace.project, gateAvailability: null }, rounds: [{ ...workspaceRound, status: 'open', gateDecision: null }] },
      upload: false,
    },
    {
      label: 'open round with gateAvailability omitted',
      workspace: { ...baseWorkspace, project: { ...baseProject, softwareLabel: null }, rounds: [{ ...workspaceRound, status: 'open', gateDecision: null }] },
      upload: false,
    },
    {
      label: 'project before there is a round',
      workspace: { ...baseWorkspace, project: { ...baseWorkspace.project, openRound: null }, rounds: [] },
      upload: false,
    },
    {
      label: 'upload mode',
      workspace: { ...baseWorkspace, project: { ...baseWorkspace.project, openRound: null }, rounds: [{ ...workspaceRound, id: CLOSED_ROUND_ID, status: 'closed', gateDecision: null }] },
      upload: true,
    },
    {
      label: 'closed round with an unknown non-null gateDecision value',
      workspace: { ...baseWorkspace, project: { ...baseWorkspace.project, openRound: null }, rounds: [{ ...workspaceRound, id: CLOSED_ROUND_ID, status: 'closed', gateDecision: 'unknown_future_value' }] },
      upload: false,
    },
  ])('shows no Gate status for $label', ({ workspace, upload }) => {
    const gateItem = renderStages(workspace, { upload });
    expect(within(gateItem).queryByText('미결정')).toBeNull();
    expect(within(gateItem).queryByText(/Gate 결정/)).toBeNull();
    expect(gateItem.querySelector('span.block')).toBeNull();
  });
});
