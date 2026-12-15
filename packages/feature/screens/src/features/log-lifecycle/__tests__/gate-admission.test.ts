import { describe, expect, it } from 'vitest';
import { gateSubject } from '../GatePanel';
import type { ReadState } from '../contracts';
import { fixtureRead } from './presentation';

type Inputs = Omit<Parameters<typeof gateSubject>[1], 'project' | 'round'> & {
  project: Omit<ReadState<{ id: string }>, 'retry'>;
  round: Omit<Parameters<typeof gateSubject>[1]['round'], 'retry'>;
};
function gateProof({ project, round, ...inputs }: Inputs) {
  return gateSubject('gate-fixture', { ...inputs, project: fixtureRead(project, 'project'), round: fixtureRead(round, 'round') });
}
const project = { id: 'synthetic-project' };
const round = { id: 'synthetic-round', projectId: project.id, status: 'open', gateAvailability: undefined };
const base: Inputs = {
  canGate: true, roundId: round.id, projectId: project.id, requireOpenRound: true,
  round: { status: 'done', data: round },
  project: { status: 'done', data: project },
};

describe('Gate admission', () => {
  it.each([
    ['missing permission', { canGate: undefined }],
    ['withdrawn permission', { canGate: false }],
    ['project denial', { project: { status: 'error', data: null, denied: true } }],
    ['absent project', { project: { status: 'done', data: null } }],
    ['different project', { project: { status: 'done', data: { id: 'other' } } }],
    ['round denial', { round: { status: 'error', data: null, denied: true } }],
    ['absent round', { round: { status: 'done', data: null } }],
    ['different round', { round: { status: 'done', data: { ...round, id: 'other' } } }],
    ['round in another project', { round: { status: 'done', data: { ...round, projectId: 'other' } } }],
    ['server permission denial', { round: { status: 'done', data: { ...round, gateAvailability: { reasons: ['permission_denied'] } } } }],
    ['server session requirement', { round: { status: 'done', data: { ...round, gateAvailability: { reasons: ['session_required'] } } } }],
    ['closed round', { round: { status: 'done', data: { ...round, status: 'closed' } } }],
    ['denial during another read', { project: { status: 'loading', data: null }, round: { ...base.round, denied: true } }],
    ['answered mismatch during refresh', { project: { status: 'done', data: { id: 'other' }, refreshing: true, protection: { key: 'project', gateClosed: false, refreshEpoch: 1, outcome: 'answered' } } }],
  ] satisfies [string, Partial<Inputs>][])('is lost on %s', (_, change) => {
    expect(gateProof({ ...base, ...change }).isLost).toBe(true);
  });

  it.each(['project', 'round'] as const)('is proving while the %s is loading, disabled, refreshing or failed', subject => {
    // A disabled lifecycle read has no answer and is represented as loading without refreshing.
    expect(gateProof({ ...base, [subject]: { status: 'loading', data: null } }).isHeld).toBe(false);
    expect(gateProof({ ...base, [subject]: { status: 'loading', data: null, refreshing: true } }).isHeld).toBe(false);
    expect(gateProof({ ...base, [subject]: { ...base[subject], refreshing: true } }).isHeld).toBe(false);
    for (const code of ['error', 'client_timeout']) {
      expect(gateProof({ ...base, [subject]: { status: 'error', data: null, code } }).isHeld).toBe(false);
    }
  });

  it.each([true, false])('is held on matching reads (requireOpenRound=%s)', requireOpenRound => {
    expect(gateProof({ ...base, requireOpenRound }).isHeld).toBe(true);
  });

  it.each([[true, false], [false, true]])('admits the closed current round by host policy (requireOpenRound=%s)', (requireOpenRound, expected) => {
    expect(gateProof({ ...base, requireOpenRound, round: { status: 'done', data: { ...round, status: 'closed' } } }).isHeld).toBe(expected);
  });
});
