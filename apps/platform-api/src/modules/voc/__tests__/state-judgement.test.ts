import { describe, expect, it } from 'vitest';
import {
  canRestoreClusterSuggestion,
  clusterSuggestionTransition,
  isClusterSuggestionRestoreOpen,
} from '../domain/cluster-suggestion.js';
import { noFollowUpActions } from '../domain/no-follow-up.js';
import {
  hasConflictingOwners,
  isEligibleOwnerActorType,
  judgeOwnerTeam,
  requestedOwners,
} from '../domain/owner.js';
import { canConfirmRecommendation, isRecommendationPair } from '../domain/recommendation.js';
import {
  canSkipPublicUpdate,
  judgeReporterStatusTransition,
  reporterStateOptions,
} from '../domain/reporter-status.js';
import {
  canEditVocDescription,
  judgeReviewRequest,
  reviewPostponeOutcome,
} from '../domain/triage-review.js';

describe('VOC reporter status and publication', () => {
  const transitions = {
    allowed: ['reviewing' as const],
    forbidden: { resolved: 'Work must be planned first' },
  };

  it.each([
    ['received', { kind: 'unchanged' }],
    ['reviewing', { kind: 'change' }],
    ['resolved', { kind: 'forbidden', reason: 'Work must be planned first' }],
    ['assigned', { kind: 'unknown' }],
  ] as const)('judges a publication from received to %s', (target, result) => {
    expect(judgeReporterStatusTransition('received', target, transitions)).toEqual(result);
  });

  it.each([
    ['received', false],
    ['reviewing', true],
  ] as const)('allows skipping the public update only when moving to a different status (%s)', (target, allowed) => {
    expect(canSkipPublicUpdate('received', target)).toBe(allowed);
  });

  it('keeps the order and reasons supplied by the transition table', () => {
    expect(reporterStateOptions([
      { fromStatus: 'received', toStatus: 'assigned', allowed: true, forbiddenReason: null },
      { fromStatus: 'received', toStatus: 'resolved', allowed: false, forbiddenReason: 'Work must be planned first' },
      { fromStatus: 'received', toStatus: 'reviewing', allowed: true, forbiddenReason: null },
    ])).toEqual({
      allowed: ['assigned', 'reviewing'],
      forbidden: { resolved: 'Work must be planned first' },
    });
  });

  it('rejects a forbidden transition missing its required reason', () => {
    expect(() => reporterStateOptions([
      { fromStatus: 'received', toStatus: 'resolved', allowed: false, forbiddenReason: null },
    ])).toThrow('from=received to=resolved allowed=false reason=null');
  });
});

describe('VOC owner assignment', () => {
  it.each([
    [null, null, false],
    ['actor', null, false],
    [null, 'team', false],
    ['actor', 'team', true],
  ])('checks whether the actor %s and team %s can both be applied', (actor, team, conflict) => {
    expect(hasConflictingOwners(actor, team)).toBe(conflict);
  });

  it.each([
    [null, 'foreign_workspace'],
    [{ archived_at: new Date(0) }, 'archived_team'],
    [{ archived_at: null }, null],
  ] as const)('judges team eligibility for %j', (team, failure) => {
    expect(judgeOwnerTeam(team)).toBe(failure);
  });

  it.each([
    ['internal_member', true],
    ['service_account', false],
  ] as const)('judges actor eligibility for %s', (actorType, eligible) => {
    expect(isEligibleOwnerActorType(actorType)).toBe(eligible);
  });

  it('preserves an omitted owner and honors an explicit clear when switching owners', () => {
    const current = { ownerUserId: 'actor', ownerTeamId: null };
    expect(requestedOwners(current, { owner_team_id: 'team' })).toEqual({
      ownerUserId: 'actor',
      ownerTeamId: 'team',
    });
    expect(requestedOwners(current, { owner_user_id: null, owner_team_id: 'team' })).toEqual({
      ownerUserId: null,
      ownerTeamId: 'team',
    });
  });
});

