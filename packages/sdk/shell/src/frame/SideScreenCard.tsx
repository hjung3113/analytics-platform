import { Ban, X } from 'lucide-react';
import { useState, type CSSProperties, type FocusEvent, type ReactNode } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { useHostPlatformSelector, type PaneScreen } from '@ap/kernel/host';
import { PlatformPageHeadCorner, PlatformPageMenuGroup, PlatformPageOneLineHead, PlatformPageTitleLead, StateMessage } from '@ap/components';
import { IconButton, cn, TransientOverlayScope } from '@ap/ui';
import { type RegisterCopySource } from '../board/boardCopySource';
import { admitPaneScreen } from '../board/boardMenus';
import { SHELL_MESSAGES } from '../messages';
import { PageScopeChip } from './AppSidebar';
import type { PaneItems } from '../tabs/menuTabs';
import { screenPart } from './screenPart';
import { paneElementId, SPLIT_CARD } from './sideSplit';

const SCOPE_CHIP = <PageScopeChip />;
const SideScreenBody = screenPart(() => import('./SideScreenBody'));

export function PaneCloseButton({ label, reason, onClose }: { label: string; reason?: string; onClose: () => void }) {
  return <IconButton size="icon-sm" label={label} disabledReason={reason} onClick={onClose}
    data-pane-close className="absolute right-2 top-2 z-30"><X className="size-3.5" aria-hidden /></IconButton>;
}

/**
 * The card of one side screen (ADR-0190), the one with the side id `id`. It keeps its place in the page whatever the arrangement is. What brings
 * the focus in is the request that the kernel holds (`useSideFocus`, `usePanes`). `hidden` keeps
 * the screen, and what is being written in it, mounted; one that was never in front in this tab is not mounted yet. `corner` is drawn at the end of the page's head and `items` in its menu.
 */
export function SideScreenCard({ id, screen, tab, hidden, working, corner, items, className, box, registerCopySource, onWork, onFocused, onClose }: {
  id: string; screen: PaneScreen; tab: string; hidden: boolean; working: boolean | undefined; corner: Exclude<ReactNode, undefined>; items: PaneItems | null; className?: string; box?: { left: number; top: number; width: number; height: number };
  registerCopySource?: RegisterCopySource; onWork: (id: string) => void; onFocused: (event: FocusEvent, id: string) => void; onClose: (id: string) => void;
}) {
  const registry = useHostPlatformSelector(platform => platform.registry);
  const { tx } = useI18n();
  const m = useMessages(SHELL_MESSAGES);
  const admitted = admitPaneScreen(registry, screen);
  const menu = registry.menus.find(entry => entry.id === screen.menuId);
  const label = m('sideScreen', { menu: menu ? tx(menu.label) : screen.menuId });
  const [seenIn, setSeenIn] = useState<string | null>(null);
  if (!hidden && seenIn !== tab) setSeenIn(tab);
  const work = () => { onWork(id); };
  return <section style={box ? {
    '--pane-left': `${box.left}px`, '--pane-top': `${box.top}px`, '--pane-width': `${box.width}px`, '--pane-height': `${box.height}px`,
  } as CSSProperties : undefined} id={paneElementId(id)} aria-label={label} tabIndex={-1} hidden={hidden} inert={hidden} data-side-screen={id} data-working={working}
    onFocus={event => { onFocused(event, id); }} onPointerDownCapture={work} className={cn(working !== undefined && SPLIT_CARD, 'relative overflow-hidden', className, hidden && 'hidden')}>
    <PaneCloseButton label={m('sideScreenClose')} onClose={() => { onClose(id); }} />
    <TransientOverlayScope active={!hidden}><div data-side-scroll={id} className="h-full overflow-y-auto">{seenIn === tab && (admitted
      ? <PlatformPageTitleLead.Provider value={SCOPE_CHIP}><PlatformPageOneLineHead.Provider value={working !== undefined}><PlatformPageHeadCorner.Provider value={corner}><PlatformPageMenuGroup.Provider value={items}><SideScreenBody side={id} label={label} registerCopySource={registerCopySource} /></PlatformPageMenuGroup.Provider></PlatformPageHeadCorner.Provider></PlatformPageOneLineHead.Provider></PlatformPageTitleLead.Provider>
      : <div className="p-4 pt-12"><StateMessage tone="warning" icon={<Ban className="size-4" aria-hidden />} title={m('sideScreenUnavailable')} body={m('sideScreenUnavailableBody')} /></div>)}
    </div></TransientOverlayScope>
  </section>;
}
