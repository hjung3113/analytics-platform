import { useCallback, useLayoutEffect, useRef, useState, type FocusEvent } from 'react';

export type PageExtensionSurface = 'head' | 'inline' | 'flow' | 'line' | 'none';
export type EditorState = 'closed' | 'popover' | 'pinned';

type Presentation = {
  pageKey: string;
  surface: PageExtensionSurface;
  status: 'ready' | 'moving';
  editor: EditorState;
};

/** One portal target survives a surface swap. Its old surface can disappear before the new popover has mounted. */
export function usePageExtension(surface: PageExtensionSurface, pageKey: string, enabled: boolean) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (enabled && !host) setHost(document.createElement('div'));
  }, [enabled, host]);
  const [presentation, setPresentation] = useState<Presentation>({ pageKey, surface, status: 'ready', editor: 'closed' });
  if (presentation.pageKey !== pageKey) {
    setPresentation({ pageKey, surface, status: 'ready', editor: 'closed' });
  } else if (presentation.surface !== surface) {
    setPresentation({
      pageKey, surface,
      status: surface === 'none' ? 'ready' : 'moving',
      editor: presentation.editor === 'closed' || surface === 'none' ? 'closed' : 'popover',
    });
  }

  const pendingFocus = useRef<HTMLElement | null>(null);
  const focus = useRef<{ control: HTMLElement | null; dialog: Element | null }>({ control: null, dialog: null });
  useLayoutEffect(() => {
    pendingFocus.current = null;
    focus.current = { control: null, dialog: null };
  }, [pageKey, enabled]);
  const trackFocus = (event: FocusEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !host) return;
    if (host.contains(target)) {
      focus.current = { control: target, dialog: null };
    } else {
      focus.current.dialog = target.closest('[role="dialog"], [role="alertdialog"]');
    }
  };
  const contains = (target: EventTarget | null) => target instanceof Node
    && (host?.contains(target) || focus.current.dialog?.contains(target));

  const captureFocus = useCallback(() => {
    const active = host?.ownerDocument.activeElement;
    if (active instanceof HTMLElement && host?.contains(active)) pendingFocus.current = active;
  }, [host]);

  const restoreFocus = useCallback(() => {
    const target = pendingFocus.current;
    if (!host?.isConnected || host.closest('[hidden]') || !target || !host.contains(target)) return;
    pendingFocus.current = null;
    if (host.ownerDocument.activeElement === host.ownerDocument.body) target.focus({ preventScroll: true });
  }, [host]);

  const adopt = useCallback((parent: HTMLDivElement | null) => {
    if (!parent || !host) return;
    captureFocus();
    if (host.parentElement !== parent) parent.appendChild(host);
    restoreFocus();
    return captureFocus;
  }, [host, captureFocus, restoreFocus]);

  useLayoutEffect(() => {
    if (presentation.status === 'ready') {
      restoreFocus();
      return;
    }
    const { dialog, control } = focus.current;
    const complete = () => {
      const resumeFocus = host?.contains(pendingFocus.current);
      setPresentation(current => current === presentation ? {
        ...current, status: 'ready', editor: resumeFocus ? 'popover' : current.editor,
      } : current);
    };
    // A newly mounted Popover becomes Radix's topmost layer. Wait so the existing modal keeps Escape and focus.
    if (!dialog?.contains(dialog.ownerDocument.activeElement) || dialog.getAttribute('data-state') === 'closed') {
      complete();
      return;
    }
    pendingFocus.current = control;
    const observer = new MutationObserver(() => {
      if (dialog.isConnected && dialog.getAttribute('data-state') !== 'closed') return;
      observer.disconnect();
      complete();
    });
    observer.observe(dialog, { attributes: true, attributeFilter: ['data-state'] });
    observer.observe(dialog.ownerDocument.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [presentation, host, restoreFocus]);

  const setState = (editor: EditorState) => {
    pendingFocus.current = null;
    setPresentation(current => ({ ...current, status: 'ready', editor }));
  };
  const moving = presentation.status === 'moving';
  const state: EditorState = moving ? 'closed' : presentation.editor;
  return {
    host, adopt, captureFocus, restoreFocus, trackFocus, contains, state, setState,
    overlayActive: moving || surface === 'flow' || surface === 'inline' || presentation.editor !== 'closed',
  };
}

export type PageExtension = ReturnType<typeof usePageExtension>;
