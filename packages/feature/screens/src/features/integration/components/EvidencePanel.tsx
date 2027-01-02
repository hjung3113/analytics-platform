import { ListStateMessage } from '../../../components/ListStateMessage';
import { ReadContentRegion } from '../../../lib/query/ReadContent';
import type { RereadQuery } from '../../../components/RereadFailedNotice';
import { ApiError } from '../../../lib/api/types';
import { EVIDENCE_COPY as COPY } from '../../../lib/copy/evidence';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { HostLink, useHostSeam } from '../../../lib/host/host-seam';
import { searchHref } from '../../../lib/host/search';
import type { EvidenceInventoryItem } from '@ap/feature-shared';
import { Button, PermissionBlockedPanel, Skeleton } from '@ap/ui';
import { useRef } from 'react';
import { EvidenceContent } from './EvidenceContent';

export type EvidencePanelProps = {
  item: EvidenceInventoryItem | undefined;
  /** The read behind `item`: its failure is told above the kept content. */
  read: RereadQuery;
  loading: boolean;
  error: unknown;
  mismatch: boolean;
  onClose: () => void;
  onRetry: () => void;
};

/** The panel as parts a host places: the standalone frames them in its detail slot, the bridge in `FeatureDetailDrawer`. */
export function buildEvidencePanelParts(props: EvidencePanelProps): ClosableDetailParts {
  return { title: COPY.title, body: <EvidencePanelBody {...props} />, requestClose: props.onClose };
}

export function EvidencePanelFrame({ parts }: { parts: ClosableDetailParts }) {
  return (
    <section
      aria-label={COPY.panelLabel}
      className="flex h-full min-h-0 flex-col"
      data-testid="evidence-panel"
    >
      <header className="flex h-toolbar shrink-0 items-center justify-between border-b border-border-subtle px-4">
        <h2 className="text-sm font-semibold">{parts.title}</h2>
        <Button
          variant="subtle"
          size="sm"
          onClick={parts.requestClose}
          aria-label={COPY.closePanel}
        >
          {COPY.close}
        </Button>
      </header>
      {parts.body}
    </section>
  );
}

export function EvidencePanel(props: EvidencePanelProps) {
  return <EvidencePanelFrame parts={buildEvidencePanelParts(props)} />;
}

function EvidencePanelBody({ item, read, loading, error, mismatch, onRetry }: EvidencePanelProps) {
  const { canLink } = useHostSeam();
  const detailRef = useRef<HTMLDivElement>(null);
  const parentHref = item ? searchHref('/findings', { selected: item.finding_id }) : '';
  const withdrawn = error instanceof ApiError && (error.status === 403 || error.status === 404);
  return (
    <>
      <ReadContentRegion
        reads={item && !withdrawn ? [read] : []}
        detailRef={detailRef}
        className="min-h-0 flex-1 overflow-y-auto p-5 [--page-sticky-offset:0px]"
      >
        {loading && !item ? (
          <Skeleton className="h-32" role="status" aria-label={COPY.loading} />
        ) : error instanceof ApiError && error.status === 403 ? (
          <PermissionBlockedPanel state="denied" category="근거" />
        ) : error && (!item || withdrawn) ? (
          <ListStateMessage
            variant="error"
            title={error instanceof ApiError && error.status === 404 ? COPY.missing : COPY.error}
            {...(!(error instanceof ApiError && error.status === 404)
              ? { action: { label: COPY.retry, onClick: onRetry } }
              : {})}
          />
        ) : null}
        {mismatch ? (
          <ListStateMessage variant="filtered" title={COPY.mismatch} />
        ) : item && !withdrawn ? (
          <div className="flex flex-col gap-5">
            <h3 className="text-sm font-semibold">
              {item.finding.display_id} · {item.finding.title}
            </h3>
            <EvidenceContent key={item.id} item={item} />
          </div>
        ) : null}
      </ReadContentRegion>
      {item && !loading && !mismatch && canLink(parentHref) && (
        <footer className="shrink-0 border-t border-border-subtle p-4">
          <Button asChild variant="primary" size="sm">
            <HostLink to={parentHref}>{COPY.parent}</HostLink>
          </Button>
        </footer>
      )}
    </>
  );
}
