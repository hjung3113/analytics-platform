import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { SavedView, SavedViewListItem, SavedViewEntry, ViewApproval } from '@ap/contracts';
import { formatListTime, useI18n, useMessages } from '@ap/kernel';
import { Input, requestFormExit, type FormExitRef } from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';
import { SegmentedRadio } from '../RadioGroup';
import { ViewDetail, ViewRow, rowHasReason, useRowElements, useVanishedLayers } from './ViewParts';
import { approvalText } from './text';
import { type ApprovalRequestInfo, type ViewDecideHandler, type ViewDiagnosis, type ViewRevokeHandler } from './viewInfo';

export type ApprovalQueueStatus = 'pending' | 'approved' | 'rejected' | 'all';

export type ApprovalQueueProps = {
  /** Every entry the caller has; the queue picks the ones with an application behind them. */
  items: readonly SavedViewListItem[];
  /** Applications by view id. Without one, the owner counts as the requester. */
  requests?: Readonly<Record<string, ApprovalRequestInfo>>;
  diagnoses?: Readonly<Record<string, ViewDiagnosis>>;
  currentUserId: string;
  /** The status filter to start on; default awaiting approval. */
  defaultStatus?: ApprovalQueueStatus;
  /** Controlled open detail (the hosting dialog needs it for Escape). Uncontrolled when absent. */
  selectedId?: string | null;
  onSelectedChange?: (id: string | null) => void;
  onOpenReview?: (id: string) => void;
  onDecide?: ViewDecideHandler;
  onRevoke?: ViewRevokeHandler;
  onMigrate?: (id: string) => void;
  personName?: (id: string) => string;
  /** Display name of a share-target group; the id when absent. */
  groupName?: (id: string) => string;
  /** Read-only lines for what a menu view saved beyond its context (charts, layout, panels); the SDK does not read those. */
  describeView?: (view: SavedView) => readonly string[];
  formatTime?: (ms: number) => string;
  /** Called after the store accepted an approve, reject or revoke; the caller refreshes `items`. */
  onDone?: (kind: 'approve' | 'reject' | 'revoke', name: string) => void;
};

/** What `ViewManagement` adds when it owns the open layers; not part of the public props. */
export type QueuePanelProps = ApprovalQueueProps & {
  reasonsId?: string | null;
  onReasonsChange?: (id: string | null) => void;
  /** Row elements shared with the host so it can return focus; own ones when absent. */
  elements?: ReturnType<typeof useRowElements>;
  /** The open detail's exit request, for the host's own ways out; an own one when absent. */
  leave?: FormExitRef;
};

const involves = (entry: SavedViewEntry, request: ApprovalRequestInfo | undefined, userId: string): boolean =>
  entry.view.approval !== 'none' && ((request?.requestedBy ?? entry.view.ownerId) === userId || entry.capabilities.canApprove || entry.capabilities.canRevoke);

/**
 * The applications a requester made or an approver can act on: search, status filter, a scrolling list and the detail.
 * Pending and rejected applications are hidden unless the current user requested them (owner fallback) or can approve or revoke them.
 */
export function ApprovalQueue(props: ApprovalQueueProps) {
  return <QueuePanel {...props} />;
}

