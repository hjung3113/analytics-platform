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
/** Form controls the page editor opens on; a leading info tip or link is skipped because its tooltip would take the first Escape. */
const EDITOR_FIELDS = 'input:not([type="hidden"]), select, textarea, [role="radio"], [role="checkbox"], [role="switch"], [role="combobox"], [role="slider"], [role="spinbutton"]';
function firstEditorField(root: HTMLElement | null) {
  return [...(root?.querySelectorAll<HTMLElement>(EDITOR_FIELDS) ?? [])].find(field => {
    if (field.matches(':disabled, [aria-disabled="true"], [aria-hidden="true"]')) return false;
    // A roving radio group keeps every radio at tabIndex -1 until it is entered; start on its checked radio.
    if (field.getAttribute('role') !== 'radio') return field.tabIndex >= 0;
    return field.getAttribute('aria-checked') === 'true' || !field.closest('[role="radiogroup"]')?.querySelector('[role="radio"][aria-checked="true"]');
  });
}

/**
 * Popover auto focus for a page editor: start on its first field instead of Radix's first tabbable, which can be an info tip
 * whose focus-opened tooltip would take the first Escape and leave the editor open. Without a field the default applies.
 */
export function focusFirstEditorField(event: Event, root: HTMLElement | null) {
  const field = firstEditorField(root);
  if (!field) return;
  event.preventDefault();
  field.focus({ preventScroll: true });
}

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
