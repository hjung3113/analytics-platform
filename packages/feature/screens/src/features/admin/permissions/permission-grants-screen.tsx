import { ListStateMessage } from '../../../components/ListStateMessage';
import { type PermissionGrantAdminItem, isDeclaredCapabilityId } from '@ap/feature-shared';
import { OutlineBadge } from '../../../ui/index';
import { Button, ListShell, ListTabs, type ListToolbarTab, ObjectRow } from '@ap/ui';
import * as React from 'react';

import { type DeclaredCapabilityItem, useDeclaredCapabilities } from '../../../lib/api/declared-capabilities';
import { ADMIN_PERMISSIONS_COPY } from '../../../lib/copy/admin-permissions';
import { PERMISSION_GROUP_COPY } from '../../../lib/copy/permission-groups';
import { UNDECLARED_CAPABILITY_LABEL, getCapabilityDisplayLabel } from '../../../lib/copy/capabilities';
import { GLOSSARY } from '../../../lib/copy/glossary';
import { SCOPE_SELECTOR_COPY } from '../../../lib/copy/managed-system-scope';
import { PERMISSION_SCOPE_COPY, scopeTargetLabelOf } from '../../../lib/copy/permission-scope';
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import { formatDateOnly } from '../../../lib/format/datetime';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { useHostSeam } from '../../../lib/host/host-seam';
import { HostPrimaryAction } from '../../../lib/host/HostPrimaryAction';

import {
  type DirectGrantDraft,
  type DirectGrantReadFollowUp,
  PermissionDirectGrantForm,
} from './permission-direct-grant-form.js';
import { PermissionGrantDetail } from './permission-grant-detail.js';
import { permissionGrantTabs } from './permission-grants-search.js';
import {
  type ActivePermission,
  usePermissionGrantsConsole,
} from './use-permission-grants-console.js';

const PERMISSION_GRANTS_PANEL_ID = 'permission-grants-list-panel';

export type PermissionGrantsScreenProps = {
  /** `false` = no first-item selection (per tab, or on a tab change); selection comes from the URL only. Default `true`. */
  autoSelect?: boolean;
  /** Absent = the detail fills `ListShell.detailPanel` (standalone). Present = the screen hands its parts here and renders the result in place. */
  renderDetail?: (parts: ClosableDetailParts) => React.ReactNode;
};

