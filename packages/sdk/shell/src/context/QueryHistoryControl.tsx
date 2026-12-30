import { useContext, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { GlobalContext, Pair } from '@ap/contracts';
import { useI18n, useMessages, useQueryDraft } from '@ap/kernel';
import { drillHistorySummary, useHostPlatformSelector, useQueryHistory, type QueryHistoryRow } from '@ap/kernel/host';
import { formatQuerySummary, useQueryBarExtension } from '@ap/components';
import { Button, Popover, PopoverAnchor, PopoverContent, PopoverTrigger, isFocusUnclaimed, useRowRemoval } from '@ap/ui';
import { CONDITION_MESSAGES } from './text';
import { QueryBarTools } from './queryBarTools';
import { useLatestRef } from '../latestRef';

type HistoryConfirmation = { kind: 'clear' } | { kind: 'restore'; row: QueryHistoryRow };

function getRestoreButtons(list: HTMLDivElement | null) {
  return Array.from(list?.querySelectorAll<HTMLButtonElement>('[data-history-restore]') ?? []);
}

export function QueryHistoryControl() {
  const { session, revision, paneId, pathname, global, queryHistoryStore } = useHostPlatformSelector(({ session, revision, paneId, pathname, global, queryHistoryStore }) => ({ session, revision, paneId, pathname, global, queryHistoryStore }), 'shallow');
  const [identity, setIdentity] = useState({ session, revision, queryHistoryStore, generation: 0 });
  if (identity.session !== session || identity.revision !== revision || identity.queryHistoryStore !== queryHistoryStore) setIdentity({ session, revision, queryHistoryStore, generation: identity.generation + 1 });
  return <HistorySession key={JSON.stringify([identity.generation, paneId, pathname, global.scopeId])} />;
}
/** Begins an opening, ending one that stands: the second begin joins the read under way. */
function beginOpening(end: RefObject<(() => void) | null>, open: () => () => void) {
  end.current?.();
  end.current = open();
}
/**
 * Lives in the popover's content, so the opening ends when the content leaves the screen: closed, or hidden with its bar. Its body begins an
 * opening when none stands, which is right after its own cleanup: Strict Mode replays this effect for the content that just mounted, and a
 * bar shown again runs it anew. Otherwise the opening began with the commit that opened.
 */
function Opening({ end, open }: { end: RefObject<(() => void) | null>; open: RefObject<() => () => void> }) {
  useLayoutEffect(() => {
    if (end.current === null) beginOpening(end, open.current);
    return () => { end.current?.(); end.current = null; };
  }, [end, open]);
  return null;
}
function HistorySession() {
  const history = useQueryHistory();
  const { dirty } = useQueryDraft();
  const { lang, t } = useI18n();
  const m = useMessages(CONDITION_MESSAGES);
  const { route, equipmentAxes, queryPolicy } = useHostPlatformSelector(({ route, equipmentAxes, queryPolicy }) => ({ route, equipmentAxes, queryPolicy }), 'shallow');
  const extension = useQueryBarExtension();
  // A history row names the page values that candidate restores: the declared drill steps when the menu opts in, then the menu's own items.
  const historySummary = (global: GlobalContext, page: readonly Pair[]) => {
    const own = extension?.historyPageSummary?.(global, page);
    if (!extension?.historyDrill) return own;
    // The declared steps own their keys: a menu item for the same key never replaces the level's `valueLabel` name.
    const steps = new Set(route?.menu.drill?.levels.map(level => level.key));
    return [...drillHistorySummary(route?.menu.drill, page, lang), ...(own ?? []).filter(item => !steps.has(item.key))];
  };
  const tools = useContext(QueryBarTools);
  const external = tools?.folded ? tools : null;
  const [internalOpen, setInternalOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const open = external ? external.active === 'history' : internalOpen;
  // Each opening begins with the commit that opens, before the browser paints, and ends when the content of the popover leaves the screen
  // (Kernel §11.2). `end` holds the end of the opening that stands, or null when none stands; `Opening`, which lives in that content, is
  // the other half of the pair. Opened again while the closing content is still there, the opening that stands is replaced.
  const openList = useLatestRef(history.open);
  const end = useRef<(() => void) | null>(null);
  useLayoutEffect(() => { if (open) beginOpening(end, openList.current); }, [open, openList]);
  const [confirmation, setConfirmation] = useState<HistoryConfirmation | null>(null);
  const restorePromptId = useId();
  const content = useRef<HTMLDivElement>(null);
  const focusTrigger = () => (external?.anchorRef ?? trigger).current?.focus();
  // The trigger gets the focus back when the popover closes while its content holds the focus, or nothing holds it; a control outside keeps it.
  const returnFocus = () => { if (isFocusUnclaimed() || content.current?.contains(document.activeElement)) focusTrigger(); };
  const setOpen = (value: boolean) => {
    setConfirmation(null);
    if (external) { if (!value) external.close(); }
    else setInternalOpen(value);
  };
  const list = useRef<HTMLDivElement>(null);
  const removal = useRowRemoval(list);
  const clearButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const confirmationFocus = useRef<'cancel' | 'clear' | 'list' | null>(null);
  useLayoutEffect(() => {
    const target = confirmationFocus.current;
    confirmationFocus.current = null;
    if (target === 'cancel') cancelButton.current?.focus();
    else if (target === 'clear') clearButton.current?.focus();
    else if (target === 'list') list.current?.focus();
  });
  if (history.status === 'disabled') return null;
  // The row may be read again, or leave, while the question stands.
  const asked = confirmation?.kind === 'restore' ? history.entries.find(row => row.key === confirmation.row.key) : undefined;
  const restore = async (row: QueryHistoryRow) => {
    const popover = content.current;
    const restored = await history.restore(row);
    // Only the popover the restore was asked in is closed by it, and only then the focus returns: a tool that took its place stays open.
    if (restored && popover !== null && content.current === popover) { setOpen(false); returnFocus(); }
  };
  const choose = (row: QueryHistoryRow) => {
    if (row.status !== 'ready') return;
    if (dirty.length === 0) { void restore(row); return; }
    confirmationFocus.current = 'cancel';
    setConfirmation({ kind: 'restore', row });
  };
  const dismissRestore = (row: QueryHistoryRow) => {
    setConfirmation(null);
    const button = getRestoreButtons(list.current)[history.entries.findIndex(entry => entry.key === row.key)];
    (button ?? list.current)?.focus();
  };
  const keyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); setOpen(false); focusTrigger(); return; }
    const buttons = getRestoreButtons(list.current);
    if (buttons.length === 0) return;
    const index = buttons.findIndex(button => button.parentElement?.contains(document.activeElement));
    let next: number;
    switch (event.key) {
      case 'Home': next = 0; break;
      case 'End': next = buttons.length - 1; break;
      case 'ArrowDown': next = (index + 1) % buttons.length; break;
      case 'ArrowUp': next = index <= 0 ? buttons.length - 1 : index - 1; break;
      default: return;
    }
    event.preventDefault();
    buttons[next].focus();
    buttons[next].scrollIntoView?.({ block: 'nearest' });
  };
  const time = (epoch: number) => {
    const minutes = Math.max(0, Math.floor((Date.now() - epoch) / 60_000));
    if (minutes === 0) return m('historyJustNow');
    return new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(-(minutes < 60 ? minutes : minutes < 1440 ? Math.floor(minutes / 60) : Math.floor(minutes / 1440)), minutes < 60 ? 'minute' : minutes < 1440 ? 'hour' : 'day');
  };
  return <Popover open={open && !queryPolicy.autoApplyingDefault} onOpenChange={setOpen}>
    {external ? <PopoverAnchor virtualRef={external.anchorRef} /> : <PopoverTrigger asChild><Button ref={trigger} type="button" variant="ghost" size="toolbar" disabled={queryPolicy.autoApplyingDefault}>{m('historyButton')}</Button></PopoverTrigger>}
    <PopoverContent ref={content} align="end" aria-label={m('historyDialogLabel')} className="w-96 max-w-[calc(100vw-2rem)]"
      onOpenAutoFocus={event => { event.preventDefault(); list.current?.focus(); }}
      onCloseAutoFocus={event => { if (!external) return; event.preventDefault(); returnFocus(); }}
      onEscapeKeyDown={() => { setOpen(false); focusTrigger(); }}>
      <Opening end={end} open={openList} />
      <div className="space-y-2">
      <p className="text-xs text-text-secondary">{m('historyRestoresNote')}</p>
      {history.status === 'unavailable' && <p role="status" className="text-xs text-text-secondary">{m('historyUnavailable')}</p>}
      {history.status === 'loading' && <p role="status" className="text-xs text-text-secondary">{m('historyChecking')}</p>}
      <div ref={list} role="list" aria-label={m('historyListLabel')} tabIndex={-1} onKeyDown={keyboard} className="max-h-80 overflow-auto">
        {history.entries.map((row, index) => {
          const summary = row.status === 'ready' ? formatQuerySummary(row.candidate.global, { lang, axes: equipmentAxes, context: route?.menu.context, pageSummary: historySummary(row.candidate.global, row.candidate.page) }) : row.status === 'loading' ? m('historyChecking') : m('historyRowUnavailable');
          return <div key={row.key} role="listitem" className="flex items-start gap-1">
            <button type="button" data-history-restore="" aria-disabled={row.status !== 'ready' || undefined} onClick={() => choose(row)} className="min-w-0 flex-1 rounded p-2 text-left text-xs text-text-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring">
              <span className="block [overflow-wrap:anywhere]">{summary}</span>
              <span className="block text-text-muted">{time(row.lastAppliedAt)}</span>
              {row.status === 'unavailable' && <span>{row.reason === 'invalid' ? m('historyRowInvalidReason') : m('historyRowForbiddenReason')}</span>}
            </button>
            <Button ref={removal.control(row.key)} type="button" variant="ghost" size="toolbar" aria-label={m('historyRemoveRowLabel', { index: index + 1 })} onClick={() => { void history.remove(row.id); }}>{m('historyRemove')}</Button>
          </div>;
        })}
      </div>
      {history.status === 'ready' && history.entries.length === 0 && <p className="text-xs text-text-secondary">{m('historyEmpty')}</p>}
      {confirmation?.kind === 'restore' && <div role="group" aria-labelledby={restorePromptId} className="flex flex-col gap-2">
        <span id={restorePromptId} className="text-xs text-text-secondary">{m('historyConfirmRestorePrompt')}</span>
        <div className="flex items-center gap-2">
          <Button ref={cancelButton} type="button" variant="ghost" size="toolbar" onClick={() => dismissRestore(confirmation.row)}>{t('cancel')}</Button>
          <Button type="button" variant="secondary" size="toolbar" aria-disabled={asked?.status !== 'ready' || undefined} onClick={() => { if (asked?.status !== 'ready') return; dismissRestore(asked); void restore(asked); }}>{m('historyConfirmRestoreAction')}</Button>
        </div>
      </div>}
      {confirmation?.kind === 'clear' && <div role="group" aria-label={m('historyConfirmClearGroup')} className="flex flex-wrap items-center gap-2">
        <span className="basis-full text-xs text-text-secondary">{m('historyConfirmClearPrompt')}</span>
        <Button ref={cancelButton} type="button" variant="ghost" size="toolbar" onClick={() => { confirmationFocus.current = 'clear'; setConfirmation(null); }}>{t('cancel')}</Button>
        <Button type="button" variant="secondary" size="toolbar" onClick={() => { confirmationFocus.current = 'list'; setConfirmation(null); void history.clear(); }}>{m('historyConfirmClearAction')}</Button>
      </div>}
      {!confirmation && <Button ref={clearButton} type="button" variant="ghost" size="toolbar" disabled={history.entries.length === 0} onClick={() => { confirmationFocus.current = 'cancel'; setConfirmation({ kind: 'clear' }); }}>{m('historyClearAll')}</Button>}
      </div>
    </PopoverContent>
  </Popover>;
}
