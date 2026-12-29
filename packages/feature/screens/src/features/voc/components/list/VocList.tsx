import { actorLabelsById } from '../../../../lib/cross-system/actor-labels';
import { useResponsibilityIdentityNames } from '../../../tasks/components/ResponsibilityEditor';
/**
 * VocList — composes VOC rows with loading / empty / error states (mirrors
 * docs/design/history/feedbackops-prototype/screen-voc.jsx `VocList`).
 *
 * LIFTED MAP HOOKS: per-row lookups (managed system, actor identity for
 * owner/reporter, analytics-area name) are resolved by single map queries at
 * the VocList level and passed to each VocRow via props. This avoids calling
 * hooks inside .map() and keeps fetch count constant regardless of row count.
 *
 * There is no bulk selection: no batch VOC endpoint exists (deferred, see
 * .planning/post-mvp-feature-backlog.md Slice 62).
 */

import { ListStateMessage } from '../../../../components/ListStateMessage';
import {
  VOC_AREA_FILTER_EMPTY_COPY,
  VOC_LIST_LOAD_ERROR_LABELS,
  VOC_SEARCH_EMPTY_LABEL,
} from '../../../../lib/copy/voc';
import { analyticsAreasCatalogQuery } from '../../../../lib/cross-system/analyticsAreasCatalog';
import type { ResolvedManagedSystem } from '../../../../lib/cross-system/useManagedSystem';
import { managedSystemsCatalogQuery } from '../../../../lib/cross-system/useManagedSystemNames';
import { usePermissionCheckBridge } from '../../../../lib/cross-system/usePermissionCheckBridge';
import { useWorkspaceActors } from '../../../../lib/cross-system/useWorkspaceActors';
import type { VocListItem } from '@ap/feature-shared';
import { managedSystemMarkColor } from '../../../../ui/index';
import { Button, EmptyState } from '@ap/ui';
import { useContentQuery } from '../../../../lib/query/use-read';
import * as React from 'react';
import { useMemo } from 'react';
import { VocInboxRow, VocInboxRowSkeleton, VocInboxTable } from './VocInboxTable';
import { VocRow } from './VocRow';
import { VocRowSkeleton } from './VocRowSkeleton';

// ---------------------------------------------------------------------------
// useManagedSystemMap — lifted map hook
// ---------------------------------------------------------------------------

function useManagedSystemMap(): Record<string, ResolvedManagedSystem> {
  const { data } = useContentQuery(managedSystemsCatalogQuery());

  return useMemo(() => {
    if (!data) return {};
    const map: Record<string, ResolvedManagedSystem> = {};
    for (const ms of data.items) {
      map[ms.id] = {
        id: ms.id,
        name: ms.name,
        mark: managedSystemMarkColor(ms.slug),
        archived: ms.archived_at !== null,
      };
    }
    return map;
  }, [data]);
}

// ---------------------------------------------------------------------------
// useAnalyticsAreaMap — lifted map hook (id → area name)
// ---------------------------------------------------------------------------

function useAnalyticsAreaMap(): Record<string, string> {
  const { data } = useContentQuery(analyticsAreasCatalogQuery());

  return useMemo(() => {
    if (!data) return {};
    const map: Record<string, string> = {};
    for (const area of data.items) {
      map[area.id] = area.name;
    }
    return map;
  }, [data]);
}

// ---------------------------------------------------------------------------
// VocList props
// ---------------------------------------------------------------------------

export interface VocListProps {
  items: VocListItem[];
  loading: boolean;
  hasMore?: boolean;
  error: Error | null;
  selectedId?: string | null;
  onSelect: (id: string) => void;
  /** When provided, list emits an empty-state with the variant copy. */
  view?: 'inbox' | 'my';
  /**
   * #821: a server-side text search (q) is active. An empty list then renders
   * the search empty state instead of the queue/my-VOC copy.
   */
  searching?: boolean;
  emptyTitle?: string;
  areaFiltered?: boolean;
  areaLabel?: string;
  /** Retry handler for error variant. */
  onRetry?: () => void;
  /** Opens the route-owned VOC create flow from an empty list state. */
  onCreate?: () => void;
  /** Neutralizes the unassigned cue for the Inbox unassigned tab. */
  unassignedBadgeTone?: 'danger' | 'neutral';
}

const SKELETON_COUNT = 10;

// ---------------------------------------------------------------------------
// VocList
// ---------------------------------------------------------------------------

export function VocList(props: VocListProps) {
  const retryFocusTarget = React.useRef<HTMLElement>(null);
  return (
    <section ref={retryFocusTarget} aria-label="VOC 목록" tabIndex={-1}>
      <VocListContent
        {...props}
        {...(props.onRetry !== undefined
          ? {
              onRetry: () => {
                retryFocusTarget.current?.focus();
                props.onRetry?.();
              },
            }
          : {})}
      />
    </section>
  );
}