export function PermissionGrantsScreen({
  autoSelect = true,
  renderDetail,
}: PermissionGrantsScreenProps = {}) {
  const { hostOwnsTitle } = useHostSeam();
  const {
    grants,
    denies,
    visiblePermissions,
    activeTab,
    selected,
    selectedId,
    actorNames,
    managedSystemNames,
    cacheReturnedGrant,
    discardReturnedGrant,
    handleCreatedGrant,
    isPending,
    isError,
    isDenied,
    canManage,
    grantCountKnown,
    denyCountKnown,
    handleTabChange,
    handleSelect,
    handleClose,
  } = usePermissionGrantsConsole({ autoSelect });
  // ADR-0157 decision 9: one declaration read for the whole list, issued only when a row names a declared capability.
  const declared = useDeclaredCapabilities(
    visiblePermissions.some((permission) => isDeclaredCapabilityId(permission.item.capability)),
  );
  const [directGrantOpen, setDirectGrantOpen] = React.useState(false);
  const [directGrantDraft, setDirectGrantDraft] = React.useState<DirectGrantDraft | null>(null);
  const [readFollowUp, setReadFollowUp] = React.useState<
    (DirectGrantReadFollowUp & { sourceGrantId: string }) | null
  >(null);
  const [focusGrantIdAfterClose, setFocusGrantIdAfterClose] = React.useState<{
    id: string;
    navigationAttempted: boolean;
  } | null>(null);
  const directGrantTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  // A refused read hides the action; an open dialog stays closed after access returns.
  React.useEffect(() => {
    if (!canManage) setDirectGrantOpen(false);
  }, [canManage]);
  const selectionContext = `${activeTab}:${selectedId ?? ''}`;
  const currentSelectionContext = React.useRef(selectionContext);
  const screenMounted = React.useRef(false);
  React.useLayoutEffect(() => {
    currentSelectionContext.current = selectionContext;
  }, [selectionContext]);

  React.useEffect(() => {
    screenMounted.current = true;
    return () => {
      screenMounted.current = false;
    };
  }, []);

  function handleDirectGrantCreated(
    item: PermissionGrantAdminItem,
    submittedContext: string,
    followUp: DirectGrantReadFollowUp | null,
  ): void {
    const navigationAttempted =
      screenMounted.current && currentSelectionContext.current === submittedContext;
    if (navigationAttempted) {
      handleCreatedGrant(item.id);
    }
    setFocusGrantIdAfterClose({ id: item.id, navigationAttempted });
    setReadFollowUp(followUp === null ? null : { ...followUp, sourceGrantId: item.id });
    setDirectGrantDraft(null);
    setDirectGrantOpen(false);
  }

  React.useEffect(() => {
    const pending = focusGrantIdAfterClose;
    if (directGrantOpen || pending === null) return;
    // The dialog has no Radix trigger (opened by a plain toolbar button), so the
    // library has nothing to restore focus to. The navigation to the created
    // grant settles asynchronously: wait for it, then return focus to the
    // selected row, falling back to the trigger while no row is mounted.
    const settled = pending.navigationAttempted ? pending.id === selectedId : true;
    if (!settled) return;
    setFocusGrantIdAfterClose(null);
    const panel = document.getElementById(PERMISSION_GRANTS_PANEL_ID);
    const selectedBar = panel?.querySelector('[data-testid="object-row-selected-bar"]');
    const selectedRow = selectedBar?.closest<HTMLElement>('[role="button"]');
    if (selectedRow) {
      selectedRow.focus();
      return;
    }
    directGrantTriggerRef.current?.focus();
  }, [directGrantOpen, focusGrantIdAfterClose, selectedId]);

  const readFollowUpForSelection =
    selected?.kind === 'grants' &&
    readFollowUp !== null &&
    readFollowUp.sourceGrantId === selected.item.id
      ? readFollowUp
      : null;

  const tabs: ListToolbarTab[] = permissionGrantTabs.map((tab) => ({
    value: tab.value,
    label: tab.label,
    id: `permission-grant-tab-${tab.value}`,
    controlsId: PERMISSION_GRANTS_PANEL_ID,
    ...(tab.value === 'grants' && grantCountKnown ? { badgeCount: grants.length } : {}),
    ...(tab.value === 'denies' && denyCountKnown ? { badgeCount: denies.length } : {}),
  }));

  const detail = selected ? (
    <PermissionGrantDetail
      permission={selected}
      actorNames={actorNames}
      managedSystemNames={managedSystemNames}
      onClose={handleClose}
      onGrantRevoked={discardReturnedGrant}
      onSuccess={handleClose}
      {...(renderDetail ? { renderDetail } : {})}
      {...(readFollowUpForSelection
        ? {
            onGrantReadFollowUp: () => {
              setDirectGrantDraft({
                actorId: readFollowUpForSelection.actorId,
                capability: 'voc.read',
                managedSystemId: readFollowUpForSelection.managedSystemId,
                reason: readFollowUpForSelection.reason,
                expirationDate: readFollowUpForSelection.expirationDate,
              });
              setDirectGrantOpen(true);
            },
          }
        : {})}
    />
  ) : undefined;

  const shell = (
    <ListShell
      toolbar={{
        ...(hostOwnsTitle
          ? {}
          : {
              title: ADMIN_PERMISSIONS_COPY.activeTitle,
              subtitle: ADMIN_PERMISSIONS_COPY.listSubtitle,
            }),
        actions: !canManage ? null : (
          <>
            <HostPrimaryAction>
              <Button
                ref={directGrantTriggerRef}
                type="button"
                size="sm"
                onClick={() => {
                  setDirectGrantDraft(null);
                  setDirectGrantOpen(true);
                }}
              >
                {ADMIN_PERMISSIONS_COPY.directGrant.action}
              </Button>
            </HostPrimaryAction>
            <PermissionDirectGrantForm
              open={directGrantOpen}
              selectionContext={selectionContext}
              managedSystemNames={managedSystemNames}
              activeGrants={grants}
              cacheReturnedGrant={cacheReturnedGrant}
              onOpenChange={setDirectGrantOpen}
              onCreated={handleDirectGrantCreated}
              {...(directGrantDraft ? { draft: directGrantDraft } : {})}
            />
          </>
        ),
      }}
      tabs={
        <ListTabs
          tabs={tabs}
          activeTab={activeTab}
          onTabChange={(next) => handleTabChange(next as typeof activeTab)}
          ariaLabel={ADMIN_PERMISSIONS_COPY.tabLabel}
        />
      }
      list={
        <section
          id={PERMISSION_GRANTS_PANEL_ID}
          role="tabpanel"
          aria-labelledby={`permission-grant-tab-${activeTab}`}
          data-testid="permission-grants-list"
        >
          {isPending ? (
            <p className="p-6 text-sm text-text-muted">{ADMIN_PERMISSIONS_COPY.loading}</p>
          ) : null}
          {isDenied || isError ? (
            <p role="alert" className="p-6 text-sm text-text-danger-label">
              {isDenied ? ADMIN_PERMISSIONS_COPY.denied : ADMIN_PERMISSIONS_COPY.error}
            </p>
          ) : null}
          {!isPending && !isError && !isDenied && visiblePermissions.length === 0 ? (
            <ListStateMessage variant="empty" title={ADMIN_PERMISSIONS_COPY.empty} />
          ) : null}
          {visiblePermissions.map((permission) => (
            <ActivePermissionRow
              key={permission.item.id}
              permission={permission}
              declared={declared}
              actorName={actorNames[permission.item.actor_id]}
              managedSystemName={
                permission.item.managed_system_id
                  ? managedSystemNames[permission.item.managed_system_id]
                  : undefined
              }
              selected={selectedId === permission.item.id}
              onSelect={() => handleSelect(permission.item.id)}
            />
          ))}
        </section>
      }
      {...(renderDetail ? {} : { detailPanel: detail })}
    />
  );

  return renderDetail ? (
    <>
      {shell}
      {detail}
    </>
  ) : (
    shell
  );
}

