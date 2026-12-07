import { useCallback, useLayoutEffect, useRef, useState } from 'react';

export type PageExtensionSurface = 'head' | 'inline' | 'flow' | 'line' | 'none';
export type EditorState = 'closed' | 'popover' | 'retained-inline' | 'pinned';

export function isInlineEditor(state: EditorState) {
  return state === 'retained-inline' || state === 'pinned';
}

type Presentation = {
  pageKey: string;
  surface: PageExtensionSurface;
  enabled: boolean;
  editor: EditorState;
  touched: boolean;
};

/** One portal target survives late registration and unregistration of the workspace toolbar. */
export function usePageExtension(surface: PageExtensionSurface, pageKey: string, enabled: boolean) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (enabled && !host) setHost(document.createElement('div'));
    if (!enabled && host) {
      host.remove();
      setHost(null);
    }
  }, [enabled, host]);

  const [presentation, setPresentation] = useState<Presentation>({ pageKey, surface, enabled, editor: 'closed', touched: false });
  if (presentation.pageKey !== pageKey || presentation.enabled !== enabled || surface === 'none' && presentation.surface !== surface) {
    setPresentation({ pageKey, surface, enabled, editor: 'closed', touched: false });
  } else if (presentation.surface !== surface) {
    // Keep an editor in use inline so a new popover cannot take focus or Escape from its child layers.
    let editor = presentation.editor;
    if (!isInlineEditor(editor) && presentation.touched) editor = 'retained-inline';
    setPresentation({ ...presentation, surface, editor });
  }

  const { editor: state, touched } = presentation;
  const overlayActive = surface === 'flow' || surface === 'inline' || state !== 'closed';
  const [ownedEvents] = useState(() => new WeakSet<Event>());
  const recordInteraction = (event: { nativeEvent: Event }) => {
    // React capture also sees events from children that portal outside the physical host.
    ownedEvents.add(event.nativeEvent);
    if (overlayActive && !touched) setPresentation(current => ({ ...current, touched: true }));
  };

  const pendingFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => { pendingFocus.current = null; }, [pageKey, enabled]);
  const captureFocus = useCallback(() => {
    const active = host?.ownerDocument.activeElement;
    if (active instanceof HTMLElement && host?.contains(active)) pendingFocus.current = active;
  }, [host]);

  const restoreFocus = useCallback(() => {
    if (!host?.isConnected) return;
    const target = pendingFocus.current;
    pendingFocus.current = null;
    if (target && !host.closest('[hidden]') && host.contains(target)
      && host.ownerDocument.activeElement === host.ownerDocument.body) target.focus({ preventScroll: true });
  }, [host]);

  const adopt = useCallback((parent: HTMLDivElement | null) => {
    if (!parent || !host) return;
    if (host.parentElement !== parent) {
      captureFocus();
      parent.appendChild(host);
    }
    restoreFocus();
    return () => { if (host.parentElement === parent) captureFocus(); };
  }, [host, captureFocus, restoreFocus]);

  useLayoutEffect(restoreFocus);

  const setState = (editor: EditorState) => {
    if (editor === 'closed') pendingFocus.current = null;
    setPresentation(current => ({ ...current, editor, touched: editor !== 'closed' && current.touched }));
  };
  return {
    host, adopt, captureFocus, restoreFocus, recordInteraction, ownedEvents, state, setState, overlayActive,
  };
}

export type PageExtension = ReturnType<typeof usePageExtension>;

/** Listen at the physical surface. The retained controls belong to a separate React portal. */
export function bindInlineEditorEscape(node: HTMLElement | null, close: () => void) {
  if (!node) return;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  node.addEventListener('keydown', onKeyDown);
  return () => node.removeEventListener('keydown', onKeyDown);
}
