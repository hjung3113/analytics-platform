// TriageQueue — scrollable left column containing triage rows.
// #922: renders the queue-level pending state here (not at the route level) so
// the tablist above stays mounted and focused while a tab refetch runs.
// Renders TriageEmpty when queue is empty — queue-empty copy only when the
// whole queue is known to be empty (queueTotal === 0), tab-scoped copy
// otherwise (FIX1: an unknown total claims nothing about the whole queue).

import { ListSection } from '../../../../components/ListFrame';
import type { RereadFailure } from '../../../../components/RereadFailedNotice';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import { VOC_LIST_LOAD_ERROR_LABELS } from '../../../../lib/copy/voc';
import { VOC_TRIAGE_PAGING_COPY } from '../../../../lib/copy/voc-views';
import type { VocListItem } from '@ap/feature-shared';
import { Button, EmptyState } from '@ap/ui';
import type * as React from 'react';
import { useRef, useState } from 'react';
import { TriageEmpty } from './TriageEmpty';
import { TriageQueueLoading, TriageQueueTable } from './TriageQueueTable';

/** The next page control of the queue is composed by its caller. */
const NO_MORE = { hasMore: false, loadingMore: false, failed: false, unavailable: false };

export interface TriageQueueProps {
  vocs: VocListItem[];
  /** Under the rows. A function is asked in every state, so that a control in it can keep the focus; a node stands only under an answer. */
  children?: React.ReactNode | ((drawn: boolean) => React.ReactNode);
  hasMore?: boolean;
  selectedId: string | null;
  activeTab?: string;
  animationContext?: string;
  queueSettled?: boolean;
  onSelect: (id: string) => void;
  /** #922: true while the active tab's queue query loads; shows the pending state in place of rows. */
  queuePending?: boolean;
  /** False while a tab that answered empty is read again: one line says so, and no placeholder rows come and go. */
  queueFirstRead?: boolean;
  /** #935: true when the queue read failed with no rows to show; renders the list load-error state. */
  queueError?: boolean;
  /** The queue on screen could not be read again: told above the rows, which stay. */
  reread?: RereadFailure | null;
  /** #935: retry handler wired to the load-error state's button. */
  onRetryQueue?: () => void;
  /** #922: whole-queue total; a tab can be empty while the queue is not. */
  queueTotal?: number;
}

export function TriageQueue({
  vocs,
  children,
  hasMore,
  selectedId,
  activeTab,
  animationContext,
  queueSettled = true,
  onSelect,
  queuePending,
  queueFirstRead = true,
  queueError,
  reread = null,
  onRetryQueue,
  queueTotal,
}: TriageQueueProps): React.ReactElement {
  // #922 FIX1: an unknown total is not evidence of a truly empty queue — only
  // a known zero earns the whole-queue success copy; an unknown (or positive)
  // total gets the neutral tab-empty copy.
  const retryFocusTarget = useRef<HTMLElement>(null);
  const context = animationContext ?? activeTab;
  const [settlement, setSettlement] = useState({ context, settled: queueSettled });
  const settledOnce = queueSettled || (settlement.context === context && settlement.settled);
  // Adjust before committing rows: the first fresh response remounts the cached boundary.
  // Later refetches in this context retain its boundary and scroll for optimistic removals.
  if (settlement.context !== context || settlement.settled !== settledOnce) {
    setSettlement({ context, settled: settledOnce });
  }
  const phase = queuePending
    ? 'pending'
    : queueError
      ? 'error'
      : settledOnce ? 'rows' : 'cached';
  const tabScopedEmpty = queueTotal !== 0;
  const drawn = phase !== 'pending' && phase !== 'error';
  const footer = typeof children === 'function' ? children(drawn) : drawn && children;
  return (
    <ListSection
      sectionRef={retryFocusTarget}
      view={{
        body: phase === 'pending' ? 'waiting' : phase === 'error' ? 'failed' : vocs.length === 0 && hasMore !== true ? 'empty' : 'rows',
        notice: drawn ? reread : null,
        error: null,
        retry: () => onRetryQueue?.(),
        paused: false,
        more: NO_MORE,
      }}
      region={{ 'aria-label': GLOSSARY.triageQueue, className: 'flex h-full flex-col' }}
      scroll={{ className: 'flex min-h-0 flex-1 flex-col overflow-y-auto bg-surface-card' }}
      {...(context !== undefined ? { resetScroll: context } : {})}
      waiting={
        // #922 FIX1: <output> carries the implicit "status" role, so the
        // pending cue reaches assistive tech when the tab changes but rows
        // are still loading.
        <>
          <output className={queueFirstRead ? 'sr-only' : 'flex h-full items-center justify-center text-sm text-text-muted'}>불러오는 중…</output>
          {queueFirstRead && <TriageQueueLoading />}
        </>
      }
      failed={
        // #935: a failed queue read with no rows must not pass for an empty
        // queue; mirror VocList's error state so the failure is visible and
        // retryable inside the queue column.
        <div role="alert">
          <EmptyState
            title={VOC_LIST_LOAD_ERROR_LABELS.title}
            body={VOC_LIST_LOAD_ERROR_LABELS.body}
            action={
              onRetryQueue !== undefined ? (
                <Button
                  onClick={() => {
                    retryFocusTarget.current?.focus();
                    onRetryQueue();
                  }}
                  type="button"
                >
                  {VOC_LIST_LOAD_ERROR_LABELS.retry}
                </Button>
              ) : undefined
            }
          />
        </div>
      }
      empty={<TriageEmpty {...(tabScopedEmpty ? { tabScoped: true } : {})} />}
      footer={footer && (
        <div className="text-xs text-text-muted">
          {drawn && hasMore && <p className="px-3 py-2">{VOC_TRIAGE_PAGING_COPY.partial(vocs.length)}</p>}
          {footer}
        </div>
      )}
    >
      {vocs.length > 0 && (
        // The rows of another answer are another list: nothing moves from one to the other.
        <TriageQueueTable key={JSON.stringify([context, phase])} vocs={vocs} selectedId={selectedId} showPostponed={activeTab !== 'waiting'} onSelect={onSelect} />
      )}
    </ListSection>
  );
}

TriageQueue.displayName = 'TriageQueue';
