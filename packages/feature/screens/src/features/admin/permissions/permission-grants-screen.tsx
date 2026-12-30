import { PermissionListNotice } from './permission-list-notice';
import { type PermissionGrantAdminItem, isDeclaredCapabilityId } from '@ap/feature-shared';
import { OutlineBadge } from '../../../ui/index';
import { Button, Callout, Card, ListShell, ListTabs, type ListToolbarTab, ObjectRow, isFocusUnclaimed } from '@ap/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { createPortal } from 'react-dom';
import { fetchPermissionGrantOptions, permissionGrantOptionsKey } from '../../../lib/api/permission-admin';
import { readEnded } from '../../../lib/query/read-ended';
import { useMeBridge } from '../../../lib/api/me';
import { type GrantTarget, grantTargetRefusal } from './permission-grant-target';
import { canReadAdminLists } from '../../../lib/api/admin-read-denial';
import { useBatchRevokePermission } from './useRevokePermission';

import { type DeclaredCapabilityItem, useDeclaredCapabilities } from '../../../lib/api/declared-capabilities';
import { type ADMIN_PERMISSIONS_COPY, PERMISSION_BATCH_REVOKE_COPY } from '../../../lib/copy/admin-permissions';
import { PERMISSION_GRANTS_COPY } from '../../../lib/copy/permission-grants';
import { getCapabilityDisplayLabel } from '../../../lib/copy/capabilities';
import { PERMISSION_SCOPE_COPY, scopeTargetLabelOf } from '../../../lib/copy/permission-scope';
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import { useFocusHandOver } from '../../../components/useFocusHandOver';
import { formatDateOnly } from '../../../lib/format/datetime';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { useHostNotice, useHostSeam } from '../../../lib/host/host-seam';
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
const REVOKE_REASON_MAX_LENGTH = 2_000;

export type PermissionGrantBatchParts = ReturnType<typeof useBatchRevokePermission> & {
  copy: {
    action: (count: number) => string;
    select: (name: string) => string;
    heading: string;
    selectColumn: string;
    denied: string;
    reasonInvalid: string;
    inactive: string;
    success: (count: number) => string;
  };
  reasonMaxLength: number;
  rows: readonly { id: string; label: string; content: React.ReactNode }[];
  onSuccess(count: number): void;
  onLeaveDuringWait(
    succeeded: number,
    failures: readonly { label: string; reason: string }[],
    unknowns?: readonly { label: string; reason: string }[],
  ): void;
  /** The screen-owned slot in the tab row. Occupy it only while selection controls are present. */
  toolbar?: { render(controls: React.ReactNode): React.ReactNode; setOccupied(occupied: boolean): void };
};

export type PermissionGrantsScreenProps = {
  /** `false` = no first-item selection (per tab, or on a tab change); selection comes from the URL only. Default `true`. */
  autoSelect?: boolean;
  renderBatch?(parts: PermissionGrantBatchParts): React.ReactNode;
  spaceName?(id: string): string | undefined;
  /** Absent = the detail fills `ListShell.detailPanel` (standalone). Present = the screen hands its parts here and renders the result in place. */
  renderDetail?: (parts: ClosableDetailParts) => React.ReactNode;
};

