import { type TabDisplay, useHostPlatformSelector, useTabDisplay } from '@ap/kernel/host';
import { useMovableHost } from '@ap/ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { readCollapsed, writeCollapsed } from '../filters/useCollapsePreference';
import { useDetachFocusFallback } from '../state/useDetachFocusFallback';
import { actOnPageHead, arrivePageHead, isPageHeadShown, movePageHead, pageHeadPlace, type PageHeadAct, type PageHeadPlace, type PageHeadValue } from './pageHeadState';

export type PageExtensionSurface = 'head' | 'inline' | 'flow' | 'line' | 'none';
export type EditorState = 'closed' | 'popover' | 'retained' | 'pinned';

export function isInlineEditor(state: EditorState) {
  return state === 'retained' || state === 'pinned';
}

/** How the editors draw the value; an open head in its own place is no editor. */
function editorState(value: PageHeadValue, place: PageHeadPlace | null): EditorState {
  if (value === 'kept') return 'retained';
  if (value === 'pinned') return 'pinned';
  return value === 'open' && place !== 'head' ? 'popover' : 'closed';
}

type Presentation = {
  pageKey: string;
  surface: PageExtensionSurface;
  enabled: boolean;
  value: PageHeadValue;
  /** Invalid keys that were showing when the person closed the head; each opens it again only after it was fixed. */
  dismissed: readonly string[];
  /** The head's last stored choice on this screen, also when the browser refused to store it. */
  choice: { owner: string; collapsed: boolean } | null;
  tab: TabDisplay<readonly string[]> | null;
};
const NONE: readonly string[] = [];

export type PageExtensionOptions = {
  surface: PageExtensionSurface;
  pageKey: string;
  /** Page conditions exist; false with notes alone. */
  enabled: boolean;
  /** An Apply page, where the arriving line belongs to the analysis workspace. */
  workspacePage: boolean;
  menuId: string;
  /** The invalid page keys now; undefined while the page does not report them. */
  issues: readonly string[] | undefined;
};

/**
 * The one owner of the head's open state (`pageHeadState`), above the head, the folded bar and the line that draw it.
 * One portal target survives late registration and unregistration of the workspace toolbar.
 */
export function usePageExtension({ surface, pageKey, enabled, workspacePage, menuId, issues }: PageExtensionOptions) {
  const userId = useHostPlatformSelector(({ session }) => session.user.id);
  const preference = `platform:page-head-collapsed:${menuId}`;
  const tab = useTabDisplay<readonly string[]>('page-head-dismissed');
  const place = pageHeadPlace(surface);
  const owner = `${userId}:${menuId}`;
  type Kept = Pick<Presentation, 'dismissed' | 'choice'>;
  const opensItself = ({ dismissed, choice }: Kept) => () =>
    Boolean(issues?.some(issue => !dismissed.includes(issue))) || !(choice?.owner === owner ? choice.collapsed : readCollapsed(preference, userId));
  const begin = ({ dismissed, choice }: Kept): Presentation =>
    ({ pageKey, surface, enabled, value: arrivePageHead(place, opensItself({ dismissed, choice })), dismissed, choice, tab });
  const [presentation, setPresentation] = useState(() => begin({ dismissed: tab?.left ?? NONE, choice: null }));

  let current = presentation;
  // The tab keeps what the person closed; without tabs it ends with the screen.
  if (current.tab !== tab) current = { ...current, tab, dismissed: tab?.left ?? NONE };
  else if (!tab && current.pageKey !== pageKey) current = { ...current, dismissed: NONE };
  if (issues && current.dismissed.some(issue => !issues.includes(issue))) current = { ...current, dismissed: current.dismissed.filter(issue => issues.includes(issue)) };
  const from = pageHeadPlace(current.surface);
  if (current.pageKey !== pageKey || current.enabled !== enabled || current.surface !== surface && (!from || !place)) current = begin(current);
  else if (current.surface !== surface && from && place) {
    current = { ...current, surface, value: movePageHead(current.value, from, place, { editor: enabled, workspacePage, opensItself: opensItself(current) }) };
  }
  if (current !== presentation) setPresentation(current);
  const { dismissed, value } = current;
  useLayoutEffect(() => { tab?.keep(dismissed.length > 0 ? dismissed : undefined); }, [tab, dismissed]);

  const act = (type: PageHeadAct) => setPresentation(previous => ({
    ...previous, value: actOnPageHead(previous.value, type, place),
    dismissed: type === 'close' && issues ? issues : previous.dismissed,
  }));
  const shown = isPageHeadShown(value);
  const state = editorState(value, place);
  const overlayActive = surface === 'flow' || surface === 'inline' || state !== 'closed';
  const { host, adopt, captureFocus } = useMovableHost({ enabled, restoreFocus: overlayActive });
  const [ownedEvents] = useState(() => new WeakSet<Event>());
  const recordInteraction = (event: { nativeEvent: Event }) => {
    // React capture also sees events from children that portal outside the physical host.
    ownedEvents.add(event.nativeEvent);
    if (actOnPageHead(value, 'use', place) !== value) act('use');
  };

  // The conditions line replaces the page head in one commit: focus on a head control moves to the line's control for the same act.
  const lineTrigger = useRef<HTMLButtonElement>(null);
  const linePin = useRef<HTMLButtonElement>(null);
  const lineClose = useRef<HTMLButtonElement>(null);
  // Retained: «닫기». Pinned has no «닫기»: its pin. Closed: the trigger.
  const watchHead = useDetachFocusFallback(() => (lineClose.current ?? linePin.current ?? lineTrigger.current)?.focus({ preventScroll: true }));

  // A place change turns an open popover into the temporary editor of the new place: focus in the popover moves to that editor's pin.
  const headPin = useRef<HTMLButtonElement>(null);
  const watchPopover = useDetachFocusFallback(() => (headPin.current ?? linePin.current)?.focus({ preventScroll: true }));

  /** An editor's own words for the acts: every close comes from the person. */
  const setState = (editor: EditorState) => {
    if (editor === 'closed') act('close');
    else if (editor === 'pinned') act('pin');
    else act(value === 'pinned' ? 'unpin' : 'open');
  };
  /** The stored choice, `platform:page-head-collapsed:v1:<userId>:<menuId>`: only the head's own «펼치기» and «접기» write it. */
  const storeCollapsed = (collapsed: boolean) => {
    writeCollapsed(preference, userId, collapsed);
    setPresentation(previous => ({ ...previous, choice: { owner, collapsed } }));
  };
  return {
    host, adopt, captureFocus, recordInteraction, ownedEvents, state, shown, setState, storeCollapsed, owner, overlayActive, watchHead, watchPopover, headPin, lineTrigger, linePin, lineClose,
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
