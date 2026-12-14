import { OutlineBadge } from '../../../ui/index';
import { Button, DetailPanelFullscreenToggle, FieldList, FieldRow, PanelSectionTitle, personFallbackLabel, personLoginId } from '@ap/ui';
import * as React from 'react';
import type { ReactNode } from 'react';

import { ADMIN_PERMISSIONS_COPY } from '../../../lib/copy/admin-permissions';
import { PERMISSION_GROUP_COPY } from '../../../lib/copy/permission-groups';
import { UNDECLARED_CAPABILITY_LABEL, getCapabilityDisplayLabel } from '../../../lib/copy/capabilities';
import { GLOSSARY } from '../../../lib/copy/glossary';
import { SCOPE_SELECTOR_COPY } from '../../../lib/copy/managed-system-scope';
import { PERMISSION_SCOPE_COPY } from '../../../lib/copy/permission-scope';
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import { formatDateOnly } from '../../../lib/format/datetime';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { shortId } from '../../../lib/identity';
import { type ActorDirectoryState, classifyActorDirectory } from '../../../lib/cross-system/actorDirectoryState';
import { type WorkspaceActor, useWorkspaceActors } from '../../../lib/cross-system/useWorkspaceActors';
import { type PermissionDenyAdminItem, type PermissionGrantAdminItem, isDeclaredCapabilityId } from '@ap/feature-shared';

import { DeclaredCapabilityName } from './declared-capability-name.js';
import { PermissionGrantActionForm } from './permission-grant-action-form.js';
import type { ActivePermission } from './use-permission-grants-console.js';

function resolveDetailActorLabel(
  id: string,
  {
    actorNames,
    directoryActorsById,
    directoryState,
  }: {
    actorNames: Record<string, string>;
    directoryActorsById: Record<string, WorkspaceActor>;
    directoryState: ActorDirectoryState;
  },
): string {
  switch (directoryState) {
    case 'failed':
      return personFallbackLabel({ id });
    case 'pending':
      return personFallbackLabel({ id, displayName: actorNames[id], pending: true });
    case 'ready': {
      const actor = directoryActorsById[id];
      const carriedName = personFallbackLabel({
        id,
        displayName: actorNames[id],
        unavailableText: '',
      });
      return personFallbackLabel({
        id,
        displayName: carriedName || actor?.display_name,
        email: actor?.email,
      });
    }
  }
}

