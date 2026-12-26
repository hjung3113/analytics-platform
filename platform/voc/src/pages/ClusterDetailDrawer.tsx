import type { ComponentProps } from 'react';
import { FeatureDetailDrawer } from '@ap/feature-bridge';
import { type ClusterListScreen, useClusterDetailParts } from '@ap/feature-screens/operator-screens/voc-clusters';

/**
 * The operator cluster detail in the shell detail slot. It renders inside `FeatureBridge` (the feature providers) and portals into the slot through
 * `FeatureDetailDrawer`. `onClose` is the close itself: it pushes the address, so the Kernel guard of a written draft asks first.
 * `leave` serves the ways out that push nothing (the list tabs). Key it on the cluster.
 */
export function ClusterDetailDrawer({ clusterId, onClose, leave }: { clusterId: string; onClose: () => void } & Pick<ComponentProps<typeof ClusterListScreen>, 'leave'>) {
  const parts = useClusterDetailParts({ clusterId, leave });
  return <FeatureDetailDrawer parts={parts} onClose={onClose} />;
}