export function PermissionGrantsScreen({
  autoSelect = true,
  renderDetail,
  renderBatch,
  spaceName,
}: PermissionGrantsScreenProps = {}) {
  const { hostOwnsTitle, lang = 'ko' } = useHostSeam();
  const copy = PERMISSION_GRANTS_COPY[lang];
  const client = useQueryClient();
  const { notify } = useHostNotice();
  const {
    grants,
    denies,
    visiblePermissions,
    activeTab,
    selected,
    selectedId,
    selectedConfirmed,
    actorNames,
    resolveActorName,
    managedSystemNames,
    trackSavedGrant,
    hideRevokedGrant,
    handleCreatedGrant,
    admin,
    listQuery,
    grantCountKnown,
    denyCountKnown,
    handleTabChange,
    handleSelect,
    handleClose,
    grantTarget,
    clearGrantTarget,
  } = usePermissionGrantsConsole({ autoSelect });
  const batchRevoke = useBatchRevokePermission(hideRevokedGrant, REVOKE_REASON_MAX_LENGTH);
  // ADR-0157 decision 9: one declaration read for the whole list, issued only when a row names a declared capability.
  const declared = useDeclaredCapabilities(
    visiblePermissions.some((permission) => isDeclaredCapabilityId(permission.item.capability)),
  );
  const [directGrantOpen, setDirectGrantOpen] = React.useState(false);
  const [batchToolbar, setBatchToolbar] = React.useState<HTMLDivElement | null>(null);
  const [batchToolbarOccupied, setBatchToolbarOccupied] = React.useState(false);
  const batchFocusDocument = React.useRef<Document | null>(null);
  const captureBatchFocusOnDetach = React.useCallback((region: HTMLDivElement | null) => {
    if (!region) return;
    return () => {
      const doc = region.ownerDocument;
      if (region.contains(doc.activeElement)) batchFocusDocument.current = doc;
    };
  }, []);
  const attachBatchToolbar = React.useCallback((region: HTMLDivElement | null) => {
    setBatchToolbar(region);
    const captureFocus = captureBatchFocusOnDetach(region);
    return () => {
      captureFocus?.();
      setBatchToolbar(null);
    };
  }, [captureBatchFocusOnDetach]);
  React.useLayoutEffect(() => {
    const doc = batchFocusDocument.current;
    batchFocusDocument.current = null;
    if (admin.allowed || !doc) return;
    queueMicrotask(() => {
      if (!isFocusUnclaimed(doc)) return;
      doc.getElementById('platform-main')?.focus({ preventScroll: true });
      if (isFocusUnclaimed(doc)) {
        doc.getElementById(`permission-grant-tab-${activeTab}`)?.focus({ preventScroll: true });
      }
    });
  });
  const [directGrantDraft, setDirectGrantDraft] = React.useState<DirectGrantDraft | null>(null);
  const [readFollowUp, setReadFollowUp] = React.useState<
    (DirectGrantReadFollowUp & { sourceGrantId: string }) | null
  >(null);
  const [focusGrantIdAfterClose, setFocusGrantIdAfterClose] = React.useState<{
    id: string;
    navigationAttempted: boolean;
  } | null>(null);
  const directGrantTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const prefillDismissRef = React.useRef<HTMLButtonElement | null>(null);
  // The prefilled direct grant a blocked place links to (#3764): the reader is the recipient, the server's grant options decide whether
  // the form opens (a candidate under an allowed self policy), and nothing is submitted for the reader. Otherwise a notice says why.
  const me = useMeBridge();
  const meId = me.data?.actor.id ?? null;
  const [prefillTarget, setPrefillTarget] = React.useState<GrantTarget | null>(null);
  const pendingPrefill = admin.allowed && meId !== null && !directGrantOpen ? prefillTarget : null;
  const prefillOptions = useQuery({
    queryKey: permissionGrantOptionsKey(meId ?? ''),
    queryFn: ({ signal }) => fetchPermissionGrantOptions(meId ?? '', signal),
    enabled: pendingPrefill !== null,
    retry: false,
  });
  const prefillEnded = readEnded(prefillOptions);
  const prefillRetrying = pendingPrefill !== null && prefillOptions.fetchStatus !== 'idle';
  const [grantNotice, setGrantNotice] = React.useState<keyof typeof ADMIN_PERMISSIONS_COPY.directGrant.prefill | null>(null);
  const endPrefill = React.useCallback((notice: keyof typeof ADMIN_PERMISSIONS_COPY.directGrant.prefill | null) => {
    setPrefillTarget(null);
    setGrantNotice(notice);
  }, []);
  const openDirectGrant = React.useCallback((draft: DirectGrantDraft | null) => {
    endPrefill(null);
    setDirectGrantDraft(draft);
    setDirectGrantOpen(true);
  }, [endPrefill]);
  const grantTargetKey = JSON.stringify(grantTarget);
  React.useEffect(() => {
    if (grantTarget === null) return;
    clearGrantTarget();
    setPrefillTarget(grantTarget === 'invalid' ? null : grantTarget);
    setGrantNotice(grantTarget === 'invalid' ? 'invalid' : null);
    // grantTargetKey stands for grantTarget; clearGrantTarget is a fresh closure each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reason: the effect runs per target, not per render
  }, [grantTargetKey]);
  React.useEffect(() => {
    if (pendingPrefill === null || meId === null || !prefillEnded) return;
    if (prefillOptions.isError || !prefillOptions.isSuccess) {
      setGrantNotice('unavailable');
      return;
    }
    const refusal = grantTargetRefusal(pendingPrefill, prefillOptions.data);
    if (refusal !== null) {
      endPrefill(refusal);
      return;
    }
    openDirectGrant({
      actorId: meId, capability: pendingPrefill.capability, managedSystemId: pendingPrefill.managedSystemId,
      ...(pendingPrefill.scope ? { scope: pendingPrefill.scope } : {}), reason: '', expirationDate: '',
    });
  }, [pendingPrefill, meId, prefillEnded, prefillOptions.isError, prefillOptions.isSuccess, prefillOptions.data, endPrefill, openDirectGrant]);
  // A refused read hides the action; an open dialog stays closed after access returns.
  React.useEffect(() => {
    if (!admin.allowed) setDirectGrantOpen(false);
  }, [admin.allowed]);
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
    const settled = !pending.navigationAttempted || pending.id === selectedId || selectedId === null;
    if (!settled) return;
    if (selectedId === pending.id && selected === null && !listQuery.isError) return;
    setFocusGrantIdAfterClose(null);
    const active = document.activeElement;
    if (!isFocusUnclaimed() && active !== directGrantTriggerRef.current) return;
    const panel = document.getElementById(PERMISSION_GRANTS_PANEL_ID);
    const selectedBar = panel?.querySelector('[data-testid="object-row-selected-bar"]');
    const selectedRow = selectedBar?.closest<HTMLElement>('[role="button"]');
    (selectedRow ?? directGrantTriggerRef.current)?.focus();
  }, [directGrantOpen, focusGrantIdAfterClose, listQuery.isError, selected, selectedId]);

  const readFollowUpForSelection =
    selected?.kind === 'grants' &&
    readFollowUp !== null &&
    readFollowUp.sourceGrantId === selected.item.id
      ? readFollowUp
      : null;

  const tabs: ListToolbarTab[] = permissionGrantTabs.map((value) => ({
    value,
    label: value === 'grants' ? copy.grantsTab : copy.deniesTab,
    id: `permission-grant-tab-${value}`,
    controlsId: PERMISSION_GRANTS_PANEL_ID,
    ...(value === 'grants' && grantCountKnown ? { badgeCount: grants.length } : {}),
    ...(value === 'denies' && denyCountKnown ? { badgeCount: denies.length } : {}),
  }));

  function scopeTarget(permission: ActivePermission): string | null {
    if (permission.kind !== 'grants') return null;
    const { item } = permission;
    if (item.scope_kind === 'space') {
      const name = item.scope_space ? spaceName?.(item.scope_space) : undefined;
      return name || PERMISSION_SCOPE_COPY.unknownSpace[lang];
    }
    return scopeTargetLabelOf(item, lang);
  }

  const detail = selected ? (
    <PermissionGrantDetail
      permission={selected}
      canDecide={selectedConfirmed}
      actorNames={actorNames}
      managedSystemNames={managedSystemNames}
      scopeTarget={scopeTarget(selected)}
      permissionName={permissionDisplayName(selected.item, declared, lang)}
      onClose={handleClose}
      onGrantRevoked={hideRevokedGrant}
      onSuccess={handleClose}
      {...(renderDetail ? { renderDetail } : {})}
      {...(readFollowUpForSelection
        ? {
            onGrantReadFollowUp: () => {
              openDirectGrant({
                actorId: readFollowUpForSelection.actorId,
                capability: 'voc.read',
                managedSystemId: readFollowUpForSelection.managedSystemId,
                reason: readFollowUpForSelection.reason,
                expirationDate: readFollowUpForSelection.expirationDate,
              });
            },
          }
        : {})}
    />
  ) : undefined;

  const rows = visiblePermissions.map(permission => {
    const { item } = permission;
    const actorName = resolveActorName(item.actor_id);
    const permissionName = permissionDisplayName(item, declared, lang);
    const target = scopeTarget(permission);
    const scopeName = target ?? (item.managed_system_id
      ? (managedSystemNames[item.managed_system_id] ?? copy.managedSystem)
      : copy.workspaceAll);
    const title = `${actorName} · ${permissionName}`;
    return {
      id: item.id,
      label: `${title} · ${scopeName}`,
      content: <ActivePermissionRow
        key={item.id}
        permission={permission}
        copy={copy}
        title={title}
        scopeName={scopeName}
        hasScopeTarget={target !== null}
        selected={selectedId === item.id}
        onSelect={() => handleSelect(item.id)}
      />,
    };
  });
  const batchCopy = PERMISSION_BATCH_REVOKE_COPY[lang];
  const batch = renderBatch && activeTab === 'grants' && admin.allowed ? renderBatch({
    rows,
    copy: batchCopy,
    reasonMaxLength: REVOKE_REASON_MAX_LENGTH,
    ...batchRevoke,
    toolbar: {
      render: controls => batchToolbar && createPortal(controls, batchToolbar),
      setOccupied: setBatchToolbarOccupied,
    },
    onSuccess: count => { notify({ tone: 'success', message: batchCopy.success(count) }); },
    onLeaveDuringWait: (succeeded, failures, unknowns = []) => {
      queueMicrotask(() => {
        if (!canReadAdminLists(client)) return;
        const description = [...failures, ...unknowns].map(({ label, reason }) => `${label} · ${reason}`).join(' / ');
        notify({
          tone: failures.length > 0 || unknowns.length > 0 ? 'warning' : 'success',
          message: batchCopy.interrupted(succeeded, failures.length, unknowns.length),
          description,
        });
      });
    },
  }) : null;

  const tabList = (
    <ListTabs
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={(next) => handleTabChange(next as typeof activeTab)}
      ariaLabel={copy.tabLabel}
    />
  );
  const shell = (
    <ListShell
      toolbar={{
        ...(hostOwnsTitle
          ? {}
          : {
              title: copy.activeTitle,
              subtitle: copy.listSubtitle,
            }),
        actions: !admin.allowed ? null : (
          <>
            <HostPrimaryAction>
              <Button
                ref={directGrantTriggerRef}
                type="button"
                size="sm"
                onClick={() => {
                  openDirectGrant(null);
                }}
              >
                {copy.directGrant.action}
              </Button>
            </HostPrimaryAction>
            <PermissionDirectGrantForm
              open={directGrantOpen}
              selectionContext={selectionContext}
              managedSystemNames={managedSystemNames}
              activeGrants={grants}
              trackSavedGrant={trackSavedGrant}
              onOpenChange={setDirectGrantOpen}
              onCreated={handleDirectGrantCreated}
              {...(directGrantDraft ? { draft: directGrantDraft } : {})}
            />
          </>
        ),
      }}
      tabs={batch ? (
        <>
          <div hidden={batchToolbarOccupied} className="min-w-0 flex-1">{tabList}</div>
          <div hidden={!batchToolbarOccupied} className="-mx-4 h-full min-w-0 flex-1">
            <div ref={attachBatchToolbar} className="flex h-full min-w-0 items-center border-b border-border-selected bg-surface-row-selected px-4" />
          </div>
        </>
      ) : tabList}
      list={
        <section
          id={PERMISSION_GRANTS_PANEL_ID}
          role="tabpanel"
          aria-labelledby={`permission-grant-tab-${activeTab}`}
          data-testid="permission-grants-list"
        >
          {admin.allowed && grantNotice !== null && (
            <div ref={captureBatchFocusOnDetach} role="status" className="p-4">
              <Callout
                tone="amber"
                size="compact"
                action={
                  <div className="flex items-center gap-1">
                    {grantNotice === 'unavailable' && pendingPrefill !== null ? (
                      <NoticeButton
                        returnFocus={prefillDismissRef}
                        type="button"
                        size="sm"
                        variant="secondary"
                        aria-disabled={prefillRetrying || undefined}
                        aria-busy={prefillRetrying || undefined}
                        onClick={() => {
                          if (pendingPrefill === null || prefillRetrying) return;
                          void prefillOptions.refetch({ cancelRefetch: false });
                        }}
                      >
                        {copy.directGrant.retry}
                      </NoticeButton>
                    ) : null}
                    <NoticeButton
                      ref={prefillDismissRef}
                      returnFocus={directGrantTriggerRef}
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        endPrefill(null);
                      }}
                    >
                      {copy.directGrant.prefillDismiss}
                    </NoticeButton>
                  </div>
                }
              >
                {copy.directGrant.prefill[grantNotice]}
              </Callout>
            </div>
          )}
          <div className="p-4">
            {/* Clip, not hidden: a hidden card scrolls by the 1px below when focus reaches the last row. */}
            <Card className="overflow-clip">
              <PermissionListNotice
                layout="panel"
                admin={admin}
                query={listQuery}
                empty={visiblePermissions.length === 0}
                copy={copy}
                {...(visiblePermissions.length > 0 ? {
                  retry: { label: copy.retry, run: () => void listQuery.refetch() },
                } : {})}
              />
              {/* The last row's line falls on the card's own border. */}
              <div className="-mb-px">
                {batch == null ? rows.map(row => row.content) : <div ref={captureBatchFocusOnDetach}>{batch}</div>}
              </div>
            </Card>
          </div>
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

