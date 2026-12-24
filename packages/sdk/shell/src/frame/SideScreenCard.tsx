import { Ban, X } from 'lucide-react';
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { useHostPlatformSelector, type PaneScreen } from '@ap/kernel/host';
import { PlatformPageOneLineHead, PlatformPageTitleLead, StateMessage } from '@ap/components';
import { Button, cn, TransientOverlayScope } from '@ap/ui';
import { admitPaneScreen } from '../board/boardMenus';
import { SHELL_MESSAGES } from '../messages';
import { PageScopeChip } from './AppSidebar';
import { screenPart } from './screenPart';
import { SPLIT_CARD, type WorkingScreen } from './sideSplit';

const SCOPE_CHIP = <PageScopeChip />;
const SideScreenBody = screenPart(() => import('./SideScreenBody'));

/**
 * The card of the screen beside the first one (ADR-0190). Focus moves in at each opening (`openings`), also of a new range in the same menu, and back to the
 * first screen when the card leaves with focus inside. Switching to a tab is no opening: `drawnTab` holds the tab of the commit before, until its effects have run. `hidden` keeps the screen, and what is being written in it, mounted.
 */
export function SideScreenCard({ screen, tab, drawnTab, openings, hidden, working, className, onWork, onClose }: {
  screen: PaneScreen; tab: string; drawnTab: RefObject<string | null>; openings: number; hidden: boolean; working: WorkingScreen; className?: string; onWork: () => void; onClose: () => void;
}) {
  const registry = useHostPlatformSelector(platform => platform.registry);
  const { tx } = useI18n();
  const m = useMessages(SHELL_MESSAGES);
  const root = useRef<HTMLElement>(null);
  const admitted = admitPaneScreen(registry, screen);
  const menu = registry.menus.find(entry => entry.id === screen.menuId);
  const label = m('sideScreen', { menu: menu ? tx(menu.label) : screen.menuId });
  const judged = useRef<{ tab: string; menuId: string; openings: number; opens: boolean }>(null);
  useLayoutEffect(() => {
    const card = root.current;
    const last = judged.current;
    // StrictMode runs this twice, and by the second time `drawnTab` is this tab.
    const opens = last?.tab === tab && last.menuId === screen.menuId && last.openings === openings ? last.opens : drawnTab.current === tab;
    judged.current = { tab, menuId: screen.menuId, openings, opens };
    if (opens && card && !card.contains(document.activeElement)) card.focus({ preventScroll: true });
  }, [screen.menuId, openings, tab, drawnTab]);
  const left = useRef<HTMLElement>(null);
  // Before React detaches the card, so focus is still inside it. A card that stays, as in StrictMode, takes it back.
  useLayoutEffect(() => {
    const card = root.current;
    left.current?.focus({ preventScroll: true });
    left.current = null;
    return () => {
      const at = document.activeElement;
      if (!(at instanceof HTMLElement) || !card?.contains(at)) return;
      left.current = at;
      document.getElementById('platform-main')?.focus({ preventScroll: true });
    };
  }, []);
  return <section ref={root} aria-label={label} tabIndex={-1} hidden={hidden} inert={hidden} data-side-screen data-working={working === 'side'}
    onFocus={onWork} onPointerDownCapture={onWork} className={cn(SPLIT_CARD, 'relative overflow-hidden', working === 'side' ? 'border-border-selected' : 'border-border-subtle', className, hidden && 'hidden')}>
    <Button type="button" variant="ghost" size="icon-sm" aria-label={m('sideScreenClose')} title={m('sideScreenClose')} onClick={onClose}
      className="absolute right-2 top-2 z-30"><X className="size-3.5" aria-hidden /></Button>
    <TransientOverlayScope active={!hidden}><div data-side-scroll className="h-full overflow-y-auto">{admitted ? <PlatformPageTitleLead.Provider value={SCOPE_CHIP}><PlatformPageOneLineHead.Provider value={true}><SideScreenBody label={label} /></PlatformPageOneLineHead.Provider></PlatformPageTitleLead.Provider>
      : <div className="p-4 pt-12"><StateMessage tone="warning" icon={<Ban className="size-4" aria-hidden />} title={m('sideScreenUnavailable')} body={m('sideScreenUnavailableBody')} /></div>}
    </div></TransientOverlayScope>
  </section>;
}