export function PermissionGrantDetail({
  permission,
  actorNames,
  managedSystemNames,
  scopeTarget,
  permissionName,
  onClose,
  onGrantRevoked,
  onSuccess,
  onGrantReadFollowUp,
  renderDetail,
}: {
  permission: ActivePermission;
  actorNames: Record<string, string>;
  managedSystemNames: Record<string, string>;
  scopeTarget: string | null;
  permissionName: string;
  onClose: () => void;
  onGrantRevoked: (id: string) => void;
  onSuccess: () => void;
  onGrantReadFollowUp?: () => void;
  /** Absent = the standalone panel. Present = the host draws the parts (its own header, close and fullscreen). */
  renderDetail?: (parts: ClosableDetailParts) => ReactNode;
}) {
  const { kind, item } = permission;
  // Passive cache observer: the parent console owns the workspace-actors fetch, so opening or reopening detail adds no request.
  const workspaceActors = useWorkspaceActors({ enabled: false });
  const directoryState = classifyActorDirectory(workspaceActors);
  const directoryActorsById = React.useMemo<Record<string, WorkspaceActor>>(() => {
    if (directoryState !== 'ready') return {};
    return Object.fromEntries((workspaceActors.actors ?? []).map((actor) => [actor.id, actor]));
  }, [directoryState, workspaceActors.actors]);
  const actorName = resolveDetailActorLabel(item.actor_id, {
    actorNames,
    directoryActorsById,
    directoryState,
  });
  const targetLoginId =
    directoryState === 'ready'
      ? personLoginId(directoryActorsById[item.actor_id]?.email)
      : undefined;
  const targetSecondaryLoginId =
    targetLoginId && targetLoginId !== actorName ? targetLoginId : undefined;
  const systemName = item.managed_system_id ? managedSystemNames[item.managed_system_id] : undefined;
  const systemScope = systemName === undefined ? GLOSSARY.managedSystem : `${GLOSSARY.managedSystem} ${systemName}`;
  const revokeScope = scopeTarget ?? (item.managed_system_id
    ? systemScope
    : ADMIN_PERMISSIONS_COPY.revokeScopeAll);
  const revokeImpact = ADMIN_PERMISSIONS_COPY.revokeImpact(
    actorName,
    revokeScope,
    permissionName,
  );

  const body = (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <PanelSectionTitle>
          {kind === 'grants' ? ADMIN_PERMISSIONS_COPY.grantInfo : ADMIN_PERMISSIONS_COPY.denyInfo}
        </PanelSectionTitle>
        <FieldList>
          <FieldRow label={ADMIN_PERMISSIONS_COPY.target} inset="none">
            <span className="flex flex-col gap-0.5">
              <span>{actorName}</span>
              {targetSecondaryLoginId ? (
                <span className="font-mono text-xs text-text-muted">{targetSecondaryLoginId}</span>
              ) : null}
            </span>
          </FieldRow>
          <FieldRow label={ADMIN_PERMISSIONS_COPY.permission} inset="none">
            <span className="flex flex-col gap-0.5">
              {isDeclaredCapabilityId(item.capability) ? (
                <DeclaredCapabilityName id={item.capability} />
              ) : (
                <span>{getCapabilityDisplayLabel(item.capability)}</span>
              )}
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-text-muted">{item.capability}</span>
                {item.in_declarations === false ? <OutlineBadge>{UNDECLARED_CAPABILITY_LABEL}</OutlineBadge> : null}
              </span>
            </span>
          </FieldRow>
          <FieldRow label={ADMIN_PERMISSIONS_COPY.scope} inset="none">
            {kind === 'grants' && scopeTarget !== null ? (
              <span className="flex flex-wrap items-center gap-2">
                <span>{scopeTarget}</span>
                {item.in_catalog === false ? (
                  <OutlineBadge>{PERMISSION_SCOPE_COPY.notInCatalog}</OutlineBadge>
                ) : null}
              </span>
            ) : (
              <PermissionScope
                id={item.managed_system_id}
                name={systemName}
              />
            )}
          </FieldRow>
          {kind === 'grants' ? (
            <GrantFields
              item={item}
              actorNames={actorNames}
              directoryActorsById={directoryActorsById}
              directoryState={directoryState}
            />
          ) : (
            <DenyFields
              item={item}
              actorNames={actorNames}
              directoryActorsById={directoryActorsById}
              directoryState={directoryState}
            />
          )}
          <FieldRow label={ADMIN_PERMISSIONS_COPY.id} inset="none">
            <span className="font-mono text-xs text-text-muted">{shortId(item.id)}</span>
          </FieldRow>
        </FieldList>
      </section>
      {kind === 'grants' && onGrantReadFollowUp ? (
        <Button type="button" variant="secondary" onClick={onGrantReadFollowUp}>
          {ADMIN_PERMISSIONS_COPY.directGrant.grantReadFollowUp}
        </Button>
      ) : null}
      <PermissionGrantActionForm
        key={`${kind}:${item.id}`}
        kind={kind}
        id={item.id}
        actorId={item.actor_id}
        impactText={revokeImpact}
        onGrantRevoked={onGrantRevoked}
        onSuccess={onSuccess}
      />
    </div>
  );
  const heading =
    kind === 'grants' ? ADMIN_PERMISSIONS_COPY.activeTitle : ADMIN_PERMISSIONS_COPY.deniesTab;
  const title = `${actorName} · ${permissionName}`;

  if (renderDetail) {
    return renderDetail({ title, subtitle: heading, body, requestClose: onClose });
  }

  return (
    <aside
      className="flex h-full min-h-0 flex-col bg-surface-detail"
      data-testid="permission-grants-detail-panel"
    >
      <header className="flex h-toolbar items-center gap-3 border-b border-border-subtle px-6">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-text-muted">{heading}</p>
          <p className="truncate text-sm font-medium text-text-primary">
            {title}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <DetailPanelFullscreenToggle />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label={ADMIN_PERMISSIONS_COPY.closePanel}
          >
            {ADMIN_PERMISSIONS_COPY.close}
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-6">{body}</div>
    </aside>
  );
}

