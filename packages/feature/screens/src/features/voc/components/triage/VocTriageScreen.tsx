// VocTriageScreen — shell of the triage view.
//
// Prototype ref: screen-voc-create.jsx:589-697 (TriageScreen)
// Receives triage tab, managed system filter, selected VOC id, and handlers
// from TriageRoute. Composes TriageQueue + TriagePanel within WorkbenchShell
// scroll body.
//
// C3.2: the screen controller passes optimisticRemove + optimisticRestore
// into TriagePanel so the panel can drive queue side-effects on mutation.

import { type ListRead, listView } from '../../../../lib/query/list-view';
import { useFocusHandOver } from '../../../../components/useFocusHandOver';
import { CreateFindingModal } from '../../../cross-system/create-finding/CreateFindingModal';
import { VocHeaderActions } from '../detail/DetailHeader';
import { SummaryPermissionBody } from '../detail/SummaryPermissionView';
import { VOC_LIST_LOAD_ERROR_LABELS } from '../../../../lib/copy/voc';
import { type VocDetailResult, useVocDetail } from '../../../../lib/cross-system/useVocDetail';
import { withdrawsRecord } from '../../../../lib/query/refused-read';
import type { ReadOutcome } from '../../../../lib/query/useReadOutcome';
import { vocDetailQueryKey } from '../../../../lib/cross-system/vocQueryKeys';
import { TRIAGE_STATE_LABELS } from '../../../../lib/copy/enum-labels';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import { VOC_TRIAGE_PAGING_COPY, VOC_TRIAGE_TAB_LABELS } from '../../../../lib/copy/voc-views';
import { useHostSeam } from '../../../../lib/host/host-seam';
import { useFullscreenPanel } from '../../../../lib/panel/useFullscreenPanel';
import type { VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import {
  DetailPanelFullscreenContext,
  DetailPanelFullscreenToggle,
  DetailPanelReadingColumn,
  Button,
  cn,
  ListToolbar,
  type ListToolbarTab,
  ToolbarKicker,
} from '@ap/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import type * as React from 'react';
import { VocAreaFilterSelect } from '../VocAreaFilterSelect';
import { PanelContent } from './PanelContent';
import { TriagePanel } from './TriagePanel';
import { TriageQueue } from './TriageQueue';
import { useVocTriageScreenController } from './useVocTriageScreenController';
import { useVocAreaChoices } from '../../hooks/useVocAreaChoices';
import { type TriageOwnWrites, shownRow, useTriageOwnWrites } from '../../hooks/useTriageOwnWrites';
import type { TriagePanelDrafts } from '../../hooks/useTriagePanelState';
import type { TriageInput } from '../../lib/triage-types';

export type TriageTab = 'unassigned' | 'untriaged' | 'high' | 'waiting';

/**
 * What the queue column shows: `heldRows` were answered, `drawnRows` are left after the writes of this screen. Only the first read
 * expects rows (`queueFirstRead`): a tab that answered empty keeps its width and says in one line that it is read again.
 */
export function triageQueuePhase(read: ListRead | undefined, drawnRows: number, heldRows = drawnRows, beside: readonly ListRead[] = []) {
  if (!read) return { queuePending: false, queueFirstRead: false, queueError: false, reread: null };
  // Rows taken out here do not make the queue an empty answer while it is read again.
  const emptiedHere = drawnRows === 0 && heldRows > 0 && (read.isFetching || read.error !== null);
  const view = listView({ reads: [emptiedHere ? { ...read, isPlaceholderData: true } : read], beside, rows: drawnRows });
  const queuePending = view.body === 'waiting' || (view.body === 'empty' && read.isFetching);
  return {
    queuePending,
    queueFirstRead: queuePending && read.data === undefined,
    queueError: view.body === 'failed',
    reread: view.notice,
    onRetryQueue: view.retry,
  };
}

export interface VocTriageScreenProps {
  panelDrafts?: TriagePanelDrafts;
  ownWrites?: TriageOwnWrites;
  items: VocListItem[];
  queueFooter?: React.ComponentProps<typeof TriageQueue>['children'];
  hasMore?: boolean;
  selectedId: string | null;
  selectionRead?: { outcome: ReadOutcome; busy: boolean; refetch: () => Promise<unknown> };
  activeTab: TriageTab;
  /** How the active tab's queue read stands. What the column shows for it depends on the rows that are drawn (`triageQueuePhase`). */
  queueRead?: ListRead;
  /** The read behind `queueTotal` and `tabCounts`, while they are shown. */
  countsRead?: ListRead;
  /** False while there is no queue answer to read rows from: before the first one, and after a refusal withdrew it. */
  queueAnswered?: boolean;
  /** Exclusion context: tab and Managed System scope, independent of selection/pin. */
  queueContext?: string;
  /** True only after a successful, non-placeholder queue read, with no fetch in flight. */
  queueSettled?: boolean;
  /** Every VOC waiting for triage: a tab can be empty while the queue is not. */
  queueTotal?: number;
  /** Selected Managed System, scoping the Area options. */
  managedSystemId?: string;
  /** URL `filter.analytics_area`: absent = all areas, `unset`, or an area id. */
  areaFilter?: string;
  onAreaChange?: (next: string | undefined) => void;
  tabCounts?: Partial<Record<TriageTab, number>>;
  processedCount?: number;
  onProcessed?: (delta: 1 | -1) => void;
  onAdvanceVoc?: (id: string | null) => void;
  onSelectVoc: (id: string) => void;
  onTabChange: (tab: TriageTab) => void;
  onConfirmSuccess?: (voc: VocListItem, dismissUndo: () => void, confirmation: TriageInput) => void;
  onUndoConfirm?: (confirmation: TriageInput) => void;
  onPublicUpdateHoldChange?: (held: boolean) => void;
}

const TRIAGE_TABS: { value: TriageTab; label: string }[] = [
  { value: 'unassigned', label: VOC_TRIAGE_TAB_LABELS.unassigned },
  { value: 'untriaged', label: TRIAGE_STATE_LABELS.untriaged },
  { value: 'high', label: VOC_TRIAGE_TAB_LABELS.high },
  { value: 'waiting', label: VOC_TRIAGE_TAB_LABELS.waiting },
];
const TRIAGE_QUEUE_PANEL_ID = 'triage-queue-panel';

/** Holds the panel. It takes the focus when only its content changes, and gives it to the selected tab when it leaves itself. */
function PanelFrame({ className, tab, children }: {
  className: string;
  tab: () => HTMLElement | null | undefined;
  children: React.ReactNode;
}): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useFocusHandOver(ref, tab);
  return <div ref={ref} tabIndex={-1} className={cn('outline-hidden', className)}>{children}</div>;
}

