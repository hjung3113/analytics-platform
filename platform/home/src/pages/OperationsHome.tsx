import { useMessages, type HomeTodoSlot, type HomeTodoState, type MenuEntry, type PageProps, PlatformLink, useI18n, useMenuQuery, usePlatform, useRecentLinks } from '@ap/kernel';
import { HOME_MESSAGES } from '../messages';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { Clock3, Megaphone, Star, X } from 'lucide-react';
import { groupHomeSpaces, type HomeLauncherGroup, type HomeLauncherSpaceNames } from '../launcher-groups';
import { noticesEndpoint } from '../endpoints';
import { dismissNotice, useDismissedNotices } from './dismissed-notices';
import { Panel, PlatformPage, QueryView } from '@ap/components';
import { Button, cn, InfoTip, SkeletonRows, useFocusHome, useRowRemoval } from '@ap/ui';

/** Platform home (ADR-0102, 15 §3.1): personal work, system rows and notices. */
const NO_LAUNCHER_GROUPS: readonly HomeLauncherGroup[] = [];
const NO_SPACE_NAMES: HomeLauncherSpaceNames = {};
const rowFocus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring';
const personalRow = 'flex min-h-9 items-center gap-2.5 rounded-md px-1 hover:bg-surface-sunken';
const personalLink = cn('flex min-h-9 min-w-0 items-center gap-2.5 rounded-md py-1 text-sm font-medium', rowFocus);

