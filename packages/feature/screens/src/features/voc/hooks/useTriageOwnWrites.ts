import type { VocListItem } from '@ap/feature-shared';
import { hashKey, type QueryKey } from '@tanstack/react-query';
import { useCallback, useRef } from 'react';
import { useSaveFrame } from '../../../lib/query/useSaveFrame';
import { isOlderUpdatedAt } from '../../../lib/updated-at';
import { isTriageFullOutput, type TriageInput, type TriageOutput } from '../lib/triage-types';

type Look = {
  input: TriageInput;
  excludes: boolean;
  postponed?: string | null;
  /** Transport-only version for the next command. */
  version?: string;
  undoPostponement?: string | null;
};
type Handle = {
  saved(confirmations?: readonly ((key: QueryKey) => boolean)[]): void;
  failed(): void;
  change(target: Look): void;
};
type Step = { handle: Handle; target: Look };
type Steps = { forward: Step; undo?: Step };

/** Both candidates came from reads. */
export function newerRecord(first: VocListItem, second: VocListItem | undefined): VocListItem {
  return second !== undefined && isOlderUpdatedAt(first.updated_at, second.updated_at) ? second : first;
}

export function useTriageOwnWrites(scope = '') {
  const frame = useSaveFrame<Look>(scope);
  const { drop } = frame;
  const withdrawDetail = useCallback((id: string) => {
    // A pending exclusion carries no read values and can still keep a row out of the queue.
    drop(id, (command) => command.answeredAt === null && command.target.excludes);
  }, [drop]);
  const commands = useRef(new WeakMap<TriageInput, Steps>());
  const matchesQueue = (key: QueryKey) => {
    if (key[0] !== 'vocs' || key[1] !== 'triage' || key[2] === 'more') return false;
    if (scope === '' || scope === key[3]) return true;
    const filters = key[5] as { 'filter.analytics_area'?: string[] } | undefined;
    return hashKey([key[3], key[2], filters?.['filter.analytics_area']?.[0]]) === scope;
  };
  const looks: Record<string, Look> = {};
  const running: Record<string, true> = {};
  const visibleSteps = new Map<TriageInput, Look>();
  for (const { id, answeredAt } of frame.owned) if (answeredAt === null) running[id] = true;
  for (const { target } of frame.commands) visibleSteps.set(target.input, target);
  for (const target of visibleSteps.values()) {
    const id = target.input.vocId;
    const prior = looks[id];
    looks[id] = { ...prior, ...target, excludes: prior?.excludes === true || target.excludes };
  }

  function start(target: Look): Step {
    const { input, excludes } = target;
    const confirmation = excludes ? matchesQueue : (key: QueryKey) =>
      matchesQueue(key) || (key.length === 2 && key[0] === 'voc' && key[1] === input.vocId);
    const handle = frame.begin(input.vocId, target, [confirmation], false);
    return { target, handle };
  }

  function begin(input: TriageInput, base: Pick<VocListItem, 'review_postponed_at'>, undone = false, excludes = false) {
    const existing = commands.current.get(input);
    if (undone && existing) {
      const target: Look = {
        input,
        excludes: existing.undo ? false : existing.forward.target.excludes,
        postponed: base.review_postponed_at ?? null,
      };
      if (existing.undo) {
        existing.undo.target = target;
        existing.undo.handle.change(target);
      } else existing.undo = start(target);
      return;
    }
    const target: Look = { input, excludes };
    if (input.kind === 'skip') target.postponed = new Date().toISOString();
    if (undone) {
      target.excludes = false;
      target.postponed = base.review_postponed_at ?? null;
    }
    const step = start(target);
    commands.current.set(input, undone ? { forward: step, undo: step } : { forward: step });
  }

  function settle(input: TriageInput, output: TriageOutput | null | undefined, undone: boolean) {
    const command = commands.current.get(input);
    if (!command) return;
    const step = undone ? (command.undo ?? command.forward) : command.forward;
    if (output == null) {
      step.handle.failed();
      if (!undone) command.undo?.handle.failed();
      return;
    }
    if (isTriageFullOutput(output)) {
      const transport = input.kind === 'skip'
        ? { undoPostponement: undone ? null : output.updated_at }
        : {};
      step.handle.change({
        ...step.target, ...transport,
        excludes: undone ? false : step.target.excludes,
        version: output.updated_at,
      });
    }
    step.handle.saved();
  }

  return {
    running,
    looks,
    begin,
    undo: (input: TriageInput) => {
      const command = commands.current.get(input);
      if (command && !command.undo) command.undo = start({ input, excludes: false, postponed: null });
    },
    answer: (input: TriageInput, output?: TriageOutput | null) => settle(input, output, false),
    end: (input: TriageInput, output?: TriageOutput | null) => settle(input, output, true),
    archived(input: TriageInput, undone: boolean) {
      const command = commands.current.get(input);
      if (!command) return;
      const step = undone ? (command.undo ?? command.forward) : command.forward;
      if (!undone) command.undo?.handle.failed();
      step.handle.change({ input, excludes: true });
      step.handle.saved([matchesQueue]);
    },
    dropVoc: frame.drop,
    withdrawDetail,
    dropAll: frame.drop,
    unconfirmed: frame.unconfirmed,
  };
}

export type TriageOwnWrites = ReturnType<typeof useTriageOwnWrites>;

export function shownRow(row: VocListItem, { looks }: TriageOwnWrites): VocListItem {
  const postponed = looks[row.id]?.postponed;
  return postponed === undefined ? row : { ...row, review_postponed_at: postponed };
}
