// @vitest-environment jsdom
// A stage move held by the Round's question (#4801) and let go later: the workspace may be read again meanwhile, and only its lost
// access or another subject drops the move.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import type { ReadState, RoundWorkspace, ScreenProps } from '../contracts';
import type { ProtectedRead } from '../readAdmission';
import type { LeaveRound } from '../RoundLeave';
import { fakeUi, ProjectScreen } from './presentation';

const held = vi.hoisted((): { proceed: (() => void) | null } => ({ proceed: null }));
vi.mock('../RoundLeave', () => ({
  RoundLeave: ({ leaveRef }: { leaveRef: { current: LeaveRound | null } }) => {
    useLayoutEffect(() => { leaveRef.current = (_patch, proceed) => { held.proceed = proceed; }; });
    return null;
  },
}));

const id = '14470000-0000-4000-8000-000000000393', otherId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const at = '2026-12-01T00:00:00Z';
const round = {
  id, seq: 1, stage: 'alpha', status: 'open', sampleCount: 1, validation: 'none', gateDecision: null, latestRequestCreatedAt: null,
  latestAttempt: null, latestOpinions: [], vfSnapshot: null, ruleChanges: null, failureCount: 0, roundLogFiles: { seq: 1, roundId: id, rows: [] },
} as RoundWorkspace['rounds'][number];
const project = (projectId: string) => ({ id: projectId, modelId: id, model: null, softwareId: null, softwareLabel: null, kind: 'new', stage: 'alpha',
  owner: { id, displayName: '합성 담당자' }, targetDate: null, version: '1', openRound: { id, seq: 1 } });

type Answer = { outcome: ProtectedRead['outcome']; gateClosed?: boolean };
function screenOf(setState: NonNullable<ScreenProps['setState']>, { outcome, gateClosed = false }: Answer, projectId = id, actorId = id) {
  const values: Record<string, unknown> = {
    roundWorkspace: { project: project(projectId), rounds: [round], materials: { rows: [] } },
    roundDetail: { ...round, projectId, sampleSet: { files: [] }, gateDecisions: [], createdAt: at,
      gateAvailability: { basis: null, reasons: [], decisions: { approved: { allowed: false, reasons: [] }, rejected: { allowed: false, reasons: [] }, exception: { allowed: false, reasons: [] } } } },
    requests: { rows: [], total: 0 }, ruleResults: { rows: [], total: 0 },
  };
  const api: ScreenProps['api'] = {
    useRead: <T,>(name: string) => {
      const read: ReadState<T> = { status: 'done', data: (values[name] ?? null) as T | null, retry: () => {} };
      return name === 'roundWorkspace' && outcome !== 'answered' || name === 'roundWorkspace' && gateClosed
        ? { ...read, status: 'loading', data: null, protection: { key: name, refreshEpoch: 1, outcome, gateClosed } } : read;
    },
    useAction: () => ({ pending: false, run: vi.fn() }),
  };
  return <MenuQueryHost navigate={vi.fn()}><ProjectScreen projectId={projectId} api={api} ui={fakeUi()} actorId={actorId} canRound canProject canGate
    state={{ round: id, stage: 'validate' }} setState={setState} setSelection={vi.fn()} /></MenuQueryHost>;
}

/** Presses a stage, whose move is then held, and changes the screen before letting it go. */
function letGoAfter(change: (setState: NonNullable<ScreenProps['setState']>) => React.ReactElement | null) {
  held.proceed = null;
  const setState = vi.fn();
  const view = render(screenOf(setState, { outcome: 'answered' }));
  fireEvent.click(within(screen.getByRole('list', { name: '작업 진행' })).getByRole('button', { name: '검수' }));
  const proceed = held.proceed as (() => void) | null;
  if (!proceed) throw new Error('Expected the move to be held');
  const next = change(setState);
  if (next) view.rerender(next);
  setState.mockClear();
  act(() => proceed());
  return setState;
}

afterEach(cleanup);

it.each([
  ['is unchanged', { outcome: 'answered' }],
  ['is being read again', { outcome: 'pending' }],
] as const)('makes a held stage move while the workspace %s', (_name, answer) => {
  expect(letGoAfter(setState => screenOf(setState, answer))).toHaveBeenCalledWith(expect.objectContaining({ stage: 'review' }), expect.anything());
});

it.each<[string, Parameters<typeof letGoAfter>[0]]>([
  ['the workspace is refused', setState => screenOf(setState, { outcome: 'lost' })],
  ['the request gate is closed', setState => screenOf(setState, { outcome: 'pending', gateClosed: true })],
  ['another project is shown', setState => screenOf(setState, { outcome: 'answered' }, otherId)],
  ['another person is signed in', setState => screenOf(setState, { outcome: 'answered' }, id, otherId)],
])('drops a held stage move once %s', (_name, change) => {
  expect(letGoAfter(change)).not.toHaveBeenCalled();
});
