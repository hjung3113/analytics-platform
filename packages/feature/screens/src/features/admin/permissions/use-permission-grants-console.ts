import { grantTargetOf, type GrantTarget } from './permission-grant-target';
import {
  canReadAdminLists,
  readAdminList,
  useWorkspaceAdmin,
  writeAdminList,
} from '../../../lib/api/admin-read-denial';
import { withdrawOnRefusal } from '../../../lib/query/refused-read';
import { fetchPermissionDenies } from '../../../lib/api/permission-admin';
import { classifyActorDirectory } from '../../../lib/cross-system/actorDirectoryState';
import { type WorkspaceActor, useWorkspaceActors } from '../../../lib/cross-system/useWorkspaceActors';
import type { PermissionDenyAdminItem, PermissionGrantAdminItem } from '@ap/feature-shared';
import { personFallbackLabel } from '@ap/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import { managedSystemsCatalogQuery } from '../../../lib/cross-system/useManagedSystemNames';
import { PERMISSION_GRANTS_COPY } from '../../../lib/copy/permission-grants';
import { useHostLang } from '../../../lib/host/host-seam';
import { useHostSearchWriter } from '../../../lib/host/useHostSearchWriter';
import {
  type PermissionGrantTab,
  validatePermissionGrantsSearch,
} from './permission-grants-search.js';
import {
  awaitingGrantListRead,
  type GrantListItem,
  carryReturnedGrant,
  dropReturnedGrant,
  permissionDeniesListKey,
  permissionGrantsListKey,
  permissionGrantsListQuery,
} from './useRevokePermission.js';

export type ActivePermission =
  | { kind: 'grants'; item: GrantListItem }
  | { kind: 'denies'; item: PermissionDenyAdminItem };

const GRANTS_PATH = '/admin/permissions/grants';

/**
 * `autoSelect` (default `true`) keeps the standalone rule: the first item of a tab is selected on that tab's first
 * reconcile and on a tab change. The platform bridge passes `false`: selection comes from the URL only, a stale one is
 * still dropped.
 */
