import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, ChevronDown, ChevronRight, Users, type LucideIcon } from 'lucide-react';
import type { MenuView } from '@ap/contracts';
import { PlatformLink, useActorLabels, useI18n, useMessages } from '@ap/kernel';
import { useHostPlatformSelector, useMyMenus, useMyMenuSelectionChange } from '@ap/kernel/host';
import { Button, cn, navRowVariants, useIsTruncated, isFocusUnclaimed } from '@ap/ui';
import { SHELL_MESSAGES } from '../messages';
import { useSavedViewPickWarning } from '../saved-view/useSavedViewPickWarning';
import { SIDEBAR_GROUP_TITLE } from './SidebarHierarchy';

const NO_VIEWS: readonly MenuView[] = [];

export function MyMenusSection() {
  const { store, session, revision, userId, scopeId, adapter, canOpen, reportShellError, toast } = useHostPlatformSelector(
    p => ({ store: p.savedViewStore, session: p.session, revision: p.revision, userId: p.user.id, scopeId: p.scope.scopeId,
      adapter: p.adapter, canOpen: p.canOpen, reportShellError: p.reportShellError, toast: p.toast }), 'shallow');
  const { revision: writes, open } = useMyMenus();
  const owner = useMemo(() => ({ store, session, revision, userId, scopeId, adapter, canOpen }), [store, session, revision, userId, scopeId, adapter, canOpen]);
  const reporter = useRef(reportShellError);
  useLayoutEffect(() => { reporter.current = reportShellError; }, [reportShellError]);
  const pickFailed = useSavedViewPickWarning(toast);
  const [result, setResult] = useState<{ owner: typeof owner; views: readonly MenuView[] }>();
  useEffect(() => {
    const { store, userId, canOpen } = owner;
    if (!store?.listMyMenus) return;
    const controller = new AbortController();
    const load = async () => {
      const entries = await store.listMyMenus?.(userId) ?? [];
      if (controller.signal.aborted) return;
      const views = entries.flatMap(({ view, capabilities }) => view.kind === 'menu-view' && capabilities.canView && canOpen(view.menuId) ? [view] : []);
      setResult({ owner, views });
    };
    void load().catch(error => {
      // Hide just this section if its list cannot be read.
      if (!controller.signal.aborted) {
        setResult(undefined);
        reporter.current(error);
      }
    });
    return () => controller.abort();
  }, [owner, writes]);

  const m = useMessages(SHELL_MESSAGES);
  const { tx } = useI18n();
  const views = result?.owner === owner ? result.views : NO_VIEWS;
  // Owners of shared views are labelled by the Kernel rule, as on every screen (looked-up name, else «이름 확인 불가»).
  const ownerLabel = useActorLabels(useMemo(() => [...new Set(views.map(view => view.ownerId).filter(id => id !== userId))], [views, userId]));
  const targets = useHostPlatformSelector(({ registry, route, resolveLink }) => views.map(view => {
    const menu = registry.menuById(view.menuId);
    const params = route?.menu.id === view.menuId ? route.params : undefined;
    // A view stores a menu ID; another parameterized path needs its own destination parameters.
    if (!params && menu.path.split('/').some(segment => segment.startsWith(':'))) return null;
    const target = resolveLink(view.menuId, { params });
    return target.allowed && target.href !== null ? { href: target.href, menu } : null;
  }), (a, b) => a.length === b.length && a.every((target, index) => target === b[index]
    || (target !== null && target.href === b[index]?.href && target.menu === b[index]?.menu)));
  const rows = views.flatMap((view, index) => {
    const target = targets[index];
    if (!target) return [];
    const owner = view.ownerId === userId ? undefined : ownerLabel(view.ownerId);
    return [{ view, owner, href: target.href, Icon: target.menu.icon, source: tx(target.menu.label) }];
  });
  if (!open || rows.length === 0) return null;
  const owned = rows.filter(row => row.owner === undefined);
  const shared = rows.filter(row => row.owner !== undefined);
  return <section className="break-keep" data-my-menus aria-label={m('myMenus')}>
    <p className={cn(SIDEBAR_GROUP_TITLE, 'mt-3.5 flex items-center gap-1')}><Bookmark className="size-3" aria-hidden />{m('myMenus')}</p>
    <MyMenusGroup label={m('myMenusOwned')} count={owned.length}>
      {owned.map(row => <MyMenusRow key={row.view.id} {...row} open={open} onOutcome={pickFailed} />)}
    </MyMenusGroup>
    <MyMenusGroup label={m('myMenusShared')} count={shared.length}>
      {shared.map(row => <MyMenusRow key={row.view.id} {...row} open={open} onOutcome={pickFailed} />)}
    </MyMenusGroup>
  </section>;
}

