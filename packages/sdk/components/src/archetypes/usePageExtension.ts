import { useMovableHost } from '@ap/ui';
import { useState } from 'react';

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
};

/** One portal target survives late registration and unregistration of the workspace toolbar. */
export function usePageExtension(surface: PageExtensionSurface, pageKey: string, enabled: boolean) {
  const [presentation, setPresentation] = useState<Presentation>({ pageKey, surface, enabled, editor: 'closed', touched: false });
  if (presentation.pageKey !== pageKey || presentation.enabled !== enabled || surface === 'none' && presentation.surface !== surface) {
    setPresentation({ pageKey, surface, enabled, editor: 'closed', touched: false });
  } else if (presentation.surface !== surface) {
    // Keep an editor in use inline so a new popover cannot take focus or Escape from its child layers.
    let editor = presentation.editor;
    if (!isInlineEditor(editor) && presentation.touched) editor = 'retained';
    setPresentation({ ...presentation, surface, editor });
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

  const setState = (editor: EditorState) => {
    setPresentation(current => ({ ...current, editor, touched: editor !== 'closed' && current.touched }));
  };
  return {
    host, adopt, captureFocus, recordInteraction, ownedEvents, state, setState, overlayActive,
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
