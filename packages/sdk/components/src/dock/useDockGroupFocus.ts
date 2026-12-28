import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { isFocusUnclaimed } from '@ap/ui';
import { menuAfterRebuild } from './focusTab';
import { programmaticFocus } from './programmaticFocus';
import { rememberRetainedFocus } from './RetainedPanel';

export function useDockGroupFocus(root: RefObject<HTMLElement | null>) {
  const handoff = useRef<{ element: HTMLElement; id?: string; menu: boolean } | null>(null);
  const beforeRemove = useCallback((group: HTMLElement) => {
    rememberRetainedFocus(group);
    const element = group.ownerDocument.activeElement;
    if (!(element instanceof HTMLElement) || !group.contains(element) || element.closest('[data-dock-layout]') !== root.current) return;
    const menu = element.matches('[data-dock-group-menu]');
    const id = menu
      ? element.closest<HTMLElement>('[data-dock-group-actions]')?.dataset.dockActive
      : element.closest<HTMLElement>('[data-tab-panel-id]')?.dataset.tabPanelId;
    if (id !== undefined) handoff.current = { element, id, menu };
  }, [root]);
  useLayoutEffect(() => {
    const pending = handoff.current;
    handoff.current = null;
    const layout = root.current;
    if (!pending || !layout || pending.element.isConnected || !isFocusUnclaimed(layout.ownerDocument)) return;
    const tabs = [...layout.querySelectorAll<HTMLElement>('[role="tab"][data-tab-panel-id]')]
      .filter(tab => tab.closest('[data-dock-layout]') === layout && !tab.closest('[hidden]'));
    const tab = tabs.find(tab => tab.dataset.tabPanelId === pending.id) ?? tabs.find(tab => tab.getAttribute('aria-selected') === 'true');
    if (!tab) return;
    programmaticFocus(() => tab.focus({ preventScroll: true }), 'recovery');
    if (pending.menu && pending.id !== undefined && tab.dataset.tabPanelId === pending.id) menuAfterRebuild(layout, pending.id, tab);
  });
  return beforeRemove;
}
