import { useCallback } from 'react';
import type { Result } from '@ap/contracts';
import { UNDO_WINDOW_MS, useMessages } from '@ap/kernel';
import { useHostPlatformOptional } from '@ap/kernel/host';
import { COMPONENTS_MESSAGES } from '../messages';
import { ACTION_OUTCOME_MESSAGES } from './messages';

/** A success toast leaves after this long; the Kernel pauses it under the pointer or focus. */
export const ACTION_OUTCOME_DURATION_MS = 4000;
/** The failure of the write that `report` received; passed to `onError` as is. */
export type ActionOutcomeError = Extract<Result<unknown>, { ok: false }>;
/**
 * Reverses the write. The toast is gone before this runs; its own outcome is said in a second toast. A returned failure (`ok: false`)
 * is a confirmed refusal, the only case for it: the copy says the change stays. An undo that is not confirmed (no answer, or a write
 * that may have landed without one) throws or rejects; the copy then leaves the status open.
 */
export interface ActionOutcomeUndo {
  /** Defaults to «되돌리기»; blank falls back to it too. */
  label?: string;
  /** Success text for the Undo toast, read after a confirmed success. Blank uses the localized default. */
  done?: string | (() => string);
  /**
   * Outlives its screen: the Kernel keeps the toast after the menu that raised it is gone, so the callback must not depend on the
   * screen still being mounted (no state of a departed screen, no port that dies with it). It stops with the session generation
   * the toast was raised in: after a session change or once the `PlatformProvider` is gone it is not invoked.
   */
  run: () => Promise<Result<unknown>>;
}
/**
 * Opens what the write made. Only for a result the screen also shows elsewhere: the toast closes itself after 4 s and «열기» is
 * a shortcut, never the one way to reach what was made.
 */
export interface ActionOutcomeOpen {
  /** Defaults to «열기»; blank falls back to it too. */
  label?: string;
  /** The same lifetime as `ActionOutcomeUndo.run`: it outlives its screen, not its session generation. */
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
  const platform = useHostPlatformOptional();
  const m = useMessages(ACTION_OUTCOME_MESSAGES);
  const shared = useMessages(COMPONENTS_MESSAGES);
  const report = useCallback(<T,>(result: Result<T>, spec: ActionOutcomeSpec<T>): void => {
    if (!result.ok) { spec.onError(result); return; }
    if (!platform) return;
    // The generation is the one of this render, i.e. of the toast about to be raised; a later generation makes the actions inert.
    const { toast, dismissToast, isCurrentGeneration } = platform;
    const text = typeof spec.success === 'function' ? spec.success(result.value) : spec.success;
    const { undo, open } = spec;
    if (undo) {
      let started = false;
      const id = toast(text, {
        action: {
          label: undo.label?.trim() ? undo.label : m('actionOutcomeUndo'),
          onAction: () => {
            // The toast is gone with the click, but a second call of the same action must not run the undo again.
            if (started || !isCurrentGeneration()) return;
            started = true;
            dismissToast(id);
            const failed = (message: string) => toast(shared('actionOutcomeUndoFailed', { message }), { tone: 'danger', durationMs: ACTION_OUTCOME_DURATION_MS });
            const unconfirmed = () => toast(shared('actionOutcomeUndoUnknown'), { tone: 'danger', durationMs: ACTION_OUTCOME_DURATION_MS });
            // The async wrapper turns a synchronous throw into a rejection, so every way `run` can end meets in one place.
            (async () => undo.run())().then(
              outcome => {
                if (!isCurrentGeneration()) return;
                if (!outcome.ok) {
                  failed(outcome.detail ?? shared('actionOutcomeUndoRefused'));
                  return;
                }
                const { done } = undo;
                const text = typeof done === 'function' ? done() : done;
                toast(text?.trim() ? text : m('actionOutcomeUndone'), { durationMs: ACTION_OUTCOME_DURATION_MS });
              },
              // Not a confirmed refusal: the write may or may not have been reversed, so the copy leaves its status open.
              () => { if (isCurrentGeneration()) unconfirmed(); },
            );
          },
        },
        durationMs: UNDO_WINDOW_MS,
      });
      return;
    }
    toast(text, open ? { action: { label: open.label?.trim() ? open.label : m('actionOutcomeOpen'), onAction: () => { if (isCurrentGeneration()) open.run(); } }, durationMs: ACTION_OUTCOME_DURATION_MS } : { durationMs: ACTION_OUTCOME_DURATION_MS });
  }, [platform, m, shared]);
  return { report };
}
