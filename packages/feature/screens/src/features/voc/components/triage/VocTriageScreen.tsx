// VocTriageScreen — shell of the triage view.
//
// Prototype ref: screen-voc-create.jsx:589-697 (TriageScreen)
// Receives triage tab, managed system filter, selected VOC id, and handlers
// from TriageRoute. Composes TriageQueue + TriagePanel within WorkbenchShell
// scroll body.
//
// C3.2: the screen controller passes optimisticRemove + optimisticRestore
// into TriagePanel so the panel can drive queue side-effects on mutation.

import { useFocusHandOver } from '../../../../components/useFocusHandOver';
import { CreateFindingModal } from '../../../cross-system/create-finding/CreateFindingModal';
import { PublicUpdateComposer } from '../detail/PublicUpdateComposer';
import { VocHeaderActions } from '../detail/DetailHeader';
import { SummaryPermissionBody } from '../detail/SummaryPermissionView';
import { VOC_LIST_LOAD_ERROR_LABELS, VOC_TRIAGE_PUBLIC_UPDATE_COPY } from '../../../../lib/copy/voc';
import { type VocDetailResult, useVocDetail } from '../../../../lib/cross-system/useVocDetail';
import { withdrawsRecord } from '../../../../lib/query/refused-read';
import { useQueryReadResult } from '../../../../lib/query/use-read';
import type { ReadOutcome } from '../../../../lib/query/useReadOutcome';
import { vocDetailQueryKey } from '../../../../lib/cross-system/vocQueryKeys';
import type { MeResponse } from '../../../../lib/api/me';
import { TRIAGE_STATE_LABELS } from '../../../../lib/copy/enum-labels';
import { GLOSSARY } from '../../../../lib/copy/glossary';
import { VOC_TRIAGE_PAGING_COPY, VOC_TRIAGE_QUEUE_TOTAL_LABELS, VOC_TRIAGE_TAB_LABELS } from '../../../../lib/copy/voc-views';
import { useHostSeam } from '../../../../lib/host/host-seam';
import { useFullscreenPanel } from '../../../../lib/panel/useFullscreenPanel';
import type { VocDetailEnvelope, VocListItem, VocSummaryEnvelope } from '@ap/feature-shared';
import {
  DetailPanelFullscreenContext,
  DetailPanelFullscreenToggle,
  DetailPanelReadingColumn,
  cn,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DirtyConfirmation,
  ListTabs,
  type ListToolbarTab,
  type TipTapDoc,
  ToolbarKicker,
} from '@ap/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Flag } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type * as React from 'react';
import { VocAreaFilterSelect } from '../VocAreaFilterSelect';
import { PanelContent } from './PanelContent';
import { TriagePanel } from './TriagePanel';
import { TriageQueue } from './TriageQueue';
import { useVocTriageScreenController } from './useVocTriageScreenController';
import { canUsePublicComposer } from '../../hooks/useComposerVisibility';
import { type TriageOwnWrites, shownRow, useTriageOwnWrites } from '../../hooks/useTriageOwnWrites';
import type { TriagePanelDrafts } from '../../hooks/useTriagePanelState';

export type TriageTab = 'unassigned' | 'untriaged' | 'high' | 'waiting';

export interface TriageQueueRead {
  /** No answer and no failure yet. */
  unanswered: boolean;
  reading: boolean;
  failed: boolean;
}

/** Drawn rows stay through a re-read and its failure (#935). Without one, a running read is loading and a failed one is the load error, never an empty queue (#922). */
export function triageQueuePhase(read: TriageQueueRead | undefined, drawnRows: number) {
  return {
    queuePending: read !== undefined && (read.unanswered || (drawnRows === 0 && read.reading)),
    queueError: read !== undefined && drawnRows === 0 && read.failed,
  };
}