export default function OperationsHome({ launcherGroups = NO_LAUNCHER_GROUPS, spaceNames = NO_SPACE_NAMES }: Partial<PageProps> & { launcherGroups?: readonly HomeLauncherGroup[]; spaceNames?: HomeLauncherSpaceNames } = {}) {
  const m = useMessages(HOME_MESSAGES);
  const { favorites, toggleFavorite, linkTo, global, registry, accessibleSpaces, canOpen, resolveLink, spaceEntry, homeTodo } = usePlatform();
  const recent = useRecentLinks();
  const { t, tx } = useI18n();

  const dismissed = useDismissedNotices();
  const systemsRef = useRef<HTMLElement>(null);
  const notices = useMenuQuery(noticesEndpoint, { targetScopeId: global.scopeId });
  const voc = resolveLink('voc');
  const noticesLink = resolveLink('notices');
  const permissionRequests = resolveLink('permission-requests');
  const homeId = registry.platformHome?.id;
  // The operations console is one row for F-only, C-only and both holders: its description names the sections this viewer can open (#1099c), never the ones another grant would add.
  const consoleSections = (spaceKey: string) => registry.groups
    .filter(group => group.space === spaceKey && registry.menus.some(menu => menu.group === group.id && !menu.navHidden && canOpen(menu.id)))
    .map(group => tx(group.label));

  const favoriteMenus = favorites.map(id => registry.menus.find(menu => menu.id === id)).filter((menu): menu is MenuEntry => !!menu && canOpen(menu.id));
  const recentRows = recent.filter(row => row.menu.id !== homeId).slice(0, 5);
  const ago = (at: number) => {
    const mins = Math.max(0, Math.round((Date.now() - at) / 60000));
    return mins < 1 ? m('operationsHomeJustNow') : mins < 60 ? m('operationsHomeMAgo', { mins }) : m('operationsHomeHAgo', { mins60: Math.round(mins / 60) });
  };
  const affiliation = (menu: MenuEntry) => {
    const space = registry.spaceOf(menu);
    return space ? tx(space.label) : m('operationsHomePlatform');
  };

  // 06 §26 (#398): only a remove button that had the focus hands it over; the header star removes rows without disappearing itself.
  const removal = useRowRemoval(systemsRef);

  const launcherSections = groupHomeSpaces(launcherGroups, accessibleSpaces);
  const noticeRows = notices.response?.outcome === 'ok' ? notices.response.data : undefined;
  if (noticeRows === null) throw new Error('Successful home notice list requires data');

  const compactEntry = (space: typeof accessibleSpaces[number]) => {
    const entry = spaceEntry(space.id);
    if (!entry) return null;
    const Icon = registry.menus.find(menu => menu.id === space.homeMenuId)?.icon;
    const resumeMenu = entry.resumed ? registry.menus.find(menu => menu.id === entry.menuId) : undefined;
    const name = tx(spaceNames[space.id] ?? space.label);
    const subtitle = space.subtitle && canOpen(space.homeMenuId) ? tx(space.subtitle) : undefined;
    const screenName = subtitle && subtitle !== name ? subtitle : undefined;
    const description = space.id === 'operations' ? consoleSections(space.id).join(' · ') : tx(space.description);
    return <li key={space.id} data-list-row className="min-w-0 rounded-md hover:bg-surface-sunken">
      <PlatformLink href={entry.href} className={cn('flex min-h-9 items-start gap-2.5 rounded-md px-2 py-2', rowFocus)}>
        {Icon && <Icon className="size-4 shrink-0 self-center row-meta" aria-hidden />}
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <span className="break-keep wrap-anywhere text-sm font-semibold">{name}</span>
          {screenName && <span className="break-keep wrap-anywhere text-xs text-text-secondary">{screenName}</span>}
          <span title={description} className="min-w-0 grow basis-24 truncate text-xs row-meta">{description}</span>
          {resumeMenu && <span className="ml-auto break-keep wrap-anywhere text-xs text-text-secondary">{m('operationsHomeContinue', { label: tx(resumeMenu.label) })}</span>}
        </span>
      </PlatformLink>
    </li>;
  };

  return <PlatformPage secondaryActions={voc.allowed ? <PlatformLink href={voc.href} className="text-xs font-medium text-accent-primary hover:underline">{m('operationsHomeVOC')}</PlatformLink> : undefined}>
    {/* The first row follows body width, including when a detail slot narrows it. */}
    <div className="@container space-y-3">
      <div className="grid items-stretch gap-3 has-[>[data-home-work=shown]]:has-[>[data-home-personal]]:@xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {homeTodo && homeTodo.sources.length > 0 && <HomeWork sources={homeTodo.sources} />}
        {(recentRows.length > 0 || favoriteMenus.length > 0) && <div data-home-personal className="flex min-w-0 flex-col gap-3">
          {recentRows.length > 0 && <Panel
            title={<span className="inline-flex items-center gap-2"><Clock3 className="size-4 text-text-secondary" aria-hidden />{t('recent')}</span>}
            actions={<InfoTip className="-my-0.5" label={m('operationsHomeRecentHelp')}>{m('operationsHomeRecentCurrentFilters')}</InfoTip>}
            className={cn('min-w-0', favoriteMenus.length === 0 && 'flex-1')}
            bodyClassName="px-3 pb-3"
          >
            <ul>{recentRows.map(row => <li key={row.menu.id} data-list-row className={personalRow}>
                <PlatformLink href={row.href} className={personalLink}>
                  <row.menu.icon className="size-4 shrink-0 row-meta" aria-hidden />
                  <span className="break-keep wrap-anywhere">{tx(row.menu.label)}</span>
                </PlatformLink>
                <span className="shrink-99 truncate text-xs row-meta">{affiliation(row.menu)}</span>
                <span className="ml-auto shrink-0 pr-1 text-xs tabular-nums row-meta">{ago(row.at)}</span>
              </li>)}</ul>
          </Panel>}

          {favoriteMenus.length > 0 && <Panel
            title={<span className="inline-flex items-center gap-2"><Star className="size-4 text-accent-warn" aria-hidden />{t('favorites')}</span>}
            actions={<InfoTip className="-my-0.5" label={m('operationsHomeFavoritesHelp')}>{m('operationsHomeOpensTheScreenSDefaultViewWithYour')}</InfoTip>}
            className="min-w-0"
            bodyClassName="px-3 pb-3"
          >
            <ul>{favoriteMenus.map(menu => <li key={menu.id} data-list-row className={personalRow}>
                <PlatformLink href={linkTo(menu.id, { page: Object.fromEntries((registry.carrySetOf(menu)?.pageKeys ?? []).map(key => [key, null])) })} className={personalLink}>
                  <menu.icon className="size-4 shrink-0 row-meta" aria-hidden />
                  <span className="break-keep wrap-anywhere">{tx(menu.label)}</span>
                </PlatformLink>
                <span className="shrink-99 truncate text-xs row-meta">{affiliation(menu)}</span>
                <Button type="button" variant="ghost" size="icon-sm" className="ml-auto shrink-0" aria-label={t('removeFavorite')} title={t('removeFavorite')}
                  ref={removal.control(menu.id)} onClick={() => toggleFavorite(menu.id)}><X className="size-3.5" aria-hidden /></Button>
              </li>)}</ul>
          </Panel>}
        </div>}
      </div>

      <section ref={systemsRef} tabIndex={-1} aria-label={m('operationsHomeWorkSystems')} className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
        {accessibleSpaces.length === 0
          ? <div className="rounded-lg border border-border-subtle bg-surface-card elevation-panel p-4">
              <h2 className="t-section-title">{m('operationsHomeNoWorkSystemsAreAvailable')}</h2>
              {permissionRequests.allowed
                ? <>
                    <p className="mt-1 text-sm text-text-secondary">{m('operationsHomeWorkSystemAccessIsGrantedByA')}</p>
                    <Button asChild size="sm" className="mt-3"><PlatformLink href={permissionRequests.href}>{m('operationsHomeRequestAccess')}</PlatformLink></Button>
                  </>
                : <p className="mt-1 text-sm text-text-secondary">{m('operationsHomeAskAPlatformAdministratorForAccessTo')}</p>}
            </div>
          : <Panel bodyClassName="p-0">
              {launcherSections.map((group, index) => <section key={index}
                className={cn('grid gap-2 border-border-subtle p-2 not-first:border-t', launcherGroups.length > 0 && '@xl:grid-cols-[7rem_minmax(0,1fr)]')}>
                {launcherGroups.length > 0 && <h2 className="p-2 t-card-title">{tx(group.label)}</h2>}
                <ul className="grid min-w-0 gap-x-3 @3xl:grid-cols-2">{group.spaces.map(compactEntry)}</ul>
              </section>)}
            </Panel>}
      </section>

      <section aria-label={m('operationsHomeNotices')} className="space-y-2">
        {noticesLink.allowed && <PlatformLink href={noticesLink.href} className="inline-flex items-center gap-1 text-xs font-medium text-accent-primary hover:underline">{m('operationsHomeNoticeList')}</PlatformLink>}
        {noticeRows?.filter(notice => !dismissed.includes(notice.id)).map(notice =>
          <div key={notice.id} role="status" className="flex items-start gap-3 rounded-md border border-accent-primary/30 bg-accent-primary-soft px-4 py-2.5 text-sm">
            <Megaphone className="mt-0.5 size-4 shrink-0 text-accent-primary" aria-hidden />
            <span className="flex-1"><span className="t-mono mr-2 text-tiny text-text-muted">{notice.id}</span>{tx(notice.title)}</span>
            <button type="button" aria-label={m('operationsHomeDismissForThisVisit')} className="grid size-6 place-items-center rounded-xs text-text-muted hover:bg-surface-card"
              onClick={() => dismissNotice(notice.id)}><X className="size-3.5" aria-hidden /></button>
          </div>)}
        {notices.response && notices.response.outcome !== 'ok' && <QueryView widgetName={m('operationsHomeNotices2')} hideWidgetName query={notices} emptyText={m('operationsHomeNoNotices')} compact>{() => null}</QueryView>}
      </section>
    </div>
  </PlatformPage>;
}

