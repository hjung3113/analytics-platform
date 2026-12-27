// What this screen knows from its own triage writes: the newest saved record a PATCH answered per VOC, and the command that has no answer
// yet. Owned by TriageScreen beside the kept picks, so it outlives the panel, the tab and the system the command was pressed on.
import type { VocListItem } from '@ap/feature-shared';
import { useMemo, useReducer } from 'react';
import { isOlderUpdatedAt } from '../../../lib/updated-at';
import { type TriageInput, type TriageOutput, isTriageFullOutput } from '../lib/triage-types';

interface RunningCommand {
  input: TriageInput;
  /** The saved record the command was pressed on. */
  base: VocListItem;
  undone: boolean;
  /** What the queue row shows until the answer. Absent: the row's own value. */
  postponed?: string | null;
  /** The answer of a command undone before it, kept for a refused undo. */
  forward?: VocListItem;
  /** Access to the VOC ended: the command still holds it, but its answer is not kept. */
  dropped?: boolean;
}

interface State {
  saved: Readonly<Record<string, VocListItem>>;
  running: Readonly<Record<string, RunningCommand>>;
}

const EMPTY: State = { saved: {}, running: {} };

type Action =
  | { type: 'begin'; input: TriageInput; base: VocListItem; undone: boolean }
  | { type: 'undo'; input: TriageInput }
  | { type: 'answer'; input: TriageInput; output: TriageOutput | null | undefined }
  | { type: 'end'; input: TriageInput; output?: TriageOutput | null | undefined }
  | { type: 'conflict'; vocId: string; currentUpdatedAt: unknown }
  | { type: 'drop'; vocId?: string };

function omit<T>(record: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
  const { [key]: _removed, ...rest } = record;
  return rest;
}

/** The later of two saved records; the first when they are equal. Returns the object it was given. */
export function newerRecord(first: VocListItem, second: VocListItem | undefined): VocListItem {
  return second !== undefined && isOlderUpdatedAt(first.updated_at, second.updated_at) ? second : first;
}

function answeredRecord(
  { input, base, undone, dropped }: RunningCommand,
  output: TriageOutput | null | undefined,
): VocListItem | undefined {
  if (
    dropped ||
    output == null ||
    !isTriageFullOutput(output) ||
    typeof output.triage_state !== 'string'
  ) {
    return undefined;
  }
  // The server writes review_postponed_at and updated_at with one NOW();
  // every other command keeps the click-time postponement or clears it.
  const postponed = input.kind === 'skip' && !undone ? output.updated_at : base.review_postponed_at;
  return {
    ...base,
    id: output.id,
    display_id: output.display_id ?? base.display_id,
    title: output.title ?? base.title,
    primary_managed_system_id: output.primary_managed_system_id ?? base.primary_managed_system_id,
    reporter_id: output.reporter_id ?? base.reporter_id,
    severity: output.severity !== undefined ? output.severity : base.severity,
    analytics_area_id:
      output.analytics_area_id !== undefined ? output.analytics_area_id : base.analytics_area_id,
    owner_user_id: output.owner_user_id !== undefined ? output.owner_user_id : base.owner_user_id,
    owner_team_id: output.owner_team_id !== undefined ? output.owner_team_id : base.owner_team_id,
    reporter_facing_status: output.reporter_facing_status ?? base.reporter_facing_status,
    triage_state: output.triage_state,
    source_context: output.source_context ?? base.source_context,
    created_at: output.created_at ?? base.created_at,
    updated_at: output.updated_at,
    review_postponed_at: output.triage_state === 'untriaged' ? postponed : null,
  };
}

function finish(state: State, command: RunningCommand, record: VocListItem | undefined): State {
  const { vocId } = command.input;
  const known = state.saved[vocId];
  return {
    running: omit(state.running, vocId),
    saved: record === undefined ? state.saved : { ...state.saved, [vocId]: newerRecord(record, known) },
  };
}

function reducer(state: State, action: Action): State {
  if (action.type === 'drop') {
    const ids = action.vocId === undefined ? Object.keys({ ...state.saved, ...state.running }) : [action.vocId];
    return ids.reduce((next, id) => {
      const command = next.running[id];
      if (command === undefined && !(id in next.saved)) return next;
      return {
        saved: omit(next.saved, id),
        running: command ? { ...next.running, [id]: { input: command.input, base: command.base, undone: command.undone, dropped: true } } : next.running,
      };
    }, state);
  }
  if (action.type === 'conflict') {
    // A write without If-Match can commit later with an earlier time. The server then holds an older version than this one.
    const known = state.saved[action.vocId];
    const stale = known && typeof action.currentUpdatedAt === 'string' && isOlderUpdatedAt(action.currentUpdatedAt, known.updated_at);
    return stale ? { ...state, saved: omit(state.saved, action.vocId) } : state;
  }
  const { vocId } = action.input;
  const command = state.running[vocId];
  if (action.type === 'begin') {
    if (command) return state;
    const { input, base, undone } = action;
    const postponed = input.kind === 'skip' && !undone ? { postponed: new Date().toISOString() } : {};
    return { ...state, running: { ...state.running, [vocId]: { input, base, undone, ...postponed } } };
  }
  if (command?.input !== action.input) return state;
  switch (action.type) {
    case 'undo':
      return { ...state, running: { ...state.running, [vocId]: { ...command, undone: true, postponed: command.base.review_postponed_at } } };
    case 'answer': {
      if (!command.undone) return finish(state, command, answeredRecord(command, action.output));
      const forward = answeredRecord({ ...command, undone: false }, action.output);
      return forward ? { ...state, running: { ...state.running, [vocId]: { ...command, forward } } } : state;
    }
    case 'end':
      return finish(state, command, answeredRecord(command, action.output) ?? command.forward);
  }
}

export interface TriageOwnWrites extends State {
  begin: (input: TriageInput, base: VocListItem, undone?: boolean) => void;
  undo: (input: TriageInput) => void;
  answer: (input: TriageInput, output: TriageOutput | null | undefined) => void;
  end: (input: TriageInput, output?: TriageOutput | null) => void;
  conflict: (vocId: string, currentUpdatedAt: unknown) => void;
  dropVoc: (vocId: string) => void;
  dropAll: () => void;
}

export function useTriageOwnWrites(): TriageOwnWrites {
  const [state, update] = useReducer(reducer, EMPTY);
  const actions = useMemo(
    () => ({
      begin: (input: TriageInput, base: VocListItem, undone = false) => update({ type: 'begin', input, base, undone }),
      undo: (input: TriageInput) => update({ type: 'undo', input }),
      answer: (input: TriageInput, output: TriageOutput | null | undefined) => update({ type: 'answer', input, output }),
      end: (input: TriageInput, output?: TriageOutput | null) => update({ type: 'end', input, output }),
      conflict: (vocId: string, currentUpdatedAt: unknown) => update({ type: 'conflict', vocId, currentUpdatedAt }),
      dropVoc: (vocId: string) => update({ type: 'drop', vocId }),
      dropAll: () => update({ type: 'drop' }),
    }),
    [],
  );
  return useMemo(() => ({ ...state, ...actions }), [state, actions]);
}

/** The queue row as this screen shows it: the newer saved record, under what a command without an answer says about it. */
export function shownRow(row: VocListItem, { saved, running }: State): VocListItem {
  const record = newerRecord(row, saved[row.id]);
  const postponed = running[row.id]?.postponed;
  return postponed === undefined ? record : { ...record, review_postponed_at: postponed };
}
