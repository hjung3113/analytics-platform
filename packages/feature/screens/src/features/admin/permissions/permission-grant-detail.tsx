import { OutlineBadge } from '../../../ui/index';
import { Button, DetailPanelFullscreenToggle, FieldList, FieldRow, PanelSectionTitle, personFallbackLabel, personLoginId, requestFormExit } from '@ap/ui';
import * as React from 'react';
import type { ReactNode } from 'react';

import { PERMISSION_GRANTS_COPY } from '../../../lib/copy/permission-grants';
import { useHostSeam } from '../../../lib/host/host-seam';
import { getCapabilityDisplayLabel } from '../../../lib/copy/capabilities';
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
    unavailableText,
  }: {
    actorNames: Record<string, string>;
    directoryActorsById: Record<string, WorkspaceActor>;
    directoryState: ActorDirectoryState;
    unavailableText: string;
  },
): string {
  switch (directoryState) {
    case 'failed':
      return personFallbackLabel({ id, unavailableText });
    case 'pending':
      return personFallbackLabel({ id, displayName: actorNames[id], pending: true, unavailableText });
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
        unavailableText,
      });
    }
  }
}

type GrantCopy = typeof PERMISSION_GRANTS_COPY[keyof typeof PERMISSION_GRANTS_COPY];

export function PermissionGrantDetail({
  permission,
  canDecide = true,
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
  canDecide?: boolean;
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
  const { lang = 'ko' } = useHostSeam();
  const copy = PERMISSION_GRANTS_COPY[lang];
  const { kind, item } = permission;
  const exitRef = React.useRef<((proceed: () => void) => void) | null>(null);
  const requestClose = () => requestFormExit(exitRef, onClose);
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
    unavailableText: copy.personNameUnavailable,
  });
  const targetLoginId =
    directoryState === 'ready'
      ? personLoginId(directoryActorsById[item.actor_id]?.email)
      : undefined;
  const targetSecondaryLoginId =
    targetLoginId && targetLoginId !== actorName ? targetLoginId : undefined;
  const systemName = item.managed_system_id ? managedSystemNames[item.managed_system_id] : undefined;
  const systemScope = systemName === undefined ? copy.managedSystem : `${copy.managedSystem} ${systemName}`;
  const revokeScope = scopeTarget ?? (item.managed_system_id
    ? systemScope
    : copy.revokeScopeAll);
  const revokeImpact = copy.revokeImpact(
    actorName,
    revokeScope,
    permissionName,
  );

  const body = (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <PanelSectionTitle>
          {kind === 'grants' ? copy.grantInfo : copy.denyInfo}
        </PanelSectionTitle>
        <FieldList>
          <FieldRow label={copy.target} inset="none">
            <span className="flex flex-col gap-0.5">
              <span>{actorName}</span>
              {targetSecondaryLoginId ? (
                <span className="font-mono text-xs text-text-muted">{targetSecondaryLoginId}</span>
              ) : null}
            </span>
          </FieldRow>
          <FieldRow label={copy.permission} inset="none">
            <span className="flex flex-col gap-0.5">
              {isDeclaredCapabilityId(item.capability) ? (
                <DeclaredCapabilityName id={item.capability} />
              ) : (
                <span>{getCapabilityDisplayLabel(item.capability, [], lang)}</span>
              )}
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-text-muted">{item.capability}</span>
                {item.in_declarations === false ? <OutlineBadge>{copy.undeclared}</OutlineBadge> : null}
              </span>
            </span>
          </FieldRow>
          <FieldRow label={copy.scope} inset="none">
            {kind === 'grants' && scopeTarget !== null ? (
              <span className="flex flex-wrap items-center gap-2">
                <span>{scopeTarget}</span>
                {item.in_catalog === false ? (
                  <OutlineBadge>{copy.notInCatalog}</OutlineBadge>
                ) : null}
              </span>
            ) : (
              <PermissionScope
                id={item.managed_system_id}
                name={systemName}
                copy={copy}
              />
            )}
          </FieldRow>
          {kind === 'grants' ? (
            <GrantFields
              item={item}
              actorNames={actorNames}
              directoryActorsById={directoryActorsById}
              directoryState={directoryState}
              copy={copy}
            />
          ) : (
            <DenyFields
              item={item}
              actorNames={actorNames}
              directoryActorsById={directoryActorsById}
              directoryState={directoryState}
              copy={copy}
            />
          )}
          <FieldRow label={copy.id} inset="none">
            <span className="font-mono text-xs text-text-muted">{shortId(item.id)}</span>
          </FieldRow>
        </FieldList>
      </section>
      {kind === 'grants' && onGrantReadFollowUp ? (
        <Button type="button" variant="secondary" onClick={onGrantReadFollowUp}>
          {copy.directGrant.grantReadFollowUp}
        </Button>
      ) : null}
      <PermissionGrantActionForm
        key={`${kind}:${item.id}`}
        kind={kind}
        canDecide={canDecide}
        id={item.id}
        actorId={item.actor_id}
        impactText={revokeImpact}
        onGrantRevoked={onGrantRevoked}
        onSuccess={onSuccess}
        exitRef={exitRef}
      />
    </div>
  );
  const heading =
    kind === 'grants' ? copy.activeTitle : copy.deniesTab;
  const title = `${actorName} · ${permissionName}`;

  if (renderDetail) {
    return renderDetail({ title, subtitle: heading, body, requestClose });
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
          <DetailPanelFullscreenToggle expandLabel={copy.expandPanel} collapseLabel={copy.collapsePanel} />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={requestClose}
            aria-label={copy.closePanel}
          >
            {copy.close}
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-6">{body}</div>
    </aside>
  );
}

