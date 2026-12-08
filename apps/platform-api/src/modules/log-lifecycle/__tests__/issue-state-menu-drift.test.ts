import { describe, expect, it } from 'vitest';

import * as menu from '../../../../../../menus/log-dev/log-models/src/mock/issue-states.js';
import {
  ISSUE_STATES,
  LEGAL_ISSUE_PAIRS,
  allowedTransitionsFor,
  judgeTransition,
  transitionPolicy,
  transitionRequirements,
  type IssueState,
  type TransitionInput,
} from '../domain/validation-issue-states.js';

// The log-models mock keeps a hand copy of the issue state table (menus cannot import the server). This file is outside
// tsconfig.json for the same reason as log-knowledge/__tests__/catalog-menu-drift.test.ts (it imports a menu).

const SEQS = [1, 2] as const;
const moves = ISSUE_STATES.flatMap(from => ISSUE_STATES.flatMap(to => SEQS.map(seq => [from, to, seq] as const)));
const inputs: TransitionInput[] = [
  { reason: null, assigneeActorId: null, basisCommentId: null, occurrenceId: null, duplicateOfIssueId: null },
  { reason: 'r', assigneeActorId: 'a', basisCommentId: 'b', occurrenceId: 'o', duplicateOfIssueId: 'd' },
];
const rightsCases = [false, true].flatMap(triage => [false, true].flatMap(gate => [false, true].map(isHuman => ({
  capabilities: { 'lifecycle.issue.triage': triage, 'lifecycle.gate.decide': gate },
  isHuman,
}))));

describe('the log-models mock copy of the issue state table', () => {
  it('has the same states and legal pairs', () => {
    expect(menu.ISSUE_PAIRS).toEqual(LEGAL_ISSUE_PAIRS);
    expect(Object.keys(menu.ISSUE_PAIRS).sort()).toEqual([...ISSUE_STATES].sort());
    expect(menu.TRANSITION_FIELDS).toEqual(Object.keys(inputs[0] ?? {}));
  });

  it.each(moves)('judges %s -> %s at seq %i like the server', (from, to, seq) => {
    const state = (value: IssueState) => value as menu.MockIssueState;
    expect(menu.transitionRequirements(state(from), state(to), seq)).toEqual(transitionRequirements(from, to, seq));
    for (const input of inputs) expect(menu.judgeTransition(state(from), state(to), seq, input)).toEqual(judgeTransition(from, to, seq, input));
  });

  it.each(ISSUE_STATES)('applies the server policy and viewer rights from %s', current => {
    expect(menu.transitionPolicy(current as menu.MockIssueState)).toEqual(transitionPolicy(current));
    for (const rights of rightsCases) {
      for (const seq of [0, 1]) expect(menu.allowedTransitionsFor(current as menu.MockIssueState, seq, rights)).toEqual(allowedTransitionsFor(current, seq, rights));
    }
  });
});
