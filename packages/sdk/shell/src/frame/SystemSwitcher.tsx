import { Check, ChevronDown, LayoutGrid } from 'lucide-react';
import { useEffect, useId, useRef, type RefObject } from 'react';
import { badgeCountText } from '@ap/components';
import { PlatformLink, useI18n } from '@ap/kernel';
import { useHostPlatform, useHostPlatformSelector, useOverlayState } from '@ap/kernel/host';
import { useForPerson } from '../tabs/forPerson';
import { isPlainClick, useMenuPick, type MenuPick } from '../tabs/menuTabs';
import { usePlatformMenu } from './platformMenu';
import { MenuUnread } from './unread';
import { undeclaredOnlySpaces, UndeclaredBoundary } from './undeclared';
import { cn, Popover, PopoverContent, PopoverTrigger, Tooltip, TooltipContent, TooltipTrigger } from '@ap/ui';

/** First thing inside the dialog that can take focus: the current system, a card, a platform link, then a dimmed operator-only card or the empty note (#2201). */
function focusFirstTarget(root: HTMLElement | null) {
  const target = root?.querySelector<HTMLElement>('[data-switcher-current]')
    ?? root?.querySelector<HTMLElement>('[data-switcher-card]')
    ?? root?.querySelector<HTMLElement>('[data-switcher-platform]')
    ?? root?.querySelector<HTMLElement>('[data-switcher-undeclared]')
    ?? root?.querySelector<HTMLElement>('[data-switcher-empty]');
  target?.focus({ preventScroll: true });
}
/** The operator list arrives after the dialog opened: when it replaces the focused empty note, focus would fall out of the dialog, so it moves to the first target. */
function KeepFocusInside({ root, token }: { root: HTMLElement | null; token: number }) {
  useEffect(() => { if (root !== null && !root.contains(document.activeElement)) focusFirstTarget(root); }, [root, token]);
  return null;
}

const CARD = 'flex w-full items-start gap-2 rounded-md border px-3 py-2.5 text-left hover:bg-surface-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring';

/**
 * Business-system switcher at the top of the rail (15 §3.2, ADR-0042). Cards come from `accessibleSpaces`
 * with a `spaceEntry`; planned rows are display-only slots. A real move closes the popover first and runs
 * from `onCloseAutoFocus`, after the focus trap is gone, so the Kernel arrival focus (ADR-0032) lands on the new title.
 */
