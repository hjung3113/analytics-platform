import { Ban, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { useHostPlatformSelector, type PaneScreen } from '@ap/kernel/host';
import { PlatformPageHeadCorner, PlatformPageOneLineHead, PlatformPageTitleLead, programmaticFocus, StateMessage } from '@ap/components';
import { Button, cn, TransientOverlayScope } from '@ap/ui';
import { admitPaneScreen } from '../board/boardMenus';
import { SHELL_MESSAGES } from '../messages';
import { PageScopeChip } from './AppSidebar';
import { screenPart } from './screenPart';
import { MAIN_PANE, paneElementId, SPLIT_CARD } from './sideSplit';
import { untilFocusMoves } from './untilFocusMoves';

const SCOPE_CHIP = <PageScopeChip />;
const SideScreenBody = screenPart(() => import('./SideScreenBody'));

/** The openings of the same menu that a card takes the place of after Back or Forward, and the pane that was worked in until then. */
export type Following = { left: readonly string[]; working: string };
/**
 * Whose the focus is as a card arrives: of the pane whose dock tab has it, else of the pane worked in, also when the focus went with that pane.
 * Null on any other control, where a person put it. A tab can have the focus without being picked, so the tab counts before `working`.
 */
function focusedPane(working: string): string | null {
  const at = document.activeElement;
  const dockTab = at?.closest<HTMLElement>('[data-pane-dock] [data-tab-panel-id]');
  if (dockTab) return dockTab.dataset.tabPanelId ?? null;
  return at === null || at === document.body || at.closest(`#${paneElementId(MAIN_PANE)}, [data-side-screen]`) ? working : null;
}

/**
 * The card of one side screen (ADR-0190), the one with the side id `id`. It keeps its place in the page whatever the arrangement is. Focus moves in at each of
 * its openings (`openings`), also of a new range in the same menu, and back to a screen that stays when the card leaves with focus inside. Switching to a tab
 * is no opening, nor is a card that takes the place of one of the same menu (`following`): it asks for the focus with `onTakeOver` if that one had it. `drawnTab` holds the tab of the commit before, until its effects have run. `hidden` keeps the screen, and what is being written in it,
 * mounted; one that was never in front in this tab is not mounted yet. `corner` is drawn at the end of the page's head.
 */
export function SideScreenCard({ id, screen, tab, drawnTab, openings, following, hidden, dockFailed, working, corner, className, onWork, onTakeOver, onClose }: {
  id: string; screen: PaneScreen; tab: string; drawnTab: RefObject<string | null>; openings: number; following: Following | undefined; hidden: boolean; /** No place comes for a hidden card any more. */ dockFailed: boolean; working: boolean; corner: ReactNode; className?: string;
  onWork: (id: string) => void; onTakeOver: (id: string) => void; onClose: (id: string) => void;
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
  const judged = useRef<{ tab: string; menuId: string; openings: number; opens: boolean }>(null);
  /** A card opened that has no place yet: focus goes in once the card is there, unless the wait has ended before (`untilFocusMoves`). Ends it. */
  const owed = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const card = root.current;
    const last = judged.current;
    // StrictMode runs this twice, and by the second time `drawnTab` is this tab.
    const again = last?.tab === tab && last.menuId === screen.menuId && last.openings === openings;
    const arrives = !again && drawnTab.current === tab;
    const opens = again ? last.opens : arrives && !following;
    if (arrives && following?.left.some(gone => gone === focusedPane(following.working))) onTakeOver(id);
    judged.current = { tab, menuId: screen.menuId, openings, opens };
    if (!opens || !card || card.contains(document.activeElement)) return;
    if (!card.hidden) { card.focus({ preventScroll: true }); return; }
    const stop = untilFocusMoves(() => { owed.current = null; });
    const end = () => { stop(); owed.current = null; };
    owed.current = end;
    return end;
  }, [id, screen.menuId, openings, following, tab, drawnTab, onTakeOver]);
  useLayoutEffect(() => {
    if (!owed.current || (hidden && !dockFailed)) return;
    owed.current();
    if (!hidden) root.current?.focus({ preventScroll: true });
  });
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
      const main = document.getElementById(paneElementId(MAIN_PANE));
      programmaticFocus(() => { main?.focus({ preventScroll: true }); });
      // The first screen can stand behind another one, or come to the front only with the arrangement of this commit.
      if (document.activeElement !== main) queueMicrotask(() => {
        if (document.activeElement !== document.body && document.activeElement !== null) return;
        const shown = [main, ...document.querySelectorAll<HTMLElement>('[data-side-screen]')].find(pane => pane?.closest('[hidden]') === null);
        programmaticFocus(() => { shown?.focus({ preventScroll: true }); });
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