export function VocTriageScreen({
  panelDrafts,
  ownWrites: sharedOwnWrites,
  items,
  queueFooter,
  hasMore,
  selectedId,
  selectionRead,
  activeTab,
  queueRead,
  countsRead,
  queueAnswered = true,
  queueContext,
  queueSettled,
  queueTotal,
  managedSystemId,
  areaFilter,
  onAreaChange,
  tabCounts,
  processedCount = 0,
  onProcessed,
  onAdvanceVoc,
  onSelectVoc,
  onTabChange,
  onConfirmSuccess,
  onUndoConfirm,
  onPublicUpdateHoldChange,
}: VocTriageScreenProps): React.ReactElement {
  const { hostOwnsTitle } = useHostSeam();
  const rootRef = useRef<HTMLDivElement>(null);
  const [pendingFocus, setPendingFocus] = useState<{
    id: string | null;
    sourceId: string | null;
    context: string;
  } | null>(null);
  const queryClient = useQueryClient();
  // Undo does not reselect or refocus the restored VOC (owner, 2026-10-10: cost > gain).
  // To reinstate, see #957 (reselection) and #964 (focus correction after sonner's focus return).
  function handleAdvanceVoc(id: string | null): void {
    setPendingFocus({ id, sourceId: selectedId, context: queueContext ?? activeTab });
    if (onAdvanceVoc) onAdvanceVoc(id);
    else if (id !== null) onSelectVoc(id);
  }
  function handleSelectVoc(id: string): void {
    setPendingFocus(null);
    onSelectVoc(id);
  }
  const {
    liveQueue,
    selectedVoc,
    createFindingTarget,
    handleAct,
    handleOptimisticRemove,
    handleOptimisticPostpone,
    handleOptimisticRestore,
    handleOptimisticRollback,
    handleArchived,
    closeCreateFinding,
  } = useVocTriageScreenController({
    items,
    selectedId,
    activeTab,
    onAdvanceVoc: handleAdvanceVoc,
    queueContext: queueContext ?? activeTab,
    queueSettled: queueSettled === true,
  });
  const localOwnWrites = useTriageOwnWrites();
  const ownWrites = sharedOwnWrites ?? localOwnWrites;
  const queueRows = useMemo(() => liveQueue.map((voc) => shownRow(voc, ownWrites)), [liveQueue, ownWrites]);
  const areaChoices = useVocAreaChoices(managedSystemId, onAreaChange !== undefined);
  const queuePhase = triageQueuePhase(queueRead, queueRows.length, items.length, [...(countsRead ? [countsRead] : []), ...areaChoices.reads]);
  const { queuePending, queueFirstRead, queueError } = queuePhase;
  // The VOC whose panel is on screen: the selected one, or the first of the queue. If its row
  // leaves by a server answer of the queue while its own detail read is running, keep it on screen
  // until that read ends; if it holds a summary, keep the summary view until another selection, a
  // changed queue context (for the first of the queue), or a non-summary detail answer.
  const shownContext = queueContext ?? activeTab;
  const detailState = (id: string) =>
    queryClient.getQueryCache().find<VocDetailResult>({ queryKey: vocDetailQueryKey(id), exact: true })
      ?.state;
  const holdsSummary = (id: string): boolean => {
    const data = detailState(id)?.data;
    return data !== undefined && !('title' in data);
  };
  const isDetailFetching = (id: string): boolean => detailState(id)?.fetchStatus === 'fetching';
  const [shown, setShown] = useState<{
    id: string;
    voc: VocListItem | null;
    selectedId: string | null;
    context: string;
  } | null>(null);
  const sameSelection = shown !== null && shown.selectedId === selectedId;
  const sameContext = shown !== null && shown.context === shownContext;
  const selectionFailed = selectionRead?.outcome === 'failed' || selectionRead?.outcome === 'refused';
  const keepsShown = sameSelection && sameContext && queueAnswered && selectionRead?.outcome !== 'refused';
  const waitingForDetail =
    keepsShown &&
    shown.voc !== null &&
    !items.some((voc) => voc.id === shown.id) &&
    !holdsSummary(shown.id) &&
    isDetailFetching(shown.id);
  const keepsShownSummary = keepsShown && holdsSummary(shown.id);
  const shownId = waitingForDetail || keepsShownSummary ? shown.id : (selectedVoc?.id ?? null);
  const nextShownVoc = waitingForDetail ? shown.voc : keepsShownSummary ? null : selectedVoc;
  if (
    shownId !== (shown?.id ?? null) ||
    nextShownVoc !== (shown?.voc ?? null) ||
    (shown !== null && (shown.selectedId !== selectedId || shown.context !== shownContext))
  ) {
    setShown(
      shownId === null
        ? null
        : { id: shownId, voc: nextShownVoc, selectedId, context: shownContext },
    );
  }
  const shownDetailQuery = useVocDetail(
    shownId !== null && (waitingForDetail || holdsSummary(shownId)) ? shownId : null,
  );
  // Read fetchStatus so TanStack Query tracks it and re-renders when a waited-on read settles
  // with unchanged data or a transient error.
  void shownDetailQuery.fetchStatus;
  const selectedSummary: VocSummaryEnvelope | null =
    shownId !== null && shownDetailQuery.data !== undefined && !('title' in shownDetailQuery.data)
      ? shownDetailQuery.data
      : null;
  const panelVoc = selectedSummary !== null ? null : nextShownVoc;
  const detailWithdrawn = selectedId !== null && withdrawsRecord(detailState(selectedId)?.error);
  const selectionMissing = !queuePending && !selectionRead?.busy &&
    (detailWithdrawn || selectionRead?.outcome === 'answered' || (selectionRead === undefined && queueSettled !== false));

  const { isFullscreen, toggle, close } = useFullscreenPanel();
  useEffect(() => {
    if (panelVoc === null && selectedSummary === null) close();
  }, [close, panelVoc, selectedSummary]);
  useEffect(() => {
    onPublicUpdateHoldChange?.(pendingFocus !== null);
  }, [onPublicUpdateHoldChange, pendingFocus]);
  useEffect(() => {
    return () => {
      onPublicUpdateHoldChange?.(false);
    };
  }, [onPublicUpdateHoldChange]);
  useEffect(() => {
    if (!pendingFocus) return;
    if (
      pendingFocus.context !== (queueContext ?? activeTab) ||
      (selectedId !== pendingFocus.id && selectedId !== pendingFocus.sourceId)
    ) {
      setPendingFocus(null);
      return;
    }
    if (createFindingTarget) return;
    // Wait for the URL-driven selection to render before moving focus.
    if (pendingFocus.id !== (panelVoc?.id ?? null)) return;
    const target =
      pendingFocus.id === null
        ? rootRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
        : isFullscreen
          ? rootRef.current?.querySelector<HTMLElement>('[data-testid="triage-panel-column"] h2')
          : rootRef.current?.querySelector<HTMLElement>(
              '[role="tabpanel"] [role="row"][aria-selected="true"] button',
            );
    if (!target) return;
    target.focus();
    setPendingFocus(null);
  }, [
    pendingFocus,
    createFindingTarget,
    selectedId,
    panelVoc,
    isFullscreen,
    queueContext,
    activeTab,
  ]);
  const tabs: ListToolbarTab[] = TRIAGE_TABS.map((tab) => {
    const badgeCount = tabCounts?.[tab.value];
    return {
      value: tab.value,
      label: tab.label,
      id: `triage-tab-${tab.value}`,
      controlsId: TRIAGE_QUEUE_PANEL_ID,
      ...(badgeCount !== undefined ? { badgeCount } : {}),
    };
  });
  const panelShown = selectedId !== null || selectedSummary !== null || panelVoc !== null;

  return (
    <div ref={rootRef} className="flex flex-col h-full">
      <div data-testid="triage-toolbar" className="flex shrink-0">
        {/* The platform page head names the screen; a host without one gets the name here. */}
        {!hostOwnsTitle && (
          <ToolbarKicker
            label={GLOSSARY.console}
            name="분류"
            testId="triage-kicker"
            labelTestId="triage-kicker-console"
            nameTestId="triage-kicker-name"
            className="ml-5 self-center"
          />
        )}
        <ListToolbar
          className="min-w-0 flex-1"
          tabs={tabs}
          activeTab={activeTab}
          onTabChange={(next) => {
            setPendingFocus(null);
            onTabChange(next as TriageTab);
          }}
          action={
            <div className="flex items-center gap-3">
              {processedCount > 0 && (
                <span data-testid="triage-processed-count" className="text-xs text-text-muted">
                  {processedCount}건 처리됨
                </span>
              )}
              {onAreaChange !== undefined && (
                <VocAreaFilterSelect
                  value={areaFilter}
                  choices={areaChoices}
                  onChange={(next) => {
                    setPendingFocus(null);
                    onAreaChange(next);
                  }}
                />
              )}
            </div>
          }
        />
      </div>

      {/* Body: queue (left) + panel (right) */}
      <div className="flex flex-1 min-h-0 overflow-hidden bg-surface-detail">
        {/* Left: queue list */}
        <div
          id={TRIAGE_QUEUE_PANEL_ID}
          role="tabpanel"
          aria-labelledby={`triage-tab-${activeTab}`}
          // One width with a VOC beside it and while it loads. An empty or failed queue has nothing beside it and takes the whole width.
          className={cn(
            'min-w-0 overflow-hidden',
            isFullscreen ? 'hidden' : panelShown || queueFirstRead ? 'w-90' : 'flex-1',
            !panelShown && queueFirstRead && 'border-r border-border-subtle',
          )}
          hidden={isFullscreen}
        >
          <TriageQueue
            animationContext={queueContext ?? activeTab}
            {...(queueSettled !== undefined ? { queueSettled } : {})}
            {...(hasMore === true ? { hasMore } : {})}
            activeTab={activeTab}
            vocs={queueRows}
            selectedId={selectedSummary !== null ? null : (panelVoc?.id ?? null)}
            onSelect={handleSelectVoc}
            {...queuePhase}
            {...(queueTotal !== undefined ? { queueTotal } : {})}
          >{queueFooter}</TriageQueue>
        </div>

        {panelShown && (
          <PanelFrame
            // Full screen keeps the reading column: without the container the decision stays under the text at any width.
            className={cn('min-w-80 flex-1 bg-surface-detail', !isFullscreen && '@container/triage-panel')}
            tab={() => rootRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')}
          >
            {selectedSummary === null && panelVoc === null ? (
              <PanelContent key={selectionFailed ? 'failure' : 'status'}>
                <div className="h-full border-l border-border-subtle p-6">
                  {selectionFailed ? (
                    <div role="alert">
                      <p>{selectionRead.outcome === 'refused' ? VOC_TRIAGE_PAGING_COPY.selectionRefused : VOC_LIST_LOAD_ERROR_LABELS.title}</p>
                      <Button aria-disabled={selectionRead.busy} onClick={() => {
                        if (!selectionRead.busy) void selectionRead.refetch();
                      }}>{VOC_LIST_LOAD_ERROR_LABELS.retry}</Button>
                    </div>
                  ) : queueError ? <p>{VOC_TRIAGE_PAGING_COPY.error}</p> : selectionMissing ? (
                    <>
                      <p data-testid="triage-deeplink-missing" className="text-sm font-medium text-text-primary">
                        요청한 VOC를 이 대기열에서 찾을 수 없습니다.
                      </p>
                      <p className="mt-2 text-sm text-text-muted">
                        다른 담당자가 이미 처리했거나, 현재 권한 범위 밖일 수 있습니다. 왼쪽 대기열에서 다른
                        VOC를 선택하세요.
                      </p>
                    </>
                  ) : <output>{VOC_TRIAGE_PAGING_COPY.selectionLoading}</output>}
                </div>
              </PanelContent>
            ) : <DetailPanelFullscreenContext.Provider value={{ expanded: isFullscreen, toggle }}>
              <DetailPanelReadingColumn data-testid="triage-panel-column">
                {/* Two keys: the content that leaves has to unmount to hand the focus over. */}
                {selectedSummary !== null ? (
                  <PanelContent key="summary">
                    <div className="flex flex-col h-full bg-surface-detail border-l border-border-subtle overflow-hidden">
                      <div className="flex items-center justify-between h-toolbar px-5 border-b border-border-subtle shrink-0">
                        <span className="font-mono text-xs text-text-muted tabular-nums">
                          {selectedSummary.display_id}
                        </span>
                        <div className="flex items-center gap-1">
                          <VocHeaderActions
                            vocId={selectedSummary.id}
                            displayId={selectedSummary.display_id}
                          />
                          <DetailPanelFullscreenToggle />
                        </div>
                      </div>
                      <SummaryPermissionBody data={selectedSummary} />
                    </div>
                  </PanelContent>
                ) : panelVoc !== null ? (
                  <PanelContent key="detail">
                    <TriagePanel
                      voc={panelVoc}
                      {...(panelDrafts !== undefined ? { panelDrafts } : {})}
                      ownWrites={ownWrites}
                      onAct={handleAct}
                      {...(onConfirmSuccess !== undefined ? { onConfirmSuccess } : {})}
                      {...(onUndoConfirm !== undefined ? { onUndoConfirm } : {})}
                      onOptimisticRemove={(id) => {
                        setPendingFocus(null);
                        setShown(null);
                        handleOptimisticRemove(id);
                      }}
                      onOptimisticPostpone={(id) => {
                        setPendingFocus(null);
                        return handleOptimisticPostpone(id);
                      }}
                      onMutationFailure={handleSelectVoc}
                      onArchived={handleArchived}
                      onOptimisticRollback={(id) => {
                        if (!ownWrites.isExcluded(id)) handleOptimisticRollback(id);
                      }}
                      onOptimisticRestore={(id) => {
                        if (!ownWrites.isExcluded(id)) handleOptimisticRestore(id);
                      }}
                      {...(onProcessed !== undefined ? { onProcessed } : {})}
                    />
                  </PanelContent>
                ) : null}
              </DetailPanelReadingColumn>
            </DetailPanelFullscreenContext.Provider>}
          </PanelFrame>
        )}
      </div>

      {createFindingTarget && (
        <CreateFindingModal
          vocId={createFindingTarget.vocId}
          managedSystemId={createFindingTarget.managedSystemId}
          sourceAnalyticsAreaId={createFindingTarget.analyticsAreaId}
          defaultTitle={createFindingTarget.defaultTitle}
          defaultSeverity={createFindingTarget.defaultSeverity}
          open={createFindingTarget !== null}
          onCreated={() => {
            setPendingFocus(null);
          }}
          onClose={() => {
            if (pendingFocus?.id !== (panelVoc?.id ?? null)) setPendingFocus(null);
            closeCreateFinding();
          }}
        />
      )}
    </div>
  );
}

VocTriageScreen.displayName = 'VocTriageScreen';
