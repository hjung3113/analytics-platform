import { useMessages, useI18n, usePlatform, usePlatformQuery } from '@ap/kernel';
import { NOTICE_VOC_MESSAGES } from '../messages';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, Inbox, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react';
import type { Notice, NoticeListPage } from '@ap/contracts';
import { PlatformPage, QueryView, StateMessage } from '@ap/components';
import { Button, cn, isFocusUnclaimed } from '@ap/ui';
import { groupNotices, longDate, pickText, seoulWallClock, shortDate } from '../notice-model';
import { FailureMessage, NoticeDeleteDialog, NoticeFormDialog, type WriteDone } from './NoticeDialogs';
import { noticeDeleteFailure, useNoticeDelete } from './useNoticeDelete';

type Session = ReturnType<typeof usePlatform>['session'];
/** A dialog remembers the session it was opened under: another session or lost write access closes it. */
type Dialog = ({ kind: 'form'; notice: Notice | null } | { kind: 'delete'; notice: Notice }) & { session: Session };

/**
 * 공지 (#1290 L): list + reading pane. Reads need `notice:view`; write controls show only with `console:access`
 * (a hint — the server decides). Only the Kernel notice ports are used, so the Home banner refresh the app assembly
 * wraps around the notice writes applies. `clock` is the Seoul wall clock (injected by tests).
 */
