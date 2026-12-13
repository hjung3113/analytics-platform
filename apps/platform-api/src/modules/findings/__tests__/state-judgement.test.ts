import { FINDING_STATUSES, type FindingStatus } from '@ap/feature-shared/enums';
import { describe, expect, it } from 'vitest';
import {
  decideFindingOwnerPatch,
  hasConflictingFindingOwners,
  isFindingOwnerActorType,
  judgeFindingOwnerTeam,
} from '../domain/owner.js';
import {
  canAddFindingNote,
  canAttachSurveyEvidence,
  canLinkFindingWithoutTask,
  decideFindingTaskLink,
  findingNoteAllowsBody,
} from '../domain/transitions.js';
import { decideFindingStatusTransition, isUserDirectedStatusTarget } from '../domain/status.js';

const allowedTransitions = new Set([
  'draft:active',
  'draft:not_actionable',
  'active:not_actionable',
  'not_actionable:active',
]);

describe('Finding status', () => {
  it.each([
    ['draft', true],
    ['active', true],
    ['not_actionable', true],
    ['converted', false],
    ['archived', false],
  ] as const)('classifies %s as a user-directed target: %s', (target, expected) => {
    expect(isUserDirectedStatusTarget(target)).toBe(expected);
  });

  const userTargets = ['draft', 'active', 'not_actionable'] as const satisfies readonly FindingStatus[];
  it.each(FINDING_STATUSES.flatMap((from) => userTargets.map((to) => [from, to] as const)))(
    'judges %s to %s',
    (from, to) => {
      let expected = 'invalid_transition';
      if (from === to) expected = 'unchanged';
      else if (allowedTransitions.has(`${from}:${to}`)) expected = 'allowed';
      else if (from === 'converted' || from === 'archived') expected = 'terminal_source';

      expect(decideFindingStatusTransition(from, to)).toBe(expected);
    },
  );
});

describe('Finding owner', () => {
  const current = { owner_actor_id: 'actor', owner_team_id: null };
  it.each([
    [{}, null],
    [{ owner_actor_id: 'actor' }, { actorId: 'actor', teamId: null, changed: false }],
    [{ owner_actor_id: 'other' }, { actorId: 'other', teamId: null, changed: true }],
    [{ owner_actor_id: null }, { actorId: null, teamId: null, changed: true }],
    [{ owner_actor_id: null, owner_team_id: 'team' }, { actorId: null, teamId: 'team', changed: true }],
    [{ owner_team_id: 'team' }, { actorId: 'actor', teamId: 'team', changed: true }],
  ] as const)('resolves the owner edit %j', (patch, expected) => {
    expect(decideFindingOwnerPatch(current, patch)).toEqual(expected);
  });

  it.each([
    [{ owner_actor_id: null }, { actorId: null, teamId: 'team', changed: false }],
    [{ owner_team_id: null }, { actorId: null, teamId: null, changed: true }],
  ] as const)('resolves the owner edit %j with an existing team', (patch, expected) => {
    const currentTeamOwner = { owner_actor_id: null, owner_team_id: 'team' };
    expect(decideFindingOwnerPatch(currentTeamOwner, patch)).toEqual(expected);
  });

  it.each([
    [null, null, false],
    ['actor', null, false],
    [null, 'team', false],
    ['actor', 'team', true],
  ] as const)('judges the owner pair [%s, %s]', (actorId, teamId, expected) => {
    expect(hasConflictingFindingOwners(actorId, teamId)).toBe(expected);
  });

  it.each([
    [null, 'foreign_workspace'],
    [{ archived_at: new Date(0) }, 'archived_team'],
    [{ archived_at: null }, null],
  ] as const)('judges the team lookup %j', (team, expected) => {
    expect(judgeFindingOwnerTeam(team)).toBe(expected);
  });

  it.each([
    ['internal_member', true],
    ['system', false],
  ] as const)('judges the Actor type %s', (actorType, expected) => {
    expect(isFindingOwnerActorType(actorType)).toBe(expected);
  });
});

describe('Finding progress notes', () => {
  it.each([
    [null, true],
    [new Date(0), false],
  ] as const)('judges note admission with parent archived_at %s', (archivedAt, expected) => {
    expect(canAddFindingNote(archivedAt)).toBe(expected);
  });

  it.each([
    [{ type: 'doc', content: [{ type: 'paragraph' }] }, true],
    [{ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'attachmentRef' }] }] }, false],
  ] as const)('judges note attachments in %j', (body, expected) => {
    expect(findingNoteAllowsBody(body)).toBe(expected);
  });
});

describe('Finding execution and evidence', () => {
  it.each(FINDING_STATUSES)('judges Survey evidence attachment in %s', (status) => {
    expect(canAttachSurveyEvidence(status)).toBe(status !== 'archived');
  });

  it.each([
    [null, false],
    [{ linked_task_id: null }, true],
    [{ linked_task_id: 'existing-task' }, false],
  ] as const)('judges linking a Finding with task projection %j', (finding, expected) => {
    expect(canLinkFindingWithoutTask(finding)).toBe(expected);
  });

  it.each([
    [[], 'allowed'],
    [[{ target_id: 'task' }], 'unchanged'],
    [[{ target_id: 'different' }], 'already_linked'],
    [[{ target_id: 'task' }, { target_id: 'different' }], 'already_linked'],
  ] as const)('judges linking a Finding with active links %j', (links, expected) => {
    expect(decideFindingTaskLink(links, 'task')).toBe(expected);
  });
});
