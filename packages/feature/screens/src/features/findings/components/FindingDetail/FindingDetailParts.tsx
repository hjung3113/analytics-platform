// FindingDetailParts — the Finding detail as the parts a host frames itself (`DetailParts`).
// States: loading skeleton → not-found → permission-blocked → error → full detail.
// `FindingDetailPanel` frames the same parts; the platform bridge draws them in its own drawer.

import { GLOSSARY } from '../../../../lib/copy/glossary';
import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import type { DetailParts, DetailPartsOptions } from '../../../../lib/host/detail-parts';
import { formatRecordDocumentTitle } from '../../../../lib/host/document-title-format';
import { useHostTitle } from '../../../../lib/host/host-seam';
import { ReadContent } from '../../../../lib/query/ReadContent';
import { Button, EmptyState, PermissionBlockedPanel, SkeletonBlocks } from '@ap/ui';
import type * as React from 'react';
import { useFindingDetail } from '../../hooks/useFindingDetail';
import { FullFindingDetail } from './FullFindingDetail';

export type FindingDetailView =
  | { kind: 'loading' }
  | { kind: 'not-found' }
  | { kind: 'blocked' }
  | { kind: 'error' }
  | { kind: 'full' };

/** The forms inside ask through the host's guard when a close changes the address, so there is no `requestClose` (not `ClosableDetailParts`). */
export type FindingDetailParts = DetailParts & { view: FindingDetailView };

export interface FindingDetailPartsProps extends DetailPartsOptions {
  findingId: string;
  /** What the not-found body's `Finding 목록으로` button does: the host decides where "back" is. */
  onClose: () => void;
  children: (parts: FindingDetailParts) => React.ReactNode;
}

// ── Loading skeleton ─────────────────────────────────────────────────────────

function FindingDetailSkeleton(): React.ReactElement {
  return (
    <div className="flex flex-col gap-4 p-6" aria-label="Finding 상세 불러오는 중">
      <SkeletonBlocks
        blocks={[
          { kind: 'title', size: 'large', width: 'half' },
          { kind: 'line', width: 'full' },
          { kind: 'line', width: 'three-quarters' },
        ]}
      />
      <div className="flex gap-2">
        <SkeletonBlocks
          blocks={[
            { kind: 'badge', width: 'standard' },
            { kind: 'badge', width: 'standard' },
          ]}
        />
      </div>
      <SkeletonBlocks
        blocks={[
          { kind: 'body', size: 'large', width: 'full' },
          { kind: 'line', width: 'third' },
        ]}
      />
    </div>
  );
}

// ── Not found ────────────────────────────────────────────────────────────────

function FindingNotFound({ onClose }: { onClose: () => void }): React.ReactElement {
  return (
    <EmptyState
      title="Finding을 찾을 수 없습니다."
      body="해당 Finding은 삭제되었거나 접근 권한이 없습니다."
      action={
        <Button variant="outline" size="sm" onClick={onClose}>
          {GLOSSARY.backToFindingList}
        </Button>
      }
      padding="wide"
    />
  );
}

type FindingDetailErrorState = 'not-found' | 'blocked' | 'error';

function classifyFindingDetailError(error: unknown): FindingDetailErrorState {
  const code = (error as { code?: string } | null)?.code;
  if (code === 'not_found.record') return 'not-found';
  if (code === 'permission.denied') return 'blocked';
  return 'error';
}

function FindingDocumentTitle({ title }: { title: string | null }): null {
  useHostTitle(title);
  return null;
}

/** Draw the parts within the read boundary so the host frame can retain its title with the body. */
export function FindingDetail({
  findingId,
  onClose,
  titleInHeader,
  children,
}: FindingDetailPartsProps): React.ReactNode {
  const findingQuery = useFindingDetail(findingId);
  const frame = (view: FindingDetailView, body: React.ReactNode) => (
    <>
      <FindingDocumentTitle title={null} />
      {children({ title: 'Finding', view, body })}
    </>
  );
  const notFound = () => frame({ kind: 'not-found' }, <FindingNotFound onClose={onClose} />);
  const failed = () => {
    const errorState = classifyFindingDetailError(findingQuery.error);
    if (errorState === 'not-found') return notFound();
    if (errorState === 'blocked') {
      return frame(
        { kind: 'blocked' },
        <div className="flex h-full items-center justify-center p-6">
          <PermissionBlockedPanel
            state="denied"
            category="Finding 상세"
            reason={PERMISSION_BLOCKED_REASONS.findingDetail}
          />
        </div>,
      );
    }
    return frame(
      { kind: 'error' },
      <div className="flex h-full flex-col items-center justify-center px-6 py-16 text-center">
        <p className="text-sm text-text-danger">데이터를 불러오지 못했습니다.</p>
      </div>,
    );
  };

  return (
    <ReadContent
      read={findingQuery}
      pending={() => findingQuery.isPending && findingQuery.isFetching ? frame(
        { kind: 'loading' },
        <div className="h-full overflow-y-auto">
          <FindingDetailSkeleton />
        </div>,
      ) : notFound()}
      failed={failed}
    >
      {({ shown, confirmed }) => {
        const title = formatRecordDocumentTitle({ displayId: shown.display_id, title: shown.title });
        return (
          <>
            <FindingDocumentTitle title={!findingQuery.isFetching && shown.id === findingId ? title : null} />
            {children({
              id: shown.display_id,
              objectTitle: shown.title,
              title: title ?? shown.display_id,
              view: { kind: 'full' },
              body: (
                <FullFindingDetail
                  key={shown.id}
                  finding={shown}
                  actionsFor={confirmed}
                  detailQuery={findingQuery}
                  {...(titleInHeader ? { titleInHeader } : {})}
                />
              ),
            })}
          </>
        );
      }}
    </ReadContent>
  );
}