/** A button of the prefill notice. It can leave while it holds the focus, which then goes to `returnFocus`. */
function NoticeButton({ returnFocus, ref, ...props }: React.ComponentPropsWithRef<typeof Button> & { returnFocus: React.RefObject<HTMLElement | null> }): React.ReactElement {
  const own = React.useRef<HTMLButtonElement | null>(null);
  React.useImperativeHandle<HTMLButtonElement | null, HTMLButtonElement | null>(ref, () => own.current);
  useFocusHandOver(own, () => returnFocus.current);
  return <Button ref={own} {...props} />;
}

function permissionDisplayName(
  item: ActivePermission['item'],
  declared: readonly DeclaredCapabilityItem[],
  lang: keyof typeof PERMISSION_GRANTS_COPY,
) {
  if (!isDeclaredCapabilityId(item.capability)) return getCapabilityDisplayLabel(item.capability, declared, lang);
  const name = declared.find(entry => entry.id === item.capability)?.display_name;
  return name && name !== item.capability && item.in_declarations !== false ? name : PERMISSION_GRANTS_COPY[lang].permission;
}

function ActivePermissionRow({
  permission,
  copy,
  title,
  scopeName,
  hasScopeTarget,
  selected,
  onSelect,
}: {
  permission: ActivePermission;
  copy: typeof PERMISSION_GRANTS_COPY[keyof typeof PERMISSION_GRANTS_COPY];
  title: string;
  scopeName: string;
  hasScopeTarget: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const { kind, item } = permission;
  const when = kind === 'grants' ? item.granted_at : item.created_at;
  const expiration = kind === 'grants' ? item.expires_at : null;
  // ADR-0154 decision 3: a grant whose Site·공정 left the catalog stays listed and revocable.
  const outOfCatalog = kind === 'grants' && hasScopeTarget && item.in_catalog === false;
  // ADR-0157 decision 7: a grant or deny of a capability the bundle no longer declares stays listed and revocable.
  const undeclared = item.in_declarations === false;

  return (
    <ObjectRow
      title={title}
      selected={selected}
      onClick={onSelect}
      {...(outOfCatalog || undeclared
        ? {
            badges: (
              <>
                {outOfCatalog ? <OutlineBadge>{copy.notInCatalog}</OutlineBadge> : null}
                {undeclared ? <OutlineBadge>{copy.undeclared}</OutlineBadge> : null}
              </>
            ),
          }
        : {})}
      meta={
        <>
          <span className="font-mono text-text-muted" aria-hidden="true">{item.capability}</span>
          <span aria-hidden="true">·</span>
          <span>{scopeName}</span>
          <span>·</span>
          <FeatureTimestamp at={when} notation="list" />
          {expiration ? (
            <>
              <span>·</span>
              <span>
                {copy.expiration} {formatDateOnly(expiration.slice(0, 10))}
              </span>
            </>
          ) : null}
          {'permission_group' in item && item.permission_group ? <><span>·</span><span>{copy.grantOrigin(item.permission_group.name)}</span></> : null}
        </>
      }
    />
  );
}
