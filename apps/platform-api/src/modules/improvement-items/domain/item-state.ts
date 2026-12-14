import type { ImprovementItemStatus } from '@ap/feature-shared/enums';

import type { FieldError } from '../../menu-dispatch/types.js';
import type { EffectInput, ItemInput, OriginInput } from './item-input.js';

/** Forward moves and drops accepted by `itemSetStatus`. */
const FORWARD: Readonly<Record<ImprovementItemStatus, readonly ImprovementItemStatus[]>> = {
  open: ['in_progress', 'dropped'],
  in_progress: ['done', 'dropped'],
  done: ['verified', 'dropped'],
  verified: ['dropped'],
  dropped: [],
};

const REOPEN: Readonly<Partial<Record<ImprovementItemStatus, ImprovementItemStatus>>> = {
  done: 'in_progress',
  verified: 'done',
  dropped: 'open',
};

export function reopenStatus(from: ImprovementItemStatus): ImprovementItemStatus | undefined {
  return REOPEN[from];
}

type StatusChange = Omit<ItemInput<'itemSetStatus'>, 'itemId'>;

export function statusTransitionErrors(from: ImprovementItemStatus, value: StatusChange): FieldError[] {
  const to = value.status;
  if (!(FORWARD[from] ?? []).includes(to)) return [{ path: ['status'], code: 'illegal_transition' }];

  const applicable = {
    action: to === 'in_progress' || to === 'done',
    actionDate: to === 'done',
    effect: to === 'verified',
    reason: to === 'dropped',
  };
  return (['action', 'actionDate', 'effect', 'reason'] as const)
    .filter((key) => value[key] !== undefined && !applicable[key])
    .map((key) => ({ path: [key], code: 'not_applicable' }));
}

type ActionFields = { action: string | null; actionDate: string | null };
const blank = (value: string | null): boolean => value === null || value.trim() === '';

function actionErrors(status: ImprovementItemStatus, { action, actionDate }: ActionFields): FieldError[] {
  const errors: FieldError[] = [];
  const requiresDate = status === 'done' || status === 'verified';
  if ((status === 'in_progress' || requiresDate) && blank(action)) errors.push({ path: ['action'], code: 'required' });
  if (requiresDate && actionDate === null) errors.push({ path: ['actionDate'], code: 'required' });
  return errors;
}

/** Cumulative status requirements, in the order returned to the caller. */
export function statusRequirementsErrors(
  status: ImprovementItemStatus,
  value: ActionFields & { freshEffect: EffectInput | null; dropReason: string | null },
): FieldError[] {
  const errors = actionErrors(status, value);
  // An effect retained from before a reopen cannot satisfy a new verification.
  if (status === 'verified' && value.freshEffect === null) errors.push({ path: ['effect'], code: 'required' });
  if (status === 'dropped' && blank(value.dropReason)) errors.push({ path: ['reason'], code: 'required' });
  return errors;
}

type OriginOrTarget = {
  origin?: OriginInput | null | undefined;
  targets?: readonly unknown[] | undefined;
};

export function originOrTargetErrors({ origin, targets }: OriginOrTarget): FieldError[] {
  return origin || (targets?.length ?? 0) > 0 ? [] : [{ path: ['origin'], code: 'required_or_target' }];
}

export function updatedItemErrors(status: ImprovementItemStatus, value: ActionFields & OriginOrTarget): FieldError[] {
  return [...actionErrors(status, value), ...originOrTargetErrors(value)];
}

type AssigneeChange = { kind: 'invalid'; error: FieldError } | { kind: 'changed' } | { kind: 'unchanged' };

export function judgeAssigneeChange(
  currentId: string | null,
  nextId: string | null,
  { inWorkspace }: { inWorkspace: boolean },
): AssigneeChange {
  if (nextId !== null && !inWorkspace) return { kind: 'invalid', error: { path: ['assigneeId'], code: 'not_found' } };
  return { kind: currentId === nextId ? 'unchanged' : 'changed' };
}

export function assigneeNotificationRecipient(actorId: string, assigneeId: string | null): string | null {
  return assigneeId === actorId ? null : assigneeId;
}

export function hasQuestLinkChanged(
  current: { questId: string | null; questTitleSnapshot: string | null },
  next: Pick<ItemInput<'itemLinkQuest'>, 'questId' | 'questTitle'>,
): boolean {
  return current.questId !== next.questId || current.questTitleSnapshot !== next.questTitle;
}