export function QueuePanel({ items, requests, diagnoses, currentUserId, defaultStatus = 'pending', selectedId: controlledId, onSelectedChange, reasonsId: controlledReasons, onReasonsChange, elements, leave: hostLeave, onOpenReview, onDecide, onRevoke, onMigrate, personName = id => id, groupName = id => id, describeView, formatTime: suppliedFormatTime, onDone }: QueuePanelProps) {
  const { tx, lang } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const formatTime = suppliedFormatTime ?? formatListTime;
  const [status, setStatus] = useState<ApprovalQueueStatus>(defaultStatus);
  const [query, setQuery] = useState('');
  const [ownId, setOwnId] = useState<string | null>(null);
  const [ownReasons, setOwnReasons] = useState<string | null>(null);
  const selectedId = controlledId !== undefined ? controlledId : ownId;
  const reasonsId = controlledReasons !== undefined ? controlledReasons : ownReasons;
  const select = (id: string | null) => { setOwnId(id); onSelectedChange?.(id); };
  const setReasonsId = (id: string | null) => { setOwnReasons(id); onReasonsChange?.(id); };
  const ownEls = useRowElements();
  const els = elements ?? ownEls;
  const ownLeave = useRef<FormExitRef['current']>(null);
  const leave = hostLeave ?? ownLeave;
  const search = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  // The detail open now, for an answer that comes after the person moved on; null once this panel is gone.
  const openId = useRef<string | null>(null);
  useLayoutEffect(() => { openId.current = selectedId; return () => { openId.current = null; }; }, [selectedId]);
  const settle = useRef<{ id: string; neighbours: string[] } | null>(null);

  const entries = useMemo(() => items.filter((item): item is SavedViewEntry => item.denied !== true && involves(item, requests?.[item.view.id], currentUserId)), [items, requests, currentUserId]);
  const matching = useCallback((byStatus: ApprovalQueueStatus, byQuery: string) => {
    const needle = byQuery.trim().toLowerCase();
    return entries.filter(({ view }) => (byStatus === 'all' || view.approval === byStatus)
      && (needle === '' || [view.name, personName(view.ownerId), personName(requests?.[view.id]?.requestedBy ?? view.ownerId)].some(text => text.toLowerCase().includes(needle))));
  }, [entries, requests, personName]);
  const visible = useMemo(() => matching(status, query), [matching, status, query]);
  // A filter closes the open detail only when it drops that row.
  const narrow = (next: readonly SavedViewEntry[], apply: () => void) => { if (next.some(entry => entry.view.id === selectedId)) apply(); else requestFormExit(leave, apply); };

  // After a decision the opened row may leave this list; focus must not fall to the page.
  useEffect(() => {
    const pending = settle.current;
    if (!pending || root.current?.contains(document.activeElement)) return;
    settle.current = null;
    for (const id of [pending.id, ...pending.neighbours]) if (els.focusRow(id)) return;
    search.current?.focus();
  });

  useVanishedLayers({
    selectedId, reasonsId, visibleIds: visible.map(entry => entry.view.id), reasonIds: visible.filter(entry => rowHasReason(entry, diagnoses?.[entry.view.id])).map(entry => entry.view.id),
    onVanish: ({ selected: detail, reasons }) => { if (detail) select(null); if (reasons) setReasonsId(null); }, els, fallback: search,
  });

  const selected = visible.find(entry => entry.view.id === selectedId);
  const closeDetail = (focusId: string) => { select(null); requestAnimationFrame(() => els.focusRow(focusId)); };
  const onKeyDown = (event: KeyboardEvent) => {
    // A host that controls the layers closes them itself, from anywhere in its surface.
    // The question over a typed reason sits outside this element and keeps its own Escape.
    if (event.key !== 'Escape' || controlledId !== undefined || !event.currentTarget.contains(event.target as Node)) return;
    if (reasonsId) { event.preventDefault(); event.stopPropagation(); const id = reasonsId; setReasonsId(null); els.focusReason(id); }
    else if (selectedId) { event.preventDefault(); event.stopPropagation(); requestFormExit(leave, () => closeDetail(selectedId)); }
  };

  return <div ref={root} className="grid min-h-0 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]" onKeyDown={onKeyDown}>
    <div className="flex min-h-0 flex-col gap-2">
      <Input ref={search} type="search" aria-label={m('svQueueSearch')} placeholder={m('svQueueSearch')} value={query} onChange={event => { const next = event.target.value; narrow(matching(status, next), () => setQuery(next)); }} />
      <SegmentedRadio<ApprovalQueueStatus>
        label={m('svQueueStatus')} value={status} onChange={next => narrow(matching(next, query), () => setStatus(next))}
        options={[
          { value: 'pending', label: m('svQueuePending') },
          ...(['approved', 'rejected'] as ViewApproval[]).map(value => ({ value: value as ApprovalQueueStatus, label: approvalText(value, lang) })),
          { value: 'all', label: m('svQueueAllStatus') },
        ]} />
      <p role="status" className="text-xs text-text-muted">{m('svManageCount', { count: visible.length })}</p>
      {visible.length === 0
        ? <p className="text-sm text-text-muted">{m('svQueueEmpty')}</p>
        : <ul aria-label={m('svQueueList')} className="max-h-96 min-h-0 scrollbar-panel overflow-y-auto">
          {visible.map(entry => {
            const { view } = entry;
            const request = requests?.[view.id];
            return <ViewRow
              key={view.id} entry={entry} selected={view.id === selectedId} diagnosis={diagnoses?.[view.id]} reasonsOpen={reasonsId === view.id}
              onSelect={() => { if (view.id !== selectedId) requestFormExit(leave, () => select(view.id)); }} onToggleReasons={() => setReasonsId(reasonsId === view.id ? null : view.id)}
              rowRef={els.rowRef(view.id)} reasonRef={els.reasonRef(view.id)} personName={personName} formatTime={formatTime}
              meta={request ? `${personName(request.requestedBy)} · v${request.targetVersion}` : undefined} />;
          })}
        </ul>}
    </div>
    {selected && <ViewDetail
      key={selected.view.id} entry={selected} leave={leave} currentUserId={currentUserId} request={requests?.[selected.view.id]} diagnosis={diagnoses?.[selected.view.id]}
      personName={personName} groupName={groupName} describeView={describeView} formatTime={formatTime} onOpenReview={onOpenReview} onDecide={onDecide} onRevoke={onRevoke} onMigrate={onMigrate}
      onClose={() => requestFormExit(leave, () => closeDetail(selected.view.id))}
      onDone={(kind, name) => {
        const handledOpen = openId.current === selected.view.id;
        const at = visible.findIndex(entry => entry.view.id === selected.view.id);
        if (handledOpen || openId.current === null) settle.current = { id: selected.view.id, neighbours: [visible[at + 1], visible[at - 1]].flatMap(entry => entry ? [entry.view.id] : []) };
        if (handledOpen) closeDetail(selected.view.id);
        onDone?.(kind, name);
      }} />}
  </div>;
}