export function summarizeHomeTodoState(states: readonly HomeTodoState[], settled: boolean) {
  const allNone = states.length === 0 || states.every(state => state === 'none');
  const anyReading = states.some(state => state === 'reading');
  const anyShown = states.some(state => state === 'shown');
  const showEmpty = states.some(state => state === 'empty') && states.every(state => state === 'empty' || state === 'none');
  const showSkeleton = !settled && anyReading && !anyShown;
  const showCheckingEmpty = settled && anyReading && !anyShown && !showEmpty && !allNone;
  return { allNone, anyReading, anyShown, showEmpty, showSkeleton, showCheckingEmpty };
}

type Publication = {
  Todo: HomeTodoSlot['sources'][number]['Todo'];
  mount: object;
  word: HomeTodoState;
};

function SourceSlot({
  id,
  Todo,
  onReport,
  onUnmount,
}: {
  id: string;
  Todo: HomeTodoSlot['sources'][number]['Todo'];
  onReport: (id: string, publication: Publication) => void;
  onUnmount: (id: string, mount: object) => void;
}) {
  const [publication, setPublication] = useState<Publication>(() => ({ Todo, mount: {}, word: 'reading' }));
  if (publication.Todo !== Todo) setPublication({ Todo, mount: {}, word: 'reading' });
  const { mount } = publication;
  // A publisher writes to its own mount. Only the slot's committed state can reach Home.
  const onState = useCallback((word: HomeTodoState) => {
    setPublication(current => current.mount === mount && current.word !== word ? { ...current, word } : current);
  }, [mount]);
  useLayoutEffect(() => () => onUnmount(id, mount), [id, mount, onUnmount]);
  useLayoutEffect(() => { onReport(id, publication); }, [id, onReport, publication]);
  return <Todo onState={onState} />;
}

