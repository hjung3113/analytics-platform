import { useRef } from 'react';
import { usePlatform } from '@ap/kernel';
import { FeatureScreenPage, clustersRoute, isUuid, useClustersHere, useClustersSearch } from '@ap/feature-bridge';
import { ClusterListScreen, isVocClustersSearchValueValid, movesVocClusterScope } from '@ap/feature-screens/operator-screens/voc-clusters';
import { ClusterDetailDrawer } from './ClusterDetailDrawer';

/** screen's `ListShell` would hand a returned node to the shell slot, which renders outside the feature providers; the page draws the detail itself, inside `FeatureBridge`. */
const noDetail = () => undefined;

/**
 * Clusters (ADR-0081, #761): the feature screens' VOC cluster list through the bridge; `focus` opens the cluster detail in the shell detail slot.
 * The cluster schema's own strict check, not the VOC one: `managedSystem` here is a uuid (or `all`), `focus` a uuid (06 §6.4: reject and preserve; nothing is requested).
 */
export default function FeatureClusters() {
  const { pageParam, setPage } = usePlatform();
  const focus = pageParam('focus');
  const managedSystem = pageParam('managedSystem');
  const leave = useRef<((proceed: () => void) => void) | null>(null);
  return <FeatureScreenPage route={clustersRoute} isValid={isVocClustersSearchValueValid} useSearch={useClustersSearch} useHere={useClustersHere}
    detail={focus !== null && <ClusterDetailDrawer key={focus} clusterId={focus} leave={leave} onClose={() => setPage({ focus: null })} />}>
    <ClusterListScreen renderDetail={noDetail} leave={leave} onCreated={(id, createdSystemId) => {
      if (!isUuid(id)) return;
      const moveScope = movesVocClusterScope(managedSystem, createdSystemId);
      setPage(moveScope ? { focus: id, managedSystem: createdSystemId } : { focus: id });
    }} />
  </FeatureScreenPage>;
}