export function SystemSwitcher() {
  const { currentSpace: routeSpace, accessibleSpaces, registry, pathname, setSwitcherOpen } = useHostPlatformSelector(
    ({ currentSpace, accessibleSpaces, registry, pathname, setSwitcherOpen }) => ({ currentSpace, accessibleSpaces, registry, pathname, setSwitcherOpen }), 'shallow');
  const { switcherOpen: open, switcherSession } = useOverlayState();
  const { pick } = useMenuPick();
  const forPerson = useForPerson();
  const { t, tx } = useI18n();
  const titleId = useId();
  const contentRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Set per selection and cleared on every open, so one open never inherits another's choice. It belongs to the
  // Kernel focus session it was chosen in and dies with the component, so a late close-autofocus timer cannot run it.
  const pendingMove = useRef<{ move: () => void; session: NonNullable<ReturnType<typeof useOverlayState>['switcherSession']> } | null>(null);
  const owner = useRef(Symbol('SystemSwitcher'));
  const disposalTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const own = owner.current;
    clearTimeout(disposalTimer.current);
    return () => {
      pendingMove.current = null;
      // Defer until FocusScope's passive cleanup has removed its trap listeners (as CommandPalette does).
      if (switcherSession) disposalTimer.current = setTimeout(() => switcherSession.release(own), 0);
    };
  }, [switcherSession]);
  // An arrival while open (Back/Forward, a link elsewhere) closes the switcher without taking focus back: the
  // Kernel holds the title focus until the trap is released (06 §26, ADR-0032).
  const openedAt = useRef(pathname);
  useEffect(() => {
    if (open && pathname !== openedAt.current) {
      switcherSession?.select();
      setSwitcherOpen(false);
    }
  }, [open, pathname, switcherSession, setSwitcherOpen]);

  const spaceIcon = (homeMenuId: string) => registry.groupById(registry.menuById(homeMenuId).group).icon;
  // A route space the user cannot enter is not "current": the sidebar falls back to an accessible space, so the rail names no system (06 §9.1, #1314).
  const currentSpace = routeSpace !== null && accessibleSpaces.some(space => space.id === routeSpace.id) ? routeSpace : null;
  const label = currentSpace === null ? t('switcherTitle') : t('switcherCurrent', { space: tx(currentSpace.label) });
  const TriggerIcon = currentSpace === null ? LayoutGrid : spaceIcon(currentSpace.homeMenuId);

  const onOpenChange = (next: boolean) => {
    if (next) { pendingMove.current = null; openedAt.current = pathname; }
    setSwitcherOpen(next);
  };
  const close = (move: (() => void) | null) => {
    pendingMove.current = move && switcherSession ? { move, session: switcherSession } : null;
    setSwitcherOpen(false);
  };
  /** Opens a menu once the popover is gone. The button has focus unless the pick leads it elsewhere. */
  const go = (picked: Omit<MenuPick, 'via'>) => {
    close(forPerson(() => { triggerRef.current?.focus({ preventScroll: true }); pick({ ...picked, via: 'switcher' }); }));
  };

  return <div className="flex h-[50px] w-full shrink-0 items-center justify-center">
    <Popover modal open={open} onOpenChange={onOpenChange}>
      <Tooltip><TooltipTrigger asChild><PopoverTrigger asChild>
        <button ref={triggerRef} type="button" aria-label={label} aria-haspopup="dialog" aria-expanded={open}
          className="grid size-10 place-items-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
          <span className="relative grid size-8 place-items-center rounded-md bg-accent-primary-soft text-accent-primary hover:bg-surface-row-hover">
            <TriggerIcon className="size-4" aria-hidden /><ChevronDown className="absolute bottom-0.5 right-0.5 size-2.5" aria-hidden />
          </span>
        </button>
      </PopoverTrigger></TooltipTrigger><TooltipContent side="right">{label}</TooltipContent></Tooltip>
      <PopoverContent ref={contentRef} side="right" align="start" padding="none" className="w-[520px]" aria-labelledby={titleId}
        onOpenAutoFocus={event => {
          event.preventDefault();
          switcherSession?.claim(owner.current);
          focusFirstTarget(contentRef.current);
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          const queued = pendingMove.current;
          pendingMove.current = null;
          if (!switcherSession) return;
          // Only this instance may release its rendered block; the Kernel then hands any arrival its title focus.
          switcherSession.release(owner.current);
          if (!switcherSession.isCurrent()) return;
          if (queued) {
            if (queued.session === switcherSession) queued.move();
            return;
          }
          if (switcherSession.isSelecting()) return;
          const active = document.activeElement;
          if (active && document.getElementById('platform-main')?.contains(active)) return;
          triggerRef.current?.focus({ preventScroll: true });
        }}>
        <SwitcherContent titleId={titleId} contentRef={contentRef} currentSpaceId={currentSpace?.id} close={close} go={go} />
      </PopoverContent>
    </Popover>
  </div>;
}