export interface VocTriageScreenProps {
  panelDrafts?: TriagePanelDrafts;
  ownWrites?: TriageOwnWrites;
  items: VocListItem[];
  queueFooter?: React.ReactNode;
  hasMore?: boolean;
  selectedId: string | null;
  selectionRead?: { outcome: ReadOutcome; busy: boolean; refetch: () => Promise<unknown> };
  activeTab: TriageTab;
  /** How the active tab's queue read stands. What the column shows for it depends on the rows that are drawn (`triageQueuePhase`). */
  queueRead?: TriageQueueRead;
  /** #935: retry handler for a failed queue read, wired to the load-error state's button. */
  onRetryQueue?: () => void;
  /** False while there is no queue answer to read rows from: before the first one, and after a refusal withdrew it. */
  queueAnswered?: boolean;
  /** Exclusion context: tab and Managed System scope, independent of selection/pin. */
  queueContext?: string;
  /** True only after a successful, non-placeholder queue read, with no fetch in flight. */
  queueSettled?: boolean;
  queueTotal?: number;
  /** Selected Managed System, scoping the Area options. */
  managedSystemId?: string;
  /** URL `filter.analytics_area`: absent = all areas, `unset`, or an area id. */
  areaFilter?: string;
  onAreaChange?: (next: string | undefined) => void;
  queueTotalUnavailableState?: keyof typeof VOC_TRIAGE_QUEUE_TOTAL_LABELS;
  tabCounts?: Partial<Record<TriageTab, number>>;
  processedCount?: number;
  onProcessed?: (delta: 1 | -1) => void;
  me?: MeResponse | null;
  confirmedMe?: MeResponse | null;
  onAdvanceVoc?: (id: string | null) => void;
  onSelectVoc: (id: string) => void;
  onTabChange: (tab: TriageTab) => void;
}

const TRIAGE_TABS: { value: TriageTab; label: string }[] = [
  { value: 'unassigned', label: VOC_TRIAGE_TAB_LABELS.unassigned },
  { value: 'untriaged', label: TRIAGE_STATE_LABELS.untriaged },
  { value: 'high', label: VOC_TRIAGE_TAB_LABELS.high },
  { value: 'waiting', label: VOC_TRIAGE_TAB_LABELS.waiting },
];
const TRIAGE_QUEUE_PANEL_ID = 'triage-queue-panel';

interface PublicUpdateComposerState {
  id: number;
  dirty: boolean;
  sending: boolean;
  keptAfterSuccess: boolean;
}

