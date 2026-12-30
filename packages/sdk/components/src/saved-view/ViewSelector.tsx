import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode, type Ref, type RefObject } from 'react';
import { Check, ChevronDown, MoreHorizontal, Star } from 'lucide-react';
import type { Result, SavedView, SavedViewEntry, SavedViewListItem } from '@ap/contracts';
import { useI18n, useMessages } from '@ap/kernel';
import {
  Badge, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
  Input, Label, Popover, PopoverAnchor, PopoverContent, PopoverTrigger,
  isFocusUnclaimed,
} from '@ap/ui';
import { SAVED_VIEW_MESSAGES } from './text';
import { approvalText, failureText, kindText, panelBadgeText, summarizeContext, visibilityShort, visibilityText } from './text';
import { SaveBlockNotice, type SaveBlock } from './SaveBlockNotice';
import { useDetachFocusFallback } from '../state/useDetachFocusFallback';
import { itemAt } from '../itemAt';

/** A blocked save stays focusable (`aria-disabled`, not `disabled`), so the label takes the menu's `data-disabled` look (`opacity-50`) itself. */
function BlockedLabel({ blocked, children }: { blocked: boolean; children: ReactNode }) {
  return blocked ? <span className="opacity-50">{children}</span> : children;
}

/** `clean` matches the saved view; `modified` differs from it; `unsaved` has no saved view; `unapplied` has a query draft not yet applied. */
export type ViewSelectorState = 'clean' | 'modified' | 'unsaved' | 'unapplied';
export type ViewFilter = 'all' | 'mine' | 'official' | `group:${string}`;

export type ViewSelectorProps = {
  views: readonly SavedViewListItem[];
  currentId: string | null;
  /** Selected view entry when it is known outside `views` (e.g. opened by ID before the list holds it); `views` stays the source for browsing. */
  current?: SavedViewEntry | null;
  /** The user's personal default for this list; a mark apart from the current check. */
  defaultId: string | null;
  state: ViewSelectorState;
  /** Switching would lose changes. Defaults to `state !== 'clean'`; pass it when the shown state hides a draft or an edit. */
  discardsChanges?: boolean;
  /** The changes include panels that only a menu view stores, so with a condition set open the question offers a new view instead of saving into the set. */
  discardsPanels?: boolean;
  /**
   * Whether the screen has yet to take the current view again, as after a session renewal, asked at the pick (#4733). While it is true the row of the current view
   * is a pick like any other, and no question offers to save into that view. When `id` is passed, true only if that ID is the open view awaiting reopening (#4745).
   * Left out: picking the current view does nothing.
   */
  awaitsReopening?: (id?: string) => boolean;
  /** Temporarily disable choosing a view and restoring the saved copy. */
  selectionDisabled?: boolean;
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
  query: string;
  onQuery: (query: string) => void;
  filter: ViewFilter;
  onFilter: (filter: ViewFilter) => void;
  /** Used by the `내 뷰` filter. */
  userId: string;
  /** Group names for audience text and the group filters; the list is the groups worth a filter. */
  groups?: readonly { id: string; name: string }[];
  /** Owner name for the detail view and for rows of views other people own. */
  ownerLabel?: (ownerId: string) => string;
  /** Ids of views the menu can no longer apply as saved; the row says so before the view is picked. */
  staleIds?: ReadonlySet<string>;
  /** Panel conditions held by a view (`패널 조건 N`); the content stays opaque to this component. */
  panelCount?: (view: SavedView) => number;
  onSelect: (id: string) => void;
  /** Save to the current view. Returning `false` (or a promise of it) keeps the pending switch from happening. */
  onSave?: () => void | boolean | Promise<void | boolean>;
  /** Save the current conditions as a new view (a personal copy when the view cannot be edited). Resolve `false` when it was cancelled or failed, so a pending switch does not happen. */
  onSaveAs?: () => void | boolean | Promise<void | boolean>;
  /**
   * Called when the question before a switch opens, to start its save on the screen of that moment: the question then offers and calls the returned handlers.
   * Without it, the answer calls the `onSave` or `onSaveAs` of the latest render.
   */
  onAskSwitch?: () => Pick<ViewSelectorProps, 'onSave' | 'onSaveAs'>;
  /** Keep save actions focusable while refusing activation and describing the reason. */
  saveBlock?: SaveBlock;
  /** Ref to the `저장` menu button, e.g. as the focus return target of the save surface. */
  saveTriggerRef?: Ref<HTMLButtonElement>;
  /** Control and anchor the selector when it opens from an existing toolbar action. */
  picker?: { open: boolean; onOpenChange(open: boolean): void; anchorRef: RefObject<HTMLButtonElement | null>; note?: ReactNode };
  onRevert?: () => void;
  /**
   * An external request to choose a view via the same save/discard interaction as a list row. `focusOrigin` returns focus to where the
   * request was made. `focusOriginAfterDialog`, when given, replaces it only when the discard dialog this request opened has just closed
   * (focus has fallen to the page body there, and reclaiming it is the request's own business); without it `focusOrigin` runs there too.
   */
  selectionRequest?: { viewId?: string; take: () => string | null; focusOrigin?: () => void; focusOriginAfterDialog?: () => void; onSelect?: (id: string) => void };
  onToggleMyMenu?: (id: string) => void;
  onMakeDefault?: (id: string | null) => void;
  onDelete?: (id: string) => void;
  /** Renames a view the user can edit; a failed result keeps the dialog and the typed name. Without it the row menu has no rename. */
  onRename?: (id: string, name: string) => Promise<Result<unknown>>;
  onManage?: () => void;
};

