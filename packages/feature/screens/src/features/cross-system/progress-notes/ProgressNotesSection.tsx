// ProgressNotesSection — Finding/Task append-only progress-note timeline (#377).
//
// A dedicated component per the #377 FE brief: the VOC ConversationTimeline is
// bound to public/internal tabs and VOC kind labels and is deliberately NOT
// reused. The order differs too: here the newest entry is at the bottom and the
// "load more" control at the top prepends older pages, while the VOC conversation
// is newest first with its control after the oldest entry.
//
// Copy is per-surface (brief copy table): the Finding panel is Korean, the
// Task panel is English. The composer renders only with manage-level
// permission; the timeline itself is a read surface (backend remains
// authoritative — a denied read renders a permission-blocked panel).

import { RereadFailedNotice } from '../../../components/RereadFailedNotice';
import { ApiError } from '../../../lib/api/types';
import { rereadFailure } from '../../voc/components/detail/RereadFailedNotice';
import { personFallbackLabel } from '@ap/ui';
import type { FindingStatus, TaskStatus } from '@ap/feature-shared';
import { Button, EmptyState, PermissionBlockedPanel } from '@ap/ui';
import * as React from 'react';
import { ProgressNoteEntry, type RenderStatusBadge } from './ProgressNoteEntry';
import { ProgressNotesComposer } from './ProgressNotesComposer';
import { useProgressNotesList } from './useProgressNotes';

const COPY = {
  finding: {
    empty: '아직 진행 메모가 없습니다.',
    loading: '불러오는 중…',
    loadMore: '이전 항목 더보기',
    loadingMore: '불러오는 중…',
    loadError: '진행 메모를 불러올 수 없습니다.',
    blockedCategory: '진행 메모',
    kindBadge: { note: '메모', status_change: '상태 변경' } as const,
  },
  task: {
    empty: '아직 진행 메모가 없습니다.',
    loading: '불러오는 중…',
    loadMore: '이전 항목 더보기',
    loadingMore: '불러오는 중…',
    loadError: '진행 메모를 불러올 수 없습니다.',
    blockedCategory: '진행 메모',
    kindBadge: { note: '메모', status_change: '상태 변경' } as const,
  },
} as const;

type FindingNotesProps = {
  resource: { kind: 'finding'; id: string };
  /** finding.manage hint — composer renders only when true; backend is authoritative. */
  canCompose: boolean;
  actorNamesById?: ReadonlyMap<string, string>;
  actorsPending?: boolean | undefined;
  renderStatusBadge?: (status: FindingStatus) => React.ReactNode;
};

type TaskNotesProps = {
  resource: { kind: 'task'; id: string };
  canCompose: boolean;
  actorNamesById?: ReadonlyMap<string, string>;
  actorsPending?: boolean | undefined;
  renderStatusBadge?: (status: TaskStatus) => React.ReactNode;
};

export type ProgressNotesSectionProps = FindingNotesProps | TaskNotesProps;

export function ProgressNotesSection(props: ProgressNotesSectionProps): React.ReactElement {
  const { resource, canCompose, actorNamesById, actorsPending } = props;
  const copy = COPY[resource.kind];
  const sectionRef = React.useRef<HTMLDivElement>(null);
  const resourceKey = `${resource.kind}:${resource.id}`;
  const [offeredFor, setOfferedFor] = React.useState<string | null>(canCompose ? resourceKey : null);
  if (canCompose && offeredFor !== resourceKey) {
    setOfferedFor(resourceKey);
  }
  const showComposer = canCompose || offeredFor === resourceKey;
  const query = useProgressNotesList(resource);

  if (query.isPending) {
    return <div className="py-2 text-sm text-text-muted">{copy.loading}</div>;
  }

  if (query.isError && query.data === undefined) {
    // Backend gates Task comment reads behind finding.manage + elevated role,
    // so a plain User legitimately gets 403 here (#377 checklist: FE maps the
    // error, it does not hide the section).
    if (query.error instanceof ApiError && query.error.status === 403) {
      return <PermissionBlockedPanel state="denied" category={copy.blockedCategory} />;
    }
    return <div className="py-2 text-sm text-accent-danger">{copy.loadError}</div>;
  }

  // Server pages are newest-first (created_at DESC); render chronologically so
  // fetching an older page prepends it above, under the control at the top.
  const entries = (query.data?.pages ?? []).flatMap((page) => page.items).reverse();
  const reread = rereadFailure(query);

  // NOT a type-narrowing cast (astra medium review, PR #450): TS does not
  // narrow renderStatusBadge's type from resource.kind here. Safety instead
  // comes from the caller: FindingNotesProps/TaskNotesProps are constructed
  // together at each call site (props.resource.kind and
  // props.renderStatusBadge always come from the same typed union member),
  // so the two per-kind badge renderers never cross with the wrong resource.
  const statusBadge = props.renderStatusBadge as RenderStatusBadge;

  return (
    <div ref={sectionRef} tabIndex={-1} className="relative flex flex-col" data-testid="progress-notes-section">
      {reread ? <RereadFailedNotice failure={reread} detailRef={sectionRef} /> : null}
      {query.hasNextPage && (
        <div className="flex justify-center py-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void query.fetchNextPage()}
            disabled={query.isFetchingNextPage}
          >
            {query.isFetchingNextPage ? copy.loadingMore : copy.loadMore}
          </Button>
        </div>
      )}

      {entries.length === 0 ? (
        <EmptyState size="sm" title={copy.empty} />
      ) : (
        entries.map((entry, index) => (
          <ProgressNoteEntry
            key={entry.id}
            entry={entry}
            kindBadgeLabel={copy.kindBadge[entry.kind]}
            actorDisplayName={actorNamesById?.get(entry.actor_id)}
            actorFallbackName={personFallbackLabel({})}
            actorsPending={actorsPending}
            renderStatusBadge={statusBadge}
            isLast={index === entries.length - 1}
          />
        ))
      )}

      {showComposer && <ProgressNotesComposer resource={resource} />}
    </div>
  );
}
