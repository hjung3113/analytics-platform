import { DETAIL_PANEL_KICKERS } from '../../../../../../lib/copy/detail-panel';
// FindingDetailPanel — the standalone frame for the Finding detail page.
// Composes the same `FindingDetailParts` the platform bridge draws in its own drawer.
// Mirrors VocDetailPanel structure per domain-module-boundaries §Frontend Boundary Rules.

import { FindingDetail } from '../../../../../../features/findings/components/FindingDetail/FindingDetailParts';
import { useHostSeam } from '../../../../../../lib/host/host-seam';
import { DetailPanelHeader } from '@ap/ui';
import type * as React from 'react';

// ── Props ────────────────────────────────────────────────────────────────────

export interface FindingDetailPanelProps {
  findingId: string;
  headerExtras?: React.ReactNode;
}

function FindingPanelLayout({
  id,
  headerExtras,
  children,
}: {
  id?: string;
  headerExtras: React.ReactNode | undefined;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface-detail">
      <DetailPanelHeader
        {...DETAIL_PANEL_KICKERS.finding}
        {...(id !== undefined ? { id } : {})}
        {...(headerExtras !== undefined ? { extras: headerExtras } : {})}
      />
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

export function FindingDetailPanel({
  findingId,
  headerExtras,
}: FindingDetailPanelProps): React.ReactElement {
  const navigate = useHostSeam().useNavigate?.();
  return (
    <FindingDetail findingId={findingId} onClose={() => navigate?.('/findings')}>
      {({ id, body }) => (
        <FindingPanelLayout {...(id === undefined ? {} : { id })} headerExtras={headerExtras}>
          {body}
        </FindingPanelLayout>
      )}
    </FindingDetail>
  );
}
