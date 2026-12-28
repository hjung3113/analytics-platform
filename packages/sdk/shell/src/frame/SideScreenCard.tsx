import { Ban, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { useHostPlatformSelector, type PaneScreen } from '@ap/kernel/host';
import { PlatformPageHeadCorner, PlatformPageOneLineHead, PlatformPageTitleLead, programmaticFocus, StateMessage } from '@ap/components';
import { Button, cn, TransientOverlayScope } from '@ap/ui';
import { admitPaneScreen } from '../board/boardMenus';
import { SHELL_MESSAGES } from '../messages';
import { PageScopeChip } from './AppSidebar';
import { screenPart } from './screenPart';
import { MAIN_PANE, paneElementId, shownCard, SPLIT_CARD } from './sideSplit';

const SCOPE_CHIP = <PageScopeChip />;
const SideScreenBody = screenPart(() => import('./SideScreenBody'));

/**
 * The card of one side screen (ADR-0190), the one with the side id `id`. It keeps its place in the page whatever the arrangement is, and gives the focus back
 * to a screen that stays when it leaves with focus inside. What brings the focus in is the request that the kernel holds (`useSideFocus`, `usePanes`). `hidden` keeps
 * the screen, and what is being written in it, mounted; one that was never in front in this tab is not mounted yet. `corner` is drawn at the end of the page's head.
 */
export function SideScreenCard({ id, screen, tab, hidden, working, corner, className, onWork, onClose }: {
  id: string; screen: PaneScreen; tab: string; hidden: boolean; working: boolean; corner: ReactNode; className?: string;
  onWork: (id: string) => void; onClose: (id: string) => void;
}) {
  const registry = useHostPlatformSelector(platform => platform.registry);
  const { tx } = useI18n();
  const m = useMessages(SHELL_MESSAGES);
  const root = useRef<HTMLElement>(null);
  const admitted = admitPaneScreen(registry, screen);
  const menu = registry.menus.find(entry => entry.id === screen.menuId);
  const label = m('sideScreen', { menu: menu ? tx(menu.label) : screen.menuId });
  const [seenIn, setSeenIn] = useState<string | null>(null);
  if (!hidden && seenIn !== tab) setSeenIn(tab);
  const left = useRef<HTMLElement>(null);
  // Before React detaches the card, so focus is still inside it. A card that stays, as in StrictMode, takes it back.
  useLayoutEffect(() => {
    const card = root.current;
    programmaticFocus(() => left.current?.focus({ preventScroll: true }));
    left.current = null;
    return () => {
      const at = document.activeElement;
      if (!(at instanceof HTMLElement) || !card?.contains(at)) return;
      left.current = at;
      const main = document.getElementById(paneElementId(MAIN_PANE));
      programmaticFocus(() => main?.focus({ preventScroll: true }));
      // The first screen can stand behind another one, or come to the front only with the arrangement of this commit.
      if (document.activeElement !== main) queueMicrotask(() => {
        if (document.activeElement === document.body || document.activeElement === null) programmaticFocus(() => shownCard(main)?.focus({ preventScroll: true }));
      });
    };
  }, []);
  const work = () => { onWork(id); };
  return <section ref={root} id={paneElementId(id)} aria-label={label} tabIndex={-1} hidden={hidden} inert={hidden} data-side-screen={id} data-working={working}
    onFocus={work} onPointerDownCapture={work} className={cn(SPLIT_CARD, 'relative overflow-hidden', className, hidden && 'hidden')}>
    <Button type="button" variant="ghost" size="icon-sm" aria-label={m('sideScreenClose')} title={m('sideScreenClose')} onClick={() => { onClose(id); }}
      className="absolute right-2 top-2 z-30"><X className="size-3.5" aria-hidden /></Button>
    <TransientOverlayScope active={!hidden}><div data-side-scroll={id} className="h-full overflow-y-auto">{seenIn === tab && (admitted
      ? <PlatformPageTitleLead.Provider value={SCOPE_CHIP}><PlatformPageOneLineHead.Provider value={true}><PlatformPageHeadCorner.Provider value={corner}><SideScreenBody side={id} label={label} /></PlatformPageHeadCorner.Provider></PlatformPageOneLineHead.Provider></PlatformPageTitleLead.Provider>
      : <div className="p-4 pt-12"><StateMessage tone="warning" icon={<Ban className="size-4" aria-hidden />} title={m('sideScreenUnavailable')} body={m('sideScreenUnavailableBody')} /></div>)}
    </div></TransientOverlayScope>
  </section>;
}