function SwitcherContent({ titleId, contentRef, currentSpaceId, close, go }: {
  titleId: string;
  contentRef: RefObject<HTMLDivElement | null>;
  currentSpaceId?: string;
  close: (move: (() => void) | null) => void;
  go: (picked: Omit<MenuPick, 'via'>) => void;
}) {
  const { visibleMenus, accessibleSpaces, spaceEntry, registry, linkTo, route, slots } = useHostPlatform();
  const { t, tx } = useI18n();
  const spaceIcon = (homeMenuId: string) => registry.groupById(registry.menuById(homeMenuId).group).icon;
  const cards = accessibleSpaces.flatMap(space => {
    const entry = spaceEntry(space.id);
    return entry === null ? [] : [{ space, entry }];
  });
  const platform = usePlatformMenu();
  const platformItems = platform.sections.flatMap(section => section.items);
  const planned = slots.plannedSpaces ?? [];
  return <>
    <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
      <h2 id={titleId} className="text-sm font-semibold">{t('switcherTitle')}</h2>
    </div>
    {platformItems.length > 0 && <nav aria-label={t('platformMenu')} className="border-b border-border-subtle px-4 py-3">
      <p className="mb-1.5 t-nav-group text-text-muted">{t('platformMenu')} <span className="font-normal">· {t('platformMenuShared')}</span></p>
      <ul className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">{platformItems.map((menu, at) => {
        // A platform menu item comes from the Registry, so its destination is registered.
        const href = linkTo(menu.id);
        return <li key={menu.id} className="flex items-center gap-1.5">
          {at > 0 && <span aria-hidden className="text-text-muted">·</span>}
          <MenuUnread menuId={menu.id}>{count => {
            const name = platform.labelOf(menu);
            const unread = count !== null && count > 0 ? count : 0;
            return <PlatformLink data-switcher-platform href={href} aria-current={route?.menu.id === menu.id ? 'page' : undefined} onClick={event => { if (!isPlainClick(event)) return; event.preventDefault(); go({ menuId: menu.id, href }); }}
              {...(unread > 0 ? { 'aria-label': t('unreadNamed', { label: name, count: unread }) } : {})}
              className="rounded-md px-1.5 py-0.5 text-text-secondary hover:bg-surface-row-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring aria-[current=page]:font-semibold aria-[current=page]:text-text-primary">
              {name}
              {unread > 0 && <span aria-hidden className="ml-1 rounded-pill bg-surface-row-selected px-1.5 t-badge text-text-secondary">{badgeCountText(unread)}</span>}
            </PlatformLink>;
          }}</MenuUnread>
        </li>;
      })}</ul>
    </nav>}
    <p className="px-4 pt-3 t-nav-group text-text-muted">{t('switcherSystemsHeading')}</p>
    <UndeclaredBoundary>{undeclared => {
      // Operator only (#2201): a space whose menus are all undeclared is a dimmed, non-navigable card in its Registry place among the real ones.
      const dimmed = undeclaredOnlySpaces(registry.spaces, accessibleSpaces, registry.groups, registry.menus, visibleMenus, undeclared);
      const order = new Map(registry.spaces.map((space, at) => [space.id, at]));
      const entries = [...cards.map(card => ({ space: card.space, entry: card.entry as typeof card.entry | null, permissions: null as string | null })), ...dimmed.map(({ space, permissions }) => ({ space, entry: null, permissions }))]
        .sort((x, y) => (order.get(x.space.id) ?? 0) - (order.get(y.space.id) ?? 0));
      return <><KeepFocusInside root={contentRef.current} token={entries.length} />{entries.length === 0
      ? <p data-switcher-empty tabIndex={-1} className="rounded-md px-4 py-6 text-center text-sm text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">{t('switcherEmpty')}</p>
      : <ul className="grid grid-cols-2 gap-2 p-3">{entries.map(({ space, entry, permissions }) => {
        const Icon = spaceIcon(space.homeMenuId);
        if (entry === null) {
          const name = t('undeclaredMenuNamed', { label: tx(space.label), permission: permissions ?? '' });
          return <li key={space.id}>
            <div role="button" tabIndex={0} aria-disabled="true" aria-label={name} data-switcher-undeclared={space.id} className={cn(CARD, 'cursor-default border-border-subtle text-text-muted hover:bg-transparent')}>
              <Icon className="mt-0.5 size-4 shrink-0 text-text-disabled" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{tx(space.label)}</span>
                {space.subtitle && <span className="block truncate text-caption">{tx(space.subtitle)}</span>}
              </span>
              <span aria-hidden className="shrink-0 t-badge">{t('undeclaredMenu')}</span>
            </div>
          </li>;
        }
        const current = currentSpaceId === space.id;
        const menuName = tx(registry.menuById(entry.menuId).label);
        return <li key={space.id}>
          <button type="button" {...(current ? { 'data-switcher-current': true, 'aria-current': 'true' as const } : {})} data-switcher-card
            onClick={() => { if (current) close(null); else go({ menuId: entry.menuId, href: entry.href, recorded: entry.recorded }); }}
            className={cn(CARD, current ? 'border-accent-primary bg-accent-primary-soft' : 'border-border-subtle')}>
            <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{tx(space.label)}</span>
              {space.subtitle && <span className="block truncate text-caption text-text-muted">{tx(space.subtitle)}</span>}
              <span className="block truncate text-caption text-text-muted">{entry.resumed ? t('switcherResume', { menu: menuName }) : t('switcherStart', { menu: menuName })}</span>
            </span>
            {current && <span className="flex items-center gap-0.5 t-badge text-accent-primary"><Check className="size-3" aria-hidden />{t('switcherCurrentBadge')}</span>}
          </button>
        </li>;
      })}</ul>}</>;
    }}</UndeclaredBoundary>
    {planned.length > 0 && <div className="border-t border-border-subtle p-3">
      <p className="mb-2 t-nav-group text-text-muted">{t('switcherPlannedHeading')}</p>
      <ul className="grid grid-cols-2 gap-2">{planned.map(item => {
        const Icon = item.icon;
        return <li key={item.id}>
          <button type="button" data-switcher-planned aria-disabled="true" className={cn(CARD, 'cursor-default border-border-subtle text-text-muted')}>
            <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{tx(item.label)}</span>
              {item.subtitle && <span className="block truncate text-caption">{tx(item.subtitle)}</span>}
              <span className="block truncate text-caption">{t('switcherPlannedBody')}</span>
            </span>
          </button>
        </li>;
      })}</ul>
    </div>}
  </>;
}
