import type { VocDetailEnvelope } from '@ap/feature-shared';
import { OutlineBadge, ReporterStatusBadge, SeverityBadge } from '../../../../ui/index';
import { reporterStatusNeedsAttention } from '../../../../ui/badges/ReporterStatusBadge';
import { PanelSectionTitle } from '@ap/ui';
import { Layers } from 'lucide-react';
import type * as React from 'react';

import { SAME_MANAGED_SYSTEM_VOC_LABEL, formatSameManagedSystemVocCount } from '../../../../lib/copy/voc';

export interface SimilarVocSectionProps {
  similar: VocDetailEnvelope['similar'] | undefined;
  similarCount: number | undefined;
  /** Absent when the host cannot open another VOC here: the rows are drawn as plain text. */
  onSelect?: ((vocId: string) => void) | undefined;
  /** Whether the host can open this one VOC here; a row it cannot is plain text. Absent means every row can. */
  canSelect?: ((vocId: string) => boolean) | undefined;
}

/** Keep the section, its anchor, and its navigation entry in lockstep. */
export function hasSimilarVocSection(
  similar: VocDetailEnvelope['similar'] | undefined,
  similarCount: number | undefined,
): similar is NonNullable<VocDetailEnvelope['similar']> {
  return (
    similar !== undefined &&
    similarCount !== undefined &&
    similarCount > 0 &&
    similar.items.length > 0
  );
}

type SimilarItem = NonNullable<VocDetailEnvelope['similar']>['items'][number];

function SimilarRow({
  item,
  index,
  onSelect,
  canSelect,
}: {
  item: SimilarItem;
  index: number;
  onSelect: SimilarVocSectionProps['onSelect'];
  canSelect: SimilarVocSectionProps['canSelect'];
}): React.ReactElement {
  const rowClass = `grid w-full grid-cols-[auto_minmax(0,1fr)_3rem_5rem] items-center gap-2 px-3 py-2.5 text-left ${
    index > 0 ? 'border-t border-border-subtle' : ''
  }`;
  const content = (
    <>
      <span className="font-mono text-xs text-text-muted">{item.display_id}</span>
      <span className="truncate text-sm font-medium text-text-primary">
        {item.title}
      </span>
      {/* Severity and status start at the same place in every row, as in the inbox list. */}
      <span className="flex">
        {item.severity !== null && <SeverityBadge severity={item.severity} appearance="plain" />}
      </span>
      <span className="flex">
        <ReporterStatusBadge
          status={item.reporter_facing_status}
          appearance="list"
          {...(reporterStatusNeedsAttention(item.reporter_facing_status) ? { className: '-my-1 -ml-2.5 shrink-0' } : {})}
        />
      </span>
    </>
  );
  return onSelect === undefined || canSelect?.(item.id) === false ? (
    <div className={rowClass}>{content}</div>
  ) : (
    <button
      type="button"
      className={`${rowClass} transition-colors hover:bg-surface-row-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-border-selected`}
      onClick={() => onSelect(item.id)}
    >
      {content}
    </button>
  );
}

/**
 * Authorized same-Managed-System peer preview. This is deliberately read-only:
 * cluster confirmation and dismissal remain owned by the cluster workflow.
 */
export function SimilarVocSection({
  similar,
  similarCount,
  onSelect,
  canSelect,
}: SimilarVocSectionProps): React.ReactElement | null {
  // The count is checked here as well as inside the guard: a type predicate can
  // narrow only one parameter, and the badge below prints the count itself.
  if (similarCount === undefined || !hasSimilarVocSection(similar, similarCount)) {
    return null;
  }

  return (
    <section className="mb-8" aria-label={formatSameManagedSystemVocCount(similarCount)}>
      <div className="flex items-start justify-between gap-3">
        <PanelSectionTitle className="mb-3.5">{SAME_MANAGED_SYSTEM_VOC_LABEL}</PanelSectionTitle>
        <OutlineBadge>
          <Layers className="h-3 w-3" aria-hidden="true" />
          {similarCount}건
        </OutlineBadge>
      </div>
      <div className="overflow-hidden rounded-md bg-surface-canvas">
        {similar.items.slice(0, 3).map((item, index) => (
          <SimilarRow
            key={item.id}
            item={item}
            index={index}
            onSelect={onSelect}
            canSelect={canSelect}
          />
        ))}
      </div>
    </section>
  );
}

SimilarVocSection.displayName = 'SimilarVocSection';