type Entry = Extract<SavedViewListItem, { denied?: false }>;
type SwitchSave = Pick<ViewSelectorProps, 'onSave' | 'onSaveAs'> & { mode: 'current' | 'copy' | 'new' | null };
const FILTER_KEYS = ['all', 'mine', 'official'] as const;

const matches = (item: SavedViewListItem, query: string, filter: ViewFilter, userId: string): boolean => {
  if (item.denied) return filter === 'all' && query.trim() === '';
  const { view } = item;
  if (query.trim() && !view.name.toLowerCase().includes(query.trim().toLowerCase())) return false;
  if (filter === 'mine') return view.ownerId === userId;
  if (filter === 'official') return view.visibility.kind === 'official';
  if (filter.startsWith('group:')) return view.visibility.kind === 'groups' && view.visibility.groupIds.includes(filter.slice(6));
  return true;
};

export function ViewSelector(props: ViewSelectorProps) {
  const { views, currentId, defaultId, state, selectionDisabled, loading, error, query, filter, userId, groups = [] } = props;
  const [internalOpen, setInternalOpen] = useState(false);
  const saveBlockId = useId();
  const pendingBlockId = useId();
  const saveBlock = props.saveBlock;
  const open = props.picker?.open ?? internalOpen;
  const setOpen = props.picker?.onOpenChange ?? setInternalOpen;
  const [detailId, setDetailId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const deleteReturn = useRef<{ id: string; index: number } | null>(null);
  // The rename works on the entry as it was opened, so a list reread or a lost row keeps the draft; `attempt` remounts the dialog per opening.
  const [renaming, setRenaming] = useState<{ entry: Entry; index: number; attempt: number } | null>(null);
  const renameAttempt = useRef(0);
  const [pending, setPending] = useState<{ id: string; request?: ViewSelectorProps['selectionRequest']; save?: SwitchSave | undefined; reopens: boolean } | null>(null);
  const pendingFocus = useRef<(() => void) | undefined>(undefined);
  const pendingDialogFocus = useRef<(() => void) | undefined>(undefined);
  const localTrigger = useRef<HTMLButtonElement>(null);
  const trigger = props.picker?.anchorRef ?? localTrigger;
  const interactedOutside = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const watchRetry = useDetachFocusFallback(() => {
    if (search.current?.isConnected) search.current.focus({ preventScroll: true });
  });
  const list = useRef<HTMLUListElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<{ kind: 'more'; id: string } | { kind: 'back' } | null>(null);
  /** The row (or its ⋯) that last held focus inside the popover; recovered when that view leaves the shown list. */
  const lastRow = useRef<{ id: string; index: number } | null>(null);
  const groupNames = Object.fromEntries(groups.map(g => [g.id, g.name]));

  const listed = views.find((v): v is Extract<SavedViewListItem, { denied?: false }> => !v.denied && v.view.id === currentId);
  const current = !error && props.current && props.current.view.id === currentId ? props.current : listed;
  const shown = views.filter(v => matches(v, query, filter, userId));

  useLayoutEffect(() => {
    const target = focusAfter.current;
    if (target) {
      focusAfter.current = null;
      if (target.kind === 'back') back.current?.focus();
      else list.current?.querySelector<HTMLElement>(`[data-more-for="${CSS.escape(target.id)}"]`)?.focus();
      return;
    }
    const last = lastRow.current;
    if (!last || !open || detailId !== null) return;
    if (shown.some(v => !v.denied && v.view.id === last.id)) return;
    lastRow.current = null;
    const rows = list.current?.querySelectorAll<HTMLElement>('[data-view-row]');
    if (rows?.length) itemAt(rows, Math.min(last.index, rows.length - 1)).focus(); else search.current?.focus();
  });

  const trackFocus = (event: FocusEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (!event.currentTarget.contains(target)) return;
    const item = target.closest<HTMLElement>('[data-view-id]');
    if (!item) { lastRow.current = null; return; }
    const id = item.dataset.viewId ?? '';
    lastRow.current = { id, index: Math.max(0, shown.findIndex(v => !v.denied && v.view.id === id)) };
  };

  const discards = props.discardsChanges ?? state !== 'clean';
  const close = () => { setOpen(false); setDetailId(null); lastRow.current = null; };
  const focusTrigger = () => trigger.current?.focus();
  const choose = (id: string, request?: ViewSelectorProps['selectionRequest']) => {
    const focus = request?.focusOrigin ?? focusTrigger;
    close();
    const reopens = props.awaitsReopening?.() ?? false;
    if (id === currentId && !reopens) { focus(); return; }
    if (discards) {
      pendingFocus.current = request?.focusOrigin;
      pendingDialogFocus.current = request?.focusOriginAfterDialog ?? request?.focusOrigin;
      setPending({ id, request, reopens, save: props.onAskSwitch && { ...props.onAskSwitch(), mode: offeredSave(reopens) } });
    } else { (request?.onSelect ?? props.onSelect)(id); focus(); }
  };
  useLayoutEffect(() => {
    if (selectionDisabled || loading) return;
    // While the list failed only a request that names the open view goes on: reopening it reads by ID (#4745).
    const requested = props.selectionRequest?.viewId;
    if (error && !(requested !== undefined && props.awaitsReopening?.(requested))) return;
    const id = props.selectionRequest?.take();
    if (id != null) choose(id, props.selectionRequest);
  });
  const settlePending = async (save: boolean) => {
    if (save && saveBlock) return;
    if (!pending) return;
    const { id, request, save: started } = pending;
    const focus = request?.focusOrigin ?? focusTrigger;
    setPending(null);
    if (save) {
      const { onSave, onSaveAs } = started ?? props;
      const result = await (pendingSave === 'current' ? onSave?.() : onSaveAs?.());
      if (result === false) { focus(); return; }
    }
    (request?.onSelect ?? props.onSelect)(id);
    focus();
  };

  const moveRow = (event: KeyboardEvent<HTMLElement>) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[data-view-row]') ?? [])];
    const from = rows.indexOf(document.activeElement as HTMLElement);
    const fromSearch = document.activeElement === search.current;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || rows.length === 0) return;
    if (from < 0 && !fromSearch) return;
    event.preventDefault();
    if (event.key === 'ArrowUp' && from === 0) { search.current?.focus(); return; }
    const next = fromSearch ? 0 : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : Math.min(rows.length - 1, Math.max(0, from + (event.key === 'ArrowDown' ? 1 : -1)));
    itemAt(rows, next).focus();
  };

  const { t, lang } = useI18n();
  const m = useMessages(SAVED_VIEW_MESSAGES);
  const triggerLabel = current ? current.view.name : state === 'unsaved' || state === 'unapplied' ? m('svUnsavedCondition') : m('svNoView');
  const badge = state === 'modified' ? m('svModified') : state === 'unapplied' ? m('svUnapplied') : null;

  const canEdit = current?.capabilities.canEdit ?? false;
  const canCopy = current?.capabilities.canCopy ?? false;
  const showNew = !current || canCopy;
  const asNew = showNew && props.onSaveAs ? 'new' : null;
  // A condition set stores no panels, and a view not taken again refuses the save, so only a new view keeps them.
  const offeredSave = (reopens: boolean): SwitchSave['mode'] => reopens || (props.discardsPanels && current?.view.kind === 'condition-set') ? asNew
    : current && canEdit && props.onSave ? 'current' : asNew && current ? 'copy' : asNew;
  const pendingSave = pending?.save ? pending.save.mode : offeredSave(pending?.reopens ?? false);
  const newLabel = current && !canEdit && canCopy ? m('svSaveCopy') : m('svSaveNew');
  const deleting = views.find((item): item is Entry => !item.denied && item.view.id === deleteId);
  const detail = detailId === null ? null : views.find((v): v is Entry => !v.denied && v.view.id === detailId) ?? null;

  const saveMenu = (
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button ref={props.saveTriggerRef} type="button" size="toolbar" variant="ghost">{m('svSave')}</Button></DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {current && !canEdit && current.capabilities.reason && <DropdownMenuLabel><span className="block max-w-64 whitespace-normal break-words">{current.capabilities.reason}</span></DropdownMenuLabel>}
          {saveBlock && ((current && canEdit) || showNew) && <SaveBlockNotice id={saveBlockId} block={saveBlock} className="max-w-64 whitespace-normal" />}
          {current && canEdit && <DropdownMenuItem
            disabled={!saveBlock && state === 'clean'} aria-disabled={saveBlock ? true : state === 'clean' || undefined} aria-describedby={saveBlock ? saveBlockId : undefined}
            onSelect={event => { if (saveBlock) event.preventDefault(); else void props.onSave?.(); }}
          ><BlockedLabel blocked={!!saveBlock}>{m('svSaveCurrent')}</BlockedLabel></DropdownMenuItem>}
          {showNew && <DropdownMenuItem
            aria-disabled={saveBlock ? true : undefined} aria-describedby={saveBlock ? saveBlockId : undefined}
            onSelect={event => { if (saveBlock) event.preventDefault(); else void props.onSaveAs?.(); }}
          ><BlockedLabel blocked={!!saveBlock}>{newLabel}</BlockedLabel></DropdownMenuItem>}
          {current && state === 'modified' && <DropdownMenuItem disabled={selectionDisabled} onSelect={() => props.onRevert?.()}>{m('svRevert')}</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
  );

  return (
    <div className="inline-flex items-center gap-1">
      <Popover open={open} onOpenChange={next => { setOpen(next); if (!next) setDetailId(null); }}>
        {props.picker ? <PopoverAnchor virtualRef={props.picker.anchorRef} /> : <PopoverTrigger asChild>
          <Button ref={trigger} type="button" variant="ghost" size="toolbar" disabled={selectionDisabled} aria-label={`${m('svTrigger')}: ${triggerLabel}`}>
            <span className="max-w-48 truncate">{triggerLabel}</span>
            {badge && <Badge variant="outline">{badge}</Badge>}
            <ChevronDown className="h-3.5 w-3.5" aria-hidden />
          </Button>
        </PopoverTrigger>}
        <PopoverContent align="start" className="w-96 max-w-[calc(100vw-2rem)]" onKeyDown={moveRow} onFocusCapture={trackFocus}
          onOpenAutoFocus={event => {
            interactedOutside.current = false;
            event.preventDefault();
            search.current?.focus();
          }}
          onInteractOutside={event => {
            if (deleteId !== null || renaming !== null) event.preventDefault();
            else interactedOutside.current = true;
          }}
          onCloseAutoFocus={event => {
            event.preventDefault();
            const active = document.activeElement;
            if (interactedOutside.current && active?.isConnected && !isFocusUnclaimed()) return;
            trigger.current?.focus();
          }}>
          {detail ? (
            <section aria-label={m('svDetails')} className="space-y-2 text-xs">
              <Button ref={back} type="button" variant="ghost" size="toolbar" onClick={() => { const id = detail.view.id; setDetailId(null); focusAfter.current = { kind: 'more', id }; }}>{m('svBackToList')}</Button>
              <DetailRows entry={detail} lang={lang} groupNames={groupNames} ownerLabel={props.ownerLabel} panels={props.panelCount?.(detail.view) ?? 0} />
            </section>
          ) : (
            <div className="space-y-2">
              {props.picker && <>
                <div className="flex flex-wrap items-center gap-1 break-words text-xs font-medium">{triggerLabel}{badge && <Badge variant="outline">{badge}</Badge>}</div>
                {props.picker.note}
              </>}
              <Input ref={search} type="search" value={query} aria-label={m('svSearch')} placeholder={m('svSearch')} onChange={event => props.onQuery(event.target.value)} />
              <div role="group" aria-label={m('svFilterGroup')} className="flex flex-wrap gap-1">
                {[...FILTER_KEYS.map(k => ({ key: k as ViewFilter, label: k === 'all' ? t('all') : m(k === 'mine' ? 'svFilterMine' : 'svFilterOfficial') })), ...groups.map(g => ({ key: `group:${g.id}` as ViewFilter, label: g.name }))].map(f => (
                  <Button key={f.key} type="button" size="toolbar" variant={filter === f.key ? 'secondary' : 'ghost'} aria-pressed={filter === f.key} onClick={() => props.onFilter(f.key)}>{f.label}</Button>
                ))}
              </div>
              {loading && <p role="status" className="text-xs text-text-secondary">{m('svLoading')}</p>}
              {!loading && error && (
                <div role="alert" className="flex items-center gap-2 text-xs text-text-secondary">
                  <span>{m('svError')}</span>
                  {props.onRetry && <Button ref={watchRetry} type="button" size="toolbar" variant="ghost" onClick={props.onRetry}>{t('retry')}</Button>}
                </div>
              )}
              {!loading && !error && shown.length === 0 && <p role="status" className="text-xs text-text-secondary">{views.length === 0 ? m('svEmpty') : m('svNoResult')}</p>}
              {!loading && !error && shown.length > 0 && (
                <ul ref={list} aria-label={m('svList')} className="max-h-80 space-y-0.5 scrollbar-panel overflow-auto">
                  {shown.map(item => item.denied ? (
                    <li key={item.id} className="p-2 text-xs text-text-secondary">{m('svDenied')} · {item.reason}</li>
                  ) : (
                    <li key={item.view.id} data-view-id={item.view.id} className="flex items-start gap-1">
                      <button data-view-row type="button" disabled={selectionDisabled} className="flex min-w-0 flex-1 items-start gap-1.5 rounded-md p-2 text-left text-xs hover:bg-surface-raised focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring" aria-current={item.view.id === currentId ? 'true' : undefined} onClick={() => choose(item.view.id)}>
                        <Check className={item.view.id === currentId ? 'h-3.5 w-3.5 shrink-0' : 'h-3.5 w-3.5 shrink-0 invisible'} aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block break-words">{item.view.name}</span>{' '}
                          <span className="flex flex-wrap items-center gap-1 text-text-secondary">
                            <span>{kindText(item.view.kind, lang)}</span>{' '}
                            <Badge variant="outline">{visibilityShort(item.view.visibility, lang, groupNames)}</Badge>{' '}
                            {props.ownerLabel && item.view.ownerId !== userId && <span>{props.ownerLabel(item.view.ownerId)}</span>}{' '}
                            {props.staleIds?.has(item.view.id) && <Badge variant="outline">{m('svStale')}</Badge>}{' '}
                            {item.view.approval === 'pending' && <Badge variant="secondary">{approvalText('pending', lang)}</Badge>}{' '}
                            {item.view.id === defaultId && <Badge variant="secondary"><Star className="mr-1 h-3 w-3" aria-hidden />{m('svMyDefault')}</Badge>}
                          </span>
                        </span>
                      </button>
                      <RowMenu item={item} isDefault={item.view.id === defaultId} onDetails={() => { setDetailId(item.view.id); focusAfter.current = { kind: 'back' }; }} onToggleMyMenu={props.onToggleMyMenu} onMakeDefault={props.onMakeDefault} onDelete={props.onDelete ? () => { lastRow.current = { id: item.view.id, index: shown.indexOf(item) }; deleteReturn.current = lastRow.current; setDeleteId(item.view.id); } : undefined} onRename={props.onRename ? () => setRenaming({ entry: item, index: shown.indexOf(item), attempt: ++renameAttempt.current }) : undefined} />
                    </li>
                  ))}
                </ul>
              )}
              {props.picker && saveMenu}
              {props.onManage && <Button type="button" size="toolbar" variant="ghost" onClick={() => { close(); props.onManage?.(); }}>{m('svManage')}</Button>}
            </div>
          )}
        </PopoverContent>
      </Popover>
      {!props.picker && saveMenu}
      <Dialog open={deleteId !== null} onOpenChange={next => { if (!next) setDeleteId(null); }}>
        <DialogContent closeLabel={t('close')} onCloseAutoFocus={event => {
          event.preventDefault();
          const target = deleteReturn.current;
          const more = target && list.current?.querySelector<HTMLElement>(`[data-more-for="${CSS.escape(target.id)}"]`);
          const rows = list.current?.querySelectorAll<HTMLElement>('[data-view-row]');
          const fallback = rows?.length && target ? rows[Math.min(target.index, rows.length - 1)] : search.current;
          (more || fallback || trigger.current)?.focus();
        }}>
          <DialogHeader>
            <DialogTitle>{m('svDeleteTitle')}</DialogTitle>
            <DialogDescription>{m('svDeleteBody')}</DialogDescription>
          </DialogHeader>
          {deleting && <p className="break-words text-sm">{deleting.view.name} · {visibilityText(deleting.view.visibility, lang, groupNames)}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleteId(null)}>{t('cancel')}</Button>
            <Button type="button" disabled={!deleting?.capabilities.canEdit} onClick={() => {
              if (deleting?.capabilities.canEdit) props.onDelete?.(deleting.view.id);
              setDeleteId(null);
            }}>{m('svRemove')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={renaming !== null} onOpenChange={next => { if (!next) setRenaming(null); }}>
        {renaming && props.onRename && <RenameDialogBody key={renaming.attempt} entry={renaming.entry} onRename={props.onRename}
          live={views.find((v): v is Entry => !v.denied && v.view.id === renaming.entry.view.id)} listError={error} onRetryList={props.onRetry}
          onDone={() => setRenaming(null)}
          onCloseFocus={() => {
            const more = list.current?.querySelector<HTMLElement>(`[data-more-for="${CSS.escape(renaming.entry.view.id)}"]`);
            const rows = list.current?.querySelectorAll<HTMLElement>('[data-view-row]');
            const fallback = rows?.length ? rows[Math.min(renaming.index, rows.length - 1)] : search.current;
            (more || fallback || trigger.current)?.focus();
          }} />}
      </Dialog>
      <Dialog open={pending !== null} onOpenChange={next => { if (!next) { setPending(null); (pendingFocus.current ?? focusTrigger)(); } }}>
        <DialogContent closeLabel={t('close')} onCloseAutoFocus={event => {
          event.preventDefault();
          const focus = pendingDialogFocus.current ?? focusTrigger;
          pendingFocus.current = undefined;
          pendingDialogFocus.current = undefined;
          focus();
        }}>
          <DialogHeader>
            <DialogTitle>{m('svDiscardTitle')}</DialogTitle>
            <DialogDescription>{m('svDiscardBody')}</DialogDescription>
          </DialogHeader>
          {pendingSave && saveBlock && <SaveBlockNotice id={pendingBlockId} block={saveBlock} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => { setPending(null); (pendingFocus.current ?? focusTrigger)(); }}>{t('cancel')}</Button>
            <Button type="button" variant="secondary" disabled={selectionDisabled} onClick={() => { void settlePending(false); }}>{m('svDiscardDrop')}</Button>
            {pendingSave && <Button
              type="button" disabled={!saveBlock && selectionDisabled} aria-disabled={saveBlock ? true : undefined} aria-describedby={saveBlock ? pendingBlockId : undefined}
              className={saveBlock ? 'aria-disabled:opacity-50' : undefined} onClick={() => { void settlePending(true); }}
            >{m(pendingSave === 'current' ? 'svDiscardSave' : pendingSave === 'copy' ? 'svDiscardSaveCopy' : 'svDiscardSaveNew')}</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function RenameDialogBody({ entry, live, listError, onRetryList, onRename, onDone, onCloseFocus }: {
  entry: Entry; live: Entry | undefined; listError?: boolean; onRetryList?: () => void;
  onRename: (id: string, name: string) => Promise<Result<unknown>>; onDone: () => void; onCloseFocus: () => void;
}) {
  const { t, tx } = useI18n();
  const m = useMessages(SAVED_VIEW_MESSAGES);
  const fieldId = useId();
  const [name, setName] = useState(entry.view.name);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The listed version a write conflicted at: no retry at that version, only once the reread lists a newer one (the Kernel's reread is not awaited).
  const [conflictAt, setConflictAt] = useState<number | null>(null);
  // Once a write conflicted, «unchanged» means the listed name, not the opening one (the opening name may be a real rename back).
  const [conflicted, setConflicted] = useState(false);
  // A dialog closed while its write was pending ignores the answer; a later dialog is a new attempt.
  const alive = useRef(true);
  // Set in setup, not only at creation: Strict Mode replays setup → cleanup → setup on mount.
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const missing = name.trim() === '';
  // After a conflict: why another write must wait, or what is stored now.
  const recovery: { text: string; blocked: boolean } | null = conflictAt === null ? null
    : listError ? { text: m('svError'), blocked: true }
    : !live ? { text: m('svRenameGone'), blocked: true }
    : live.view.version <= conflictAt ? { text: m('svRenameRereading'), blocked: true }
    : !live.capabilities.canEdit ? { text: m('svFailureForbidden'), blocked: true }
    : { text: m('svRenameStored', { name: live.view.name }), blocked: false };
  const submit = async () => {
    if (busy || recovery?.blocked) return;
    setTouched(true);
    if (missing) return;
    const next = name.trim();
    if (next === (conflicted && live ? live : entry).view.name) { onDone(); return; }
    const sentAt = (live ?? entry).view.version;
    setBusy(true); setFailure(null); setConflictAt(null);
    let result: Result<unknown>;
    try { result = await onRename(entry.view.id, next); } catch { result = { ok: false, reason: 'unavailable' }; }
    if (!alive.current) return;
    setBusy(false);
    if (result.ok) onDone();
    else if (result.reason === 'conflict') { setConflictAt(sentAt); setConflicted(true); }
    else setFailure(failureText(result, tx));
  };
  return (
    <DialogContent closeLabel={t('close')} onCloseAutoFocus={event => { event.preventDefault(); onCloseFocus(); }}>
      <DialogHeader>
        <DialogTitle>{m('svRenameTitle')}</DialogTitle>
        <DialogDescription>{m('svRenameBody')}</DialogDescription>
      </DialogHeader>
      <form className="space-y-3 break-keep text-sm" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <div className="space-y-1">
          <Label htmlFor={fieldId}>{m('svName')}</Label>
          <Input id={fieldId} value={name} readOnly={busy} aria-invalid={touched && missing ? true : undefined} aria-describedby={touched && missing ? `${fieldId}-error` : undefined} onChange={event => setName(event.target.value)} />
          {touched && missing && <p id={`${fieldId}-error`} role="alert" className="text-xs text-text-danger-label">{m('svNameRequired')}</p>}
        </div>
        {failure && <p role="alert" className="text-xs text-text-danger-label">{failure}</p>}
        {recovery && (
          <div role="alert" className="flex items-center gap-2 text-xs text-text-danger-label">
            <span>{recovery.text}</span>
            {listError && onRetryList && <Button type="button" size="toolbar" variant="ghost" onClick={onRetryList}>{t('retry')}</Button>}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onDone}>{t('cancel')}</Button>
          <Button type="submit" disabled={busy || recovery?.blocked}>{busy ? m('svSaving') : m('svRename')}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

function RowMenu({ item, isDefault, onDetails, onToggleMyMenu, onMakeDefault, onDelete, onRename }: {
  item: Extract<SavedViewListItem, { denied?: false }>; isDefault: boolean;
  onDetails: () => void; onToggleMyMenu?: (id: string) => void; onMakeDefault?: (id: string | null) => void; onDelete?: () => void; onRename?: () => void;
}) {
  const m = useMessages(SAVED_VIEW_MESSAGES);
  const canDelete = onDelete && item.capabilities.canEdit;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button data-more-for={item.view.id} type="button" variant="ghost" size="icon-sm" aria-label={`${item.view.name} ${m('svRowActions')}`}><MoreHorizontal className="h-4 w-4" aria-hidden /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onDetails}>{m('svDetails')}</DropdownMenuItem>
        {onMakeDefault && <DropdownMenuItem onSelect={() => onMakeDefault(isDefault ? null : item.view.id)}>{m(isDefault ? 'svClearDefault' : 'svMakeDefault')}</DropdownMenuItem>}
        {onToggleMyMenu && item.capabilities.canEdit && item.view.kind === 'menu-view' && <DropdownMenuItem onSelect={() => onToggleMyMenu(item.view.id)}>{m(item.view.myMenu ? 'svRemoveFromMyMenus' : 'svAddToMyMenus')}</DropdownMenuItem>}
        {onRename && item.capabilities.canEdit && <DropdownMenuItem onSelect={onRename}>{m('svRename')}</DropdownMenuItem>}
        {canDelete && <DropdownMenuItem onSelect={onDelete}>{m('svRemove')}</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DetailRows({ entry, lang, groupNames, ownerLabel, panels }: {
  entry: Extract<SavedViewListItem, { denied?: false }>; lang: 'ko' | 'en'; groupNames: Record<string, string>; ownerLabel?: (id: string) => string; panels: number;
}) {
  const m = useMessages(SAVED_VIEW_MESSAGES);
  const { view } = entry;
  // Custom groups are never listed here; the guard only narrows the union (ADR-0164).
  const content = summarizeContext('context' in view ? view.context : {}, lang);
  const rows: [string, string][] = [
    [m('svDetailName'), view.name],
    [m('svDetailKind'), kindText(view.kind, lang)],
    [m('svDetailOwner'), ownerLabel?.(view.ownerId) ?? view.ownerId],
    [m('svDetailAudience'), visibilityText(view.visibility, lang, groupNames)],
    [m('svDetailApproval'), approvalText(view.approval, lang)],
    [m('svDetailContent'), content.length ? content.join(' · ') : m('svNoContent')],
  ];
  return (
    <dl className="space-y-1">
      {rows.map(([term, value]) => <div key={term}><dt className="text-text-secondary">{term}</dt><dd className="break-words">{value}</dd></div>)}
      {panels > 0 && <div><dt className="sr-only">{m('svPanelsHeading')}</dt><dd><Badge variant="outline">{panelBadgeText(panels, lang)}</Badge></dd></div>}
    </dl>
  );
}