function PermissionScope({ id, name, copy }: { id: string | null; name?: string | undefined; copy: GrantCopy }) {
  if (!id) return <span>{copy.workspaceAll}</span>;
  return (
    <span className="flex flex-col gap-0.5">
      <span>{name ?? copy.managedSystem}</span>
      {!name ? <span className="font-mono text-xs text-text-muted">{shortId(id)}</span> : null}
    </span>
  );
}

function GrantFields({
  item,
  actorNames,
  directoryActorsById,
  directoryState,
  copy,
}: {
  item: PermissionGrantAdminItem;
  actorNames: Record<string, string>;
  directoryActorsById: Record<string, WorkspaceActor>;
  directoryState: ActorDirectoryState;
  copy: GrantCopy;
}) {
  return (
    <>
      {item.permission_group ? <FieldRow label={copy.grantSource} inset="none">{copy.grantOrigin(item.permission_group.name)}</FieldRow> : null}
      <FieldRow label={copy.grantor} inset="none">
        <ActorValue
          id={item.granted_by_actor_id}
          actorNames={actorNames}
          directoryActorsById={directoryActorsById}
          directoryState={directoryState}
          unavailableText={copy.personNameUnavailable}
        />
      </FieldRow>
      <FieldRow label={copy.grantedAt} inset="none">
        <FeatureTimestamp at={item.granted_at} notation="summary" />
      </FieldRow>
      <FieldRow label={copy.expiration} inset="none">
        <span>
          {item.expires_at
            ? formatDateOnly(item.expires_at.slice(0, 10))
            : copy.noExpiration}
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
  copy,
}: {
  item: PermissionDenyAdminItem;
  actorNames: Record<string, string>;
  directoryActorsById: Record<string, WorkspaceActor>;
  directoryState: ActorDirectoryState;
  copy: GrantCopy;
}) {
  return (
    <>
      <FieldRow label={copy.denier} inset="none">
        <ActorValue
          id={item.created_by_actor_id}
          actorNames={actorNames}
          directoryActorsById={directoryActorsById}
          directoryState={directoryState}
          unavailableText={copy.personNameUnavailable}
        />
      </FieldRow>
      <FieldRow label={copy.deniedAt} inset="none">
        <FeatureTimestamp at={item.created_at} notation="summary" />
      </FieldRow>
      <FieldRow label={copy.denyReason} inset="none" wide>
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
  unavailableText,
}: {
  id: string;
  actorNames: Record<string, string>;
  directoryActorsById: Record<string, WorkspaceActor>;
  directoryState: ActorDirectoryState;
  unavailableText: string;
}) {
  return (
    <span>
      {resolveDetailActorLabel(id, {
        actorNames,
        directoryActorsById,
        directoryState,
        unavailableText,
      })}
    </span>
  );
}
