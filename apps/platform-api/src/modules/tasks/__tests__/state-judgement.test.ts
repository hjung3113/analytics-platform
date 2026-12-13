import { TASK_REQUEST_STATUSES, TASK_STATUSES } from '@ap/feature-shared/enums';
import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import {
  canConvertTaskRequest,
  findRequestSourceFindingLink,
  isSameTaskManagedSystem,
  shouldPreserveVocLink,
} from '../domain/conversion.js';
import { parseTaskPriorityFilter } from '../domain/priority.js';
import {
  eligibleTaskAnalyticsAreaOwnerTeam,
  hasTaskResponsibilityChanged,
  isTaskResponsibilityActor,
  judgeTaskResponsibilityTeam,
  selectTaskResponsibilityTarget,
  taskResponsibilityNotificationActor,
} from '../domain/responsibility.js';
import { didTaskEnterReleased, didTaskStatusChange, getMilestoneStatusChange } from '../domain/status.js';
import { decideTaskRequestReview } from '../domain/task-request-review.js';

describe('Task and Milestone status', () => {
  it.each(TASK_STATUSES)('allows all Task changes from %s and treats the same status as unchanged', (from) => {
    expect(TASK_STATUSES.map((to) => didTaskStatusChange(from, to))).toEqual(
      TASK_STATUSES.map((to) => to !== from),
    );
  });

  it.each(TASK_STATUSES)('schedules release review only on entry into Released from %s', (from) => {
    expect(TASK_STATUSES.filter((to) => didTaskEnterReleased(from, to))).toEqual(
      from === 'released' ? [] : ['released'],
    );
  });

  it.each([
    ['released', { from_status: 'planning', to_status: 'released' }],
    ['planning', null],
    [undefined, null],
  ] as const)('records a Milestone status pair only for a change to %s', (target, expected) => {
    expect(getMilestoneStatusChange('planning', target)).toEqual(expected);
  });
});

describe('Task responsibility', () => {
  it.each([
    ['actor', null, { kind: 'actor', actorId: 'actor' }],
    [null, 'team', { kind: 'team', teamId: 'team' }],
    ['actor', 'team', { kind: 'invalid_pair' }],
    [null, null, { kind: 'missing' }],
  ] as const)('judges the Actor/team pair %s / %s', (actorId, teamId, result) => {
    expect(selectTaskResponsibilityTarget(actorId, teamId)).toEqual(result);
  });

  it.each([
    [{ archived_at: null }, null],
    [{ archived_at: new Date(0) }, 'archived_team'],
    [null, 'foreign_workspace'],
  ] as const)('judges team eligibility for %j', (team, result) => {
    expect(judgeTaskResponsibilityTeam(team)).toBe(result);
  });

  it.each([
    [{ managed_system_id: 'system', archived_at: null, owner_team_id: 'team' }, 'team'],
    [{ managed_system_id: 'other', archived_at: null, owner_team_id: 'team' }, null],
    [{ managed_system_id: 'system', archived_at: new Date(0), owner_team_id: 'team' }, null],
    [{ managed_system_id: 'system', archived_at: null, owner_team_id: null }, null],
    [null, null],
  ] as const)('uses the active same-system Analytics Area owner team for %j', (area, result) => {
    expect(eligibleTaskAnalyticsAreaOwnerTeam(area, 'system')).toBe(result);
  });

  it.each([
    ['internal_member', true],
    ['external_respondent', false],
    ['system', false],
  ] as const)('judges Actor type %s', (type, eligible) => {
    expect(isTaskResponsibilityActor(type)).toBe(eligible);
  });

  it.each([
    [null, null, false],
    ['actor', null, true],
    [null, 'team', true],
  ] as const)('detects a responsibility change to %s / %s', (actorId, teamId, changed) => {
    expect(hasTaskResponsibilityChanged({ actorId: null, teamId: null }, { actorId, teamId })).toBe(changed);
  });

  const assignedResponsibilities = [
    ['Actor', { actorId: 'actor', teamId: null }],
    ['team', { actorId: null, teamId: 'team' }],
  ] as const;

  it.each(assignedResponsibilities)('detects clearing an assigned %s', (_kind, from) => {
    expect(hasTaskResponsibilityChanged(from, { actorId: null, teamId: null })).toBe(true);
  });

  it.each(assignedResponsibilities)('treats resubmitting the same %s as unchanged', (_kind, from) => {
    expect(hasTaskResponsibilityChanged(from, { ...from })).toBe(false);
  });

  it.each([
    [null, 'next', 'next'],
    ['current', 'next', 'next'],
    ['current', 'current', null],
    ['current', null, null],
  ] as const)('notifies a new concrete Actor for %s → %s', (from, to, recipient) => {
    expect(taskResponsibilityNotificationActor(from, to)).toBe(recipient);
  });
});

