import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Bookmark, X } from 'lucide-react';
import { QueryClientProvider, useMutation, useQuery } from '@tanstack/react-query';
import { useMessages, usePlatform } from '@ap/kernel';
import { captureApiSession, fromConfirmed, useQueryReadResult, type Decided, mapUnknownError, createSavedView, deleteSavedView, fetchSavedViews, isVocTabAllowedForView, type SavedView, savedViewFilterToVocSearch, vocSearchToSavedViewFilter, searchHref } from '@ap/feature-screens/global-screens/saved-views';
import { Button, Input, isFocusUnclaimed } from '@ap/ui';
import { SAVED_VIEWS_MESSAGES } from './saved-views-messages';
import { featureQueryClient } from '../feature/session';
import { isReachable } from '../feature/reachable';
import { operatorHostLinks } from '../feature/operator-links';
import { inboxRoute, triageRoute } from '../feature/voc-routes';

const NO_VIEWS: SavedView[] = [];
const QUERY_KEY = ['saved-views', 'voc'] as const;
const SAVE_KEY = [...QUERY_KEY, 'create'] as const;
const SAVE_ROUTES = { 'inbox': inboxRoute, 'triage': triageRoute } as const;

type Recovery = { order: string[]; deletedIndex: number };

/**
 * The feature saved VOC views for a ready session (the original `SavedViewsSection`, #595 4c): apply, delete, and save the current 수신함/Triage filter.
 * Applying lands on the menu the stored `view` maps to with exactly the stored keys; every other key, a carried `managedSystem` included, is cleared.
 */
export default function SavedViews() {
  return <QueryClientProvider client={featureQueryClient}><SavedViewsBody /></QueryClientProvider>;
}