function ActivePermissionRow({
  permission,
  declared,
  actorName,
  managedSystemName,
  selected,
  onSelect,
}: {
  permission: ActivePermission;
  declared: readonly DeclaredCapabilityItem[];
  actorName?: string | undefined;
  managedSystemName?: string | undefined;
  selected: boolean;
  onSelect: () => void;
}) {
  const { kind, item } = permission;
  const when = kind === 'grants' ? item.granted_at : item.created_at;
  const expiration = kind === 'grants' ? item.expires_at : null;
  const scopeTarget = kind === 'grants' ? scopeTargetLabelOf(item) : null;
  // ADR-0154 decision 3: a grant whose Site·공정 left the catalog stays listed and revocable.
  const outOfCatalog = kind === 'grants' && scopeTarget !== null && item.in_catalog === false;
  // ADR-0157 decision 7: a grant or deny of a capability the bundle no longer declares stays listed and revocable.
  const undeclared = item.in_declarations === false;

  return (
    <ObjectRow
      title={`${actorName ?? GLOSSARY.unknownUser} · ${getCapabilityDisplayLabel(item.capability, declared)}`}
      selected={selected}
      onClick={onSelect}
      {...(outOfCatalog || undeclared
        ? {
            badges: (
              <>
                {outOfCatalog ? <OutlineBadge>{PERMISSION_SCOPE_COPY.notInCatalog}</OutlineBadge> : null}
                {undeclared ? <OutlineBadge>{UNDECLARED_CAPABILITY_LABEL}</OutlineBadge> : null}
              </>
            ),
          }
        : {})}
      meta={
        <>
          <span className="font-mono text-text-muted">{item.capability}</span>
          <span>·</span>
          <span>
            {scopeTarget ??
              (item.managed_system_id
                ? (managedSystemName ?? GLOSSARY.managedSystem)
                : SCOPE_SELECTOR_COPY.workspaceAll)}
          </span>
          <span>·</span>
          <FeatureTimestamp at={when} notation="list" />
          {expiration ? (
            <>
              <span>·</span>
              <span>
                {ADMIN_PERMISSIONS_COPY.expiration} {formatDateOnly(expiration.slice(0, 10))}
              </span>
            </>
          ) : null}
          {'permission_group' in item && item.permission_group ? <><span>·</span><span>{PERMISSION_GROUP_COPY.origin(item.permission_group.name)}</span></> : null}
        </>
      }
    />
  );
}
