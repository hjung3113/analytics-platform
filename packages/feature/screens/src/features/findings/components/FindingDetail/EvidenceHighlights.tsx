import {
  EVIDENCE_IMPORTANCE_LABELS,
  EVIDENCE_SENTIMENT_LABELS,
  EVIDENCE_SOURCE_TYPE_LABELS,
} from '../../../../lib/copy/enum-labels';
import { HostLink, useHostSeam } from '../../../../lib/host/host-seam';
import { searchHref } from '../../../../lib/host/search';
import { ReadContent } from '../../../../lib/query/ReadContent';
import type { EvidenceHighlightDto } from '@ap/feature-shared';
import { EmptyState, SkeletonBlocks } from '@ap/ui';
import type * as React from 'react';
import { useEvidenceHighlights } from '../../hooks/useEvidenceHighlights';
import { FitBadge } from './detail-primitives';

// ── Single Evidence Highlight row ────────────────────────────────────────────

interface EvidenceHighlightRowProps {
  highlight: EvidenceHighlightDto;
}

function EvidenceHighlightRow({ highlight }: EvidenceHighlightRowProps): React.ReactElement {
  const { canLink } = useHostSeam();
  // quote_or_summary is OMITTED from the DTO when the source is unreadable (withheld rule).
  const isWithheld = highlight.quote_or_summary === undefined;
  const sourceHref =
    highlight.source_type !== 'voc' || highlight.source_id === null
      ? null
      : searchHref('/vocs', { view: 'inbox', selected: highlight.source_id });

  return (
    <div
      className="rounded-md border border-border-subtle bg-surface-card p-4 flex flex-col gap-2"
      data-testid="evidence-highlight-row"
      data-evidence-id={highlight.id}
    >
      {/* Source reference (#1174b U2-6: a readable VOC source is named by its
          display id and links to the VOC; never a UUID fragment). */}
      <div className="flex items-center gap-2 flex-wrap">
        <FitBadge data-testid="evidence-source-type">
          {EVIDENCE_SOURCE_TYPE_LABELS[highlight.source_type]}
        </FitBadge>
        {highlight.source_type === 'survey_response' && highlight.source_meta && (
          <span className="text-xs text-text-muted">{highlight.source_meta}</span>
        )}
        {highlight.source_type === 'voc' &&
          highlight.source_meta &&
          sourceHref !== null &&
          (canLink(sourceHref) ? (
            <HostLink
              to={sourceHref}
              className="text-xs font-mono text-accent-primary underline underline-offset-2 hover:text-accent-primary/80"
              data-testid="evidence-source-id"
            >
              {highlight.source_meta}
            </HostLink>
          ) : (
            <span className="text-xs text-text-muted font-mono" data-testid="evidence-source-id">
              {highlight.source_meta}
            </span>
          ))}
        {highlight.source_type !== 'survey_response' &&
          highlight.source_type !== 'voc' &&
          highlight.source_id !== null && (
            <span className="text-xs text-text-muted font-mono" data-testid="evidence-source-id">
              {highlight.source_id.slice(0, 8)}
            </span>
          )}
        {highlight.sentiment !== null && (
          <FitBadge data-testid="evidence-sentiment">
            {EVIDENCE_SENTIMENT_LABELS[highlight.sentiment]}
          </FitBadge>
        )}
        {highlight.importance !== null && (
          <FitBadge data-testid="evidence-importance">
            {EVIDENCE_IMPORTANCE_LABELS[highlight.importance]}
          </FitBadge>
        )}
      </div>

      {/* Quote or withheld state */}
      {isWithheld ? (
        <p className="text-sm text-text-muted italic" data-testid="evidence-withheld">
          [원문 접근 권한 없음 — 내용이 숨겨졌습니다.]
        </p>
      ) : (
        <p className="text-sm text-text-primary whitespace-pre-wrap" data-testid="evidence-quote">
          {highlight.quote_or_summary}
        </p>
      )}
    </div>
  );
}

// ── Evidence Highlights section (loading / empty / list) ─────────────────────

interface EvidenceHighlightsSectionProps {
  findingId: string;
  evidenceCount: number;
}

export function EvidenceHighlightsSection({
  findingId,
}: EvidenceHighlightsSectionProps): React.ReactElement {
  const read = useEvidenceHighlights(findingId);
  return (
    <ReadContent
      read={read}
      pending={
        <div className="flex flex-col gap-2" aria-label="근거 불러오는 중">
          <SkeletonBlocks
            blocks={[
              { kind: 'body', size: 'compact', width: 'full' },
              { kind: 'body', size: 'compact', width: 'full' },
            ]}
          />
        </div>
      }
      failed={<p className="text-sm text-text-danger">근거 목록을 불러오지 못했습니다.</p>}
    >
      {({ shown }) => <EvidenceHighlightList items={shown} />}
    </ReadContent>
  );
}

function EvidenceHighlightList({ items }: { items: EvidenceHighlightDto[] }): React.ReactElement {
  if (items.length === 0) {
    return (
      <div data-testid="evidence-empty-state">
        <EmptyState
          size="sm"
          padding="wide"
          title="근거 하이라이트가 없습니다."
          body="근거 추가 버튼으로 근거를 추가하세요."
          className={
            // eslint-disable-next-line shadcn/no-restyle -- the evidence empty state uses a dashed card edge to mark the add-evidence area
            'rounded-md border border-dashed border-border-subtle bg-surface-card'
          }
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="evidence-highlight-list">
      {items.map((h) => (
        <EvidenceHighlightRow key={h.id} highlight={h} />
      ))}
    </div>
  );
}
