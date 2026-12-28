import * as React from 'react';

/** The dialog holds focus only while its control cannot: a ring around the whole dialog would flash with every request. */
const quietFocus = { preventScroll: true, focusVisible: false };

function watchDialog(content: HTMLElement) {
  /** The disabled control the dialog holds focus for. */
  let waiting: HTMLElement | null = null;
  // Closing ends the wait, also for a dialog that stays mounted and opens again before the request ends.
  const closing = new MutationObserver(() => { waiting = null; });
  closing.observe(content, { attributes: true, attributeFilter: ['data-state'] });
  const observer = new MutationObserver(() => {
    const active = document.activeElement;
    if (content.dataset.state === 'closed') return;
    if (active !== content) {
      waiting = active instanceof HTMLElement && content.contains(active) && active.matches(':disabled') ? active : null;
      if (waiting) content.focus(quietFocus);
    } else if (waiting && !waiting.matches(':disabled')) {
      waiting.focus({ preventScroll: true });
      waiting = null;
    }
  });
  observer.observe(content, { attributes: true, attributeFilter: ['disabled'], subtree: true });
  // Focus that went anywhere else has moved on, even when it comes back to the dialog later, as after an inner dialog closes.
  const moved = (event: FocusEvent) => { if (event.target !== content) waiting = null; };
  document.addEventListener('focusin', moved, true);
  return () => {
    closing.disconnect();
    observer.disconnect();
    document.removeEventListener('focusin', moved, true);
  };
}

/**
 * Keeps focus in an open modal dialog when the control that has it becomes disabled, as a button does while its request runs (#4968).
 * The browser takes focus from a disabled control when it draws the next frame, and Radix's focus trap covers only controls that are
 * removed. Focus on `<body>` lets the surface behind the dialog claim it, so the dialog takes it first, as Radix does for a removed control.
 * The control gets it back when it is enabled again, as after a request that failed, unless focus moved or the dialog closed by then.
 *
 * Returns the ref for the dialog content, which also fills the consumer's `ref`.
 */
export function useDialogKeepsFocus(ref: React.ForwardedRef<HTMLDivElement>): React.RefCallback<HTMLDivElement> {
  const watched = React.useRef<{ content: HTMLElement; attached: boolean; stop: () => void } | null>(null);
  return React.useCallback((content: HTMLDivElement) => {
    if (watched.current?.content !== content) {
      watched.current?.stop();
      watched.current = { content, attached: true, stop: watchDialog(content) };
    }
    const watch = watched.current;
    watch.attached = true;
    const release: unknown = typeof ref === 'function' ? ref(content) : undefined;
    if (ref && typeof ref !== 'function') ref.current = content;
    return () => {
      // A ref that changes detaches and attaches the same element in one commit: the watch ends only when the element stays detached.
      watch.attached = false;
      queueMicrotask(() => {
        if (watch.attached) return;
        watch.stop();
        if (watched.current === watch) watched.current = null;
      });
      if (typeof release === 'function') release();
      else if (typeof ref === 'function') ref(null);
      else if (ref) ref.current = null;
    };
  }, [ref]);
}
