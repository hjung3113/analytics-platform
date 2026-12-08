/**
 * COPY of the server's issue state table (`apps/platform-api/src/modules/log-lifecycle/domain/validation-issue-states.ts`): menus may
 * not import the server. Pinned by `apps/platform-api/src/modules/log-lifecycle/__tests__/issue-state-menu-drift.test.ts`, which loads
 * this module, so it imports nothing. The screen never copies it: the detail read sends `allowedTransitions`.
 */
export const ISSUE_PAIRS = {
  reported: ['investigating', 'dismissed'],
  investigating: ['fix_requested', 'vendor_inquiry', 'on_hold', 'by_design', 'waived', 'dismissed'],
  fix_requested: ['investigating', 'vendor_inquiry', 'on_hold', 'waived', 'fix_verified'],
  vendor_inquiry: ['investigating', 'fix_requested', 'on_hold', 'by_design', 'waived'],
  on_hold: ['investigating'],
  fix_verified: ['investigating'],
  by_design: [],
  waived: [],
  dismissed: [],
} as const satisfies Record<string, readonly string[]>;
export type MockIssueState = keyof typeof ISSUE_PAIRS;
export const TRANSITION_FIELDS = ['reason', 'assigneeActorId', 'basisCommentId', 'occurrenceId', 'duplicateOfIssueId'] as const;
export type TransitionField = (typeof TRANSITION_FIELDS)[number];
export type TransitionRequirement = 'required' | 'optional' | 'forbidden';
export type TransitionCapability = 'lifecycle.issue.triage' | 'lifecycle.gate.decide';
export type TransitionRights = { capabilities: Readonly<Record<TransitionCapability, boolean>>; isHuman: boolean };
export type TransitionRefusal = { path: TransitionField | 'toState'; code: 'illegal_transition' | 'required' | 'not_allowed' };

export const isMockIssueState = (value: unknown): value is MockIssueState => typeof value === 'string' && Object.hasOwn(ISSUE_PAIRS, value);
const canMove = (from: MockIssueState, to: MockIssueState) => (ISSUE_PAIRS[from] as readonly MockIssueState[]).includes(to);

/** Which inputs a move needs or forbids; `seq` is the new transition's sequence (1 = the first transition). */
export function transitionRequirements(from: MockIssueState, to: MockIssueState, seq: number): Record<TransitionField, TransitionRequirement> {
  return {
    reason: seq === 1 && to !== 'dismissed' ? 'optional' : 'required',
    assigneeActorId: to === 'dismissed' && from === 'reported' ? 'optional' : 'required',
    basisCommentId: to === 'on_hold' || to === 'waived' || (to === 'by_design' && from === 'vendor_inquiry') ? 'required' : 'optional',
    occurrenceId: to === 'fix_verified' ? 'required' : 'forbidden',
    duplicateOfIssueId: to === 'dismissed' ? 'optional' : 'forbidden',
  };
}

export function judgeTransition(from: MockIssueState, to: MockIssueState, seq: number, input: Record<TransitionField, unknown>): TransitionRefusal[] {
  if (!canMove(from, to)) return [{ path: 'toState', code: 'illegal_transition' }];
  const rules = transitionRequirements(from, to, seq);
  return TRANSITION_FIELDS.flatMap((field): TransitionRefusal[] => {
    if (rules[field] === 'required' && input[field] === null) return [{ path: field, code: 'required' }];
    if (rules[field] === 'forbidden' && input[field] !== null) return [{ path: field, code: 'not_allowed' }];
    return [];
  });
}

/** Every move needs triage; `waived` also needs the Gate right held by a human. */
export function transitionPolicy(to: MockIssueState): { capabilities: readonly TransitionCapability[]; humanOnly: boolean } {
  return to === 'waived'
    ? { capabilities: ['lifecycle.issue.triage', 'lifecycle.gate.decide'], humanOnly: true }
    : { capabilities: ['lifecycle.issue.triage'], humanOnly: false };
}

export function allowedTransitionsFor(current: MockIssueState, currentSeq: number, rights: TransitionRights): { toState: MockIssueState; requirements: Record<TransitionField, TransitionRequirement> }[] {
  return (ISSUE_PAIRS[current] as readonly MockIssueState[])
    .filter(to => {
      const policy = transitionPolicy(to);
      if (policy.humanOnly && !rights.isHuman) return false;
      return policy.capabilities.every(capability => rights.capabilities[capability]);
    })
    .map(toState => ({ toState, requirements: transitionRequirements(current, toState, currentSeq + 1) }));
}
