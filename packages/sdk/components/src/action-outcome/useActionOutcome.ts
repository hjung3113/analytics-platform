import { useCallback } from 'react';
import type { Result } from '@ap/contracts';
import { UNDO_WINDOW_MS, useMessages, usePlatformOptional } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';

/** A success toast leaves after this long; the Kernel pauses it under the pointer or focus. */
export const ACTION_OUTCOME_DURATION_MS = 4000;
/** The failure of the write that `report` received; passed to `onError` as is. */
export type ActionOutcomeError = Extract<Result<unknown>, { ok: false }>;
/** Reverses the write. The toast is gone before this runs; its own outcome is said in a second toast. */
export interface ActionOutcomeUndo {
  /** Defaults to «되돌리기». */
  label?: string;
  run: () => Promise<Result<unknown>>;
}
/** Opens what the write made. */
export interface ActionOutcomeOpen {
  /** Defaults to «열기». */
  label?: string;
  run: () => void;
}
/**
 * What to say about one write. `onError` is required: the hook never carries an error by a toast alone, so the caller puts the
 * failure where the user can fix it. A toast takes one action because the Kernel toast has one button and two would crowd the
 * 420 px stack: `undo` and `open` are mutually exclusive.
 */
export type ActionOutcomeSpec<T> = {
  success: string | ((data: T) => string);
  onError: (error: ActionOutcomeError) => void;
} & (
  | { undo: ActionOutcomeUndo; open?: never }
  | { open: ActionOutcomeOpen; undo?: never }
  | { undo?: never; open?: never }
);
export interface ActionOutcome {
  /**
   * A success raises exactly one Kernel toast: 4 s, or 8 s with «되돌리기». A failure raises none and calls `onError`.
   * Needs an `I18nProvider` (the default labels) and, to draw, a `PlatformProvider`. The hook owns no timer and no state: the
   * Kernel owns the toast timers and refuses a toast after its Provider unmounts.
   */
  report<T>(result: Result<T>, spec: ActionOutcomeSpec<T>): void;
}

export function useActionOutcome(): ActionOutcome {
  const platform = usePlatformOptional();
  const m = useMessages(COMPONENTS_MESSAGES);
  const report = useCallback(<T,>(result: Result<T>, spec: ActionOutcomeSpec<T>): void => {
    if (!result.ok) { spec.onError(result); return; }
    if (!platform) return;
    const { toast, dismissToast } = platform;
    const text = typeof spec.success === 'function' ? spec.success(result.value) : spec.success;
    const { undo, open } = spec;
    if (undo) {
      let started = false;
      const id = toast(text, {
        action: {
          label: undo.label ?? m('actionOutcomeUndo'),
          onAction: () => {
            // The toast is gone with the click, but a second call of the same action must not run the undo again.
            if (started) return;
            started = true;
            dismissToast(id);
            const failed = (message: string) => toast(m('actionOutcomeUndoFailed', { message }), { tone: 'danger', durationMs: ACTION_OUTCOME_DURATION_MS });
            undo.run().then(
              outcome => { if (outcome.ok) toast(m('actionOutcomeUndone'), { durationMs: ACTION_OUTCOME_DURATION_MS }); else failed(outcome.detail ?? m('actionOutcomeUndoRefused')); },
              (error: unknown) => failed(error instanceof Error && error.message ? error.message : m('actionOutcomeUndoRefused')),
            );
          },
        },
        durationMs: UNDO_WINDOW_MS,
      });
      return;
    }
    toast(text, open ? { action: { label: open.label ?? m('actionOutcomeOpen'), onAction: open.run }, durationMs: ACTION_OUTCOME_DURATION_MS } : { durationMs: ACTION_OUTCOME_DURATION_MS });
  }, [platform, m]);
  return { report };
}
