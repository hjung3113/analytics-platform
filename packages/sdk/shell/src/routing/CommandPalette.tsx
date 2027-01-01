import { CornerDownLeft, Search, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type MenuEntry, useI18n, useMessages, useRecentVisits } from '@ap/kernel';
import { isImplementedMenu, useHostPlatform, useLeaveRequest, useOverlayState } from '@ap/kernel/host';
import type { Text } from '@ap/contracts';
import { usePlatformMenu } from '../frame/platformMenu';
import { useMenuPick } from '../tabs/menuPick';
import { SHELL_MESSAGES } from '../messages';
import { isNearMiss, MATCH_NAME, matchRank, queryWords, type PaletteTarget } from './paletteMatch';
import { cn, Dialog, DialogClose, DialogContent, DialogTitle, useImeEnterGuard } from '@ap/ui';

/** §10: menu navigation is the palette's base responsibility; entity search/action commands are Deferred. */
export function CommandPalette() {
  const { setPaletteOpen, menusInSpace, accessibleSpaces, linkTo, registry } = useHostPlatform();
  const { paletteOpen, paletteSession } = useOverlayState();
  const leaveRequest = useLeaveRequest();
  const { pick, setNextInNewTab } = useMenuPick();
  const recent = useRecentVisits();
  const { t, tx, text } = useI18n();
  const m = useMessages(SHELL_MESSAGES);
  const [q, setQ] = useState('');
  const ime = useImeEnterGuard();
  const [active, setActive] = useState(0);
  const [failedSelection, setFailedSelection] = useState(false);
  const platformLabel = text('palettePlatform');
  const plannedLabel = SHELL_MESSAGES.palettePlanned;
  const platformMenus = usePlatformMenu().sections.flatMap(section => section.items);
  const paletteOwner = useRef(Symbol('CommandPalette'));
  const disposalTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const owner = paletteOwner.current;
    clearTimeout(disposalTimer.current);
    return () => {
      // Component disposal may happen while Provider still considers the palette open.
      // Defer until FocusScope's passive cleanup has removed its trap listeners.
      if (paletteSession) disposalTimer.current = setTimeout(() => paletteSession.release(owner), 0);
    };
  }, [paletteSession]);


  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!leaveRequest) setPaletteOpen(!paletteOpen); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paletteOpen, setPaletteOpen, leaveRequest]);
  useEffect(() => { if (paletteOpen) { setQ(''); setActive(0); } }, [paletteOpen]);
  const openSession = useRef<typeof paletteSession>(null);
  useLayoutEffect(() => { openSession.current = paletteOpen ? paletteSession : null; }, [paletteOpen, paletteSession]);
  // «새 탭» opens the palette for one pick.
  useEffect(() => { if (!paletteOpen) setNextInNewTab?.(false); }, [paletteOpen, setNextInNewTab]);

  // A false navigate can also mean the current URL (no request); retain the old close behavior there.
  useEffect(() => {
    if (!failedSelection) return;
    setFailedSelection(false);
    if (!leaveRequest) setPaletteOpen(false);
  }, [failedSelection, leaveRequest, setPaletteOpen]);

  const { sections, suggested } = useMemo(() => {
    const recentRank = (id: string) => { const i = recent.findIndex(r => r.menuId === id); return i < 0 ? 99 : i; };
    const words = queryWords(q);
    const searching = words.length > 0;
    const targetOf = (m: MenuEntry, names: readonly string[]): PaletteTarget => {
      const group = registry.groupById(m.group);
      return {
        names: [m.label.ko, m.label.en],
        keywords: [...(m.keywords?.ko ?? []), ...(m.keywords?.en ?? []), ...(m.searchAliases ?? [])],
        context: [...names, group.label.ko, group.label.en, m.description.ko, m.description.en,
          ...(m.paletteDescription ? [m.paletteDescription.ko, m.paletteDescription.en] : []),
          ...(!isImplementedMenu(m) ? [plannedLabel.ko, plannedLabel.en] : [])],
      };
    };
    const byRank = (a: { menu: MenuEntry; rank: number }, b: { menu: MenuEntry; rank: number }) =>
      a.rank - b.rank || recentRank(a.menu.id) - recentRank(b.menu.id);
    const collect = (pick: (m: MenuEntry, target: PaletteTarget) => number | null) => {
      const entries: { menu: MenuEntry; rank: number }[] = [];
      for (const space of accessibleSpaces) {
        for (const m of menusInSpace(space.id)) {
          if (m.navHidden) continue;
          const rank = pick(m, targetOf(m, [space.label.ko, space.label.en]));
          if (rank !== null) entries.push({ menu: m, rank });
        }
      }
      for (const m of platformMenus) {
        if (m.navHidden) continue;
        const rank = pick(m, targetOf(m, [platformLabel.ko, platformLabel.en]));
        if (rank !== null) entries.push({ menu: m, rank });
      }
      return entries;
    };
    const typedSections = (entries: { menu: MenuEntry; rank: number }[]) => {
      const implemented = entries.filter(({ menu }) => isImplementedMenu(menu)).sort(byRank).map(({ menu }) => menu);
      const planned = entries.filter(({ menu }) => !isImplementedMenu(menu)).sort(byRank).map(({ menu }) => menu);
      return [
        ...(implemented.length ? [{ key: 'search-results', label: null as Text | null, items: implemented }] : []),
        ...(planned.length ? [{ key: '@planned', label: plannedLabel as Text | null, items: planned }] : []),
      ];
    };
    if (!searching) {
      const bundles: { key: string; label: Text | null; entries: { menu: MenuEntry; rank: number }[] }[] = [];
      const groupEntries = (menus: readonly MenuEntry[]) => menus.filter(m => !m.navHidden)
        .map(menu => ({ menu, rank: MATCH_NAME }))
        .sort(byRank);
      for (const space of accessibleSpaces) {
        const entries = groupEntries(menusInSpace(space.id));
        if (entries.length) bundles.push({ key: space.id, label: space.label, entries });
      }
      const globals = groupEntries(platformMenus);
      if (globals.length) bundles.push({ key: 'platform', label: platformLabel, entries: globals });
      const planned = bundles.flatMap(bundle => bundle.entries.filter(({ menu }) => !isImplementedMenu(menu)));
      const implemented = bundles.map(bundle => ({ ...bundle, entries: bundle.entries.filter(({ menu }) => isImplementedMenu(menu)) })).filter(bundle => bundle.entries.length);
      if (planned.length) implemented.push({ key: '@planned', label: plannedLabel, entries: planned });
      return { sections: implemented.map(({ key, label, entries }) => ({ key, label, items: entries.map(({ menu }) => menu) })), suggested: false };
    }
    const found = collect((_m, target) => matchRank(words, target));
    if (found.length) return { sections: typedSections(found), suggested: false };
    // Nothing matched: offer menus one letter away from the query in the same typed ordering.
    const near = collect((_m, target) => isNearMiss(q, target) ? MATCH_NAME : null);
    return { sections: typedSections(near), suggested: near.length > 0 };
  }, [accessibleSpaces, menusInSpace, platformMenus, recent, q, registry, platformLabel, plannedLabel]);

  const items = sections.flatMap(section => section.items);
  const activeId = items[active]?.id;
  useEffect(() => {
    if (!activeId) return;
    document.getElementById(`palette-${activeId}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeId]);

  const go = (index: number) => {
    const m = items[index];
    if (!m) return;
    pick({ menuId: m.id, href: linkTo(m.id), via: 'palette' }, outcome => {
      // The answer can come after this search closed, and is not for a later one.
      if (openSession.current !== paletteSession) return;
      // A held move keeps the search and active option mounted beneath the confirmation.
      if (outcome === 'refused') { setFailedSelection(true); return; }
      if (outcome === 'arrives') paletteSession?.select();
      setPaletteOpen(false);
    });
  };

  let index = 0;
  return <Dialog open={paletteOpen} onOpenChange={setPaletteOpen}>
      <DialogContent scrim="palette" aria-describedby={undefined}
        className="top-[12vh] w-[min(640px,92vw)] max-w-none translate-y-0 gap-0 overflow-hidden p-0"
        onOpenAutoFocus={() => {
          paletteSession?.claim(paletteOwner.current);
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          if (!paletteSession) return;
          // Only this instance may release its rendered palette block.
          paletteSession.release(paletteOwner.current);
          if (!paletteSession.isCurrent()) return;
          if (paletteSession.isSelecting()) return;
          const { opener } = paletteSession;
          if (opener?.isConnected && opener !== document.body && !opener.closest('[inert]')) opener.focus({ preventScroll: true });
        }}>
        <DialogTitle className="sr-only">{t('goTo')}</DialogTitle>
        <div className="popup-search-inset relative overflow-hidden border-b border-border-subtle py-1.5">
          <Search className="pointer-events-none absolute left-[calc(var(--popup-search-padding)+0.625rem)] top-1/2 size-4 -translate-y-1/2 text-text-muted" aria-hidden />
          <input value={q} onChange={e => { setQ(e.target.value); setActive(0); }} placeholder={t('palettePlaceholder')} aria-label={t('paletteName')}
            role="combobox" aria-expanded aria-controls="palette-list" aria-activedescendant={items[active] ? `palette-${items[active].id}` : undefined}
            className="popup-search-field rounded-md pl-8 pr-10"
            onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
            onKeyDown={e => {
              if (ime.isComposingEnter(e)) return;
              if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(items.length - 1, a + 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(0, a - 1)); }
              if (e.key === 'Enter') { e.preventDefault(); go(active); }
            }} />
          <DialogClose asChild>
            <button type="button" className="forced-focus-outline absolute right-[calc(var(--popup-search-padding)+0.25rem)] top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-inset-md text-text-muted transition-colors hover:bg-surface-row-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring disabled:pointer-events-none">
              <X className="size-4" aria-hidden="true" />
              <span className="sr-only">{t('close')}</span>
            </button>
          </DialogClose>
        </div>
        <ul id="palette-list" role="listbox" className="popup-search-inset max-h-[50vh] overflow-auto py-1.5">
          {items.length === 0 && <li className="px-3 py-6 text-center text-sm text-text-muted">{t('paletteEmpty')}</li>}
          {suggested && <li role="presentation" className="px-3 pb-1 pt-2 text-sm text-text-muted">{t('paletteDidYouMean')}</li>}
          {sections.map(section => {
            const headingId = `palette-heading-${section.key}`;
            return <li key={section.key} role="presentation">
              {section.label && <p id={headingId} role="presentation" className="px-3 pb-1 pt-2 t-nav-group text-text-muted">{tx(section.label)}</p>}
              <ul role="group" aria-labelledby={section.label ? headingId : undefined}>
                {section.items.map(m => {
                  const i = index++;
                  const Icon = m.icon;
                  const description = tx(m.paletteDescription ?? m.description);
                  // <system> › <section> › <menu> (15 §3.2); a name repeated right after itself is written once.
                  const base = [tx(registry.spaceOf(m)?.label ?? platformLabel), tx(registry.groupById(m.group).label), tx(m.label)].filter((name, at, names) => at === 0 || name !== names[at - 1]).join(' › ');
                  return <li key={m.id} id={`palette-${m.id}`} role="option" aria-selected={i === active} data-list-row data-selected={i === active ? '' : undefined} onMouseEnter={() => setActive(i)} onClick={() => go(i)}
                    className={cn('flex cursor-pointer items-center gap-3 rounded-md px-3 py-2', i === active && 'bg-accent-primary-soft forced-active-outline')}>
                    <Icon className="size-4 text-text-muted" aria-hidden />
                    <span className="min-w-0 flex-1 break-keep">
                      <span className="block text-sm font-medium">{tx(m.label)}</span>
                      {description && <span className="block truncate text-tiny text-text-secondary" title={description}>{description}</span>}
                      <span className={cn('block text-tiny row-meta', i === active && 'text-text-secondary')}>{!isImplementedMenu(m) ? `${base} · ${t('planned')}` : base}</span>
                    </span>
                    {i === active && <CornerDownLeft className="size-3.5 text-text-muted" aria-hidden />}
                  </li>;
                })}
              </ul>
            </li>;
          })}
        </ul>
        <p className="border-t border-border-subtle bg-surface-sunken px-4 py-2 text-tiny text-text-secondary">{t('paletteHint')} · {m('palettePreserveContext')}</p>
      </DialogContent>
  </Dialog>;
}