function HomeWork({ sources }: { sources: HomeTodoSlot['sources'] }) {
  const m = useMessages(HOME_MESSAGES);
  const titleId = useId();
  // The panel outlives every row and button the publishers draw, so it keeps the focus of one that leaves.
  const focusHome = useFocusHome<HTMLElement>();
  const [states, setStates] = useState<ReadonlyMap<string, Publication>>(() => new Map());
  const [settled, setSettled] = useState(false);

  const onReport = useCallback((id: string, publication: Publication) => {
    setStates(prev => prev.get(id) === publication ? prev : new Map(prev).set(id, publication));
  }, []);
  const onUnmount = useCallback((id: string, mount: object) => {
    setStates(prev => {
      if (prev.get(id)?.mount !== mount) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const summary = summarizeHomeTodoState(sources.map(source => {
    const publication = states.get(source.id);
    return publication?.Todo === source.Todo ? publication.word : 'reading';
  }), settled);
  if (!summary.anyReading && !settled) setSettled(true);

  return (
    <div data-home-work={summary.allNone ? 'hidden' : 'shown'} hidden={summary.allNone} className="min-w-0">
      <Panel id={titleId} title={m('operationsHomeTodo')}
        className="h-full min-w-0 overflow-hidden" bodyClassName="p-0" {...focusHome}>
        <div role="status" aria-live="polite" className="sr-only">{!summary.allNone && summary.anyReading && m('operationsHomeTodoLoading')}</div>
        <div aria-busy={(!summary.allNone && summary.anyReading) || undefined} className="divide-y divide-border-subtle">
          {sources.map(source => (
            <SourceSlot key={source.id} id={source.id} Todo={source.Todo} onReport={onReport} onUnmount={onUnmount} />
          ))}
          {summary.showSkeleton && <div className="space-y-2 px-4 py-3"><SkeletonRows count={2} size="compact" /></div>}
          {(summary.showEmpty || summary.showCheckingEmpty) && (
            <p className="px-4 py-3 text-sm text-text-secondary">
              {m(summary.showEmpty ? 'operationsHomeTodoEmpty' : 'operationsHomeTodoLoading')}
            </p>
          )}
        </div>
      </Panel>
    </div>
  );
}
