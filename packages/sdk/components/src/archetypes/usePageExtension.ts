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
  /** The person opened the page head or used the contents, and has not closed them since (#4615). */
  touched: boolean;
  /** The open editor is the page head the person had open, carried over by a surface change; ends when it closes (#4615). */
  fromHead: boolean;
};

/** One portal target survives late registration and unregistration of the workspace toolbar. */
export function usePageExtension(surface: PageExtensionSurface, pageKey: string, enabled: boolean) {
  const [presentation, setPresentation] = useState<Presentation>({ pageKey, surface, enabled, editor: 'closed', touched: false, fromHead: false });
  if (presentation.pageKey !== pageKey || presentation.enabled !== enabled || surface === 'none' && presentation.surface !== surface) {
    setPresentation({ pageKey, surface, enabled, editor: 'closed', touched: false, fromHead: false });
  } else if (presentation.surface !== surface) {
    // Keep an editor in use inline so a new popover cannot take focus or Escape from its child layers.
    let { editor, fromHead } = presentation;
    if (!isInlineEditor(editor) && presentation.touched) {
      // Only the page head itself is in use without an open editor.
      if (presentation.surface === 'inline' && editor === 'closed') fromHead = true;
      editor = 'retained';
    }
    setPresentation({ ...presentation, surface, editor, fromHead });
  }

  const { editor: state, touched, fromHead } = presentation;
  const overlayActive = surface === 'flow' || surface === 'inline' || state !== 'closed';
  const { host, adopt, captureFocus } = useMovableHost({ enabled, restoreFocus: overlayActive });
  const [ownedEvents] = useState(() => new WeakSet<Event>());
  const recordInteraction = (event: { nativeEvent: Event }) => {
    // React capture also sees events from children that portal outside the physical host.
    ownedEvents.add(event.nativeEvent);
    if (overlayActive && !touched) setPresentation(current => ({ ...current, touched: true }));
  };

  /** The page head opens through its own stored preference: only the person's press on it counts here, not a head that opened by itself. */
  const recordOpen = () => setPresentation(current => ({ ...current, touched: true }));
  // The conditions line replaces the page head in one commit: focus on a head control moves to the line's control for the same act.
  const lineTrigger = useRef<HTMLButtonElement>(null);
  const linePin = useRef<HTMLButtonElement>(null);
  const lineClose = useRef<HTMLButtonElement>(null);
  // Retained: «닫기». Pinned has no «닫기»: its pin. Closed: the trigger.
  const watchHead = useDetachFocusFallback(() => (lineClose.current ?? linePin.current ?? lineTrigger.current)?.focus({ preventScroll: true }));

  const setState = (editor: EditorState) => {
    setPresentation(current => ({ ...current, editor, touched: editor !== 'closed' && current.touched, fromHead: editor !== 'closed' && current.fromHead }));
  };
  /** Closing in the page head's place also folds the head's own choice; an editor opened elsewhere leaves that choice alone. */
  const closingFoldsHead = surface === 'inline' || fromHead;
  return {
    host, adopt, captureFocus, recordInteraction, recordOpen, ownedEvents, state, setState, closingFoldsHead, overlayActive, watchHead, lineTrigger, linePin, lineClose,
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