type Row = {
  view: MenuView;
  owner?: string;
  href: string;
  Icon: LucideIcon;
  source: string;
  open: NonNullable<ReturnType<typeof useMyMenus>['open']>;
  onOutcome: ReturnType<typeof useSavedViewPickWarning>;
};

function MyMenusRow({ view, owner, href, Icon, source, open, onOutcome }: Row) {
  const m = useMessages(SHELL_MESSAGES);
  const noticeId = useId();
  const change = useMyMenuSelectionChange(view, href);
  const nameRef = useRef<HTMLSpanElement>(null);
  const sourceRef = useRef<HTMLSpanElement>(null);
  const nameClipped = useIsTruncated(nameRef);
  const sourceClipped = useIsTruncated(sourceRef);
  const name = [view.name, source, owner === undefined ? null : m('myMenusSharedBy', { owner })].filter(Boolean).join(' · ');
  return <li><PlatformLink href={href} aria-label={name} aria-describedby={change ? noticeId : undefined} title={nameClipped || sourceClipped ? name : undefined}
    className={cn(navRowVariants({ active: false }), 'h-auto py-1.5 items-start')}
    onClick={event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const row = event.currentTarget;
      open(view.menuId, view.id, href, {
        focusOrigin: () => { if (row.isConnected && row.ownerDocument.activeElement === row) row.focus(); },
        // Focus on the body is reclaimed only from the discard dialog this pick opened; any other body focus is the user's (#3249).
        focusOriginAfterDialog: () => {
          const { activeElement } = row.ownerDocument;
          if (row.isConnected && (activeElement === row || isFocusUnclaimed(row.ownerDocument))) row.focus();
        },
        onOutcome,
      });
    }}>
    <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
    <span className="min-w-0 flex-1"><span ref={nameRef} className="block truncate">{view.name}</span>
      <span ref={sourceRef} className="block truncate text-caption text-text-muted">{source}{owner === undefined ? '' : ` · ${owner}`}</span>
      {change && <span id={noticeId} className="block whitespace-normal t-caption text-text-secondary" aria-hidden="true">
        {m(change === 'clear' ? 'myMenusSelectionMayClear' : 'myMenusSelectionMayChange')}
      </span>}
    </span>
    {owner !== undefined && <Users className="mt-0.5 size-3.5 shrink-0 text-text-muted" aria-hidden />}
  </PlatformLink></li>;
}

function MyMenusGroup({ label, count, children }: { label: string; count: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  const Chevron = open ? ChevronDown : ChevronRight;
  // Nothing to expand: the count stays visible as plain text, aligned with the toggles (#3263).
  if (count === 0) return <p className="flex h-6 items-center gap-2 px-2 text-sm font-medium text-text-secondary">
    <span className="size-3 shrink-0" aria-hidden />{label}<span className="ml-auto text-text-muted">{count}</span>
  </p>;
  return <div role="group" aria-label={label}>
    <Button type="button" variant="navigation" size="toolbar" aria-expanded={open} onClick={() => setOpen(value => !value)}
      className="h-6 w-full justify-start whitespace-normal break-keep">
      <Chevron className="size-3" aria-hidden />{label}{' '}<span className="ml-auto text-text-muted">{count}</span>
    </Button>
    {open && <ul className="space-y-0.5">{children}</ul>}
  </div>;
}