export function NoticesScreen({ clock }: { clock: () => string }) {
  const m = useMessages(NOTICE_VOC_MESSAGES);
  const { lang } = useI18n();
  const { adapter, can, session, pageParam, setPage } = usePlatform();
  const ko = lang === 'ko';
  const deletion = useNoticeDelete(ko);
  const { done: deleteDone } = deletion;
  const query = usePlatformQuery<NoticeListPage>(signal => adapter.listNotices(signal), { identity: 'session', refreshEpoch: deletion.epoch });
  const { status, completedAt, refetch } = query;
  const [openDialog, setDialog] = useState<Dialog | null>(null);
  const [expiredOpen, setExpiredOpen] = useState<boolean | null>(null);
  const canWrite = can('console:access');
  // null = absent; any present value (even '') is checked against the list (06 §6.4).
  const focus = pageParam('focus');
  const dialog = openDialog && canWrite && openDialog.session === session ? openDialog : null;
  useEffect(() => { if (openDialog && !dialog) setDialog(null); }, [openDialog, dialog]);
  const listRef = useRef<HTMLDivElement>(null);
  const regionRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLElement>(null);
  // A newly mounted screen starts at the Provider's latest completion.
  const seenDelete = useRef(deleteDone?.seq ?? 0);
  const [focusAfterRead, setFocusAfterRead] = useState<{ completedAt: number | null } | null>(null);
  const afterDelete = useRef<HTMLElement | null>(null);
  const openWith = (next: { kind: 'form'; notice: Notice | null } | { kind: 'delete'; notice: Notice }) => setDialog({ ...next, session });

  /** After a delete the focus goes to the next row, else to the list region, which stays mounted in the populated and the empty state. */
  const noteDeleted = useCallback((id: string) => {
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-notice-id]') ?? []);
    const index = rows.findIndex(row => row.dataset.noticeId === id);
    afterDelete.current = (index >= 0 ? rows[index + 1] : undefined) ?? regionRef.current;
    setFocusAfterRead({ completedAt });
  }, [completedAt]);

  useEffect(() => {
    if (!deleteDone || deleteDone.seq <= seenDelete.current) return;
    seenDelete.current = deleteDone.seq;
    if (deleteDone.id !== focus) return;
    noteDeleted(deleteDone.id);
    setPage({ focus: null });
  }, [deleteDone, focus, noteDeleted, setPage]);

  useEffect(() => {
    if (!focusAfterRead || status !== 'done' || completedAt === focusAfterRead.completedAt) return;
    const target = afterDelete.current;
    afterDelete.current = null;
    setFocusAfterRead(null);
    const holder = document.activeElement;
    if (!isFocusUnclaimed() && holder?.isConnected && !paneRef.current?.contains(holder)) return;
    (target?.isConnected ? target : regionRef.current)?.focus();
  }, [focusAfterRead, status, completedAt]);

  const onDone = (done: WriteDone) => {
    setDialog(null);
    if (done.kind === 'cancel') return;
    if (done.kind === 'saved') {
      deletion.dismiss(done.id);
      setPage({ focus: done.id });
    } else if (done.kind === 'deleted' && done.id === focus) {
      noteDeleted(done.id);
      setPage({ focus: null });
    }
    refetch();
  };

  const rejected = (value: string) => <StateMessage tone="warning" icon={<AlertTriangle className="size-4" aria-hidden />}
    title={m('noticesNoticeNotFound')}
    body={m('noticesTheNoticeInTheAddress', { value })}
    action={<Button size="sm" variant="secondary" onClick={() => setPage({ focus: null })}>{m('noticesClearValue')}</Button>} />;

  const siteLabel = (notice: Notice) => notice.scopeId === null ? m('noticesAll') : (session.scopes.find(s => s.id === notice.scopeId)?.label ?? notice.scopeId);

  const items = query.response?.data?.items ?? [];
  const { active, expired } = groupNotices(items, clock());
  const failureOf = (notice: Notice) => noticeDeleteFailure(deletion.of(notice));
  const hasEndedFailure = expired.some(failureOf);
  // Remember a failure-driven opening so only a toggle press closes it.
  if (hasEndedFailure && expiredOpen !== true) setExpiredOpen(true);

  const body = () => {
    const selected = focus !== null ? items.find(n => n.id === focus) ?? null : null;
    const attempt = selected ? deletion.of(selected) : undefined;
    const failure = noticeDeleteFailure(attempt);
    const sending = attempt?.phase === 'sending';
    const open = expiredOpen ?? (selected !== null && expired.includes(selected));
    const row = (notice: Notice, ended: boolean) => {
      const rowFailure = notice.id === focus ? null : failureOf(notice);
      return <li key={notice.id}>
        <button type="button" data-notice-id={notice.id} aria-current={notice.id === focus ? 'true' : undefined} onClick={() => setPage({ focus: notice.id })}
          className={cn('flex w-full flex-col gap-0.5 border-b border-border-subtle px-3 py-2 text-left hover:bg-surface-row-hover', notice.id === focus && 'bg-surface-row-selected', ended && 'text-text-muted')}>
          <span className="flex items-center justify-between gap-2 text-xs text-text-muted"><span>{siteLabel(notice)}</span><span>{shortDate(notice.until)}</span></span>
          <span className="flex items-center gap-2 text-sm">
            {pickText(notice.title, lang)}
            {rowFailure && <AlertTriangle className="size-3.5 shrink-0 text-text-muted" role="img"
              aria-label={m(rowFailure.kind === 'retry' ? 'noticesDeleteUnconfirmed' : 'noticesDeleteFailed')} />}
          </span>
        </button>
      </li>;
    };
    let pane;
    if (focus !== null && !selected) {
      // 06 §6.4: an unknown value is rejected and kept in the address; only the user clears it.
      pane = rejected(focus);
    } else if (selected) {
      pane = <article ref={paneRef} aria-label={pickText(selected.title, lang)} className="grid gap-3 p-4">
        {failure && <FailureMessage failure={failure} ko={ko} retryPending={sending}
          onReload={() => { deletion.dismiss(selected.id); refetch(); }}
          onRetry={() => deletion.remove(selected)} />}
        <div className="flex items-start justify-between gap-3">
          <div className="grid gap-1">
            <p className="text-xs text-text-muted">{m('noticesTargetSite')}: {siteLabel(selected)} · {m('noticesEnds')} {longDate(selected.until)}</p>
            <h2 className="text-base font-semibold">{pickText(selected.title, lang)}</h2>
          </div>
          {canWrite && <div className="flex shrink-0 gap-2">
            <Button size="sm" variant="secondary" onClick={() => openWith({ kind: 'form', notice: selected })}><Pencil className="size-3.5" aria-hidden />{m('noticesEdit')}</Button>
            <Button size="sm" variant="secondary" loading={sending}
              onClick={() => deletion.canRestore ? deletion.remove(selected) : openWith({ kind: 'delete', notice: selected })}>
              <Trash2 className="size-3.5" aria-hidden />{m('noticesDelete')}
            </Button>
          </div>}
        </div>
        <p className="whitespace-pre-wrap text-sm">{pickText(selected.content, lang)}</p>
      </article>;
    } else {
      pane = <p className="p-4 text-sm text-text-muted">{m('noticesPickANoticeFromTheList')}</p>;
    }
    return <div className="grid min-h-96 grid-cols-1 rounded-md border border-border-subtle md:grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]">
      <div ref={listRef} className="border-b border-border-subtle md:border-b-0 md:border-r">
        <h2 className="border-b border-border-subtle px-3 py-2 text-sm font-semibold">{m('noticesNoticeList')}</h2>
        {active.length === 0 && <p className="border-b border-border-subtle p-3 text-sm text-text-muted">{m('noticesNoActiveNotices')}</p>}
        <ul aria-label={m('noticesActiveNotices')}>{active.map(n => row(n, false))}</ul>
        {expired.length > 0 && <div>
          <button type="button" aria-expanded={open} aria-disabled={hasEndedFailure || undefined}
            onClick={() => { if (!hasEndedFailure) setExpiredOpen(!open); }} className="flex w-full items-center gap-1 px-3 py-2 text-xs text-text-muted hover:bg-surface-row-hover">
            {open ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
            {m('noticesEnded', { length: expired.length })}
          </button>
          {open && <ul aria-label={m('noticesEndedNotices')}>{expired.map(n => row(n, true))}</ul>}
        </div>}
      </div>
      <section aria-label={m('noticesNoticeContent')}>{pane}</section>
    </div>;
  };

  return <PlatformPage
    description={m('noticesActiveNoticesEndedNotices')}
    primaryAction={canWrite ? <Button size="sm" onClick={() => openWith({ kind: 'form', notice: null })}><Plus className="size-3.5" aria-hidden />{m('noticesWriteNotice')}</Button> : undefined}>
    {focus !== null && query.response?.outcome === 'empty' && rejected(focus)}
    <div ref={regionRef} role="region" aria-label={m('noticesNoticeListArea')} tabIndex={-1} className="focus-visible:rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring">
      {query.response?.outcome === 'empty'
        // The Kernel's empty body tells the user to change query conditions this screen does not have: say plainly there are no notices.
        ? <StateMessage icon={<Inbox className="size-4" aria-hidden />} title={m('noticesNoNotices')}
          action={canWrite ? <Button size="sm" onClick={() => openWith({ kind: 'form', notice: null })}>{m('noticesWriteNotice2')}</Button> : undefined} />
        : <QueryView widgetName={m('noticesNotices')} query={query}>
          {body}
        </QueryView>}
    </div>
    {dialog?.kind === 'form' && <NoticeFormDialog key={dialog.notice?.id ?? 'new'} notice={dialog.notice} ko={lang === 'ko'} scopes={session.scopes} onDone={onDone} />}
    {dialog?.kind === 'delete' && <NoticeDeleteDialog notice={dialog.notice} ko={ko} onDone={onDone} />}
  </PlatformPage>;
}

export default function Notices() {
  return <NoticesScreen clock={seoulWallClock} />;
}
