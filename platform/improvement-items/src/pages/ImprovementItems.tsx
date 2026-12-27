import { IMPROVEMENT_ITEMS_MESSAGES, useCopy } from '../messages';
import { useI18n, PlatformLink, useMenuFetch, usePlatform } from '@ap/kernel';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { encodeFilterParam, personFallbackLabel, type ColumnFilterSpec, type Pair } from '@ap/contracts';
import { ManagementLayout, PageKeyWarning, PlatformDataTable, PlatformPage, TableUrlWarning, focusPageFallback, useTableUrlState, type PlatformColumn, type TableFilterField, type TableUrlState } from '@ap/components';
import { Button, InfoTip, Input, SearchInput, Tabs, TabsContent, TabsList, TabsTrigger, useImeEnterGuard } from '@ap/ui';
import { MANAGE_PERMISSION, SORT_IDS, filterSpecs, itemsEndpoint, type ItemRow, type Origin } from '../endpoints';
import { filtersForView, formatTarget, type View } from '../model';
import { parseOriginPage, snapshotOrigin } from '../origin';
import { CreateDrawer } from './CreateDrawer';
import { ItemStatus } from './parts';
import { QuestReference } from './QuestReference';
import { SaveFailureNotice } from './save-failure';
function ItemTable({ q, view, check, onClear, onCreate }: { q: string; view: View; /** A new value reads the same page again. */ check: number; onClear: () => void; /** Absent without the create permission. */ onCreate: (() => void) | undefined }) {
  const { tx } = useI18n();
  const c = useCopy(), { setPage, linkTo, registry, canOpen } = usePlatform();
  const origins = useMemo(() => registry.menus.filter(menu => canOpen(menu.id)).map(menu => ({ value: menu.id, label: tx(menu.label) })), [registry, canOpen, tx]);
  const ime = useImeEnterGuard();
  const pages = useMenuFetch(itemsEndpoint);
  const [draft, setDraft] = useState({ applied: q, value: q });
  if (draft.applied !== q) setDraft({ applied: q, value: q });
  const specs = useMemo<Record<string, ColumnFilterSpec>>(() => ({ ...filterSpecs, status: { ...filterSpecs.status as Extract<ColumnFilterSpec, { kind: 'enum' }>, options: Object.entries(c.statuses).map(([value, label]) => ({ value, label })) }, assignee: { ...filterSpecs.assignee as Extract<ColumnFilterSpec, { kind: 'enum' }>, options: [{ value: 'me', label: c.mine }] }, questLinked: { ...filterSpecs.questLinked as Extract<ColumnFilterSpec, { kind: 'enum' }>, options: [{ value: 'true', label: c.quest }, { value: 'false', label: c.questNone }] }, origin: { ...filterSpecs.origin as Extract<ColumnFilterSpec, { kind: 'enum' }>, options: origins } }), [c, origins]);
  const labels = useMemo(() => ({ status: c.status, assignee: c.assignee, questLinked: c.questLinked, origin: c.origin }), [c]);
  const filters = useMemo(() => ({ key: 'filter', specs, labels }), [specs, labels]);
  // Clearing a preset's last condition records the transition to the all view in the same write (C4):
  // a refresh must not reinstall the preset the user emptied.
  const clearToAll = useRef(false);
  const tableState = useTableUrlState(SORT_IDS, { filters, extraPatch: () => (clearToAll.current ? { view: 'all' } : undefined) });
  const { invalid, sentences, recoverKeys, cause } = tableState;
  const urlState: TableUrlState | undefined = tableState.urlState && { ...tableState.urlState, onChange: (next, reason) => {
    if (next.filters && next.filters.length === 0 && view !== 'all') clearToAll.current = true;
    tableState.urlState?.onChange(next, reason);
    clearToAll.current = false;
  } };
  const searchBox = useRef<HTMLInputElement>(null);
  const search = <SearchInput inputRef={searchBox} aria-label={c.search} placeholder={c.search} value={draft.value} onValueChange={value => setDraft({ applied: q, value })} onCommit={() => setPage({ q: draft.value.trim() || null, page: null })} />;
  // The shared editor is enum-only, so the Quest ID filter gets the consumer's own ID entry (C1):
  // it writes the same server wire shape (`questId:<op>:<ids>`) into the shared filter key,
  // keeping the active condition's operator (an applied exclusion stays an exclusion).
  const activeQuest = urlState?.filters?.find(f => f.id === 'questId' && (f.op === 'in' || f.op === 'notIn'));
  const activeQuestText = activeQuest && 'value' in activeQuest && Array.isArray(activeQuest.value) ? activeQuest.value.map(v => String(v)).join(', ') : '';
  const [questDraft, setQuestDraft] = useState({ applied: '', value: '' });
  if (questDraft.applied !== activeQuestText) setQuestDraft({ applied: activeQuestText, value: activeQuestText });
  const applyQuest = () => {
    if (!urlState) return;
    const values = [...new Set(questDraft.value.split(',').map(s => s.trim()).filter(Boolean))];
    const rest = (urlState.filters ?? []).filter(f => f.id !== 'questId');
    if (values.length === 0) { urlState.onChange({ sorting: urlState.sorting, page: null, filters: rest }, 'user'); return; }
    const op = activeQuest?.op === 'in' || activeQuest?.op === 'notIn' ? activeQuest.op : 'in';
    urlState.onChange({ sorting: urlState.sorting, page: null, filters: [...rest, { id: 'questId', op, value: values }] }, 'user');
  };
  const columns = useMemo<PlatformColumn<ItemRow>[]>(() => {
    const assigneeLabel = (row: ItemRow) => row.assignee
      ? personFallbackLabel({ ...row.assignee, unavailableText: c.nameUnavailable })
      : c.unset;
    return [
      { id: 'itemNo', header: c.number, size: 92, minSize: 84, cell: row => <PlatformLink className="font-mono text-accent-primary hover:underline" href={linkTo('improvement-item', { params: { itemId: row.id }, returnTo: true })}>IM-{row.itemNo}</PlatformLink> },
      { id: 'problem', header: c.problem, sortable: false, size: 240, cell: row => <div className="space-y-1"><p className="whitespace-normal break-words">{row.problem}</p>{row.status === 'done' && <p className="text-xs text-text-secondary">{c.effectPending}</p>}</div> },
      { id: 'status', header: c.status, size: 132, minSize: 118, filter: specs.status, filterPinned: 1, cell: row => <ItemStatus status={row.status} /> },
      { id: 'assignee', header: c.assignee, size: 120, minSize: 112, sortable: false, filter: specs.assignee, filterPinned: 2, exportValue: assigneeLabel, cell: assigneeLabel },
      { id: 'quest', header: c.quest, size: 200, minSize: 160, sortable: false, exportValue: row => row.quest?.titleSnapshot ?? c.questNone, cell: row => row.quest ? <QuestReference id={row.quest.id} snapshot={row.quest.titleSnapshot} /> : <span className="text-text-secondary">{c.questNone}</span> },
      { id: 'targets', header: c.target, size: 150, sortable: false, exportValue: row => row.restricted ? c.restricted : row.targets.map(t => formatTarget(t, c)).join(' · '), cell: row => <span className="whitespace-normal break-words">{row.restricted ? c.restricted : row.targets.map(t => formatTarget(t, c)).join(' · ') || c.unset}</span> },
      { id: 'actionDate', header: c.actionDate, size: 120, sortable: false, cell: row => row.actionDate ?? c.unset },
    ];
  }, [c, linkTo, specs]);
  const fields = useMemo<TableFilterField[]>(() => {
    const { questLinked, origin } = specs;
    if (questLinked === undefined || origin === undefined) throw new Error('Improvement item filters require questLinked and origin specs');
    return [
      { id: 'questLinked', label: IMPROVEMENT_ITEMS_MESSAGES.improvementItemsQuestLink, spec: questLinked, pinned: 3 },
      { id: 'origin', label: IMPROVEMENT_ITEMS_MESSAGES.improvementItemsAnalysisSource, spec: origin },
    ];
  }, [specs]);
  if (invalid) return <TableUrlWarning search={search} sentences={sentences} recoverKeys={recoverKeys} cause={cause} />;
  // Quest ID entry sits in the table toolbar (#2306): a visible «Quest ID» prefix, the full accessible name kept.
  const questControls = <div className="flex min-w-0 items-center gap-2">
    <span aria-hidden className="shrink-0 text-xs text-text-secondary">{c.questIdPrefix}</span>
    <Input inputSize="toolbar" aria-label={c.questIdEntry} className="w-40 min-w-0" maxLength={200} value={questDraft.value} onChange={e => setQuestDraft(d => ({ ...d, value: e.target.value }))}
      onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} onKeyDown={event => {
        if (event.key !== 'Enter' || event.defaultPrevented || ime.isComposingEnter(event)) return;
        event.preventDefault();
        applyQuest();
      }} />
    <Button type="button" variant="secondary" size="toolbar" onClick={applyQuest}>{c.apply}</Button>
  </div>;
  // What the read applies, not the tab: a blank search word is no condition on the server either.
  const conditioned = q.trim() !== '' || (urlState?.filters ?? []).length > 0;
  const empty = conditioned
    ? { emptyText: c.noMatch, emptyBody: c.noMatchBody, emptyAction: <Button variant="secondary" size="sm" onClick={event => {
      // The button goes away with the conditions, so it hands on the focus it holds (#4784).
      if (event.currentTarget === document.activeElement) searchBox.current?.focus();
      onClear();
    }}>{c.clear}</Button> }
    : { emptyText: c.noItems, ...(onCreate ? { emptyBody: c.noItemsBody, emptyAction: <Button variant="secondary" size="sm" onClick={onCreate}><Plus className="size-3.5" aria-hidden />{c.create}</Button> } : {}) };
  return <div className="improvement-items-table space-y-2">
    <PlatformDataTable<ItemRow> title={c.title} ariaLabel={c.title} columns={columns} getRowId={r => r.id} preferenceKey="improvement-items:v1" pageSize={25} filterKey={q} urlState={urlState} search={search} pageControls={questControls} filterFields={fields} refreshOn={[itemsEndpoint, { id: `improvement-items:check:${check}` }]} loadPage={async (query, signal) => {
      const response = await pages.fetch({ ...query, q: q || null }, signal);
      // The server answers zero rows with `ok`; the table draws its empty state only for `empty`.
      return response.outcome === 'ok' && response.data?.total === 0 ? { ...response, outcome: 'empty' } : response;
    }} {...empty} />
  </div>;
}
export default function ImprovementItems() {
  const c = useCopy(), { pageParam, pageParams, setPage, can, canOpen, global, registry } = usePlatform();
  const view = pageParam('view') ?? 'mine', q = pageParam('q') ?? '';
  const validView = ['mine', 'all', 'unlinked'].includes(view);
  // Address-state rule, not a one-shot mount flag (#2012): whenever the address names a preset view
  // (or none) with no `filter`, the preset is written with `replace` — also on a same-menu re-entry
  // that keeps this page mounted. The user's own clearing writes `view: 'all'` (C4), and an explicit
  // `view`/`filter` deep link already fails the condition, so neither is touched. The write makes the
  // condition false, so it cannot loop; the table waits until then so no unfiltered list is fetched.
  const needsPreset = validView && view !== 'all' && pageParams('filter').length === 0;
  useEffect(() => {
    if (needsPreset) setPage({ view, filter: filtersForView(view as View).map(encodeFilterParam) }, { replace: true });
  }, [needsPreset, view, setPage]);
  const chooseView = (value: View) => setPage({ view: value, filter: filtersForView(value).map(encodeFilterParam), q: null, page: null, sort: null });
  const clear = () => setPage({ view: 'all', filter: null, q: null, page: null, sort: null });
  const canWrite = can(MANAGE_PERMISSION), creating = pageParam('focus') === 'new';
  const openCreate = () => setPage({ focus: 'new' });
  // The drawer is a controlled sheet with no Radix trigger, so every way out of it, the browser Back too, returns focus here (UX1).
  // An effect does it after the commit, so the unmounting sheet/dialog focus scopes cannot steal it back.
  const createButton = useRef<HTMLButtonElement>(null), tabRow = useRef<HTMLDivElement>(null);
  // A narrow header folds the button into its `⋯` and a lost permission removes it; then the focus stays on this screen.
  const focusCreate = () => { if (createButton.current) createButton.current.focus(); else focusPageFallback(tabRow.current); };
  const closeCreate = () => setPage({ focus: null, origin: null, originPage: null });
  const source = pageParam('origin');
  let validSource = false;
  if (source) { try { validSource = canOpen(source); } catch { /* Unknown menu ids stay rejected and visible. */ } }
  const separatePage = pageParam('originPage');
  // Without originPage the origin carries global Context only (v0.28.0 shape); the destination's own keys are never source state.
  const sourcePage: Pair[] | null = separatePage === null ? [] : parseOriginPage(separatePage);
  const origin: Origin | null = source && validSource && sourcePage ? snapshotOrigin(registry.menuById(source), global, sourcePage) : null;
  const drawerOpen = creating && canWrite && (!source || (validSource && sourcePage !== null));
  // The server may store the item after every read this page made by itself. So once the drawer is gone the list says the save is not confirmed and lets the person read again (#4784).
  // A changed `refreshOn` set reads the page again and keeps no answers, so the server judges the permission on every read; a `cacheKey` would keep pages.
  const [unconfirmed, setUnconfirmed] = useState(false), [checks, setChecks] = useState(0);
  const saveUnconfirmed = unconfirmed && !drawerOpen;
  // Counted while rendering, so a move that leaves the drawer and changes the list together reads once.
  const [left, setLeft] = useState(saveUnconfirmed);
  if (left !== saveUnconfirmed) {
    setLeft(saveUnconfirmed);
    if (saveUnconfirmed) setChecks(n => n + 1);
  }
  const wasOpen = useRef(false);
  useEffect(() => {
    // Only a focus the drawer took with it: a screen the same move brings beside this one has taken its own.
    if (wasOpen.current && !drawerOpen && (document.activeElement ?? document.body) === document.body) focusCreate();
    wasOpen.current = drawerOpen;
  }, [drawerOpen]);
  const lookUnderAll = () => { setChecks(n => n + 1); clear(); };
  return <PlatformPage description={c.description} primaryAction={canWrite ? <Button ref={createButton} size="sm" onClick={openCreate}><Plus className="size-3.5" aria-hidden />{c.create}</Button> : undefined}>
    {!canWrite && <p role="note" className="text-sm text-text-secondary">{c.denied}</p>}
    {!validView && <PageKeyWarning sentences={[c.unsupportedView]} onRecover={clear} />}
    {creating && source && (!validSource || !sourcePage) && <PageKeyWarning sentences={[c.invalidOrigin]} onRecover={() => setPage({ origin: null, originPage: null })} />}
    {drawerOpen && <CreateDrawer origin={origin} onClose={closeCreate} onUnconfirmed={setUnconfirmed} />}
    {saveUnconfirmed && <div className="mb-2"><SaveFailureNotice tone="amber" title={c.leftUnconfirmed}><p>{c.leftUnconfirmedBody}</p><div className="mt-2 flex gap-2"><Button type="button" variant="secondary" size="sm" onClick={lookUnderAll}>{c.lookUnderAll}</Button><Button type="button" variant="ghost" size="sm" onClick={event => { if (event.currentTarget === document.activeElement) focusCreate(); setUnconfirmed(false); }}>{c.cancel}</Button></div></SaveFailureNotice></div>}
    <Tabs value={validView ? view : 'all'} onValueChange={value => chooseView(value as View)}>
      {/* The «mine» preset explanation is static (the active conditions stay visible on the table's filter line), so it sits behind ⓘ at the tab row end (#2306). */}
      <div ref={tabRow} className="flex items-center gap-1"><TabsList><TabsTrigger value="mine">{c.mine}</TabsTrigger><TabsTrigger value="all">{c.all}</TabsTrigger><TabsTrigger value="unlinked">{c.unlinked}</TabsTrigger></TabsList>{view === 'mine' && <InfoTip label={c.mineHintLabel}>{c.mineHint}</InfoTip>}</div>
      <TabsContent value={validView ? view : 'all'}>{!needsPreset && <ManagementLayout table={<ItemTable check={checks} q={q} view={validView ? (view as View) : 'all'} onClear={clear} onCreate={canWrite ? openCreate : undefined} />} />}</TabsContent>
    </Tabs>
  </PlatformPage>;
}