function VocListContent({
  items,
  loading,
  hasMore,
  error,
  selectedId,
  onSelect,
  view,
  searching,
  emptyTitle,
  areaFiltered,
  areaLabel,
  onRetry,
  onCreate,
  unassignedBadgeTone,
}: VocListProps) {
  const msMap = useManagedSystemMap();
  const areaMap = useAnalyticsAreaMap();
  const { actors, isPending: actorsPending } = useWorkspaceActors();
  const actorMap = useMemo(() => actorLabelsById(actors), [actors]);
  const teamIds = [...new Set(items.flatMap((voc) => voc.owner_team_id ? [voc.owner_team_id] : []))];
  const identity = useResponsibilityIdentityNames(null, teamIds);

  // 1. Loading with no items → skeletons
  if (loading && items.length === 0) {
    if (view === 'inbox') {
      return (
        <VocInboxTable busy>
          {Array.from({ length: SKELETON_COUNT }, (_, i) => (
            <VocInboxRowSkeleton key={i} />
          ))}
        </VocInboxTable>
      );
    }
    return (
      <div role="rowgroup" aria-label="VOC 목록 로딩 중">
        {Array.from({ length: SKELETON_COUNT }, (_, i) => (
          <VocRowSkeleton key={i} />
        ))}
      </div>
    );
  }

  // 2. Error with no items → error empty state
  if (error !== null && items.length === 0) {
    return (
      <div role="alert">
        <EmptyState
          title={VOC_LIST_LOAD_ERROR_LABELS.title}
          body={VOC_LIST_LOAD_ERROR_LABELS.body}
          action={
            onRetry !== undefined ? (
              <Button onClick={onRetry} type="button">
                {VOC_LIST_LOAD_ERROR_LABELS.retry}
              </Button>
            ) : undefined
          }
        />
      </div>
    );
  }

  // 3. Empty list
  if (!loading && items.length === 0) {
    // Pages and cursor are kept: do not claim the list is empty while offering «더 불러오기».
    if (hasMore) return null;
    if (view === 'inbox' && areaFiltered && areaLabel !== undefined) {
      return (
        <ListStateMessage
          variant="filtered"
          title={VOC_AREA_FILTER_EMPTY_COPY.title}
          body={VOC_AREA_FILTER_EMPTY_COPY.body(areaLabel)}
        />
      );
    }
    // #821: an active server search owns the empty state — the queue/my-VOC
    // copy would wrongly imply there is nothing to find.
    if (searching) {
      return <ListStateMessage variant="empty" title={VOC_SEARCH_EMPTY_LABEL} />;
    }
    if (emptyTitle !== undefined) {
      return <ListStateMessage variant="empty" title={emptyTitle} />;
    }
    if (view === 'my') {
      return (
        <ListStateMessage
          variant="empty"
          title="내가 제출한 VOC가 없습니다"
          {...(onCreate !== undefined
            ? { action: { label: '+ 새 VOC 작성', onClick: onCreate } }
            : {})}
        />
      );
    }
    // inbox or unspecified
    return (
      <ListStateMessage
        variant="empty"
        title="큐가 비었습니다"
        body="제출된 VOC가 표시됩니다."
        {...(onCreate !== undefined
          ? { action: { label: '+ 새 VOC 작성', onClick: onCreate } }
          : {})}
      />
    );
  }

  // 4. Rows
  const rows = items.map((voc) => {
    const owner = voc.owner_user_id ? actorMap.get(voc.owner_user_id) : undefined;
    const reporter = actorMap.get(voc.reporter_id);
    const rowProps = {
      voc,
      selected: selectedId === voc.id,
      onSelect: () => {
        onSelect(voc.id);
      },
      managedSystem: msMap[voc.primary_managed_system_id] ?? null,
      owner: owner ? { display_name: owner } : null,
      actorsPending,
      ownerTeamName: voc.owner_team_id != null ? (identity.teamName(voc.owner_team_id) ?? null) : null,
      reporter: reporter ? { display_name: reporter } : null,
      areaName: voc.analytics_area_id != null ? (areaMap[voc.analytics_area_id] ?? null) : null,
    };

    if (view === 'inbox') {
      return <VocInboxRow key={voc.id} {...rowProps} {...(unassignedBadgeTone !== undefined ? { unassignedBadgeTone } : {})} />;
    }
    return view === 'my' ? <ReporterMyVocRow key={voc.id} {...rowProps} /> : <VocRow key={voc.id} {...rowProps} />;
  });
  return view === 'inbox' ? (
    <VocInboxTable>{rows}</VocInboxTable>
  ) : (
    <div role="rowgroup" aria-label="VOC 목록">
      {rows}
    </div>
  );
}

VocList.displayName = 'VocList';

type ReporterMyVocRowProps = React.ComponentProps<typeof VocRow>;

function ReporterMyVocRow(props: ReporterMyVocRowProps): React.ReactElement {
  const readCheck = usePermissionCheckBridge({
    capability: 'voc.read',
    managedSystemId: props.voc.primary_managed_system_id,
  });
  const triageCheck = usePermissionCheckBridge({
    capability: 'voc.triage',
    managedSystemId: props.voc.primary_managed_system_id,
  });
  const showOwnerMissing =
    readCheck.data?.state === 'approved' || triageCheck.data?.state === 'approved';

  return <VocRow {...props} showOwnerMissing={showOwnerMissing} />;
}
