// TriageQueue — scrollable left column containing triage rows.
// #922: renders the queue-level pending state here (not at the route level) so
// the tablist above stays mounted and focused while a tab refetch runs.
// Renders TriageEmpty when queue is empty — queue-empty copy only when the
// whole queue is known to be empty (queueTotal === 0), tab-scoped copy
// otherwise (FIX1: an unknown total claims nothing about the whole queue).

import { GLOSSARY } from '../../../../lib/copy/glossary';
import { VOC_LIST_LOAD_ERROR_LABELS } from '../../../../lib/copy/voc';
import type { VocListItem } from '@ap/feature-shared';
import { Button, EmptyState, useListMotion } from '@ap/ui';
import type * as React from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type ScrollAnchor, captureScrollAnchors } from '../detail/conversationScroll';
import { TriageEmpty } from './TriageEmpty';
import { TriageRow } from './TriageRow';

export interface TriageQueueProps {
  vocs: VocListItem[];
  children?: React.ReactNode;
  hasMore?: boolean;
  selectedId: string | null;
  activeTab?: string;
  animationContext?: string;
  queueSettled?: boolean;
  onSelect: (id: string) => void;
  /** #922: true while the active tab's queue query loads; shows the pending state in place of rows. */
  queuePending?: boolean;
  /** #935: true when the queue read failed with no rows to show; renders the list load-error state. */
  queueError?: boolean;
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
  queueError,
  onRetryQueue,
  queueTotal,
}: TriageQueueProps): React.ReactElement {
  // #922 FIX1: an unknown total is not evidence of a truly empty queue — only
  // a known zero earns the whole-queue success copy; an unknown (or positive)
  // total gets the neutral tab-empty copy.
  const retryFocusTarget = useRef<HTMLElement>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const listMotion = useListMotion();
  const motionRef = useCallback(
    (node: HTMLDivElement | null) => {
      scrollerRef.current = node;
      listMotion(node);
    },
    [listMotion],
  );
  const anchorSnapshot = useRef<{ ids: string[]; anchors: ScrollAnchor[] }>({ ids: [], anchors: [] });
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
      : vocs.length === 0
        ? 'empty'
        : settledOnce
          ? 'rows'
          : 'cached';
  const tabScopedEmpty = queueTotal !== 0;
  const ids = vocs.map((voc) => voc.id);
  // Hold a surviving visible row's offset when a re-read changes rows above it, reusing conversationScroll geometry.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || phase === 'pending' || phase === 'error' || phase === 'empty') {
      anchorSnapshot.current = { ids: [], anchors: [] };
      return;
    }
    const previous = anchorSnapshot.current;
    const anchor = previous.anchors.find((candidate) => candidate.element.isConnected);
    if (anchor) {
      const prevIdx = previous.ids.indexOf(anchor.id);
      const currIdx = ids.indexOf(anchor.id);
      const changedAbove =
        prevIdx === -1 ||
        currIdx === -1 ||
        currIdx !== prevIdx ||
        previous.ids.slice(0, prevIdx).some((id, idx) => ids[idx] !== id);
      if (changedAbove) {
        const delta = anchor.element.getBoundingClientRect().top - anchor.top;
        if (delta !== 0) scroller.scrollTop += delta;
      }
    }
    anchorSnapshot.current = { ids, anchors: captureScrollAnchors(scroller, ids, scroller) };
  });
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const onScroll = () => {
      anchorSnapshot.current = {
        ids: anchorSnapshot.current.ids,
        anchors: captureScrollAnchors(scroller, anchorSnapshot.current.ids, scroller),
      };
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [context, phase]);
  return (
    <section
      ref={retryFocusTarget}
      aria-label={GLOSSARY.triageQueue}
      tabIndex={-1}
      className="h-full"
    >
      <div
        key={JSON.stringify([context, phase])}
        ref={motionRef}
        className="flex flex-col h-full overflow-y-auto"
      >
        {queuePending === true ? (
          // #922 FIX1: <output> carries the implicit "status" role, so the
          // pending cue reaches assistive tech when the tab changes but rows
          // are still loading.
          <output className="flex items-center justify-center h-full">
            <span className="text-sm text-text-muted">불러오는 중…</span>
          </output>
        ) : queueError === true ? (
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
        ) : vocs.length === 0 ? (
          hasMore === true ? null : <TriageEmpty {...(tabScopedEmpty ? { tabScoped: true } : {})} />
        ) : (
          vocs.map((voc) => (
            <TriageRow
              key={voc.id}
              voc={voc}
              showPostponedMarker={activeTab !== 'waiting'}
              {...(activeTab === 'unassigned' ? { unassignedBadgeTone: 'neutral' as const } : {})}
              selected={voc.id === selectedId}
              onSelect={() => {
                onSelect(voc.id);
              }}
            />
          ))
        )}
        {children}
      </div>
    </section>
  );
}

TriageQueue.displayName = 'TriageQueue';