interface PublicUpdateSession {
  id: number;
  vocId: string;
  dismissUndo: () => void;
  composer: PublicUpdateComposerState | null;
  discardConfirmationOpen: boolean;
}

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
  onRetryQueue,
  queueAnswered = true,
  queueContext,
  queueSettled,
  queueTotal,
  queueTotalUnavailableState,
  managedSystemId,
  areaFilter,
  onAreaChange,
  tabCounts,
  processedCount = 0,
  onProcessed,
  me,
  confirmedMe = me,
  onAdvanceVoc,
  onSelectVoc,
  onTabChange,
}: VocTriageScreenProps): React.ReactElement {
  const { hostOwnsTitle } = useHostSeam();
  const rootRef = useRef<HTMLDivElement>(null);
  const [pendingFocus, setPendingFocus] = useState<{
    id: string | null;
    sourceId: string | null;
    context: string;
  } | null>(null);
  const nextPublicUpdateIdRef = useRef(0);
  const [publicUpdateSession, setPublicUpdateSession] = useState<PublicUpdateSession | null>(null);
  const publicUpdateSessionRef = useRef<PublicUpdateSession | null>(null);
  const queryClient = useQueryClient();
  const publicUpdateId = publicUpdateSession?.vocId ?? null;
  const publicUpdateDetailQuery = useVocDetail(publicUpdateId);
  const publicUpdateRead = useQueryReadResult(publicUpdateDetailQuery, { queryKey: vocDetailQueryKey(publicUpdateId) });
  const publicUpdateVoc =
    publicUpdateDetailQuery.data !== undefined &&
    'description_rich_content' in publicUpdateDetailQuery.data
      ? (publicUpdateDetailQuery.data as VocDetailEnvelope)
      : null;
  const mayPublishPublicUpdate = canUsePublicComposer(confirmedMe);
  const retainPublicUpdate = canUsePublicComposer(me) || me === undefined;
  const closePublicUpdate = useCallback((sessionId?: number): void => {
    if (sessionId !== undefined && publicUpdateSessionRef.current?.id !== sessionId) return;
    publicUpdateSessionRef.current = null;
    setPublicUpdateSession((prev) =>
      sessionId !== undefined && prev?.id !== sessionId ? prev : null,
    );
  }, []);
  const activeComposer = publicUpdateSession?.composer ?? null;
  const keepPublicUpdateOnStatusChange =
    activeComposer !== null &&
    (activeComposer.sending || activeComposer.dirty || activeComposer.keptAfterSuccess);
  const publicUpdateDialogOpen =
    publicUpdateSession !== null &&
    pendingFocus === null &&
    retainPublicUpdate &&
    (keepPublicUpdateOnStatusChange ||
      publicUpdateDetailQuery.isPending ||
      publicUpdateDetailQuery.isFetching ||
      publicUpdateDetailQuery.isError ||
      (publicUpdateDetailQuery.isSuccess &&
        (publicUpdateVoc === null || publicUpdateVoc.reporter_facing_status === 'received')));
  const handleConfirmSuccess = useCallback(
    (voc: VocListItem, dismissUndo: () => void): void => {
      if (!mayPublishPublicUpdate || publicUpdateSessionRef.current !== null) return;
      void queryClient.invalidateQueries({
        queryKey: vocDetailQueryKey(voc.id),
        exact: true,
        refetchType: 'none',
      });
      const sessionId = (nextPublicUpdateIdRef.current += 1);
      const composerId = (nextPublicUpdateIdRef.current += 1);
      const session: PublicUpdateSession = {
        id: sessionId,
        vocId: voc.id,
        dismissUndo,
        composer: {
          id: composerId,
          dirty: false,
          sending: false,
          keptAfterSuccess: false,
        },
        discardConfirmationOpen: false,
      };
      publicUpdateSessionRef.current = session;
      setPublicUpdateSession(session);
    },
    [mayPublishPublicUpdate, queryClient],
  );
  const handleUndoConfirm = useCallback(
    (vocId: string): void => {
      const current = publicUpdateSessionRef.current;
      if (current?.vocId === vocId) closePublicUpdate(current.id);
    },
    [closePublicUpdate],
  );
  const updateComposer = useCallback(
    (
      sessionId: number,
      composerId: number,
      patch: Partial<Pick<PublicUpdateComposerState, 'dirty' | 'sending' | 'keptAfterSuccess'>>,
    ): void => {
      setPublicUpdateSession((prev) => {
        if (prev?.id !== sessionId || prev.composer?.id !== composerId) return prev;
        const next = { ...prev.composer, ...patch };
        if (
          next.dirty === prev.composer.dirty &&
          next.sending === prev.composer.sending &&
          next.keptAfterSuccess === prev.composer.keptAfterSuccess
        ) {
          return prev;
        }
        return { ...prev, composer: next };
      });
    },
    [],
  );
  const handlePublicUpdateSettled = useCallback(
    (sessionId: number, composerId: number, { draftCleared }: { draftCleared: boolean }): void => {
      const current = publicUpdateSessionRef.current;
      if (current?.id !== sessionId) return;
      current.dismissUndo();
      if (current.composer?.id !== composerId) return;
      if (draftCleared) closePublicUpdate(sessionId);
      else updateComposer(sessionId, composerId, { sending: false, keptAfterSuccess: true });
    },
    [closePublicUpdate, updateComposer],
  );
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
  const { queuePending, queueError } = triageQueuePhase(queueRead, queueRows.length);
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
              '[role="tabpanel"] button[aria-selected="true"]',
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
  useEffect(() => {
    publicUpdateSessionRef.current = publicUpdateSession;
  }, [publicUpdateSession]);
  useEffect(() => {
    if (publicUpdateSession === null) return;
    if (!retainPublicUpdate) {
      closePublicUpdate(publicUpdateSession.id);
      return;
    }
    // A final refusal, or an answer without the body, ends the composer that was shown.
    if (!publicUpdateDetailQuery.isPending && publicUpdateVoc === null) {
      if (publicUpdateSession.composer !== null || publicUpdateSession.discardConfirmationOpen) {
        const next: PublicUpdateSession = {
          ...publicUpdateSession,
          composer: null,
          discardConfirmationOpen: false,
        };
        publicUpdateSessionRef.current = next;
        setPublicUpdateSession(next);
        return;
      }
    }
    if (
      publicUpdateDetailQuery.isPending ||
      publicUpdateDetailQuery.isFetching ||
      !publicUpdateDetailQuery.isSuccess
    ) {
      return;
    }
    const isStillReceived = publicUpdateDetailQuery.data?.reporter_facing_status === 'received';
    if (!isStillReceived && !keepPublicUpdateOnStatusChange) {
      closePublicUpdate(publicUpdateSession.id);
      return;
    }
    if (isStillReceived && publicUpdateVoc !== null && publicUpdateSession.composer === null) {
      const composerId = (nextPublicUpdateIdRef.current += 1);
      const next: PublicUpdateSession = {
        ...publicUpdateSession,
        composer: { id: composerId, dirty: false, sending: false, keptAfterSuccess: false },
      };
      publicUpdateSessionRef.current = next;
      setPublicUpdateSession(next);
    }
  }, [
    closePublicUpdate,
    keepPublicUpdateOnStatusChange,
    retainPublicUpdate,
    publicUpdateDetailQuery.data?.reporter_facing_status,
    publicUpdateDetailQuery.isFetching,
    publicUpdateDetailQuery.isPending,
    publicUpdateDetailQuery.isSuccess,
    publicUpdateSession,
    publicUpdateVoc,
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
  const queueTotalAccessibleLabel =
    queueTotal === undefined
      ? VOC_TRIAGE_QUEUE_TOTAL_LABELS[queueTotalUnavailableState ?? 'unavailable']
      : `전체 대기열 ${queueTotal} VOC`;
  let publicUpdateContent: React.ReactNode = null;
  if (
    publicUpdateSession !== null &&
    publicUpdateSession.composer !== null &&
    publicUpdateVoc !== null &&
    (publicUpdateVoc.reporter_facing_status === 'received' || keepPublicUpdateOnStatusChange)
  ) {
    const sessionId = publicUpdateSession.id;
    const composerId = publicUpdateSession.composer.id;
    const initialDraftDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: VOC_TRIAGE_PUBLIC_UPDATE_COPY.prefill }],
        },
      ],
    } satisfies TipTapDoc;
    publicUpdateContent = (
      <PublicUpdateComposer
        key={composerId}
        voc={publicUpdateVoc}
        me={me}
        submissionBlocked={
          !mayPublishPublicUpdate || !publicUpdateRead.confirmed || !publicUpdateDetailQuery.isFetchedAfterMount || publicUpdateDetailQuery.isFetching
        }
        initialNextStatus="reviewing"
        initialDraftDoc={initialDraftDoc}
        focusOnOpen
        onPublishSettled={(result) => handlePublicUpdateSettled(sessionId, composerId, result)}
        onDirtyChange={(dirty) => updateComposer(sessionId, composerId, { dirty })}
        onSendingChange={(sending) => updateComposer(sessionId, composerId, { sending })}
        onRouteDiscard={() => {
          if (publicUpdateSessionRef.current?.composer?.id === composerId) {
            closePublicUpdate(sessionId);
          }
        }}
      />
    );
  } else if (
    publicUpdateDetailQuery.isPending ||
    (publicUpdateSession?.composer === null &&
      publicUpdateVoc?.reporter_facing_status === 'received')
  ) {
    publicUpdateContent = (
      <p className="text-sm text-text-muted">{VOC_TRIAGE_PUBLIC_UPDATE_COPY.loading}</p>
    );
  } else if (publicUpdateDetailQuery.isError || publicUpdateVoc === null) {
    publicUpdateContent = (
      <div className="grid gap-2" role="alert">
        <p className="text-sm text-text-danger">{VOC_TRIAGE_PUBLIC_UPDATE_COPY.loadError}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void publicUpdateDetailQuery.refetch();
          }}
        >
          {VOC_TRIAGE_PUBLIC_UPDATE_COPY.retry}
        </Button>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="flex flex-col h-full">
      {/* Toolbar: kicker (V1 inline identity) + title + tab strip */}
      {/* V1: ShellHeader removed from WorkbenchShell; route identity lives here as a left-edge kicker. */}
      <div
        data-testid="triage-toolbar"
        className="flex items-center gap-2 px-5 h-toolbar border-b border-border-subtle bg-surface-detail shrink-0"
        data-toolbar-height="50"
      >
        {/* Kicker: "Console · Triage" — absorbs route identity previously held by ShellHeader toolbar prop. */}
        {!hostOwnsTitle && (
          <ToolbarKicker
            label={GLOSSARY.console}
            name="분류"
            testId="triage-kicker"
            labelTestId="triage-kicker-console"
            nameTestId="triage-kicker-name"
          />
        )}
        <Flag size={14} className="text-text-warning shrink-0" aria-hidden="true" />
        <span className="text-sm font-semibold text-text-primary">{GLOSSARY.triageQueue}</span>
        {/* #680 separates the whole-queue total from the selected tab's count. */}
        <output
          data-testid="triage-queue-total"
          aria-label={queueTotalAccessibleLabel}
          className="ml-1 inline-flex items-center gap-1 h-5 px-1.5 rounded-sm text-tiny font-medium bg-surface-canvas text-text-muted border border-border-subtle"
        >
          {queueTotal === undefined ? '— VOC' : `${queueTotal} VOC`}
        </output>
        <span className="text-xs text-text-muted ml-1" title="정렬: 미배정 → 심각도">
          미배정 → 심각도 순
        </span>
        {/* #750: retain the prototype's emerald tone with its AA label token. */}
        {processedCount > 0 && (
          <span
            data-testid="triage-processed-count"
            className="text-xs text-text-success-label ml-1"
          >
            · {processedCount}건 처리됨
          </span>
        )}

        {onAreaChange !== undefined && (
          <VocAreaFilterSelect
            value={areaFilter}
            managedSystemId={managedSystemId}
            onChange={(next) => {
              setPendingFocus(null);
              onAreaChange(next);
            }}
          />
        )}

        {/* FO ADR-0022 keeps Triage tabs in the toolbar's right cluster. */}
        <ListTabs
          tabs={tabs}
          activeTab={activeTab}
          onTabChange={(next) => {
            setPendingFocus(null);
            onTabChange(next as TriageTab);
          }}
          align="end"
        />
      </div>

      {/* Body: queue (left) + panel (right) */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {/* Left: queue list */}
        <div
          id={TRIAGE_QUEUE_PANEL_ID}
          role="tabpanel"
          aria-labelledby={`triage-tab-${activeTab}`}
          className={
            isFullscreen ? 'hidden' : 'flex-1 min-w-0 overflow-y-auto border-r border-border-subtle'
          }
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
            queuePending={queuePending}
            queueError={queueError}
            {...(onRetryQueue !== undefined ? { onRetryQueue } : {})}
            {...(queueTotal !== undefined ? { queueTotal } : {})}
          >{queueFooter}</TriageQueue>
        </div>

        {(selectedId !== null || selectedSummary !== null || panelVoc !== null) && (
          <PanelFrame
            className={isFullscreen ? 'flex-1 min-w-0 bg-surface-detail' : 'w-detail-panel shrink-0'}
            tab={() => rootRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')}
          >
            {selectedSummary === null && panelVoc === null ? (
              <PanelContent key={selectionFailed ? 'failure' : 'status'}>
                <div className="border-l border-border-subtle p-6">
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
                      onConfirmSuccess={handleConfirmSuccess}
                      onUndoConfirm={handleUndoConfirm}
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

      {publicUpdateSession !== null && (
        <Dialog
          open={publicUpdateDialogOpen}
          onOpenChange={(open) => {
            if (!open) {
              if (publicUpdateSession.composer?.dirty) {
                const sessionId = publicUpdateSession.id;
                setPublicUpdateSession((prev) =>
                  prev?.id === sessionId ? { ...prev, discardConfirmationOpen: true } : prev,
                );
              } else {
                closePublicUpdate(publicUpdateSession.id);
              }
            }
          }}
        >
          <DialogContent data-testid="triage-public-update-dialog" className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>{VOC_TRIAGE_PUBLIC_UPDATE_COPY.title}</DialogTitle>
              <DialogDescription>{VOC_TRIAGE_PUBLIC_UPDATE_COPY.description}</DialogDescription>
            </DialogHeader>
            {publicUpdateContent}
          </DialogContent>
        </Dialog>
      )}
      <DirtyConfirmation
        open={publicUpdateSession?.discardConfirmationOpen === true}
        onConfirm={() => closePublicUpdate(publicUpdateSession?.id)}
        onCancel={() => {
          const sessionId = publicUpdateSession?.id;
          if (sessionId === undefined) return;
          setPublicUpdateSession((prev) =>
            prev?.id === sessionId ? { ...prev, discardConfirmationOpen: false } : prev,
          );
        }}
      />
    </div>
  );
}

VocTriageScreen.displayName = 'VocTriageScreen';
