import * as React from 'react';

/** The dialog holds focus only while its control cannot: a ring around the whole dialog would flash with every request. */
const quietFocus = { preventScroll: true, focusVisible: false };

/**
 * Keeps focus in an open modal dialog when the control that has it becomes disabled, as a button does while its request runs (#4968).
 * The browser takes focus from a disabled control when it draws the next frame, and Radix's focus trap covers only controls that are
 * removed. Focus on `<body>` lets the surface behind the dialog claim it, so the dialog takes it first, as Radix does for a removed control.
 *
 * Returns the ref for the dialog content, which also fills the consumer's `ref`.
 */
export function useDialogKeepsFocus(ref: React.ForwardedRef<HTMLDivElement>): React.RefCallback<HTMLDivElement> {
  return React.useCallback((content: HTMLDivElement) => {
    const observer = new MutationObserver(() => {
      const active = document.activeElement;
      if (active !== content && content.contains(active) && active?.matches(':disabled')) content.focus(quietFocus);
    });
    observer.observe(content, { attributes: true, attributeFilter: ['disabled'], subtree: true });
    const release = typeof ref === 'function' ? ref(content) : undefined;
    if (ref && typeof ref !== 'function') ref.current = content;
    return () => {
      observer.disconnect();
      if (typeof release === 'function') release();
      else if (typeof ref === 'function') ref(null);
      else if (ref) ref.current = null;
    };
  }, [ref]);
}
