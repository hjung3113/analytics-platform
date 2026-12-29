// ProgressNotesSection — Finding/Task append-only progress-note timeline (#377).
//
// A dedicated component per the #377 FE brief: the VOC ConversationTimeline is
// bound to public/internal tabs and VOC kind labels and is deliberately NOT
// reused. The order differs too: here the newest entry is at the bottom and the
// "load more" control at the top prepends older pages, while the VOC conversation
// is newest first with its control after the oldest entry.
//
// Copy is per-surface (brief copy table): the Finding panel is Korean, the
// Task panel is English. Manage permission opens the composer. For a Finding,
// an open composer follows the notes read and submission checks permission.

import { ReadContent, ReadContentRegion } from '../../../lib/query/ReadContent';
import { ApiError } from '../../../lib/api/types';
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
  read?: ReturnType<typeof useProgressNotesList>;
  recordReading?: boolean;
  canSubmit?: boolean;
  /** finding.manage hint — composer renders only when true; backend is authoritative. */
  canCompose: boolean;
  actorNamesById?: ReadonlyMap<string, string>;
  actorsPending?: boolean | undefined;
  renderStatusBadge?: (status: FindingStatus) => React.ReactNode;
};

type TaskNotesProps = {
  resource: { kind: 'task'; id: string };
  canCompose: boolean;
  canSubmit?: boolean;
  actorNamesById?: ReadonlyMap<string, string>;
  actorsPending?: boolean | undefined;
  renderStatusBadge?: (status: TaskStatus) => React.ReactNode;
};

export type ProgressNotesSectionProps = FindingNotesProps | TaskNotesProps;

export function ProgressNotesSection(props: ProgressNotesSectionProps): React.ReactElement {
  if ('read' in props && props.read) {
    const read = props.read;
    return (
      <ReadContent
        read={read}
        pending={<NotesLoading resource={props.resource} />}
        failed={<NotesError resource={props.resource} error={read.error} />}
      >
        {({ shown, confirmed }) => (
          <ProgressNotesBody
            props={props}
            query={read}
            pages={shown.pages}
            canSubmit={confirmed !== undefined && props.canSubmit !== false}
          />
        )}
      </ReadContent>
    );
  }
  return <ProgressNotesWithOwnRead {...props} />;
}

function NotesLoading({ resource }: { resource: ProgressNotesSectionProps['resource'] }) {
  return <div className="py-2 text-sm text-text-muted">{COPY[resource.kind].loading}</div>;
}

function NotesError({ resource, error }: { resource: ProgressNotesSectionProps['resource']; error: unknown }) {
  const copy = COPY[resource.kind];
  if (error instanceof ApiError && error.status === 403) {
    return <PermissionBlockedPanel state="denied" category={copy.blockedCategory} />;
  }
  return <div className="py-2 text-sm text-accent-danger">{copy.loadError}</div>;
}

function ProgressNotesWithOwnRead(props: ProgressNotesSectionProps) {
  const query = useProgressNotesList(props.resource);
  const detailRef = React.useRef<HTMLDivElement>(null);
  return (
    <ReadContentRegion reads={[query]} detailRef={detailRef}>
      <ReadContent
        read={query}
        pending={<NotesLoading resource={props.resource} />}
        failed={<NotesError resource={props.resource} error={query.error} />}
      >
        {({ shown, confirmed }) => (
          <ProgressNotesBody props={props} query={query} pages={shown.pages} canSubmit={confirmed !== undefined && props.canSubmit !== false} />
        )}
      </ReadContent>
    </ReadContentRegion>
  );
}

function ProgressNotesBody({
  props,
  query,
  pages,
  canSubmit,
}: {
  props: ProgressNotesSectionProps;
  query: ReturnType<typeof useProgressNotesList>;
  pages: NonNullable<ReturnType<typeof useProgressNotesList>['shown']>['pages'];
  canSubmit: boolean;
}) {
  const { resource, canCompose, actorNamesById, actorsPending } = props;
  const [findingComposerOpened, setFindingComposerOpened] = React.useState(false);
  if (resource.kind === 'finding' && canCompose && canSubmit && !findingComposerOpened) {
    setFindingComposerOpened(true);
  }
  const showComposer = resource.kind === 'finding' ? findingComposerOpened : canCompose;
  const copy = COPY[resource.kind];
  // Server pages are newest-first (created_at DESC); render chronologically so
  // fetching an older page prepends it above, under the control at the top.
  const entries = pages.flatMap((page) => page.items).reverse();

  // NOT a type-narrowing cast (astra medium review, PR #450): TS does not
  // narrow renderStatusBadge's type from resource.kind here. Safety instead
  // comes from the caller: FindingNotesProps/TaskNotesProps are constructed
  // together at each call site (props.resource.kind and
  // props.renderStatusBadge always come from the same typed union member),
  // so the two per-kind badge renderers never cross with the wrong resource.
  const statusBadge = props.renderStatusBadge as RenderStatusBadge;
  const olderPageFailed = query.isFetchNextPageError;

  return (
    <div className="flex flex-col" data-testid="progress-notes-section">
      {query.hasNextPage && (
        <div className="flex flex-wrap items-center justify-center gap-2 py-2">
          {olderPageFailed && (
            <span role="alert" className="text-sm text-accent-danger">
              이전 항목을 불러오지 못했습니다.
            </span>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void query.fetchNextPage()}
            disabled={(query.confirmed === undefined && !olderPageFailed) || query.isFetchingNextPage}
          >
            {query.isFetchingNextPage ? copy.loadingMore : olderPageFailed ? '다시 시도' : copy.loadMore}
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

      {showComposer && (
        <ProgressNotesComposer
          resource={resource}
          canSubmit={canSubmit}
          reading={props.resource.kind === 'finding' &&
            ((('recordReading' in props) && props.recordReading === true) || query.isFetching)}
        />
      )}
    </div>
  );
}
