import { useMessages, type HomeTodoRead, type HomeTodoSource, type MenuEntry, type PageProps, PlatformLink, useI18n, useMenuQuery, usePlatform, useRecentLinks } from '@ap/kernel';
import { HOME_MESSAGES } from '../messages';
import { Fragment, type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import { Clock3, Megaphone, Star, X } from 'lucide-react';
import { groupHomeSpaces, type HomeLauncherGroup, type HomeLauncherSpaceNames } from '../launcher-groups';
import { noticesEndpoint } from '../endpoints';
import { dismissNotice, useDismissedNotices } from './dismissed-notices';
import { Panel, PlatformPage, QueryView } from '@ap/components';
import { Button, canTakeFocus, cn, InfoTip, isFocusUnclaimed, SkeletonRows, useRowRemoval } from '@ap/ui';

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
      <div className="grid items-stretch gap-3 has-[>[data-home-work]:not(:empty)]:has-[>[data-home-personal]]:@xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {homeTodo && <div data-home-work className="min-w-0 empty:hidden">
          <homeTodo.Todo render={sources => <HomeWork sources={sources} />} />
        </div>}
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

type RetryAttempt = {
  pending: ReadonlySet<string>;
  seenReading: ReadonlySet<string>;
};

function readKey(sourceId: string, readId: string): string {
  return `${sourceId}\0${readId}`;
}

function reconcileRetryAttempt(attempt: RetryAttempt | null, sources: readonly HomeTodoSource[]): RetryAttempt | null {
  if (attempt === null) return null;
  const stateByKey = new Map<string, HomeTodoRead['state']>();
  for (const source of sources) {
    for (const read of source.reads) {
      stateByKey.set(readKey(source.id, read.id), read.state);
    }
  }
  let changed = false;
  const pending = new Set<string>();
  const seenReading = new Set<string>();
  for (const key of attempt.pending) {
    const state = stateByKey.get(key);
    if (state === undefined || state === 'ready' || state === 'refused') {
      changed = true;
      continue;
    }
    if (state === 'reading') {
      pending.add(key);
      seenReading.add(key);
      if (!attempt.seenReading.has(key)) changed = true;
      continue;
    }
    if (attempt.seenReading.has(key)) {
      changed = true;
      continue;
    }
    pending.add(key);
  }
  if (pending.size === 0) return null;
  return changed ? { pending, seenReading } : attempt;
}

export type HomeTodoSummary = {
  rows: readonly ReactNode[];
  loading: boolean;
  refused: boolean;
  hasFailure: boolean;
  retryAvailable: boolean;
  busy: boolean;
  empty: boolean;
  messages: readonly string[];
  retryReads: readonly { key: string; retry: () => void }[];
  retry: () => void;
};

/** One rule: Home alone derives every visible state from the list of source values. */
export function summarizeHomeTodo(sources: readonly HomeTodoSource[]): HomeTodoSummary {
  const rows = sources.flatMap(source => source.rows);
  const reads = sources.flatMap(source => source.reads);
  const failed = reads.filter((read): read is Extract<HomeTodoRead, { state: 'failed' }> => read.state === 'failed');
  const retryReads = sources.flatMap(source =>
    source.reads.flatMap(read =>
      read.state === 'failed' && read.retry !== undefined ? [{ key: readKey(source.id, read.id), retry: read.retry }] : [],
    ),
  );
  const loading = reads.some(read => read.state === 'reading');
  const refused = reads.some(read => read.state === 'refused');
  const messages = [...new Set(failed.map(read => read.message))];
  const empty = sources.length > 0 && rows.length === 0 && reads.every(read => read.state === 'ready');
  const retry = () => { for (const entry of retryReads) entry.retry(); };
  return { rows, loading, refused, hasFailure: failed.length > 0, retryAvailable: retryReads.length > 0, busy: loading, empty, messages, retryReads, retry };
}

const FOCUSABLE_ITEM = 'a[href], button:not(:disabled)';

/**
 * One focus owner for the composed task list: departing focused rows or retry hand focus to next, else previous, else panel.
 * `useRowRemoval` requires refs on each row's control/target, which Home cannot attach to opaque `ReactNode` rows from external publishers.
 */
