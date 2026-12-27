import { formatText } from '@ap/kernel';
import { START_MESSAGES } from './start-text';
import { formatWallClock } from '@ap/contracts';
import type { ColumnFilter, FieldError } from '@ap/contracts';
import type { Effect, Origin, Quest, Status, Target } from './endpoints';
export const targetKey = (target: Pick<Target, 'kind' | 'externalKey'>): string => `${target.kind}:${target.externalKey}`;
export function formatTarget(target: Target, labels: Record<Target['kind'], string>): string {
  const name = `${labels[target.kind]} · ${target.displayName}`;
  return target.displayName === target.externalKey ? name : `${name} · ${target.externalKey}`;
}
export type View = 'mine' | 'all' | 'unlinked';
export const filtersForView = (view: View): ColumnFilter[] => view === 'mine' ? [{ id: 'assignee', op: 'in', value: ['me'] }, { id: 'status', op: 'notIn', value: ['verified', 'dropped'] }] : view === 'unlinked' ? [{ id: 'questLinked', op: 'in', value: ['false'] }] : [];
export type MoveDraft = { action?: string; actionDate?: string; effect?: Effect; reason?: string };
export function moveErrors(move: string, draft: MoveDraft): string[] {
  const errors: string[] = [];
  if ((move === 'in_progress' || move === 'done') && !draft.action?.trim()) errors.push('action');
  if (move === 'done' && !draft.actionDate) errors.push('actionDate');
  if (move === 'verified' && !draft.effect) errors.push('effect');
  if ((move === 'dropped' || move === 'reopen') && !draft.reason?.trim()) errors.push('reason');
  return errors;
}
export function createErrors(input: { problem: string; origin: Origin | null; targets: Target[] }): string[] {
  return [...(!input.problem.trim() || [...input.problem.trim()].length > 500 ? ['problem'] : []), ...(!input.origin && input.targets.length === 0 ? ['origin'] : [])];
}
export type QuestState = 'ok' | 'not_found' | 'unavailable' | 'forbidden';
export function questPresentation(state: QuestState, snapshot: string, quest: Quest | null) {
  return { title: state === 'ok' && quest ? quest.title : snapshot, status: state === 'ok' ? quest?.status : undefined, state };
}
/** Analysis Context is wall-clock time in KST; actionDate is a separate calendar day. */
export function originPeriod(context: Record<string, unknown>, lang: 'ko' | 'en'): string {
  const from = formatOriginEndpoint(context.from, formatText(START_MESSAGES.modelUnknownStart, lang));
  const to = formatOriginEndpoint(context.to, formatText(START_MESSAGES.modelUnknownEnd, lang));
  return `${from} – ${to} KST`;
}

function formatOriginEndpoint(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  try {
    return formatWallClock(value);
  } catch {
    return fallback;
  }
}

export type FieldErrorCopy = {
  problemInvalid: string; problemTooLong: string; problemMalformed: string;
  actionRequired: string; actionTooLong: string; actionMalformed: string;
  actionDateRequired: string; actionDateMalformed: string;
  effectRequired: string; effectMalformed: string;
  noteTooLong: string; noteMalformed: string;
  compareLinkInvalid: string;
  reasonRequired: string; reasonTooLong: string; reasonMalformed: string;
  targetRequired: string; targetsTooMany: string; targetDuplicate: string; targetTooLong: string; targetMalformed: string; targetFieldRequired: string;
  questRequired: string; questTooLong: string; questMalformed: string;
};

export type CreateFieldKey = 'problem' | 'action' | 'origin' | 'quest';
export type CreateFieldErrorMap = {
  fields: Partial<Record<CreateFieldKey, string>>;
  targets: Record<string, string>;
  originTooLarge: boolean;
  hasGeneral: boolean;
};

const TARGET_FIELDS = new Set(['kind', 'externalKey', 'displayName']);

