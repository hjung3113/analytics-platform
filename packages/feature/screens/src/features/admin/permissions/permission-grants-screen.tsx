import { PermissionListNotice } from './permission-list-notice';
import { type PermissionGrantAdminItem, isDeclaredCapabilityId } from '@ap/feature-shared';
import { OutlineBadge } from '../../../ui/index';
import { Button, Callout, ListShell, ListTabs, type ListToolbarTab, ObjectRow } from '@ap/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';
import { fetchPermissionGrantOptions, permissionGrantOptionsKey } from '../../../lib/api/permission-admin';
import { useMeBridge } from '../../../lib/api/me';
import { grantTargetRefusal } from './permission-grant-target';
import { adminDataBoundary, canAcceptAdminWrite, canReadAdminLists } from '../../../lib/api/admin-read-denial';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { ApiError, isRateLimited, rateLimitWaitSeconds } from '../../../lib/api/types';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { RevokeSendRefused, permissionGrantsListKey, useRevokePermission } from './useRevokePermission';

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

type BatchRevokeResult = { ok: true } | {
  ok: false;
  reason: string;
  unavailable?: true;
  retryAfterSeconds?: number;
  retry?: { kind: 'active' | 'confirm'; run(signal: AbortSignal): Promise<BatchRevokeResult> };
};