export function usePermissionGrantsConsole({ autoSelect = true }: { autoSelect?: boolean } = {}): {
  grants: PermissionGrantAdminItem[];
  denies: PermissionDenyAdminItem[];
  visiblePermissions: ActivePermission[];
  activeTab: PermissionGrantTab;
  selected: ActivePermission | null;
  selectedId: string | null;
  actorNames: Record<string, string>;
  resolveActorName: (id: string) => string;
  managedSystemNames: Record<string, string>;
  cacheReturnedGrant: (item: PermissionGrantAdminItem) => void;
  discardReturnedGrant: (id: string) => void;
  handleCreatedGrant: (id: string) => void;
  admin: ReturnType<typeof useWorkspaceAdmin>;
  selectedConfirmed: boolean;
  listQuery: { isPending: boolean; isError: boolean; isSuccess: boolean; error: unknown; refetch(): Promise<unknown> };
  grantCountKnown: boolean;
  denyCountKnown: boolean;
  handleTabChange: (next: PermissionGrantTab) => void;
  handleSelect: (id: string) => void;
  handleClose: () => void;
  /** The prefilled direct-grant target arriving in the page keys (#3764), `invalid`, or `null`. */
  grantTarget: GrantTarget | 'invalid' | null;
  /** Drops the target keys from the address on arrival (replace): screen memory owns the target, so reload or Back never replays it. */
  clearGrantTarget: () => void;
} {
  const { search, write } = useHostSearchWriter(GRANTS_PATH, validatePermissionGrantsSearch);
  const queryClient = useQueryClient();
  const grantsQuery = useQuery(permissionGrantsListQuery(queryClient));
  const deniesQuery = useQuery({
    queryKey: permissionDeniesListKey,
    queryFn: ({ signal }) =>
      readAdminList<PermissionDenyAdminItem[]>(queryClient, permissionDeniesListKey, () =>
        fetchPermissionDenies(signal),
      { signal }),
    behavior: withdrawOnRefusal<PermissionDenyAdminItem[]>(),
    retry: false,
  });
  const actors = useWorkspaceActors({ retry: false, staleTime: 0 });
  const actorDirectoryState = classifyActorDirectory(actors);
  const directoryActorsById = React.useMemo<Record<string, WorkspaceActor>>(
    () =>
      actorDirectoryState === 'ready'
        ? Object.fromEntries((actors.actors ?? []).map((actor) => [actor.id, actor]))
        : {},
    [actorDirectoryState, actors.actors],
  );
  const lang = useHostLang();
  const unavailableText = PERMISSION_GRANTS_COPY[lang].personNameUnavailable;
  const actorNames = React.useMemo(
    () =>
      Object.fromEntries(
        Object.values(directoryActorsById).map((actor) => [
          actor.id,
          personFallbackLabel({
            id: actor.id,
            displayName: actor.display_name,
            email: actor.email,
            unavailableText,
          }),
        ]),
      ),
    [directoryActorsById, unavailableText],
  );
  const resolveActorName = React.useCallback(
    (id: string) => {
      const actor = directoryActorsById[id];
      return personFallbackLabel({
        id,
        displayName: actor?.display_name,
        email: actor?.email,
        pending: actorDirectoryState === 'pending',
        unavailableText,
      });
    },
    [actorDirectoryState, directoryActorsById, unavailableText],
  );
  const managedSystemsQuery = useQuery({ ...managedSystemsCatalogQuery(), retry: false });
  const managedSystemNames = Object.fromEntries(
    (managedSystemsQuery.data?.items ?? []).map((managedSystem) => [
      managedSystem.id,
      managedSystem.name,
    ]),
  );

  const admin = useWorkspaceAdmin();
  const activeTab: PermissionGrantTab = search.tab ?? 'grants';
  // A key the schema refused stays in `search` as an own `undefined` field: count it, so a bad value reads as invalid, not absent.
  const grantTarget = grantTargetOf(search, Object.keys(search).filter(key => (search as Record<string, unknown>)[key] === undefined));
  const selectedId = search.selected ?? null;
  const activeQuery = activeTab === 'grants' ? grantsQuery : deniesQuery;
  const grants = admin.allowed ? (grantsQuery.data ?? []) : [];
  const denies = admin.allowed ? (deniesQuery.data ?? []) : [];
  const visiblePermissions: ActivePermission[] =
    activeTab === 'grants'
      ? grants.map((item) => ({ kind: 'grants', item }))
      : denies.map((item) => ({ kind: 'denies', item }));
  const selected = visiblePermissions.find(({ item }) => item.id === selectedId) ?? null;
  const initializedTabs = React.useRef(new Set<PermissionGrantTab>());

  function cacheReturnedGrant(item: PermissionGrantAdminItem): void {
    // A grant that settles after a denied read must not repopulate the list before an authorized read.
    if (!canReadAdminLists(queryClient)) return;
    carryReturnedGrant(queryClient, item);
    writeAdminList<PermissionGrantAdminItem[]>(queryClient, permissionGrantsListKey, (current) => [
      awaitingGrantListRead(item),
      ...(current ?? []).filter((grant) => grant.id !== item.id),
    ]);
  }

  function discardReturnedGrant(id: string): void {
    dropReturnedGrant(queryClient, id);
    writeAdminList<PermissionGrantAdminItem[]>(queryClient, permissionGrantsListKey, (current) =>
      current?.filter((grant) => grant.id !== id),
    );
  }

  function handleTabChange(next: PermissionGrantTab): void {
    const nextVisible = next === 'grants' ? grants : denies;
    const selectionIsVisible =
      selectedId !== null && nextVisible.some((permission) => permission.id === selectedId);
    const nextSelectedId = selectionIsVisible
      ? selectedId
      : autoSelect
        ? (nextVisible[0]?.id ?? null)
        : null;
    write((prev) => {
      const { tab: _tab, selected: _selected, ...rest } = prev;
      return {
        ...rest,
        ...(next === 'denies' ? { tab: 'denies' as const } : {}),
        ...(nextSelectedId !== null ? { selected: nextSelectedId } : {}),
      };
    });
  }

  function handleSelect(id: string): void {
    write((prev) => ({ ...prev, selected: id }));
  }

  function handleCreatedGrant(id: string): void {
    if (!canReadAdminLists(queryClient)) return;
    initializedTabs.current.add('grants');
    write((prev) => {
      const { tab: _tab, selected: _selected, ...rest } = prev;
      return { ...rest, selected: id };
    });
  }

  function handleClose(): void {
    write(({ selected: _selected, ...rest }) => rest);
  }

  React.useEffect(() => {
    if (!activeQuery.isSuccess || !admin.allowed) return;

    const isFirstTabReconcile = !initializedTabs.current.has(activeTab);
    if (selectedId !== null && !visiblePermissions.some(({ item }) => item.id === selectedId)) {
      const fallbackId =
        autoSelect && isFirstTabReconcile ? (visiblePermissions[0]?.item.id ?? null) : null;
      initializedTabs.current.add(activeTab);
      write(
        ({ selected: _selected, ...rest }) =>
          fallbackId === null ? rest : { ...rest, selected: fallbackId },
        { replace: true },
      );
      return;
    }

    if (isFirstTabReconcile) {
      initializedTabs.current.add(activeTab);
      const firstVisibleId = visiblePermissions[0]?.item.id;
      if (autoSelect && selectedId === null && firstVisibleId !== undefined) {
        write((prev) => ({ ...prev, selected: firstVisibleId }), { replace: true });
      }
    }
  }, [activeQuery.isSuccess, activeTab, autoSelect, admin.allowed, selectedId, visiblePermissions, write]);

  return {
    grants,
    denies,
    visiblePermissions,
    activeTab,
    selected,
    selectedId,
    actorNames,
    resolveActorName,
    managedSystemNames,
    cacheReturnedGrant,
    discardReturnedGrant,
    handleCreatedGrant,
    admin,
    selectedConfirmed: activeQuery.isSuccess && selected !== null &&
      (selected.kind === 'denies' || !selected.item.awaitingListRead),
    listQuery: activeQuery,
    grantCountKnown: admin.allowed && grantsQuery.isSuccess,
    denyCountKnown: admin.allowed && deniesQuery.isSuccess,
    handleTabChange,
    handleSelect,
    handleClose,
    grantTarget,
    clearGrantTarget: () => write(({ grantCapability: _capability, grantSystem: _system, grantSite: _site, grantRoom: _room, ...rest }) => rest, { replace: true }),
  };
}
