// VOC Cluster presentation helpers shared by the list shell and detail panel.
// Feature-local on purpose: the labels and test ids are cluster-status specific.
// Extract to a shared lib only when a second feature needs them.

import type * as React from 'react';

import { LifecycleStatusBadge } from '../../../ui/badges/LifecycleStatusBadge';

export function clusterStatusLabel(status: string): string {
  return status === 'confirmed' ? '확정' : '초안';
}

/** Same lifecycle badge as Milestone and Survey (#3764 C-10): a draft cluster is not confirmed yet. */
export function ClusterStatusBadge({ status }: { status: string }): React.ReactElement {
  return (
    <LifecycleStatusBadge tone={status === 'confirmed' ? 'internal-done' : 'internal-todo'}>
      {clusterStatusLabel(status)}
    </LifecycleStatusBadge>
  );
}