describe('Task priority filter', () => {
  it.each([
    [undefined, undefined],
    [' urgent, low, , urgent, medium, high ', ['urgent', 'low', 'medium', 'high']],
    [' , ', []],
  ] as const)('normalizes %s in first-seen order', (priority, expected) => {
    expect(parseTaskPriorityFilter(priority)).toEqual(expected);
  });

  it('refuses an unknown priority', () => {
    expect(() => parseTaskPriorityFilter('low, unknown')).toThrow(ZodError);
  });
});

describe('Task conversion and link eligibility', () => {
  it.each(TASK_REQUEST_STATUSES)('allows conversion and linking only for an approved request (%s)', (status) => {
    expect(canConvertTaskRequest(status)).toBe(status === 'approved');
  });

  it.each([
    ['system', 'system', true],
    ['system', 'other', false],
  ] as const)('checks the Managed System of the target (%s / %s)', (source, target, allowed) => {
    expect(isSameTaskManagedSystem(source, target)).toBe(allowed);
  });

  const matchingFindingLink = {
    source_type: 'finding',
    source_id: 'source',
    relation_type: 'requested_task',
  } as const;

  it.each([
    ['finding', { ...matchingFindingLink, source_id: 'other' }, undefined],
    ['finding', { ...matchingFindingLink, source_type: 'voc' }, undefined],
    ['finding', { ...matchingFindingLink, relation_type: 'evidence_of' }, undefined],
    ['voc', matchingFindingLink, undefined],
    ['finding', matchingFindingLink, matchingFindingLink],
  ] as const)('propagates only the original Finding link for request source %s and link %j', (sourceType, link, expected) => {
    expect(findRequestSourceFindingLink({ source_type: sourceType, source_id: 'source' }, [link])).toBe(expected);
  });

  it.each([
    ['voc', 'evidence_of', 'evidence_of', true],
    ['voc', 'requested_task', 'requested_task', true],
    ['voc', 'requested_task', 'evidence_of', false],
    ['voc', 'evidence_of', 'requested_task', false],
    ['finding', 'requested_task', 'requested_task', false],
    ['survey', 'evidence_of', 'evidence_of', false],
  ] as const)('judges whether %s / %s propagates as %s', (sourceType, relation, required, allowed) => {
    expect(shouldPreserveVocLink({ source_type: sourceType, relation_type: relation }, required)).toBe(allowed);
  });
});

describe('Task Request review', () => {
  it.each([
    ['approve', 'approved', ['allowed', 'unchanged', 'invalid_transition', 'allowed', 'invalid_transition']],
    ['reject', 'rejected', ['allowed', 'invalid_transition', 'unchanged', 'allowed', 'invalid_transition']],
    ['request_more_evidence', 'needs_more_evidence', ['allowed', 'invalid_transition', 'invalid_transition', 'unchanged', 'invalid_transition']],
  ] as const)('judges %s from every Task Request status', (action, targetStatus, verdicts) => {
    expect(TASK_REQUEST_STATUSES.map((status) => decideTaskRequestReview(status, action))).toEqual(
      verdicts.map((verdict) => ({ targetStatus, verdict })),
    );
  });
});