function SavedViewsBody() {
  const m = useMessages(SAVED_VIEWS_MESSAGES);
  const { route, page, registry, linkTo, navigate, toast } = usePlatform();
  const [name, setName] = useState('');
  const [recovery, setRecovery] = useState(() => new Map<string, Recovery>());
  const inputRef = useRef<HTMLInputElement | null>(null);
  const sectionRef = useRef<HTMLDivElement | null>(null);
  // A recovery belongs to the route it was armed on: a route (menu or page) change drops the armed ones and rejects deletes still in flight.
  const routeKey = `${route?.menu.id ?? ''}|${JSON.stringify([...page])}`;
  const [seenRouteKey, setSeenRouteKey] = useState(routeKey);
  if (seenRouteKey !== routeKey) {
    setSeenRouteKey(routeKey);
    setRecovery(new Map());
  }
  const generation = useRef(0);
  useEffect(() => { generation.current += 1; }, [routeKey]);
  const query = useQuery({ queryKey: QUERY_KEY, queryFn: ({ signal }) => fetchSavedViews('voc', signal), retry: false }, featureQueryClient);
  const { data, isPending, isError, refetch } = query;
  const read = useQueryReadResult(query, { queryKey: QUERY_KEY }, true);
  const [isCurrent] = useState(() => captureApiSession());
  const views = data?.items ?? NO_VIEWS;
  const saveRoute = route !== null && route.menu.id in SAVE_ROUTES ? SAVE_ROUTES[route.menu.id as keyof typeof SAVE_ROUTES] : null;

  // #972 focus recovery: once a deleted row has left the list, focus the next surviving row, else the previous, else the save input; only when focus is free.
  useEffect(() => {
    if (recovery.size === 0) return;
    const survivors = new Set(views.map(view => view.id));
    const inFlight = new Set(recovery.keys());
    const section = sectionRef.current;
    let next: Map<string, Recovery> | null = null;
    let rowTarget: HTMLElement | null = null;
    let inputFallback = false;
    for (const [deletedId, capture] of recovery) {
      if (survivors.has(deletedId)) continue;
      inFlight.delete(deletedId);
      next ??= new Map(recovery);
      next.delete(deletedId);
      if (rowTarget !== null) continue;
      const pick = (ids: string[]) => ids.find(id => survivors.has(id) && !inFlight.has(id));
      const targetId = pick(capture.order.slice(capture.deletedIndex + 1)) ?? pick(capture.order.slice(0, capture.deletedIndex).reverse()) ?? null;
      if (targetId !== null) rowTarget = section?.querySelector<HTMLElement>(`[data-saved-view-apply="${targetId}"]`) ?? null;
      if (rowTarget === null) inputFallback = true;
    }
    let target = rowTarget;
    if (target === null && inputFallback) target = inputRef.current;
    if (next !== null) setRecovery(next);
    const active = document.activeElement;
    const free = isFocusUnclaimed() || (section?.contains(active) ?? false);
    if (target !== null && free) target.focus();
  }, [recovery, views]);

  const fail = (error: unknown) => {
    const mapped = mapUnknownError(error);
    toast(mapped.message, { tone: mapped.tone === 'error' ? 'danger' : mapped.tone });
  };

  const saving = useMutation({
    mutationKey: SAVE_KEY,
    mutationFn: createSavedView,
    onSuccess: () => { setName(''); void refetch(); },
    onError: fail,
  }, featureQueryClient);

  const apply = (view: SavedView) => {
    const record: Record<string, string> = {};
    const stored = savedViewFilterToVocSearch(view.filter);
    record.view = typeof stored.view === 'string' && stored.view !== '' ? stored.view : 'inbox';
    if (!isVocTabAllowedForView(record.view, stored.tab)) {
      toast(m('invalidFilter'), { tone: 'danger' });
      return;
    }
    for (const [key, value] of Object.entries(stored)) if (key !== 'view' && typeof value === 'string') record[key] = value;
    const target = operatorHostLinks.targetOf(searchHref('/vocs', record));
    if (!isReachable(registry, target)) return;
    const next = { ...target.page };
    if (next.managedSystem === undefined || next.managedSystem === 'all') next.managedSystem = null;
    // Applying a view starts a new list, not a way back: the return line goes away (#760, ADR-0081 UX-10). An explicit null omits a carried key.
    next.returnTo = null;
    navigate(linkTo(target.menuId, { page: next }));
  };

  const remove = ({ value: id }: Decided<string>) => {
    const order = views.map(item => item.id);
    const capture = { order, deletedIndex: order.indexOf(id) };
    const armedIn = generation.current;
    deleteSavedView(id).then(
      () => {
        if (!isCurrent()) return;
        if (generation.current === armedIn) setRecovery(prev => prev.has(id) ? prev : new Map(prev).set(id, capture));
        void refetch();
      },
      error => { if (isCurrent()) fail(error); },
    );
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed === '' || saveRoute === null || featureQueryClient.isMutating({ mutationKey: SAVE_KEY }) > 0) return;
    const record: Record<string, string> = {};
    // First pair wins, as `pageParam` reads it.
    for (const [key, value] of page) if (!(key in record)) record[key] = value;
    const filter = vocSearchToSavedViewFilter(saveRoute.toFoSearch(record), 'inbox');
    saving.mutate({ surface: 'voc', name: trimmed, filter });
  };

  const showHint = views.length === 0 && saveRoute === null && !isPending;
  return <div ref={sectionRef}>
    {views.map(view => {
      const target = fromConfirmed({ read }, ({ read: confirmed }) => confirmed.items.find(item => item.id === view.id)?.id);
      return <div key={view.id} className="group flex items-center gap-1">
      <button type="button" title={view.name} data-saved-view-apply={view.id} onClick={() => apply(view)}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm text-text-secondary hover:bg-surface-row-hover hover:text-text-primary">
        <Bookmark className="size-3.5 shrink-0" aria-hidden /><span className="block truncate">{view.name}</span>
      </button>
      <button type="button" aria-label={m('remove', { name: view.name })} disabled={!target} onClick={() => { if (target) remove(target); }}
        className="mr-1 rounded p-1 text-text-muted opacity-0 hover:text-accent-danger group-hover:opacity-100 focus:opacity-100">
        <X className="size-3.5" aria-hidden />
      </button>
    </div>;
    })}
    {isPending && <p className="px-3 py-1 text-xs leading-4 text-text-muted">{m('loading')}</p>}
    {isError && views.length === 0 && <p className="px-3 py-1 text-xs leading-4 text-text-muted">{m('loadError')}</p>}
    {showHint && !isError && <p className="px-3 py-1 text-xs leading-4 text-text-muted">{m('hint')}</p>}
    {saveRoute !== null && <form className="mt-1 flex items-center gap-1 px-2" onSubmit={save}>
      <Input ref={inputRef} inputSize="toolbar" value={name} onChange={event => setName(event.target.value)} maxLength={120} required disabled={saving.isPending} aria-label={m('name')} placeholder={m('placeholder')}
        className="min-w-0 flex-1" />
      <Button type="submit" variant="ghost" size="toolbar" disabled={saving.isPending}>{saving.isPending ? m('saving') : m('save')}</Button>
    </form>}
  </div>;
}