function useHomeTodoFocus(panelRef: React.RefObject<HTMLElement | null>) {
  const focusedRef = useRef<HTMLElement | null>(null);
  const previousRef = useRef<HTMLElement[]>([]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      focusedRef.current = target instanceof HTMLElement && panel.contains(target) ? target : null;
    };
    const onFocusOut = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (event.relatedTarget !== null || target.isConnected) {
        if (focusedRef.current === target) focusedRef.current = null;
      }
    };
    panel.addEventListener('focusin', onFocusIn);
    panel.addEventListener('focusout', onFocusOut);
    return () => {
      panel.removeEventListener('focusin', onFocusIn);
      panel.removeEventListener('focusout', onFocusOut);
    };
  }, [panelRef]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) {
      previousRef.current = [];
      focusedRef.current = null;
      return;
    }
    const current = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE_ITEM)];
    const previous = previousRef.current;
    const focused = focusedRef.current;
    if (focused && !focused.isConnected) {
      focusedRef.current = null;
      if (isFocusUnclaimed(panel.ownerDocument)) {
        const index = previous.indexOf(focused);
        const above = index >= 0 ? previous.slice(0, index).reverse().find(el => el.isConnected) : undefined;
        const at = above ? current.indexOf(above) + 1 : 0;
        const neighbours = [...current.slice(at), ...current.slice(0, at).reverse()];
        const next = neighbours.find(canTakeFocus) ?? (canTakeFocus(panel) ? panel : null);
        next?.focus();
      }
    }
    previousRef.current = current;
  });
}

function HomeWork({ sources }: { sources: readonly HomeTodoSource[] }) {
  if (sources.length === 0) return null;
  return <HomeWorkPanel sources={sources} />;
}

function HomeWorkPanel({ sources }: { sources: readonly HomeTodoSource[] }) {
  const m = useMessages(HOME_MESSAGES);
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  useHomeTodoFocus(panelRef);
  const summary = summarizeHomeTodo(sources);
  const [attempt, setAttempt] = useState<RetryAttempt | null>(null);
  const activeAttempt = reconcileRetryAttempt(attempt, sources);
  if (activeAttempt !== attempt) setAttempt(activeAttempt);
  const retrying = activeAttempt !== null;
  const busy = summary.busy || retrying;
  const showRetry = summary.retryAvailable || retrying;
  // After the first full answer a re-read keeps every line in place: rows stay, and an empty list says it is being checked on the same line.
  const [settled, setSettled] = useState(false);
  if (!summary.loading && !settled) setSettled(true);
  const checkingEmpty = settled && summary.loading && summary.rows.length === 0 && !summary.hasFailure && !summary.refused && !retrying;
  return <Panel id={titleId} ref={panelRef} tabIndex={-1} title={m('operationsHomeTodo')}
    className="h-full min-w-0 overflow-hidden" bodyClassName="p-0">
    <div role="status" aria-live="polite" className="sr-only">{busy && m('operationsHomeTodoLoading')}</div>
    <div aria-busy={busy || undefined}>
      {summary.rows.length > 0 && <ul className="divide-y divide-border-subtle">
        {sources.map(source => <Fragment key={source.id}>{source.rows}</Fragment>)}
      </ul>}
      {(summary.hasFailure || retrying) && <div role={summary.hasFailure ? 'alert' : undefined} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        {summary.hasFailure && <div className="space-y-1 text-sm text-text-secondary">{summary.messages.map(message => <p key={message}>{message}</p>)}</div>}
        {showRetry && <Button type="button" size="sm" variant="secondary"
          aria-busy={retrying || undefined}
          aria-disabled={retrying || undefined}
          className="aria-disabled:opacity-50"
          onClick={() => {
            if (retrying) return;
            setAttempt({ pending: new Set(summary.retryReads.map(entry => entry.key)), seenReading: new Set() });
            summary.retry();
          }}>{m('operationsHomeTodoRetry')}</Button>}
      </div>}
      {summary.refused && <p className="px-4 py-3 text-sm text-text-secondary">{m('operationsHomeTodoRefused')}</p>}
      {summary.loading && !settled && <div className="space-y-2 px-4 py-3"><SkeletonRows count={2} size="compact" /></div>}
      {(summary.empty || checkingEmpty) &&
        <p className="px-4 py-3 text-sm text-text-secondary">{m(summary.empty ? 'operationsHomeTodoEmpty' : 'operationsHomeTodoLoading')}</p>}
    </div>
  </Panel>;
}