export type PermissionGrantBatchParts = {
  copy: typeof ADMIN_PERMISSIONS_COPY.batchRevoke;
  reasonMaxLength: number;
  rows: readonly { id: string; label: string; content: React.ReactNode }[];
  canRun(id: string): string | { kind: 'unavailable' } | null;
  run(id: string, reason: string | undefined, signal: AbortSignal | null): Promise<BatchRevokeResult>;
  onSuccess(count: number): void;
  onLeaveDuringWait(succeeded: number, failures: readonly { label: string; reason: string }[]): void;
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
  const client = useQueryClient();
  const { notify } = useHostNotice();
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
  // ADR-0157 decision 9: one declaration read for the whole list, issued only when a row names a declared capability.
  const revokeBatchRow = useRevokePermission(discardReturnedGrant, { feedback: 'inline' });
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
  // The prefilled direct grant a blocked place links to (#3764): the reader is the recipient, the server's grant options decide whether
  // the form opens (a candidate under an allowed self policy), and nothing is submitted for the reader. Otherwise a notice says why.
  const me = useMeBridge();
  const meId = me.data?.actor.id ?? null;
  const prefillTarget = grantTarget !== null && grantTarget !== 'invalid' ? grantTarget : null;
  const prefillOptions = useQuery({
    queryKey: permissionGrantOptionsKey(meId ?? ''),
    queryFn: ({ signal }) => fetchPermissionGrantOptions(meId ?? '', signal),
    enabled: admin.allowed && prefillTarget !== null && meId !== null,
    retry: false,
  });
  const [grantNotice, setGrantNotice] = React.useState<keyof typeof ADMIN_PERMISSIONS_COPY.directGrant.prefill | null>(null);
  const grantTargetKey = JSON.stringify(grantTarget);
  React.useEffect(() => {
    if (grantTarget === null) return;
    if (grantTarget === 'invalid') {
      setGrantNotice('invalid');
      clearGrantTarget();
      return;
    }
    if (!admin.allowed || meId === null || prefillOptions.isPending) return;
    const refusal = prefillOptions.isError ? 'unavailable' : grantTargetRefusal(grantTarget, prefillOptions.data);
    clearGrantTarget();
    if (refusal !== null) {
      setGrantNotice(refusal);
      return;
    }
    setGrantNotice(null);
    setDirectGrantDraft({
      actorId: meId, capability: grantTarget.capability, managedSystemId: grantTarget.managedSystemId,
      ...(grantTarget.scope ? { scope: grantTarget.scope } : {}), reason: '', expirationDate: '',
    });
    setDirectGrantOpen(true);
    // grantTargetKey stands for grantTarget; clearGrantTarget is a fresh closure each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reason: the effect runs per target, not per render
  }, [grantTargetKey, admin.allowed, meId, prefillOptions.isPending, prefillOptions.isError, prefillOptions.data]);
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

  function scopeTarget(permission: ActivePermission): string | null {
    if (permission.kind !== 'grants') return null;
    const { item } = permission;
    if (item.scope_kind === 'space') {
      const name = item.scope_space ? spaceName?.(item.scope_space) : undefined;
      return name || PERMISSION_SCOPE_COPY.unknownSpace[lang];
    }
    return scopeTargetLabelOf(item);
  }

  const detail = selected ? (
    <PermissionGrantDetail
      permission={selected}
      actorNames={actorNames}
      managedSystemNames={managedSystemNames}
      scopeTarget={scopeTarget(selected)}
      permissionName={permissionDisplayName(selected.item, declared)}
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

  const rows = visiblePermissions.map(permission => {
    const { item } = permission;
    const actorName = actorNames[item.actor_id] ?? GLOSSARY.unknownUser;
    const permissionName = permissionDisplayName(item, declared);
    const target = scopeTarget(permission);
    const scopeName = target ?? (item.managed_system_id
      ? (managedSystemNames[item.managed_system_id] ?? GLOSSARY.managedSystem)
      : SCOPE_SELECTOR_COPY.workspaceAll);
    const title = `${actorName} · ${permissionName}`;
    return {
      id: item.id,
      label: `${title} · ${scopeName}`,
      content: <ActivePermissionRow
        key={item.id}
        permission={permission}
        title={title}
        scopeName={scopeName}
        hasScopeTarget={target !== null}
        selected={selectedId === item.id}
        onSelect={() => handleSelect(item.id)}
      />,
    };
  });
  const batchCopy = ADMIN_PERMISSIONS_COPY.batchRevoke;
  const canRun: PermissionGrantBatchParts['canRun'] = id => {
    if (!canReadAdminLists(client)) return batchCopy.denied;
    const active = client.getQueryData<PermissionGrantAdminItem[]>(permissionGrantsListKey)?.find(grant => grant.id === id);
    if (!active) return { kind: 'unavailable' };
    if (active.expires_at !== null && Date.parse(active.expires_at) <= Date.now()) return batchCopy.inactive;
    return null;
  };

  function refusedRevoke(refusal: RevokeSendRefused['refusal']): BatchRevokeResult {
    if (typeof refusal === 'string') return { ok: false, reason: refusal };
    return { ok: false, reason: batchCopy.inactive, unavailable: true };
  }

  async function runBatchRevoke(id: string, reason: string | undefined, signal: AbortSignal | null): Promise<BatchRevokeResult> {
    if (!reason || reason.length > REVOKE_REASON_MAX_LENGTH) return { ok: false, reason: batchCopy.reasonInvalid };
    if (!signal) return { ok: false, reason: batchCopy.denied };
    const boundary = adminDataBoundary(client);
    const idempotencyKey = mintIdempotencyKey();
    const approvedReason = reason;
    async function send(sendSignal: AbortSignal, kind: 'active' | 'confirm'): Promise<BatchRevokeResult> {
      const sendRefusal = () => {
        if (sendSignal.aborted || !canAcceptAdminWrite(client, boundary)) return batchCopy.denied;
        return kind === 'confirm' ? null : canRun(id);
      };
      const refusal = sendRefusal();
      if (refusal !== null) return refusedRevoke(refusal);
      let sent = false;
      try {
        await revokeBatchRow.mutateAsync({
          kind: 'grants', id, reason: approvedReason, idempotencyKey, signal: sendSignal,
          beforeSend: () => {
            // A paused mutation can resume after its grant or admin approval has changed.
            const refusal = sendRefusal();
            if (refusal !== null) throw new RevokeSendRefused(refusal);
            sent = true;
          },
        });
        return { ok: true };
      } catch (error) {
        if (error instanceof RevokeSendRefused) return refusedRevoke(error.refusal);
        const reason = mapUnknownError(error).message;
        if (!sent || sendSignal.aborted || !canAcceptAdminWrite(client, boundary)) return { ok: false, reason };
        if (isRateLimited(error)) {
          return { ok: false, reason, retryAfterSeconds: rateLimitWaitSeconds(error), retry: { kind, run: next => send(next, kind) } };
        }
        // A disconnected response, invalid success body or gateway failure can follow a committed revoke.
        if (!(error instanceof ApiError) || error.status < 400 || error.status >= 500) {
          return { ok: false, reason, retry: { kind: 'confirm', run: next => send(next, 'confirm') } };
        }
        return { ok: false, reason };
      }
    }
    return send(signal, 'active');
  }

  const batch = renderBatch && activeTab === 'grants' && admin.allowed ? renderBatch({
    rows,
    copy: batchCopy,
    reasonMaxLength: REVOKE_REASON_MAX_LENGTH,
    canRun,
    run: runBatchRevoke,
    onSuccess: count => { notify({ tone: 'success', message: batchCopy.success(count) }); },
    onLeaveDuringWait: (succeeded, failures) => {
      queueMicrotask(() => {
        if (!canReadAdminLists(client)) return;
        const description = failures.map(({ label, reason }) => `${label} · ${reason}`).join(' / ');
        notify({ tone: failures.length ? 'warning' : 'success', message: batchCopy.interrupted[lang](succeeded, failures.length), description });
      });
    },
  }) : null;

  const shell = (
    <ListShell
      toolbar={{
        ...(hostOwnsTitle
          ? {}
          : {
              title: ADMIN_PERMISSIONS_COPY.activeTitle,
              subtitle: ADMIN_PERMISSIONS_COPY.listSubtitle,
            }),
        actions: !admin.allowed ? null : (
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
          {grantNotice !== null && (
            <div role="status" className="p-4">
              <Callout tone="amber" size="compact" action={<Button type="button" size="sm" variant="ghost" onClick={() => setGrantNotice(null)}>{ADMIN_PERMISSIONS_COPY.directGrant.prefillDismiss}</Button>}>
                {ADMIN_PERMISSIONS_COPY.directGrant.prefill[grantNotice]}
              </Callout>
            </div>
          )}
          <PermissionListNotice layout="panel" admin={admin} query={listQuery} empty={visiblePermissions.length === 0} copy={ADMIN_PERMISSIONS_COPY} />
          {batch ?? rows.map(row => row.content)}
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

function permissionDisplayName(item: ActivePermission['item'], declared: readonly DeclaredCapabilityItem[]) {
  if (!isDeclaredCapabilityId(item.capability)) return getCapabilityDisplayLabel(item.capability);
  const name = declared.find(entry => entry.id === item.capability)?.display_name;
  return name && name !== item.capability && item.in_declarations !== false ? name : ADMIN_PERMISSIONS_COPY.permission;
}

function ActivePermissionRow({
  permission,
  title,
  scopeName,
  hasScopeTarget,
  selected,
  onSelect,
}: {
  permission: ActivePermission;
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
                {outOfCatalog ? <OutlineBadge>{PERMISSION_SCOPE_COPY.notInCatalog}</OutlineBadge> : null}
                {undeclared ? <OutlineBadge>{UNDECLARED_CAPABILITY_LABEL}</OutlineBadge> : null}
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