function PermissionScope({ id, name }: { id: string | null; name?: string | undefined }) {
  if (!id) return <span>{SCOPE_SELECTOR_COPY.workspaceAll}</span>;
  return (
    <span className="flex flex-col gap-0.5">
      <span>{name ?? GLOSSARY.managedSystem}</span>
      {!name ? <span className="font-mono text-xs text-text-muted">{shortId(id)}</span> : null}
    </span>
  );
}

function GrantFields({
  item,
  actorNames,
  directoryActorsById,
  directoryState,
}: {
  item: PermissionGrantAdminItem;
  actorNames: Record<string, string>;
  directoryActorsById: Record<string, WorkspaceActor>;
  directoryState: ActorDirectoryState;
}) {
  return (
    <>
      {item.permission_group ? <FieldRow label={PERMISSION_GROUP_COPY.source} inset="none">{PERMISSION_GROUP_COPY.origin(item.permission_group.name)}</FieldRow> : null}
      <FieldRow label={ADMIN_PERMISSIONS_COPY.grantor} inset="none">
        <ActorValue
          id={item.granted_by_actor_id}
          actorNames={actorNames}
          directoryActorsById={directoryActorsById}
          directoryState={directoryState}
        />
      </FieldRow>
      <FieldRow label={ADMIN_PERMISSIONS_COPY.grantedAt} inset="none">
        <FeatureTimestamp at={item.granted_at} notation="summary" />
      </FieldRow>
      <FieldRow label={ADMIN_PERMISSIONS_COPY.expiration} inset="none">
        <span>
          {item.expires_at
            ? formatDateOnly(item.expires_at.slice(0, 10))
            : ADMIN_PERMISSIONS_COPY.noExpiration}
        </span>
      </FieldRow>
    </>
  );
}

function DenyFields({
  item,
  actorNames,
  directoryActorsById,
  directoryState,
}: {
  item: PermissionDenyAdminItem;
  actorNames: Record<string, string>;
  directoryActorsById: Record<string, WorkspaceActor>;
  directoryState: ActorDirectoryState;
}) {
  return (
    <>
      <FieldRow label={ADMIN_PERMISSIONS_COPY.denier} inset="none">
        <ActorValue
          id={item.created_by_actor_id}
          actorNames={actorNames}
          directoryActorsById={directoryActorsById}
          directoryState={directoryState}
        />
      </FieldRow>
      <FieldRow label={ADMIN_PERMISSIONS_COPY.deniedAt} inset="none">
        <FeatureTimestamp at={item.created_at} notation="summary" />
      </FieldRow>
      <FieldRow label={ADMIN_PERMISSIONS_COPY.denyReason} inset="none" wide>
        <span className="whitespace-pre-wrap">{item.reason}</span>
      </FieldRow>
    </>
  );
}

function ActorValue({
  id,
  actorNames,
  directoryActorsById,
  directoryState,
}: {
  id: string;
  actorNames: Record<string, string>;
  directoryActorsById: Record<string, WorkspaceActor>;
  directoryState: ActorDirectoryState;
}) {
  return (
    <span>
      {resolveDetailActorLabel(id, {
        actorNames,
        directoryActorsById,
        directoryState,
      })}
    </span>
  );
}
