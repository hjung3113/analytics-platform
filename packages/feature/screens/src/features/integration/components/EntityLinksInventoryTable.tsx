import { useLayoutEffect, useRef } from 'react';
import { ListStateMessage, type ListStateAction } from '../../../components/ListStateMessage';
import { isPermissionDenied } from '../../../lib/api/types';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import type { EntityLinkDto } from '@ap/feature-shared';
import { Button, PermissionBlockedPanel } from '@ap/ui';
import {
  type ActorPresentation, EntityLinksTable, EntityLinksTableRow, EntityLinksTableSkeleton, type ManagedSystemPresentation,
} from './EntityLinksTable';

const SKELETON_COUNT = 10;

export interface EntityLinksInventoryTableProps {
  items: EntityLinkDto[];
  loading?: boolean;
  error?: Error | null;
  managedSystemsById?: Record<string, ManagedSystemPresentation>;
  actorsById?: Record<string, ActorPresentation>;
  actorsPending?: boolean | undefined;
  onRetry?: () => void;
  unfilteredItemsCount?: number;
  filterDescription?: string | undefined;
  onResetFilters?: (() => void) | undefined;
  resetFocusTarget?: ListStateAction['focusTarget'];
  hasMore?: boolean;
  loadingMore?: boolean;
  loadMoreError?: Error | null;
  onLoadMore?: (() => void) | undefined;
}

export function EntityLinksInventoryTable({
  items,
  loading,
  error,
  managedSystemsById = {},
  actorsById = {},
  actorsPending = false,
  onRetry,
  unfilteredItemsCount = 0,
  filterDescription,
  onResetFilters,
  resetFocusTarget,
  hasMore,
  loadingMore,
  loadMoreError,
  onLoadMore,
}: EntityLinksInventoryTableProps) {
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const loadMoreFocusedRef = useRef(false);
  const prevHasLoadMoreRef = useRef(false);
  const prevIdsRef = useRef<Set<string>>(new Set());
  const hasLoadMoreControl = loading !== true && error == null && hasMore === true && onLoadMore !== undefined;

  useLayoutEffect(() => {
    if (prevHasLoadMoreRef.current && !hasLoadMoreControl) {
      if (loadMoreFocusedRef.current && document.activeElement === document.body) {
        const firstAdded = items.find((item) => !prevIdsRef.current.has(item.id));
        if (firstAdded !== undefined) {
          rowRefs.current.get(firstAdded.id)?.focus();
        }
      }
      loadMoreFocusedRef.current = false;
    }
    prevHasLoadMoreRef.current = hasLoadMoreControl;
    prevIdsRef.current = new Set(items.map((item) => item.id));
  }, [hasLoadMoreControl, items]);

  if (loading === true) {
    return (
      <EntityLinksTable busy>
        {Array.from({ length: SKELETON_COUNT }, (_, index) => <EntityLinksTableSkeleton key={index} />)}
      </EntityLinksTable>
    );
  }

  if (error != null) {
    if (isPermissionDenied(error)) {
      return (
        <PermissionBlockedPanel
          state="denied"
          category="연결 관계"
          reason={PERMISSION_BLOCKED_REASONS.entityLinks}
          className="m-4"
          {...(onRetry !== undefined
            ? {
                summary: (
                  <button type="button" onClick={onRetry}>
                    다시 시도
                  </button>
                ),
              }
            : {})}
        />
      );
    }

    return (
      <div className="p-4">
        <ListStateMessage
          variant="error"
          title="연결 관계 목록을 불러오지 못했습니다"
          body="잠시 후 다시 시도하세요."
          {...(onRetry !== undefined ? { action: { label: '다시 시도', onClick: onRetry } } : {})}
        />
      </div>
    );
  }

  const loadMoreControl = hasMore === true && onLoadMore !== undefined && (
    <div className="flex justify-center border-t border-border-subtle py-2">
      <Button
        variant="ghost"
        size="sm"
        aria-disabled={loadingMore === true ? 'true' : undefined}
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        onFocus={() => {
          loadMoreFocusedRef.current = true;
        }}
        onBlur={() => {
          loadMoreFocusedRef.current = false;
        }}
        onClick={() => {
          if (loadingMore !== true) onLoadMore();
        }}
      >
        {loadingMore === true ? '불러오는 중…' : loadMoreError != null ? '다시 시도' : '더 보기'}
      </Button>
    </div>
  );

  if (items.length === 0) {
    if (hasMore === true) return <div>{loadMoreControl}</div>;
    if (filterDescription !== undefined && unfilteredItemsCount > 0) {
      return (
        <div className="p-4">
          <ListStateMessage
            variant="filtered"
            title="현재 조건에 맞는 연결 관계가 없습니다"
            body={filterDescription}
            {...(onResetFilters !== undefined
              ? {
                  action: {
                    label: '필터 초기화',
                    onClick: onResetFilters,
                    ...(resetFocusTarget !== undefined ? { focusTarget: resetFocusTarget } : {}),
                  },
                }
              : {})}
          />
        </div>
      );
    }

    return (
      <div className="p-4">
        <ListStateMessage
          variant="empty"
          title="연결 관계가 없습니다."
          body="시스템 간 연결이 생성되면 이 목록에 표시됩니다."
        />
      </div>
    );
  }

  return (
    <>
      <EntityLinksTable>
        {items.map((link) => (
          <EntityLinksTableRow
            key={link.id}
            ref={(node) => {
              if (node !== null) rowRefs.current.set(link.id, node);
              else rowRefs.current.delete(link.id);
            }}
            link={link}
            managedSystem={managedSystemsById[link.managed_system_id]}
            actor={actorsById[link.created_by]}
            actorsPending={actorsPending}
          />
        ))}
      </EntityLinksTable>
      {loadMoreControl}
    </>
  );
}
