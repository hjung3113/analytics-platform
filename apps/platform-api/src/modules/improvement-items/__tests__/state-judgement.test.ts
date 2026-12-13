import { IMPROVEMENT_ITEM_STATUSES } from '@ap/feature-shared/enums';
import { describe, expect, it } from 'vitest';

import {
  assigneeNotificationRecipient,
  hasQuestLinkChanged,
  judgeAssigneeChange,
  originOrTargetErrors,
  reopenStatus,
  statusRequirementsErrors,
  statusTransitionErrors,
  updatedItemErrors,
} from '../domain/item-state.js';

const illegalTransition = [{ path: ['status'], code: 'illegal_transition' }];
const originRequired = [{ path: ['origin'], code: 'required_or_target' }];
const effect = { result: 'effective', note: null, compareLink: null } as const;
const actionDate = '2026-01-02';
const origin = { menuId: 'analysis', context: {} };
const target = { kind: 'equipment', externalKey: 'eq-1', displayName: 'Equipment 1' } as const;

describe('improvement item status', () => {
  const allowedPairs = new Set([
    'open:in_progress',
    'open:dropped',
    'in_progress:done',
    'in_progress:dropped',
    'done:verified',
    'done:dropped',
    'verified:dropped',
  ]);

  it.each(IMPROVEMENT_ITEM_STATUSES.flatMap((from) =>
    IMPROVEMENT_ITEM_STATUSES.map((to) => ({ from, to })),
  ))('judges the forward move from $from to $to', ({ from, to }) => {
    const expected = allowedPairs.has(`${from}:${to}`) ? [] : illegalTransition;
    expect(statusTransitionErrors(from, { status: to })).toEqual(expected);
  });

  it.each([
    ['open', undefined],
    ['in_progress', undefined],
    ['done', 'in_progress'],
    ['verified', 'done'],
    ['dropped', 'open'],
  ] as const)('judges reopen from %s', (from, expected) => {
    expect(reopenStatus(from)).toBe(expected);
  });

  it.each([
    ['open', { status: 'in_progress', action: 'adjust' }],
    ['in_progress', { status: 'done', action: 'adjust', actionDate }],
    ['done', { status: 'verified', effect }],
    ['verified', { status: 'dropped', reason: 'obsolete' }],
  ] as const)('accepts applicable fields on the move from %s', (from, input) => {
    expect(statusTransitionErrors(from, input)).toEqual([]);
  });

  it('reports the illegal pair before inapplicable fields', () => {
    expect(statusTransitionErrors('open', { status: 'verified', action: 'adjust' })).toEqual(illegalTransition);
  });

  it('reports every inapplicable field in order, including explicit nulls', () => {
    expect(statusTransitionErrors('open', { status: 'dropped', action: null, actionDate: null, effect })).toEqual([
      { path: ['action'], code: 'not_applicable' },
      { path: ['actionDate'], code: 'not_applicable' },
      { path: ['effect'], code: 'not_applicable' },
    ]);
    expect(statusTransitionErrors('in_progress', { status: 'done', reason: 'obsolete' })).toEqual([
      { path: ['reason'], code: 'not_applicable' },
    ]);
  });

  const empty = { action: '  ', actionDate: null, freshEffect: null, dropReason: '  ' };
  const complete = { action: 'adjust', actionDate, freshEffect: effect, dropReason: 'obsolete' };

  it.each([
    ['open', []],
    ['in_progress', ['action']],
    ['done', ['action', 'actionDate']],
    ['verified', ['action', 'actionDate', 'effect']],
    ['dropped', ['reason']],
  ] as const)('checks the cumulative fields in order for %s', (status, required) => {
    expect(statusRequirementsErrors(status, empty)).toEqual(required.map((key) => ({ path: [key], code: 'required' })));
    expect(statusRequirementsErrors(status, complete)).toEqual([]);
  });

  it('requires a fresh effect on verification even with the action and date already stored', () => {
    expect(statusRequirementsErrors('verified', { ...complete, freshEffect: null })).toEqual([
      { path: ['effect'], code: 'required' },
    ]);
  });

  it('validates edits against the current status before the origin-or-target rule', () => {
    expect(updatedItemErrors('verified', { action: null, actionDate: null, origin: null, targets: [] })).toEqual([
      { path: ['action'], code: 'required' },
      { path: ['actionDate'], code: 'required' },
      ...originRequired,
    ]);
    expect(updatedItemErrors('verified', { action: 'adjust', actionDate, origin, targets: [] })).toEqual([]);
    expect(updatedItemErrors('dropped', { action: null, actionDate: null, origin: null, targets: [target] })).toEqual([]);
  });
});

describe('improvement item assignment and links', () => {
  it.each([
    { current: null, next: null, inWorkspace: false, kind: 'unchanged' },
    { current: 'actor', next: null, inWorkspace: false, kind: 'changed' },
    { current: null, next: 'actor', inWorkspace: true, kind: 'changed' },
    { current: 'previous', next: 'actor', inWorkspace: true, kind: 'changed' },
    { current: 'actor', next: 'actor', inWorkspace: true, kind: 'unchanged' },
    { current: null, next: 'actor', inWorkspace: false, kind: 'invalid' },
    { current: 'actor', next: 'actor', inWorkspace: false, kind: 'invalid' },
  ])('judges assignment from $current to $next (in workspace: $inWorkspace)', ({ current, next, inWorkspace, kind }) => {
    const expected = kind === 'invalid' ? { kind, error: { path: ['assigneeId'], code: 'not_found' } } : { kind };
    expect(judgeAssigneeChange(current, next, { inWorkspace })).toEqual(expected);
  });

  it.each([
    [null, null],
    ['self', null],
    ['other', 'other'],
  ] as const)('selects the notification recipient for assignee %s', (assigneeId, recipient) => {
    expect(assigneeNotificationRecipient('self', assigneeId)).toBe(recipient);
  });

  it.each([
    { origin, targets: [], expected: [] },
    { origin: null, targets: [target], expected: [] },
    { origin, targets: [target], expected: [] },
    { origin: null, targets: [], expected: originRequired },
    { origin: undefined, targets: undefined, expected: originRequired },
  ])('accepts an origin or a target and refuses their joint absence', ({ origin, targets, expected }) => {
    expect(originOrTargetErrors({ origin, targets })).toEqual(expected);
  });

  it.each([
    { questId: 'q', questTitle: 'title', changed: false },
    { questId: 'q', questTitle: 'new title', changed: true },
    { questId: 'other', questTitle: 'title', changed: true },
    { questId: null, questTitle: null, changed: true },
  ])('judges linking $questId with title $questTitle', ({ questId, questTitle, changed }) => {
    expect(hasQuestLinkChanged({ questId: 'q', questTitleSnapshot: 'title' }, { questId, questTitle })).toBe(changed);
  });

  it('keeps an already unlinked item unchanged and lets it gain a Quest link', () => {
    const unlinked = { questId: null, questTitleSnapshot: null };
    expect(hasQuestLinkChanged(unlinked, { questId: null, questTitle: null })).toBe(false);
    expect(hasQuestLinkChanged(unlinked, { questId: 'q', questTitle: 'title' })).toBe(true);
  });
});
