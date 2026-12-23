import { useMovableHost } from '@ap/ui';
import { useRef, useState } from 'react';
import { useDetachFocusFallback } from '../state/useDetachFocusFallback';

export type PageExtensionSurface = 'head' | 'inline' | 'flow' | 'line' | 'none';
export type EditorState = 'closed' | 'popover' | 'retained' | 'pinned';

export function isInlineEditor(state: EditorState) {
  return state === 'retained' || state === 'pinned';
}

type Presentation = {
  pageKey: string;
  surface: PageExtensionSurface;
  enabled: boolean;
  editor: EditorState;
  touched: boolean;
  /** The person opened the page head and has not closed it since; ends when the conditions line arrives (#4615). */
  opened: boolean;
};

/**
 * One portal target survives late registration and unregistration of the workspace toolbar.
 * `workspacePage`: an Apply page whose analysis workspace can still arrive; only there does an opened head carry over (#4615).
 */
export function usePageExtension(surface: PageExtensionSurface, pageKey: string, enabled: boolean, workspacePage: boolean) {
  const [presentation, setPresentation] = useState<Presentation>({ pageKey, surface, enabled, editor: 'closed', touched: false, opened: false });
  if (presentation.pageKey !== pageKey || presentation.enabled !== enabled || surface === 'none' && presentation.surface !== surface) {
    setPresentation({ pageKey, surface, enabled, editor: 'closed', touched: false, opened: false });
  } else if (presentation.surface !== surface) {
    // Keep an editor in use inline so a new popover cannot take focus or Escape from its child layers.
    let { editor, opened } = presentation;
    if (!isInlineEditor(editor) && presentation.touched) editor = 'retained';
    if (surface === 'line') {
      // Only a head still showing on arrival carries over: folding the query bar puts it away.
      if (opened && presentation.surface === 'inline' && editor === 'closed') editor = 'retained';
      opened = false;
    }
    setPresentation({ ...presentation, surface, editor, opened });
  }

  const { editor: state, touched } = presentation;
  const overlayActive = surface === 'flow' || surface === 'inline' || state !== 'closed';
  const { host, adopt, captureFocus } = useMovableHost({ enabled, restoreFocus: overlayActive });
  const [ownedEvents] = useState(() => new WeakSet<Event>());
  const recordInteraction = (event: { nativeEvent: Event }) => {
    // React capture also sees events from children that portal outside the physical host.
    ownedEvents.add(event.nativeEvent);
    if (overlayActive && !touched) setPresentation(current => ({ ...current, touched: true }));
  };

  /** The person's press, not a head that opened by itself. A head with notes only has no editor to carry over. */
  const recordOpen = () => { if (enabled && workspacePage) setPresentation(current => ({ ...current, opened: true })); };
  // The conditions line replaces the page head in one commit: focus on a head control moves to the line's control for the same act.
  const lineTrigger = useRef<HTMLButtonElement>(null);
  const linePin = useRef<HTMLButtonElement>(null);
  const lineClose = useRef<HTMLButtonElement>(null);
  // Retained: «닫기». Pinned has no «닫기»: its pin. Closed: the trigger.
  const watchHead = useDetachFocusFallback(() => (lineClose.current ?? linePin.current ?? lineTrigger.current)?.focus({ preventScroll: true }));

  const setState = (editor: EditorState) => {
    setPresentation(current => ({ ...current, editor, touched: editor !== 'closed' && current.touched, opened: editor !== 'closed' && current.opened }));
  };
  return {
    host, adopt, captureFocus, recordInteraction, ownedEvents, state, setState, overlayActive, recordOpen, watchHead, lineTrigger, linePin, lineClose,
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
