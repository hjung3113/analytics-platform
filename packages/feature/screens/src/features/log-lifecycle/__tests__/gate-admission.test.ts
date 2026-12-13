import { describe, expect, it } from 'vitest';
import { gateAdmission } from '../GatePanel';

type Inputs = Parameters<typeof gateAdmission>[0];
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
    ['answered mismatch during refresh', { project: { status: 'done', data: { id: 'other' }, refreshing: true } }],
  ] satisfies [string, Partial<Inputs>][])('is lost on %s', (_, change) => {
    expect(gateAdmission({ ...base, ...change })).toBe('lost');
  });

  it.each(['project', 'round'] as const)('is proving while the %s is loading, disabled, refreshing or failed', subject => {
    // A disabled lifecycle read has no answer and is represented as loading without refreshing.
    expect(gateAdmission({ ...base, [subject]: { status: 'loading', data: null } })).toBe('proving');
    expect(gateAdmission({ ...base, [subject]: { status: 'loading', data: null, refreshing: true } })).toBe('proving');
    expect(gateAdmission({ ...base, [subject]: { ...base[subject], refreshing: true } })).toBe('proving');
    for (const code of ['error', 'client_timeout']) {
      expect(gateAdmission({ ...base, [subject]: { status: 'error', data: null, code } })).toBe('proving');
    }
  });

  it.each([true, false])('is held on matching reads (requireOpenRound=%s)', requireOpenRound => {
    expect(gateAdmission({ ...base, requireOpenRound })).toBe('held');
  });

  it.each([[true, 'lost'], [false, 'held']])('admits the closed current round by host policy (requireOpenRound=%s)', (requireOpenRound, expected) => {
    expect(gateAdmission({ ...base, requireOpenRound, round: { status: 'done', data: { ...round, status: 'closed' } } })).toBe(expected);
  });
});
