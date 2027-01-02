import { ListLoadMore } from '../../../components/ListLoadMore';
import { ListStateMessage, type ListStateAction } from '../../../components/ListStateMessage';
import { isPermissionDenied } from '../../../lib/api/types';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import type { EntityLinkDto } from '@ap/feature-shared';
import { PermissionBlockedPanel } from '@ap/ui';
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
  /** In place, but the whole list has to be read again first. */
  loadMoreUnavailable?: boolean;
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
  loadMoreUnavailable = false,
  onLoadMore,
}: EntityLinksInventoryTableProps) {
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

  // One place for the control, whatever stands above it: the button keeps its focus when an empty page is followed by rows.
  return (
    <>
      {items.length > 0 ? (
        <EntityLinksTable>
          {items.map((link) => (
            <EntityLinksTableRow
              key={link.id}
              link={link}
              managedSystem={managedSystemsById[link.managed_system_id]}
              actor={actorsById[link.created_by]}
              actorsPending={actorsPending}
            />
          ))}
        </EntityLinksTable>
      ) : hasMore === true ? null : filterDescription !== undefined && unfilteredItemsCount > 0 ? (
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
      ) : (
        <div className="p-4">
          <ListStateMessage
            variant="empty"
            title="연결 관계가 없습니다."
            body="시스템 간 연결이 생성되면 이 목록에 표시됩니다."
          />
        </div>
      )}
      {onLoadMore !== undefined && (
        <ListLoadMore
          label="더 보기"
          hasMore={hasMore === true}
          loadingMore={loadingMore === true}
          failed={loadMoreError != null}
          unavailable={loadMoreUnavailable}
          onLoadMore={onLoadMore}
        />
      )}
    </>
  );
}
