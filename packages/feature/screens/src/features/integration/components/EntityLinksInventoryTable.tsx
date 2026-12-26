import { useLayoutEffect, useRef } from 'react';
import { ListStateMessage, type ListStateAction } from '../../../components/ListStateMessage';
import { isPermissionDenied } from '../../../lib/api/types';
import { PERMISSION_BLOCKED_REASONS } from '../../../lib/copy/permission-reasons';
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import { shortId } from '../../../lib/identity';
import type { EntityLinkDto } from '@ap/feature-shared';
import { ManagedSystemPill } from '../../../ui/index';
import { Button, PermissionBlockedPanel, cn, personFallbackLabel, useDetachFocusFallback } from '@ap/ui';
import { EntityRelationRow } from './EntityRelationRow';
import { LinkStatusBadge } from './LinkStatusBadge';

export interface ManagedSystemPresentation {
  name: string;
  mark?: string;
  archived?: boolean;
}

export interface ActorPresentation {
  display_name: string;
  email?: string | undefined;
}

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
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const regionRef = useRef<HTMLDivElement>(null);
  const prevIdsRef = useRef<Set<string>>(new Set());
  const watchRegion = useDetachFocusFallback(() => {
    regionRef.current?.focus({ preventScroll: true });
  }, { mode: 'region' });
  const watchLoadMore = useDetachFocusFallback(() => {
    const firstAdded = items.find((item) => !prevIdsRef.current.has(item.id));
    const row = firstAdded !== undefined ? rowRefs.current.get(firstAdded.id) : undefined;
    if (row) row.focus({ preventScroll: true });
    else regionRef.current?.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    prevIdsRef.current = new Set(items.map((item) => item.id));
  }, [items]);

  const wrapRegion = (content: React.ReactNode) => (
    <div
      ref={(node) => {
        regionRef.current = node;
        watchRegion(node);
      }}
      role="region"
      aria-label="연결 관계"
      tabIndex={-1}
      className="outline-none"
    >
      {content}
    </div>
  );

  if (loading === true) {
    return wrapRegion(<div className="p-6 text-sm text-text-muted">연결 관계를 불러오는 중…</div>);
  }

  if (error != null) {
    if (isPermissionDenied(error)) {
      return wrapRegion(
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
        />,
      );
    }

    return wrapRegion(
      <div className="p-4">
        <ListStateMessage
          variant="error"
          title="연결 관계 목록을 불러오지 못했습니다"
          body="잠시 후 다시 시도하세요."
          {...(onRetry !== undefined ? { action: { label: '다시 시도', onClick: onRetry } } : {})}
        />
      </div>,
    );
  }

  const loadMoreControl = hasMore === true && onLoadMore !== undefined && (
    <div className="flex justify-center border-t border-border-subtle py-2">
      <Button
        ref={watchLoadMore}
        variant="ghost"
        size="sm"
        aria-disabled={loadingMore === true ? 'true' : undefined}
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        onClick={() => {
          if (loadingMore !== true) onLoadMore();
        }}
      >
        {loadingMore === true ? '불러오는 중…' : loadMoreError != null ? '다시 시도' : '더 보기'}
      </Button>
    </div>
  );

  if (items.length === 0) {
    if (hasMore === true) return wrapRegion(<div>{loadMoreControl}</div>);
    if (filterDescription !== undefined && unfilteredItemsCount > 0) {
      return wrapRegion(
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
        </div>,
      );
    }

    return wrapRegion(
      <div className="p-4">
        <ListStateMessage
          variant="empty"
          title="연결 관계가 없습니다."
          body="시스템 간 연결이 생성되면 이 목록에 표시됩니다."
        />
      </div>,
    );
  }

  return wrapRegion(
    <>
      <ul aria-label="연결 관계 목록" className="m-0 min-w-full list-none p-0">
        {items.map((link) => {
          const managedSystem = managedSystemsById[link.managed_system_id];
          const actor = actorsById[link.created_by];
          return (
            <li
              key={link.id}
              ref={(node) => {
                if (node !== null) rowRefs.current.set(link.id, node);
                else rowRefs.current.delete(link.id);
              }}
              tabIndex={-1}
              className={cn(
                'grid min-h-row-default items-center gap-3 border-b border-border-subtle px-5 py-2.5 text-sm hover:bg-surface-row-hover',
                link.visibility_state === 'hidden' && 'bg-surface-blocked/60',
              )}
            >
              <div className="flex min-w-0 flex-col justify-center gap-1">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  {/* #589: endpoint identities lead this row; the link id stays secondary metadata. */}
                  <EntityRelationRow link={link} compact />
                  <LinkStatusBadge status={link.status} />
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-text-muted">
                  <span className="font-mono text-xs text-text-muted">{shortId(link.id)}</span>
                  <RowDot />
                  {managedSystem !== undefined ? (
                    <ManagedSystemPill
                      name={managedSystem.name}
                      {...(managedSystem.mark !== undefined ? { mark: managedSystem.mark } : {})}
                      {...(managedSystem.archived !== undefined
                        ? { archived: managedSystem.archived }
                        : {})}
                    />
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <span>시스템</span>
                      <span className="font-mono text-xs text-text-muted">
                        {shortId(link.managed_system_id)}
                      </span>
                    </span>
                  )}
                  <RowDot />
                  <span>
                    생성자{' '}
                    <span>
                      {personFallbackLabel({
                        id: link.created_by,
                        displayName: actor?.display_name,
                        email: actor?.email,
                        pending: actorsPending,
                      })}
                    </span>
                  </span>
                  <RowDot />
                  <span>업데이트 <FeatureTimestamp at={link.updated_at} notation="list" /></span>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {loadMoreControl}
    </>,
  );
}

function RowDot() {
  return (
    <span
      className="inline-block h-0.5 w-0.5 shrink-0 rounded-full bg-text-muted/60"
      aria-hidden="true"
    />
  );
}