/** Maps `itemCreate` server `fieldErrors` to visible drawer fields; unknown paths or codes stay in `hasGeneral`. */
export function mapCreateFieldErrors(errors: readonly FieldError[], targetKeys: readonly string[], copy: FieldErrorCopy): CreateFieldErrorMap {
  const fields: Partial<Record<CreateFieldKey, string>> = {};
  const targets: Record<string, string> = {};
  let originTooLarge = false, hasGeneral = false;
  for (const { path, code } of errors) {
    if (path.length === 2 && path[0] === 'origin' && path[1] === 'context' && code === 'too_long') { originTooLarge = true; continue; }
    if (path.length === 1 && path[0] === 'problem') {
      const text = code === 'required' ? copy.problemInvalid : code === 'too_long' ? copy.problemTooLong : code === 'malformed' ? copy.problemMalformed : null;
      if (text) fields.problem ??= text; else hasGeneral = true;
      continue;
    }
    if (path.length === 1 && path[0] === 'action') {
      const text = code === 'too_long' ? copy.actionTooLong : code === 'malformed' ? copy.actionMalformed : null;
      if (text) fields.action ??= text; else hasGeneral = true;
      continue;
    }
    if (path.length === 1 && path[0] === 'origin' && code === 'required_or_target') { fields.origin ??= copy.targetRequired; continue; }
    if (path.length === 1 && path[0] === 'targets') {
      const text = code === 'too_many' ? copy.targetsTooMany : code === 'duplicate' ? copy.targetDuplicate : code === 'too_long' ? copy.targetTooLong : code === 'malformed' ? copy.targetMalformed : null;
      if (text) fields.origin ??= text; else hasGeneral = true;
      continue;
    }
    if (path[0] === 'targets' && (path.length === 2 || (path.length === 3 && path[2] !== undefined && TARGET_FIELDS.has(path[2])))) {
      const idx = path[1];
      const key = idx !== undefined && /^(0|[1-9]\d*)$/.test(idx) ? targetKeys[Number(idx)] : undefined;
      const text = code === 'duplicate' ? copy.targetDuplicate : code === 'too_long' ? copy.targetTooLong : code === 'malformed' ? copy.targetMalformed : code === 'required' ? copy.targetFieldRequired : null;
      if (key !== undefined && text) targets[key] ??= text;
      else hasGeneral = true;
      continue;
    }
    if (path.length === 1 && (path[0] === 'questId' || path[0] === 'questTitle')) {
      const text = code === 'required' ? copy.questRequired : code === 'too_long' ? copy.questTooLong : code === 'malformed' ? copy.questMalformed : null;
      if (text) fields.quest ??= text; else hasGeneral = true;
      continue;
    }
    hasGeneral = true;
  }
  return { fields, targets, originTooLarge, hasGeneral };
}

export type MoveFieldKey = 'action' | 'actionDate' | 'effect' | 'note' | 'compareLink' | 'reason';
export type MoveFieldErrorMap = {
  fields: Partial<Record<MoveFieldKey, string>>;
  illegalTransition: boolean;
  hasGeneral: boolean;
};

/** Maps `itemSetStatus` / `itemReopen` server `fieldErrors` to fields visible for `move`; hidden fields or unknown codes stay in `hasGeneral`. */
export function mapMoveFieldErrors(move: Status | 'reopen', hasCompareLink: boolean, errors: readonly FieldError[], copy: FieldErrorCopy): MoveFieldErrorMap {
  const fields: Partial<Record<MoveFieldKey, string>> = {};
  let illegalTransition = false, hasGeneral = false;
  const hasAction = move === 'in_progress' || move === 'done';
  const hasDate = move === 'done';
  const hasEffect = move === 'verified';
  const hasReason = move === 'dropped' || move === 'reopen';
  for (const { path, code } of errors) {
    if (path.length === 1 && path[0] === 'status' && code === 'illegal_transition') { illegalTransition = true; continue; }
    if (hasAction && path.length === 1 && path[0] === 'action') {
      const text = code === 'required' ? copy.actionRequired : code === 'too_long' ? copy.actionTooLong : code === 'malformed' ? copy.actionMalformed : null;
      if (text) fields.action ??= text; else hasGeneral = true;
      continue;
    }
    if (hasDate && path.length === 1 && path[0] === 'actionDate') {
      const text = code === 'required' ? copy.actionDateRequired : code === 'malformed' ? copy.actionDateMalformed : null;
      if (text) fields.actionDate ??= text; else hasGeneral = true;
      continue;
    }
    if (hasEffect && ((path.length === 1 && path[0] === 'effect') || (path.length === 2 && path[0] === 'effect' && path[1] === 'result'))) {
      const text = code === 'required' ? copy.effectRequired : code === 'malformed' ? copy.effectMalformed : null;
      if (text) fields.effect ??= text; else hasGeneral = true;
      continue;
    }
    if (hasEffect && path.length === 2 && path[0] === 'effect' && path[1] === 'note') {
      const text = code === 'too_long' ? copy.noteTooLong : code === 'malformed' ? copy.noteMalformed : null;
      if (text) fields.note ??= text; else hasGeneral = true;
      continue;
    }
    if (hasEffect && hasCompareLink && path.length === 2 && path[0] === 'effect' && path[1] === 'compareLink') {
      const text = code === 'too_long' || code === 'malformed' ? copy.compareLinkInvalid : null;
      if (text) fields.compareLink ??= text; else hasGeneral = true;
      continue;
    }
    if (hasReason && path.length === 1 && path[0] === 'reason') {
      const text = code === 'required' ? copy.reasonRequired : code === 'too_long' ? copy.reasonTooLong : code === 'malformed' ? copy.reasonMalformed : null;
      if (text) fields.reason ??= text; else hasGeneral = true;
      continue;
    }
    hasGeneral = true;
  }
  return { fields, illegalTransition, hasGeneral };
}
