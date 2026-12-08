// VOC Cluster presentation helpers shared by the list shell and detail panel.
import { StatusBadgeFrame } from '@ap/ui';
import type * as React from 'react';

export function clusterStatusLabel(status: string): string {
  return status === 'confirmed' ? '확정' : '초안';
}

/** Same lifecycle badge as Milestone and Survey (#3764 C-10): a draft cluster is not confirmed yet. */
export function ClusterStatusBadge({ status }: { status: string }): React.ReactElement {
  return (
    <StatusBadgeFrame appearance="compact" tone={status === 'confirmed' ? 'internal-done' : 'internal-todo'} dot>
      {clusterStatusLabel(status)}
    </StatusBadgeFrame>
  );
}
