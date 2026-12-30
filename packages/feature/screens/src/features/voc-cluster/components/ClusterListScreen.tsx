// /voc-clusters — FO ADR-0020 ListShell cluster list + right detail panel, as a screen any host mounts (standalone route,
// platform bridge). Selection and the Managed System scope are the host's search (`selected`, `managedSystem`) read and
// written through the host seam; where a created cluster opens is the host's call (`onCreated`).

import { CLUSTER_LIST_CAPABILITY, VocClusterListShell, clusterListScopeKey } from './detail/VocClusterListShell';
import { CreateClusterDialog } from './modals/CreateClusterModal';
import { useCreateVocCluster } from '../hooks/useCreateVocCluster';
import { useVocClusterList, vocClusterListKey } from '../hooks/useVocClusterList';
import { clusterSuggestionActorContext } from '../hooks/useClusterSuggestions';
import { movesVocClusterScope, vocClustersSearchSchema } from '../lib/cluster-search';
import { useQueryClient } from '@tanstack/react-query';
import { permissionCheckQueryKey } from '../../../lib/cross-system/usePermissionCheckBridge';
import { useMeBridge } from '../../../lib/api/me';
import { useHostNavigate, useHostSearch } from '../../../lib/host/host-seam';
import { HostPrimaryAction } from '../../../lib/host/HostPrimaryAction';
import { searchHref } from '../../../lib/host/search';
import { parseRouteSearch } from '../../../lib/host/search-fields';
import { refreshSaveRead, useSaveFrame } from '../../../lib/query/use-save-frame';
import { Button, type FormExitRef } from '@ap/ui';
import { Plus } from 'lucide-react';
import * as React from 'react';
import { useState } from 'react';