describe('VOC triage review', () => {
  it.each([
    ['untriaged', {}, 'allowed'],
    ['untriaged', { postpone_review: true, triage_state: 'triaged' }, 'combined_postpone_and_triage'],
    ['triaged', { restore_review_postponed_at: 'timestamp' }, 'restore_requires_untriaged'],
    ['untriaged', { restore_review_postponed_at: 'timestamp', triage_state: 'untriaged' }, 'restore_requires_previous_triage'],
    ['triaged', { restore_review_postponed_at: 'timestamp', triage_state: 'untriaged' }, 'allowed'],
    ['untriaged', { postpone_review: true }, 'allowed'],
    ['triaged', { postpone_review: true }, 'cannot_postpone'],
    ['triaged', { postpone_review: false }, 'allowed'],
  ] as const)('judges a review request for %s with %j', (state, input, result) => {
    expect(judgeReviewRequest(state, input)).toBe(result);
  });

  it.each([
    ['triaged', null, { restore_review_postponed_at: 'timestamp', triage_state: 'untriaged' }, 'restore'],
    ['untriaged', null, { postpone_review: true }, 'set'],
    ['untriaged', new Date(0), { postpone_review: false }, 'explicit_clear'],
    ['untriaged', null, { postpone_review: false }, 'unchanged'],
    ['triaged', new Date(0), { postpone_review: false }, 'unchanged'],
    ['untriaged', new Date(0), { triage_state: 'triaged' }, 'clear_on_transition'],
    ['triaged', null, { triage_state: 'untriaged' }, 'unchanged'],
  ] as const)('selects the postpone outcome for %s with date %s and %j', (state, date, input, result) => {
    expect(reviewPostponeOutcome(state, date, input)).toBe(result);
  });

  it.each([
    ['untriaged', true],
    ['triaged', false],
    ['needs_more_information', false],
    ['dismissed_not_actionable', false],
  ] as const)('decides whether a %s VOC can still have its description edited', (state, allowed) => {
    expect(canEditVocDescription(state)).toBe(allowed);
  });
});

describe('VOC Cluster suggestion transitions', () => {
  it.each([
    ['confirm', 'confirmed', 1, 'already_confirmed'],
    ['discard', 'confirmed', 2, 'stale_revision'],
    ['restore', 'confirmed', 2, 'stale_revision'],
    ['confirm', 'pending', 1, 'stale_revision'],
    ['discard', 'pending', 2, 'discard'],
    ['discard', 'discarded', 2, 'already_discarded'],
    ['confirm', 'pending', 2, 'confirm'],
    ['confirm', 'discarded', 2, 'invalid_state'],
    ['restore', 'pending', 2, 'already_pending'],
    ['restore', 'discarded', 2, 'restore'],
  ] as const)('judges %s from %s at requested revision %s', (action, state, revision, result) => {
    expect(clusterSuggestionTransition(action, state, { current: 2, expected: revision })).toBe(result);
  });

  it.each([
    ['discarder', true],
    ['someone else', false],
    [null, false],
  ] as const)('requires the discard actor to restore (%s)', (discardActorId, allowed) => {
    expect(canRestoreClusterSuggestion('discarder', discardActorId)).toBe(allowed);
  });

  it.each([[299_999, true], [300_000, false]])('checks the restore window at %s milliseconds', (time, allowed) => {
    expect(isClusterSuggestionRestoreOpen(new Date(0), new Date(time))).toBe(allowed);
  });
});

describe('VOC recommendation transitions', () => {
  it.each([
    ['source', false],
    ['different candidate', true],
  ] as const)('checks if the candidate %s can pair with the source', (candidate, allowed) => {
    expect(isRecommendationPair('source', candidate)).toBe(allowed);
  });

  it.each([
    ['system', true],
    ['different system', false],
  ] as const)('checks whether a candidate from %s can be confirmed into a cluster', (system, allowed) => {
    expect(canConfirmRecommendation('system', system)).toBe(allowed);
  });
});

describe('VOC no-follow-up actions', () => {
  const liveHigh = { linked: false, eligible: true, writable: true };

  it.each([
    [liveHigh, { canTriage: true, hasDecision: false }, true, false],
    [{ ...liveHigh, linked: true }, { canTriage: true, hasDecision: false }, false, false],
    [{ ...liveHigh, eligible: false }, { canTriage: true, hasDecision: false }, false, false],
    [liveHigh, { canTriage: true, hasDecision: true }, false, true],
    [{ ...liveHigh, linked: true, eligible: false }, { canTriage: true, hasDecision: true }, false, true],
    [{ ...liveHigh, eligible: false, writable: false }, { canTriage: true, hasDecision: true }, false, false],
    [liveHigh, { canTriage: false, hasDecision: false }, false, false],
    [liveHigh, { canTriage: false, hasDecision: true }, false, false],
    [undefined, { canTriage: true, hasDecision: true }, false, false],
  ] as const)('judges the actions with %j and %j', (voc, context, canRecord, canWithdraw) => {
    expect(noFollowUpActions(voc, context)).toEqual({ can_record: canRecord, can_withdraw: canWithdraw });
  });
});
