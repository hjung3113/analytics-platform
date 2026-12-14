import { personFallbackLabel } from '@ap/ui';
import { PERMISSION_GATE_TEXT } from '../../../lib/copy/permission-requests';
// Wraps a region of UI in a backend permission check. On `approved` renders
// `children`; on every other state renders `<PermissionBlockedPanel>` (or the
// caller's custom `fallback`). Per AGENTS.md:69 this is a *display hint* —
// the backend remains authoritative; this component never re-derives a
// decision client-side.

import type { ReactNode } from 'react';

import type { FrontendPermissionState } from '../../../lib/api/permission-reads';
import { isRequestablePermissionState } from '../../../lib/api/permission-request-progress';
import { usePermissionCheckBridge } from '../../../lib/cross-system/usePermissionCheckBridge';
import { useWorkspaceActors } from '../../../lib/cross-system/useWorkspaceActors';
import { useHostHere, useHostPermissionLinks, useHostSeam } from '../../../lib/host/host-seam';
import { PermissionBlockedPanel } from '@ap/ui';
import { permissionCardExitAction } from '../../../components/permission-card-actions';
import { RequestAccessButton } from '../../../components/request-access-button';

export interface PermissionGateProps {
  capability: string;
  managedSystemId?: string;
  children: ReactNode;
  /** Optional override for non-approved states. */
  fallback?: ReactNode;
  /** Optional override for the loading state. */
  loading?: ReactNode;
}

export function PermissionGate(props: PermissionGateProps) {
  const returnRouteIntent = useHostHere();
  const { lang = 'ko' } = useHostSeam();
  const links = useHostPermissionLinks();
  const query = usePermissionCheckBridge({
    capability: props.capability,
    ...(props.managedSystemId !== undefined ? { managedSystemId: props.managedSystemId } : {}),
  });
  const state = query.data?.state;
  const actors = useWorkspaceActors({
    enabled: query.isError || state === 'blocked_non_requestable',
    retry: false,
    staleTime: 0,
  });

  if (query.isPending) {
    return (
      <div aria-live="polite">
        <div className="text-text-muted text-sm">
          {props.loading ?? PERMISSION_GATE_TEXT[lang].loading}
        </div>
      </div>
    );
  }

  if (query.isError || !query.data) {
    // Treat fetch failure as blocked to avoid flashing protected content.
    // The error envelope itself is rendered by the route-level boundary; the
    // gate stays narrow.
    return renderBlockedState('blocked_non_requestable', props, actors.actors, returnRouteIntent, links, lang);
  }

  if (query.data.state === 'approved') return props.children;

  if (props.fallback !== undefined) return props.fallback;

  return renderBlockedState(query.data.state, props, actors.actors, returnRouteIntent, links, lang);
}

type NonApprovedState = Exclude<FrontendPermissionState, 'approved'>;

function renderBlockedState(
  state: NonApprovedState,
  props: PermissionGateProps,
  workspaceActors: ReturnType<typeof useWorkspaceActors>['actors'],
  returnRouteIntent: string,
  links: ReturnType<typeof useHostPermissionLinks>,
  lang: NonNullable<ReturnType<typeof useHostSeam>['lang']>,
) {
  const gateCopy = PERMISSION_GATE_TEXT[lang];
  const copy = gateCopy.states[state];
  const adminNames = workspaceActors
    ?.filter((actor) => actor.role_level === 'admin')
    .map(actor => personFallbackLabel({
      id: actor.id,
      displayName: actor.display_name,
      email: actor.email,
      unavailableText: '',
    }))
    .filter(Boolean);
  const contactReason =
    state === 'blocked_non_requestable'
      ? `${gateCopy.contactAdmin}${adminNames && adminNames.length > 0 ? ` ${adminNames.join(', ')}` : ''}`
      : undefined;
  if (isRequestablePermissionState(state) || state === 'pending_request') {
    return (
      <RequestAccessButton
        layout="card"
        pending={state === 'pending_request'}
        capability={props.capability}
        returnRouteIntent={returnRouteIntent}
        {...(props.managedSystemId !== undefined ? { managedSystemId: props.managedSystemId } : {})}
        renderTrigger={(_open, panel) => (
          <PermissionBlockedPanel
            layout="card"
            headingLevel={2}
            announceBody
            lang={lang}
            state={copy.panelState}
            category={copy.title}
            description={copy.description}
            {...panel}
          />
        )}
      />
    );
  }

  return (
    <>
      <PermissionBlockedPanel
        layout="card"
        headingLevel={2}
        announceBody
        state={copy.panelState}
        category={copy.title}
        description={copy.description}
        lang={lang}
        {...(copy.panelState !== 'summary_visible' ? {
          requestStatus: 'not-requestable' as const,
          exitAction: permissionCardExitAction(links.permissionHomeHref, lang),
        } : {})}
        {...(copy.panelState === 'summary_visible' ? { summary: null } : {})}
      />
      {contactReason !== undefined && <p className="mx-auto max-w-lg text-sm text-text-muted">{contactReason}</p>}
    </>
  );
}