export function ClusterListScreen({
  onCreated,
  renderDetail,
  leave,
}: {
  /** Called with the new cluster's id and primary system after creation. */
  onCreated: (id: string, managedSystemId: string) => void;
  /** A host that draws the cluster detail itself (the platform); absent = the built-in side panel. */
  renderDetail?: (
    clusterId: string,
    options: { onClose: () => void },
  ) => React.ReactNode | undefined;
  /** The exit request of the draft in the detail such a host draws: a tab that hides the detail asks it first. */
  leave?: FormExitRef | undefined;
}): React.ReactElement {
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const create = useCreateVocCluster();
  const createPending = create.isPending;
  const [resetTabFor, setResetTabFor] = useState<string>();
  const [suggestionMode, setSuggestionMode] = useState(false);
  const [preserveSuggestionSelection, setPreserveSuggestionSelection] = useState(false);
  const changeSuggestionMode = React.useCallback(
    (active: boolean, options?: { preserveSelection: boolean }) => {
      setSuggestionMode(active);
      setPreserveSuggestionSelection(options?.preserveSelection === true);
    },
    [],
  );
  const hostSearch = useHostSearch();
  const search = parseRouteSearch(vocClustersSearchSchema, hostSearch);
  const navigate = useHostNavigate();
  // The host's navigate and search are new values each render; the callbacks below feed effects, so they read the
  // latest through a ref (layout effect: the shell's effects run before this component's passive ones).
  const latest = React.useRef({ search, navigate });
  React.useLayoutEffect(() => {
    latest.current = { search, navigate };
  });
  const selectedId = search.selected ?? null;
  const creates = useSaveFrame<{ system: string | undefined; actor: string | undefined }>();
  const managedSystemId = search.managedSystem === 'all' ? undefined : search.managedSystem;
  // Shared with the shell's identical call — react-query dedupes by key.
  const listQuery = useVocClusterList(managedSystemId);
  const { data: me } = useMeBridge();
  const actor = clusterSuggestionActorContext(me);
  const canCreate = me?.actor.role_level === 'admin' || me?.actor.role_level === 'developer';

  const selectCluster = React.useCallback((id: string): void => {
    const { search: current, navigate: go } = latest.current;
    go(searchHref('/voc-clusters', { ...current, selected: id }));
  }, []);

  // The shell reports whether it is reconciling a selection that left the
  // VISIBLE list (tab filter or refetch) or the user closed the panel. A
  // reconcile replaces (no Back trap) and asks first where the shell says so (`guard`);
  // a genuine close pushes so Back re-opens.
  const closeDetail = React.useCallback((opts?: { reconcile?: boolean; guard?: boolean }): void => {
    const { search: current, navigate: go } = latest.current;
    const { selected: _selected, ...rest } = current;
    const href = searchHref('/voc-clusters', rest);
    if (opts?.guard === true) go(href, { replace: true, guard: true });
    else go(href, { replace: opts?.reconcile === true });
  }, []);

  // First-row defaulting (original UI behavior): only on the FIRST successful
  // load, only when the URL carries no explicit `selected`, via replace so a
  // deep link / Back is never overridden and closing does not re-open. A
  // submitted create gets the chance to select its result before defaulting.
  const appliedDefaultRef = React.useRef(false);
  React.useEffect(() => {
    if (
      suggestionMode ||
      preserveSuggestionSelection ||
      createPending ||
      !listQuery.isSuccess ||
      appliedDefaultRef.current
    )
      return;
    appliedDefaultRef.current = true;
    if (selectedId === null) {
      const first = listQuery.data?.items[0];
      if (first) {
        const { search: current, navigate: go } = latest.current;
        go(searchHref('/voc-clusters', { ...current, selected: first.id }), { replace: true });
      }
    }
  }, [
    suggestionMode,
    preserveSuggestionSelection,
    createPending,
    listQuery.data,
    listQuery.isSuccess,
    selectedId,
  ]);

  return (
    <>
      <VocClusterListShell
        selectedId={selectedId}
        keepsCreatedSelection={(list, scope) => creates.on(
          { queryKey: vocClusterListKey(managedSystemId), data: list },
          { queryKey: clusterListScopeKey(actor), data: scope },
        ).some(({ id, target }) =>
          id === selectedId && target.system === managedSystemId && target.actor === actor)}
        onSelect={selectCluster}
        onCloseDetail={closeDetail}
        defaultToFirst={false}
        onSuggestionModeChange={changeSuggestionMode}
        managedSystemId={managedSystemId}
        resetTabFor={resetTabFor}
        leave={leave}
        {...(renderDetail !== undefined ? { renderDetail } : {})}
        primaryAction={
          canCreate ? (
            <HostPrimaryAction>
              <Button
                variant="primary"
                size="sm"
                onClick={() => setCreateOpen(true)}
                data-testid="cluster-create-button"
              >
                <Plus className="h-4 w-4" />
                반복 VOC 생성
              </Button>
            </HostPrimaryAction>
          ) : undefined
        }
        toolbarActions={
          canCreate ? undefined : (
            <span className="text-xs text-text-muted" data-testid="cluster-create-hint">
              관리자 또는 개발자 권한이 필요합니다.
            </span>
          )
        }
      />

      {canCreate && (
        <CreateClusterDialog
          mutation={create}
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          onAcknowledged={(id, createdSystemId, acknowledged) => {
            if (!movesVocClusterScope(managedSystemId, createdSystemId)) {
              creates.begin(id, { system: managedSystemId, actor }).saved(acknowledged);
            }
          }}
          onCreated={(id, createdSystemId) => {
            setCreateOpen(false);
            if (latest.current.search.managedSystem !== search.managedSystem ||
                latest.current.search.selected !== search.selected) return;
            appliedDefaultRef.current = true;
            if (movesVocClusterScope(managedSystemId, createdSystemId)) {
              const queryKeys = [
                vocClusterListKey(createdSystemId),
                clusterListScopeKey(actor),
                permissionCheckQueryKey({
                  capability: CLUSTER_LIST_CAPABILITY,
                  managedSystemId: createdSystemId.toLowerCase(),
                }),
              ];
              for (const queryKey of queryKeys) queryClient.removeQueries({ queryKey, exact: true });
              setResetTabFor(id);
            } else {
              refreshSaveRead(
                queryClient,
                clusterListScopeKey(actor),
                permissionCheckQueryKey({ capability: CLUSTER_LIST_CAPABILITY, managedSystemId: createdSystemId.toLowerCase() }),
              );
            }
            onCreated(id, createdSystemId);
          }}
        />
      )}
    </>
  );
}
