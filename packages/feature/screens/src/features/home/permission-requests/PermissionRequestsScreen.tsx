// PermissionRequestsScreen — the requester's 권한 요청 page for the platform bridge (platform ADR-0070 decision 8,
// platform ADR-0071): send a feature capability request, see your own requests with their status, withdraw an open one.
//
// Bridge-safe: no router, no `../../../lib/api` barrel, no `lib/auth`, no `sonner`. The toasts go through the host seam.
// Supplement, edit and expiration stay in the standalone app (`OwnerPermissionRequestDialog`).

import { ListStateMessage } from '../../../components/ListStateMessage';
import { PermissionGroupCatalog } from './PermissionGroupCatalog';
import { PermissionRequestStatusBadge } from './PermissionRequestStatusBadge';
import { PERMISSION_GROUP_TEXT } from '../../../lib/copy/permission-groups';
import { submitMoreInfoPermissionRequestBatch } from '../../../lib/api/permission-groups';
import { PermissionScopeCandidatesStatus, PermissionScopeTargetFields, evaluateScopeTarget } from '../../../components/PermissionScopeTargetFields';
import { captureApiSession } from '../../../lib/api/client';
import { mapHostedError, mapUnknownError } from '../../../lib/api/errorMapper';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { useMeBridge } from '../../../lib/api/me';
import {
  createPermissionRequest,
  createPermissionRequestBatch,
  type CreatePermissionRequestBody,
  fetchPermissionRequestOwnerDetail,
  fetchPermissionRequestsMine,
  permissionRequestOwnerDetailKey,
  permissionRequestsMineAllKey,
  permissionRequestsMineKey,
  withdrawPermissionRequest,
} from '../../../lib/api/permission-requests';
import { permissionScopeCandidatesKey, usePermissionScopeCandidates } from '../../../lib/api/permission-scope-candidates';
import { fetchManagedSystems } from '../../../lib/api/registry-reads';
import { ApiError } from '../../../lib/api/types';
import { withdrawOnRefusal } from '../../../lib/query/refused-read';
import { rejectedPermissionItem } from '../../../lib/api/permission-batch-error';
import { declaredSelectionItem, groupPermissionItems, permissionSelectionItem } from '../../../lib/copy/permission-selection';
import { useIdempotencyKey } from '../../../lib/api/useIdempotencyKey';
import { getCapabilityDisplayLabel } from '../../../lib/copy/capabilities';
import { HOME_PERMISSION_TEXT } from '../../../lib/copy/home';
import { PERMISSION_REQUEST_FLOW_COPY, PERMISSION_REQUESTS_PAGE_TEXT, REQUEST_ACCESS_DIALOG_TEXT } from '../../../lib/copy/permission-requests';
import {
  GRANT_SCOPE_TEXT,
  type PermissionScopeTargetKind,
  requestedScopeTargetLabel,
} from '../../../lib/copy/permission-scope';
import { NO_DECLARED_CAPABILITIES, useDeclaredCapabilities, useDeclaredCapabilitiesQuery } from '../../../lib/api/declared-capabilities';
import { permissionCheckQueryKey } from '../../../lib/cross-system/usePermissionCheckBridge';
import { FeatureTimestamp } from '../../../components/FeatureTimestamp';
import { managedSystemLabels } from '../../../lib/format/managed-system-label';
import { useHostLang, useHostPermissionRequestReturn, useHostSeam } from '../../../lib/host/host-seam';
import { PermissionReturnButton } from '../PermissionReturnButton';
import {
  CAPABILITIES,
  type MinePermissionRequestRow,
  type PermissionGroupItem,
  OPEN_PERMISSION_REQUEST_STATUSES,
  PERMISSION_BATCH_MAX_ITEMS,
  grantOpensScreensFor,
  ROLE_LEVEL_VALUES,
  type RoleLevel,
  isCapability,
  isOrdinarilyRequestable,
  isTokenOnlyCapability,
  managedSystemScopeOf,
  roleLevelMayHold,
} from '@ap/feature-shared';
import {
  Button,
  Callout,
  Card,
  cn,
  FormSurfaceSubmit,
  useFormSurface,
  FormLayout,
  GROUPED_SELECTION_MESSAGES,
  GroupedSelectionList,
  Label,
  ListTabs,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  SurfacePauseScope,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  TransientOverlayScope,
} from '@ap/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircleQuestion, X } from 'lucide-react';
import * as React from 'react';

// What may be requested, by whom, and which capabilities take a Managed System come from the declarations the server's
// supported-scope policy reads (#3837). A token-only capability is not offered: a human session can never use it.
const REQUESTABLE_CAPABILITIES = CAPABILITIES.filter((c) => isOrdinarilyRequestable(c) && !isTokenOnlyCapability(c));
const managedSystemScope = (capability: string) => (isCapability(capability) ? (managedSystemScopeOf(capability) ?? 'none') : 'none');
const WORKSPACE_WIDE = '__workspace__';
const REASON_MAX = 2000;
const SKELETON_KEYS = ['skeleton-0', 'skeleton-1', 'skeleton-2'];
const REFUSAL_REASON_ROWS = 5;
// The request target kind: a feature capability (today's form) or a Site·공정 `scope.read` target (ADR-0154).
type TargetKind = 'capability' | PermissionScopeTargetKind;
type CapabilitySelection = {
  origin: Pick<PermissionGroupItem, 'id' | 'capabilities'> | null;
  selected: string[];
};
type NewRequestFormProps = {
  permissionGroup?: string;
  groupLink?: (id: string) => string;
  initialCapability?: string;
  initialManagedSystemId?: string;
  returnTo?: string;
};
type PermissionRequestsProps = NewRequestFormProps & {
  tabs?: { active: 'request' | 'history'; onChange: (next: string) => void };
};

export function PermissionRequestsScreen({ tabs, ...props }: PermissionRequestsProps = {}): React.ReactElement {
  const lang = useHostLang();
  const COPY = PERMISSION_REQUESTS_PAGE_TEXT[lang];
  const [localTab, setLocalTab] = React.useState('request');
  const tab = tabs?.active ?? localTab;
  const id = React.useId();
  const mine = useMyRequestsQuery();
  const openCount = mine.isSuccess ? mine.data.requests.filter(row => OPEN_PERMISSION_REQUEST_STATUSES.has(row.status)).length : 0;
  const request = { value: 'request', label: COPY.newRequest, id: `${id}-request-tab`, controlsId: `${id}-request-panel` };
  const history = { value: 'history', label: HOME_PERMISSION_TEXT[lang].title, id: `${id}-history-tab`, controlsId: `${id}-history-panel`, ...(openCount > 0 ? { badgeCount: openCount } : {}) };
  const requestActive = tab === request.value;
  const { id: selectedTabId, controlsId: selectedPanelId } = requestActive ? request : history;
  const previousPanelId = React.useRef(selectedPanelId);
  React.useLayoutEffect(() => {
    const outgoingPanelId = previousPanelId.current;
    previousPanelId.current = selectedPanelId;
    if (outgoingPanelId === selectedPanelId) return;

    // The overlay scope cancels delayed Radix return focus into the hidden panel.
    // Give a restored dialog a chance to autofocus before falling back to the tab.
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      const outgoing = document.getElementById(outgoingPanelId);
      if (active && active !== document.body && !outgoing?.contains(active)) return;
      document.getElementById(selectedTabId)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedPanelId, selectedTabId]);

  return (
    <div className={cn('mx-auto flex w-full flex-col gap-6', requestActive && 'max-w-4xl has-[[data-form-layout-summary]]:max-w-none')} data-testid="permission-requests">
      <p className="text-sm text-text-muted">{COPY.notice}</p>
      <ListTabs className="break-keep" ariaLabel={PERMISSION_REQUEST_FLOW_COPY[lang].request} activeTab={tab} onTabChange={tabs?.onChange ?? setLocalTab} tabs={[request, history]} />
      <div id={request.controlsId} role="tabpanel" aria-labelledby={request.id} hidden={!requestActive}>
        <SurfacePauseScope paused={!requestActive}>
          <TransientOverlayScope active={requestActive}>
            <NewRequestForm
              key={JSON.stringify([props.permissionGroup, props.initialCapability, props.initialManagedSystemId, props.returnTo])}
              labelledBy={request.id}
              {...props}
            />
          </TransientOverlayScope>
        </SurfacePauseScope>
      </div>
      <MyRequests id={history.controlsId} labelledBy={history.id} hidden={tab !== history.value} />
    </div>
  );
}

/** Requests of every status. The tab count and the table read the same answer. */
function useMyRequestsQuery() {
  return useQuery({
    queryKey: permissionRequestsMineAllKey,
    queryFn: ({ signal }) => fetchPermissionRequestsMine({ status: 'all', signal }),
    retry: false,
  });
}

/** A request that waits for the requester's answer comes first, then the other open ones. */
function requestOrder({ status }: MinePermissionRequestRow): number {
  if (status === 'needs_more_info') return 0;
  return OPEN_PERMISSION_REQUEST_STATUSES.has(status) ? 1 : 2;
}

function useManagedSystemsQuery() {
  // Archived ones stay in the list so an old request still shows its system's name; only active ones are offered.
  return useQuery({
    queryKey: ['permission-requests-page', 'managed-systems'] as const,
    // One page at the server's cap (500); the default (100) would hide systems past it. More than 500 is backlogged.
    queryFn: ({ signal }) => fetchManagedSystems({ includeArchived: true, limit: 500, signal }),
    staleTime: 60_000,
  });
}

function NewRequestForm({ permissionGroup, groupLink, initialCapability, initialManagedSystemId, returnTo, labelledBy }: NewRequestFormProps & { labelledBy: string }): React.ReactElement {
  const { notifySuccess, lang = 'ko' } = useHostSeam();
  const isSessionCurrent = captureApiSession();
  const COPY = PERMISSION_REQUESTS_PAGE_TEXT[lang];
  const scopeCopy = GRANT_SCOPE_TEXT[lang];
  const SELECTION_COPY = GROUPED_SELECTION_MESSAGES[lang];
  const roleLevel = useMeBridge().data?.actor.role_level;
  const isRoleLevel = (value: string | undefined): value is RoleLevel =>
    (ROLE_LEVEL_VALUES as readonly (string | undefined)[]).includes(value);
  const queryClient = useQueryClient();
  const managedSystems = useManagedSystemsQuery();
  const [targetKind, setTargetKind] = React.useState<TargetKind>('capability');
  const [submittedKind, setSubmittedKind] = React.useState<TargetKind | null>(null);
  const [scopeSite, setScopeSite] = React.useState('');
  const [scopeRoom, setScopeRoom] = React.useState('');
  const scopeKind: PermissionScopeTargetKind | null = targetKind === 'capability' ? null : targetKind;
  const isScope = scopeKind !== null;
  const [scopeCapability, setScopeCapability] = React.useState('scope.read');
  const scopeCandidates = usePermissionScopeCandidates(scopeCapability, isScope);
  const [selection, setSelection] = React.useState<CapabilitySelection | null>(null);
  const requiresScreenRole = (capability: string) =>
    isRoleLevel(roleLevel) && !grantOpensScreensFor(capability, roleLevel);
  const [linkedGroup, setLinkedGroup] = React.useState<CapabilitySelection | null>(null);
  const [selectionVersion, setSelectionVersion] = React.useState(0);
  const [batchError, setBatchError] = React.useState<{ capability: string; message: string } | null>(null);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [chosenManagedSystemId, setManagedSystemId] = React.useState<string | null>(null);
  const [requestReturnTo, setRequestReturnTo] = React.useState(returnTo);
  const [reason, setReason] = React.useState('');
  const capabilityRef = React.useRef<HTMLDivElement>(null);
  const reasonRef = React.useRef<HTMLTextAreaElement>(null);

  // ADR-0157: the bundle's declared capabilities the reader's Role Level may request, after the platform ones. One
  // granted per Site or process (ADR-0192) is asked for in the Site modes only; the others are workspace-wide and take no Managed System.
  const declaredRead = useDeclaredCapabilitiesQuery();
  const declared = declaredRead.data ?? NO_DECLARED_CAPABILITIES;
  // Kept while a retry runs, so the pressed button stays in place until the read succeeds.
  const declaredFailed = declaredRead.isError || (declaredRead.data === undefined && declaredRead.errorUpdateCount > 0);
  // Before the first answer nobody can tell what else could be asked for, so nothing is sent yet.
  const declaredLoading = declaredRead.data === undefined && !declaredFailed;
  const requestableDeclared = declared.filter((item) => item.requestable && item.grant_scope !== 'site_room');
  const scopeDeclared = declared.filter((item) => item.requestable && item.grant_scope === 'site_room');
  // With no such capability the Site modes ask for `scope.read` alone and show no list.
  const showScopeCapabilities = scopeDeclared.length > 0 || scopeCapability !== 'scope.read';
  const scopeCapabilityOffered = scopeCapability === 'scope.read' || scopeDeclared.some((item) => item.id === scopeCapability);
  // Until the reader's Role Level is known every requestable capability is listed; the server still decides.
  const requestablePlatform = REQUESTABLE_CAPABILITIES.filter(capability => !isRoleLevel(roleLevel) || roleLevelMayHold(capability, roleLevel));
  const requestable: string[] = [...requestablePlatform, ...requestableDeclared.map(item => item.id)];
  const initialCapabilities = linkedGroup?.selected ?? (initialCapability && requestable.includes(initialCapability) ? [initialCapability] : []);
  // The linked response remains the reset baseline. Only an untouched selection follows it live.
  const capabilities = selection?.selected ?? initialCapabilities;
  // A picked right that the last read no longer offers here (gone, or granted per process now) is never sent.
  const capabilitiesOffered = capabilities.every(capability => requestable.includes(capability));
  const origin = selection === null ? linkedGroup?.origin : selection.origin;
  const showFindingRoleNote = !isScope && capabilities.some(requiresScreenRole);
  const takesManagedSystem = (capability: string) => managedSystemScope(capability) !== 'none';
  // Held exclusions must not erase the group's chosen target or hide its control.
  const systemCapabilities = (origin?.capabilities ?? capabilities).filter(takesManagedSystem);
  const showManagedSystem = !isScope && systemCapabilities.length > 0;
  const managedSystemOptional = systemCapabilities.every(capability => managedSystemScope(capability) === 'optional');
  const limitMessageId = React.useId();
  const overLimit = !isScope && capabilities.length > PERMISSION_BATCH_MAX_ITEMS;
  const activeSystems = (managedSystems.data?.items ?? []).filter((ms) => ms.archived_at === null);
  const systemLabels = managedSystemLabels(activeSystems);
  const initialSystem = managedSystems.isSuccess ? activeSystems.find(ms => ms.id === initialManagedSystemId) : undefined;
  const defaultManagedSystemId = showManagedSystem && managedSystemOptional ? WORKSPACE_WIDE : '';
  const managedSystemId = chosenManagedSystemId ?? initialSystem?.id ?? defaultManagedSystemId;
  const requiresSelectedSystem = !isScope && capabilities.some(capability => managedSystemScope(capability) === 'required');
  const systemMissing = requiresSelectedSystem && (managedSystemId === '' || managedSystemId === WORKSPACE_WIDE);
  const noSystemsAvailable =
    requiresSelectedSystem && activeSystems.length === 0;
  const sentManagedSystemId =
    showManagedSystem && managedSystemId !== '' && managedSystemId !== WORKSPACE_WIDE
      ? managedSystemId
      : undefined;
  const trimmedReason = reason.trim();
  const requestDetails = { reason: trimmedReason, ...(requestReturnTo ? { return_route_intent: requestReturnTo } : {}) };
  // A changed request body gets a new key; a retry of the same body reuses it.
  const { key, markConsumed } = useIdempotencyKey(JSON.stringify(isScope
    ? [targetKind, scopeCapability, scopeSite, scopeRoom, requestDetails]
    : [capabilities, sentManagedSystemId, origin?.id, requestDetails]));

  function resetRequest() {
    setSelection({ selected: [], origin: null });
    setBatchError(null);
    setSubmitError(null);
    setManagedSystemId('');
    setRequestReturnTo(undefined);
    setScopeCapability('scope.read');
    setScopeSite('');
    setScopeRoom('');
    setReason('');
    surface.clearErrors();
  }

  const mutation = useMutation({
    retry: false,
    mutationFn: async (items: Pick<CreatePermissionRequestBody, 'requested_capability' | 'requested_managed_system_id'>[]) => {
      if (!isScope && (items.length > 1 || origin)) return createPermissionRequestBatch({ items, ...requestDetails, ...(origin ? { permission_group_id: origin.id } : {}) }, { idempotencyKey: key });
      return createPermissionRequest(
        scopeKind !== null
          ? {
              requested_capability: scopeCapability,
              requested_scope_kind: scopeKind,
              requested_scope_site: scopeSite,
              ...(scopeKind === 'site_room' ? { requested_scope_room: scopeRoom } : {}),
              ...requestDetails,
            }
          : {
              ...items[0],
              requested_capability: items[0]?.requested_capability ?? '',
              ...requestDetails,
            },
        { idempotencyKey: key },
      );
    },
    onSuccess: async (_result, items) => {
      markConsumed();
      notifySuccess(COPY.sent);
      setSubmittedKind(targetKind);
      surface.markSaved();
      resetRequest();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: permissionRequestsMineKey }),
        queryClient.invalidateQueries({ queryKey: permissionScopeCandidatesKey }),
        ...items.map(item => queryClient.invalidateQueries({
          queryKey: permissionCheckQueryKey({
            capability: item.requested_capability,
            ...(item.requested_managed_system_id === undefined ? {} : { managedSystemId: item.requested_managed_system_id }),
          }),
        })),
      ]);
    },
    onError: (error, items) => {
      // Once the session is over the host shows the expiry state, not an error. A 401 alone does not end it (#4342).
      if (error instanceof ApiError && error.status === 401 && !isSessionCurrent()) return;
      const message = mapHostedError(error, { lang }).message;
      const rejected = rejectedPermissionItem(error, items.map(item => item.requested_capability));
      if (rejected !== undefined) {
        setBatchError({ capability: rejected, message });
        return;
      }
      if (error instanceof ApiError && error.code === 'validation.sensitive_reason_required') {
        surface.setServerErrors({ reason: message });
        return;
      }
      setSubmitError(message);
    },
  });

  // A sent request resets the form; focus returns to its first control (the disabled one could not take it earlier).
  const sent = mutation.isSuccess;
  React.useEffect(() => {
    if (sent) capabilityRef.current?.focus();
  }, [sent]);

  // The retry button leaves with the notice; focus then goes to the list it brought, or to the target kind when there is none.
  // Only the latest press may clear the mark: a second press cancels the first read, which then answers with the old error.
  const retriedDeclared = React.useRef(0);
  React.useEffect(() => {
    if (declaredFailed || retriedDeclared.current === 0) return;
    retriedDeclared.current = 0;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    (capabilityRef.current ?? document.getElementById('permission-request-target-kind'))?.focus();
  }, [declaredFailed]);

  const retryDeclared = async () => {
    const attempt = retriedDeclared.current + 1;
    retriedDeclared.current = attempt;
    const { isError } = await declaredRead.refetch();
    if (isError && retriedDeclared.current === attempt) retriedDeclared.current = 0;
  };

  const scopeState = scopeKind ? evaluateScopeTarget(scopeCandidates, { kind: scopeKind, site: scopeSite, room: scopeRoom }, 'request', { copy: scopeCopy }) : null;
  const scopeUnavailable = scopeState !== null && ['loading', 'error', 'no-sites', 'no-rooms'].includes(scopeState.kind);
  const validation = {
    capability: (isScope ? !scopeCapabilityOffered : capabilities.length === 0 || !capabilitiesOffered) ? (isScope ? COPY.scopeCapabilityMissing : COPY.capabilityMissing) : '',
    system: !isScope && (systemMissing || noSystemsAvailable) ? COPY.managedSystemMissing : '',
    site: scopeState?.kind === 'missing-site' ? scopeState.notice : '',
    room: scopeState?.kind === 'missing-room' ? scopeState.notice : '',
    reason: !scopeUnavailable && trimmedReason === '' ? COPY.reasonMissing : '',
  };
  const openerSystemCapabilities = (linkedGroup?.origin?.capabilities ?? initialCapabilities).filter(takesManagedSystem);
  const openerDefaultsToWorkspace = openerSystemCapabilities.length > 0 &&
    openerSystemCapabilities.every(capability => managedSystemScope(capability) === 'optional');
  const openerSystem = initialSystem?.id ?? (openerDefaultsToWorkspace ? WORKSPACE_WIDE : '');
  const openerActive = submittedKind === null;
  let disabledReason: string | { describedBy: string } | undefined;
  if (overLimit) disabledReason = { describedBy: limitMessageId };
  else if (scopeUnavailable) disabledReason = { describedBy: 'permission-request-scope-status' };
  else if (isScope && declaredLoading) disabledReason = COPY.declaredLoading;
  else disabledReason = Object.values(validation).find(Boolean);
  const surface = useFormSurface({
    values: { targetKind, capability: JSON.stringify(capabilities), system: managedSystemId, origin: origin?.id, scopeCapability, site: scopeSite, room: scopeRoom, reason },
    defaults: {
      targetKind: submittedKind ?? 'capability',
      capability: JSON.stringify(openerActive ? initialCapabilities : []),
      system: openerActive ? openerSystem : '',
      origin: openerActive ? linkedGroup?.origin?.id : undefined,
      scopeCapability: 'scope.read',
      site: '',
      room: '',
      reason: '',
    },
    onClose: () => {
      resetRequest();
      setTargetKind('capability');
      setSubmittedKind(null);
      setSelection(null);
      setManagedSystemId(null);
      setRequestReturnTo(returnTo);
    },
    disabledReason,
    validate: () => validation,
    onSubmitAttempt: () => {
      setBatchError(null);
      setSubmitError(null);
    },
    onSubmit: async () => {
      const items = isScope ? [] : capabilities.map(capability => ({
        requested_capability: capability,
        ...(takesManagedSystem(capability) && sentManagedSystemId !== undefined ? { requested_managed_system_id: sentManagedSystemId } : {}),
      }));
      // The mutation reports server errors next to the request fields or actions.
      await mutation.mutateAsync(items).catch(() => {});
    },
  });
  // Keep the retained form attached across pause changes. FormSurface autofocuses on attachment.
  const surfaceFormRef = surface.formProps.ref;
  const latestSurfaceFormRef = React.useRef(surfaceFormRef);
  React.useInsertionEffect(() => { latestSurfaceFormRef.current = surfaceFormRef; }, [surfaceFormRef]);
  const attachForm = React.useCallback((node: HTMLFormElement | null) => {
    latestSurfaceFormRef.current(node);
  }, []);
  const { capability: capabilityError, system: systemError, reason: reasonError } = surface.errors;

  const onCapabilityChange = (next: string[], nextOrigin: CapabilitySelection['origin']) => {
    setSelection({ selected: next, origin: nextOrigin });
    setBatchError(null);
    surface.clearError('capability');
    surface.clearError('system');
    const nextSystemCapabilities = next.filter(takesManagedSystem);
    if (nextSystemCapabilities.length > 0 && nextSystemCapabilities.every(capability => managedSystemScope(capability) === 'optional') && managedSystemId === '') setManagedSystemId(WORKSPACE_WIDE);
    else if (nextSystemCapabilities.some(capability => managedSystemScope(capability) !== 'optional') && managedSystemId === WORKSPACE_WIDE) setManagedSystemId('');
  };

  const onManualCapabilityChange = (next: string[]) => {
    if (mutation.isPending) return;
    setSelectionVersion(version => version + 1);
    // Choosing again drops a right that is no longer offered.
    onCapabilityChange(next.filter(capability => requestable.includes(capability)), null);
  };

  // Held Sites differ per capability, so a chosen target never carries over to another one.
  const onScopeCapabilityChange = (next: string) => {
    if (mutation.isPending || next === scopeCapability) return;
    setScopeCapability(next);
    setScopeSite('');
    setScopeRoom('');
    setSubmitError(null);
    surface.clearError('capability');
    surface.clearError('site');
    surface.clearError('room');
  };

  function pickGroup(group: PermissionGroupItem, next: string[]) {
    setTargetKind('capability');
    setScopeCapability('scope.read');
    onCapabilityChange(next, { id: group.id, capabilities: group.capabilities });
  }

  function applyLinkedGroup(group: PermissionGroupItem, selected: string[]) {
    setLinkedGroup({ origin: { id: group.id, capabilities: group.capabilities }, selected });
  }

  const header = (
    <>
      <PermissionGroupCatalog selected={origin?.id ?? null} followLink={selection === null}
        selectionVersion={selectionVersion} requestable={requestable} openerSystemId={initialSystem?.id}
        {...(sentManagedSystemId ? { managedSystemId: sentManagedSystemId } : {})} {...(permissionGroup ? { linkId: permissionGroup } : {})} {...(groupLink ? { groupLink } : {})}
        disabled={mutation.isPending} onPick={pickGroup}
        onLinkedPick={applyLinkedGroup} />
      <div className="flex flex-col gap-2">
        <Label htmlFor="permission-request-target-kind">{COPY.targetKind}</Label>
        <Select
          value={targetKind}
          onValueChange={(next) => {
            setTargetKind(next as TargetKind);
            if (next === 'capability') setScopeCapability('scope.read');
            setSelectionVersion(version => version + 1);
            setSelection({ selected: capabilities, origin: null });
            setBatchError(null);
            setScopeSite('');
            setScopeRoom('');
            surface.clearError('capability');
            surface.clearError('site');
            surface.clearError('room');
          }}
          disabled={mutation.isPending}
        >
          <SelectTrigger id="permission-request-target-kind" aria-label={COPY.targetKind}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="capability">{scopeCopy.kindCapability}</SelectItem>
              <SelectItem value="site">{scopeCopy.kindSite}</SelectItem>
              <SelectItem value="site_room">{scopeCopy.kindSiteRoom}</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
    </>
  );

  const scopeFields = scopeKind !== null ? (
    <PermissionScopeTargetFields
      idPrefix="permission-request-scope"
      capability={scopeCapability}
      mode="request"
      draft={{ kind: scopeKind, site: scopeSite, room: scopeRoom }}
      onChange={(next) => {
        setScopeSite(next.site);
        setScopeRoom(next.room);
        surface.clearError('site');
        surface.clearError('room');
      }}
      disabled={mutation.isPending}
      siteError={surface.errors.site || null}
      roomError={surface.errors.room || null}
    />
  ) : null;

  const capabilityFrame = (list: React.ReactNode) => (
    <div className="flex flex-col gap-2">
      <div
        ref={capabilityRef}
        id="permission-request-capability"
        tabIndex={-1}
        className="flex flex-col gap-2 rounded-md scroll-mt-[var(--page-sticky-offset,0px)] outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
        aria-labelledby="permission-request-capability-label"
        aria-invalid={Boolean(capabilityError)}
        aria-describedby={
          capabilityError ? 'permission-request-capability-error' : undefined
        }
      >
        <Label id="permission-request-capability-label">{isScope ? COPY.scopeCapability : COPY.capability}</Label>
        {Boolean(capabilityError) && (
          <p
            id="permission-request-capability-error"
            role="alert"
            className="text-xs text-text-danger"
          >
            {capabilityError}
          </p>
        )}
      </div>
      <div className="rounded-md border border-border-subtle p-4 [--grouped-selection-sticky-top:var(--page-sticky-offset,0px)]">
        {list}
      </div>
    </div>
  );

  const capabilityField = capabilityFrame(
        <GroupedSelectionList mode="multiple" density="comfortable" selectionSummary="count"
          messages={SELECTION_COPY}
          aria-label={COPY.listLabel} searchPlaceholder={COPY.search}
          value={capabilities} onChange={onManualCapabilityChange}
          groups={groupPermissionItems([
            ...requestablePlatform.map(capability => {
              const item = permissionSelectionItem(capability, lang);
              return requiresScreenRole(capability)
                ? { ...item, capability, description: `${item.description} ${COPY.findingRoleRequired}` }
                : { ...item, capability };
            }),
            ...requestableDeclared.map(item => ({ ...declaredSelectionItem(item.id, declared, lang), capability: item.id as `ext.${string}` })),
          ].map(item => ({ ...item,
            ...(batchError?.capability === item.id ? { badge: { label: COPY.rejected, tone: 'danger' as const } } : {}),
          })), lang)} />,
  );

  const scopeCapabilityField = showScopeCapabilities ? capabilityFrame(
    <GroupedSelectionList mode="single" density="comfortable" required
      messages={SELECTION_COPY}
      aria-label={COPY.scopeListLabel} searchPlaceholder={COPY.search}
      aria-invalid={Boolean(capabilityError)}
      aria-describedby={capabilityError ? 'permission-request-capability-error' : undefined}
      value={scopeCapability} onChange={onScopeCapabilityChange}
      groups={groupPermissionItems([
        { ...permissionSelectionItem('scope.read', lang), capability: 'scope.read' as const },
        ...scopeDeclared.map(item => ({ ...declaredSelectionItem(item.id, declared, lang), capability: item.id as `ext.${string}` })),
      ], lang)} />,
  ) : null;

  // `scope.read` can still be requested while this read fails. An earlier list that is still shown offers more than that.
  const declaredNotice = declaredFailed ? (
    <PermissionScopeCandidatesStatus id="permission-request-declared-status"
      candidates={{ isPending: false, isError: true, refetch: retryDeclared }}
      copy={{ loading: COPY.declaredLoading, loadError: showScopeCapabilities ? COPY.declaredLoadError : COPY.declaredLoadErrorScopeReadOnly, retry: scopeCopy.retry }} />
  ) : null;

  const managedSystemField = showManagedSystem ? (
    <div className="flex flex-col gap-2">
      <Label htmlFor="permission-request-managed-system">
        {managedSystemOptional ? COPY.managedSystem : COPY.managedSystemRequired}
      </Label>
      {managedSystems.isLoading ? (
        <Skeleton className="h-10 w-full" />
      ) : managedSystems.isError ? (
        <p className="text-sm text-text-danger">
          {mapUnknownError(managedSystems.error, { lang }).message}
        </p>
      ) : (
        <>
          {activeSystems.length === 0 && (
            <p className="text-sm text-text-muted">{COPY.noManagedSystems}</p>
          )}
          <Select
            value={managedSystemId}
            onValueChange={(next) => {
              if (permissionGroup && selection === null) {
                setSelection({ selected: capabilities, origin: origin ?? null });
              }
              setManagedSystemId(next);
              surface.clearError('system');
            }}
            disabled={mutation.isPending}
          >
            <SelectTrigger
              id="permission-request-managed-system"
              aria-label={COPY.managedSystem}
              aria-invalid={Boolean(systemError)}
              aria-describedby={
                systemError ? 'permission-request-managed-system-error' : undefined
              }
            >
              <SelectValue placeholder={COPY.managedSystemPlaceholder} />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {managedSystemOptional && (
                  <SelectItem value={WORKSPACE_WIDE}>{COPY.workspaceWide}</SelectItem>
                )}
                {activeSystems.map((ms) => (
                  <SelectItem key={ms.id} value={ms.id}>
                    {systemLabels.get(ms.id) ?? ms.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {Boolean(systemError) && (
            <p
              id="permission-request-managed-system-error"
              role="alert"
              className="text-xs text-text-danger"
            >
              {systemError}
            </p>
          )}
        </>
      )}
    </div>
  ) : null;

  const reasonField = (
    <div className="flex flex-col gap-2">
      <Label htmlFor="permission-request-reason">{COPY.reasonRequired}</Label>
      <Textarea
        ref={reasonRef}
        id="permission-request-reason"
        maxLength={REASON_MAX}
        value={reason}
        disabled={mutation.isPending}
        aria-invalid={Boolean(reasonError)}
        aria-describedby={reasonError ? 'permission-request-reason-error' : undefined}
        onChange={(event) => {
          setReason(event.target.value);
          surface.clearError('reason');
        }}
      />
      {Boolean(reasonError) && (
        <p
          id="permission-request-reason-error"
          role="alert"
          className="text-xs text-text-danger"
        >
          {reasonError}
        </p>
      )}
    </div>
  );

  const findingRoleNote = showFindingRoleNote ? (
    <p id="permission-request-finding-role-note" className="text-sm text-text-secondary">
      {COPY.findingRoleRequired}
    </p>
  ) : null;

  const summary = isScope ? null : (
    <>
      {capabilities.length === 0 ? (
        <p className="text-xs text-text-secondary">{SELECTION_COPY.none}</p>
      ) : (
        <div className="flex max-h-60 shrink-0 flex-wrap gap-2 overflow-y-auto p-1" role="group" aria-label={SELECTION_COPY.selectedCount(capabilities.length)}>
          {capabilities.map(capability => {
            const label = getCapabilityDisplayLabel(capability, declared, lang);
            return (
              <Button
                key={capability}
                type="button"
                variant="secondary"
                size="sm"
                wrapText
                spacing="compact"
                padding="compact"
                className="max-w-full"
                aria-label={SELECTION_COPY.removeSelection(label)}
                disabled={mutation.isPending}
                onClick={event => {
                  const button = event.currentTarget;
                  if (event.detail === 0 && button.ownerDocument.activeElement === button) {
                    const adjacent = button.nextElementSibling ?? button.previousElementSibling;
                    // With no capability selected, Managed System is also removed and the reason remains.
                    (adjacent instanceof HTMLButtonElement ? adjacent : reasonRef.current)?.focus();
                  }
                  onManualCapabilityChange(capabilities.filter(selected => selected !== capability));
                }}
              >
                <span className="min-w-0 wrap-anywhere">{label}</span>
                <X className="size-3 shrink-0 text-text-muted" aria-hidden />
              </Button>
            );
          })}
        </div>
      )}
      {managedSystemField}
      {reasonField}
      {findingRoleNote}
      {overLimit && <p id={limitMessageId} role="alert" className="text-xs text-text-danger">{COPY.batchLimit(PERMISSION_BATCH_MAX_ITEMS)}</p>}
      {batchError ? <p role="alert" className="text-xs text-text-danger">{getCapabilityDisplayLabel(batchError.capability, declared, lang)}: {batchError.message}</p> : null}
    </>
  );

  const actions = (
    <>
      {submitError && <p role="alert" className="basis-full text-xs text-text-danger">{submitError}</p>}
      <FormSurfaceSubmit {...surface.submitProps}
        variant="primary" size="sm"
        aria-describedby={showFindingRoleNote ? 'permission-request-finding-role-note' : undefined}
      >
        {COPY.submit}
      </FormSurfaceSubmit>
    </>
  );

  return (
    <>
      <form {...surface.formProps} ref={attachForm} aria-labelledby={labelledBy}>
        <FormLayout header={header} actions={actions} summary={summary}>
          {isScope ? <>{declaredNotice}{scopeCapabilityField}{scopeFields}{reasonField}</> : capabilityField}
        </FormLayout>
      </form>
      {surface.confirmation}
    </>
  );
}

function MyRequests({ id, labelledBy, hidden }: { id: string; labelledBy: string; hidden: boolean }): React.ReactElement {
  const { notifyError, notifySuccess, lang = 'ko' } = useHostSeam();
  const isSessionCurrent = captureApiSession();
  const COPY = PERMISSION_REQUESTS_PAGE_TEXT[lang];
  const homeCopy = HOME_PERMISSION_TEXT[lang];
  const columnCopy = REQUEST_ACCESS_DIALOG_TEXT[lang];
  const groupCopy = PERMISSION_GROUP_TEXT[lang];
  const resolveReturn = useHostPermissionRequestReturn();
  const declared = useDeclaredCapabilities();
  const queryClient = useQueryClient();
  const managedSystems = useManagedSystemsQuery();
  const list = useMyRequestsQuery();
  // The newest few refused rows read their reviewer reason up front; older ones reveal it on demand (one small read per row).
  const refusedEager = new Set((list.data?.requests ?? []).filter(row => row.status === 'rejected').slice(0, REFUSAL_REASON_ROWS).map(row => row.id));
  const [confirmingId, setConfirmingId] = React.useState<string | null>(null);
  // Where focus goes after the next commit: the confirm's 취소, a row's 요청 철회, the row, or the panel if the row is gone.
  const [focusTarget, setFocusTarget] = React.useState<
    { kind: 'cancel' } | { kind: 'withdraw' | 'row'; id: string } | null
  >(null);
  const panelRef = React.useRef<HTMLElement>(null);
  const rowRefs = React.useRef(new Map<string, HTMLTableRowElement>());
  const withdrawRefs = React.useRef(new Map<string, HTMLButtonElement>());
  const cancelRef = React.useRef<HTMLButtonElement>(null);

  React.useEffect(() => {
    if (focusTarget === null) return;
    setFocusTarget(null);
    if (focusTarget.kind === 'cancel') cancelRef.current?.focus();
    else {
      const map = focusTarget.kind === 'row' ? rowRefs.current : withdrawRefs.current;
      (map.get(focusTarget.id) ?? panelRef.current)?.focus();
    }
  }, [focusTarget]);

  const closeConfirm = (id: string) => {
    setConfirmingId(null);
    setFocusTarget({ kind: 'withdraw', id });
  };

  const refetch = () => queryClient.invalidateQueries({ queryKey: permissionRequestsMineKey });
  const withdraw = useMutation({
    retry: false,
    mutationFn: (row: MinePermissionRequestRow) =>
      withdrawPermissionRequest(row.id, { expected_revision: row.revision }, mintIdempotencyKey()),
    onSuccess: async (_data, row) => {
      notifySuccess(homeCopy.withdrawn);
      await refetch();
      setConfirmingId(null);
      setFocusTarget({ kind: 'row', id: row.id });
    },
    onError: async (error, row) => {
      // Once the session is over the host shows the expiry state, not an error. A 401 alone does not end it (#4342).
      if (error instanceof ApiError && error.status === 401 && !isSessionCurrent()) {
        setConfirmingId(null);
        return;
      }
      notifyError(
        error instanceof ApiError && error.code === 'conflict.stale_write'
          ? COPY.staleWrite
          : mapHostedError(error, { lang }).message,
      );
      await refetch();
      closeConfirm(row.id);
    },
  });

  // Holds the open confirm in either language, so the columns stay still when it opens.
  const actionWidth = lang === 'en' ? 'w-40' : 'w-28';
  const systemName = (id: string | null): string => {
    if (id === null) return COPY.scopeAll;
    return managedSystems.data?.items.find((ms) => ms.id === id)?.name ?? COPY.unknownManagedSystem;
  };

  return (
    <section ref={panelRef} id={id} role="tabpanel" aria-labelledby={labelledBy} tabIndex={0} hidden={hidden}>
      <Card className="relative overflow-x-auto">
        {list.isPending ? (
          <output className="flex flex-col gap-2 p-4" aria-label={homeCopy.loading}>
            {SKELETON_KEYS.map((k) => (
              <Skeleton key={k} className="h-9 w-full" />
            ))}
          </output>
        ) : list.isError ? (
          <ListStateMessage
            variant="error"
            title={homeCopy.loadError}
            action={{ label: homeCopy.retry, onClick: () => void list.refetch() }}
          />
        ) : list.data.requests.length === 0 ? (
          <ListStateMessage variant="empty" title={COPY.empty} />
        ) : (
          // A reason can run over many lines, so every cell starts at the top of its row.
          <div className="[&_td]:align-top [&_tr:focus-visible]:-outline-offset-2">
            <Table>
              <TableCaption srOnly>{homeCopy.title}</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">{columnCopy.status}</TableHead>
                  <TableHead scope="col">{columnCopy.requestedPermission}</TableHead>
                  <TableHead scope="col">{columnCopy.requestedScope}</TableHead>
                  <TableHead scope="col">{columnCopy.requestedAt}</TableHead>
                  <TableHead scope="col" className="w-full">{columnCopy.reason}</TableHead>
                  <TableHead scope="col"><span className="sr-only">{COPY.rowActions}</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[...list.data.requests].sort((a, b) => requestOrder(a) - requestOrder(b)).map((row) => {
                  const returnAction = row.status === 'approved' ? resolveReturn?.(row.return_route_intent) : null;
                  const capability = getCapabilityDisplayLabel(row.requested_capability, declared, lang);
                  const scopeTarget = requestedScopeTargetLabel(row, lang);
                  // An older request can be for one item. The server names no item here, so the row says how much was asked for.
                  const oneItem = Boolean(row.requested_object_id);
                  const system = scopeTarget ?? [oneItem && row.requested_managed_system_id === null ? null : systemName(row.requested_managed_system_id), oneItem ? columnCopy.oneItem : null].filter(Boolean).join(' · ');
                  // A Site can carry requests for several capabilities; Site read keeps the short name.
                  const rowLabel = scopeTarget !== null && row.requested_capability === 'scope.read' ? scopeTarget : `${capability} · ${system}`;
                  return <TableRow
                    key={row.id}
                    ref={(el) => {
                      if (el) rowRefs.current.set(row.id, el);
                      else rowRefs.current.delete(row.id);
                    }}
                    tabIndex={-1}
                  >
                    <TableCell><div className="w-max pt-px"><PermissionRequestStatusBadge status={row.status} /></div></TableCell>
                    <TableCell><div className="w-max max-w-48 py-1 font-medium">{capability}</div></TableCell>
                    <TableCell><div className="w-max max-w-48 py-1 text-text-secondary">{system}</div></TableCell>
                    <TableCell><div className="whitespace-nowrap py-1 text-text-secondary"><FeatureTimestamp at={row.created_at} notation="list" /></div></TableCell>
                    <TableCell>
                      <div className="flex min-w-64 max-w-prose flex-col gap-1 py-1">
                        <p className="whitespace-pre-wrap">{row.reason}</p>
                        {row.permission_group ? <p className="text-xs text-text-secondary">{groupCopy.origin(row.permission_group.name)}</p> : null}
                        {row.status === 'needs_more_info' && <MoreInfoNote id={row.id} batch={Boolean(row.batch_id)} />}
                        {row.batch_id && row.status === 'needs_more_info' ? <BatchMoreInfo batchId={row.batch_id} rowId={row.id} /> : null}
                        {row.status === 'rejected' && <RefusalNote id={row.id} eager={refusedEager.has(row.id)} label={rowLabel} />}
                      </div>
                    </TableCell>
                    <TableCell>
                      {returnAction ? (
                        <div className="ml-auto w-max max-w-64 py-1" data-row-actions="">
                          <PermissionReturnButton label={homeCopy.returnToScreen} selectionNotice={returnAction.selectionNotice} onClick={returnAction.navigate} />
                        </div>
                      ) : null}
                      {OPEN_PERMISSION_REQUEST_STATUSES.has(row.status) &&
                        (confirmingId === row.id ? (
                          // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- Escape bubbles from the confirm buttons inside; the wrapper is not itself interactive
                          <div
                            className={cn('ml-auto flex flex-wrap items-center justify-end gap-2 py-1', actionWidth)}
                            data-row-actions=""
                            onKeyDown={(event) => {
                              if (event.key !== 'Escape' || withdraw.isPending) return;
                              event.stopPropagation();
                              closeConfirm(row.id);
                            }}
                          >
                            <span className="w-full text-right">{homeCopy.withdrawConfirm}</span>
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={withdraw.isPending}
                              onClick={() => withdraw.mutate(row)}
                            >
                              {COPY.confirmWithdraw}
                            </Button>
                            <Button
                              ref={cancelRef}
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={withdraw.isPending}
                              onClick={() => closeConfirm(row.id)}
                            >
                              {homeCopy.cancel}
                            </Button>
                          </div>
                        ) : (
                          <div className={cn('ml-auto flex justify-end py-1', actionWidth)} data-row-actions="">
                            <Button
                              ref={(el) => {
                                if (el) withdrawRefs.current.set(row.id, el);
                                else withdrawRefs.current.delete(row.id);
                              }}
                              type="button"
                              variant="secondary"
                              size="sm"
                              aria-label={`${homeCopy.withdraw}: ${rowLabel}`}
                              onClick={() => {
                                setConfirmingId(row.id);
                                setFocusTarget({ kind: 'cancel' });
                              }}
                            >
                              {homeCopy.withdraw}
                            </Button>
                          </div>
                        ))}
                    </TableCell>
                  </TableRow>;
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>
    </section>
  );
}

function BatchMoreInfo({ batchId, rowId }: { batchId: string; rowId: string }) {
  const [note, setNote] = React.useState('');
  const client = useQueryClient();
  const { notifySuccess, lang = 'ko' } = useHostSeam();
  const homeCopy = HOME_PERMISSION_TEXT[lang];
  const groupCopy = PERMISSION_GROUP_TEXT[lang];
  const membership = useQuery({ queryKey: [...permissionRequestsMineKey, { status: 'open' }], queryFn: ({ signal }) => fetchPermissionRequestsMine({ signal }), retry: false });
  const rows = (membership.data?.requests ?? []).filter(row => row.batch_id === batchId && row.status === 'needs_more_info');
  const ready = !membership.isFetching && !membership.isError && rows.some(row => row.id === rowId);
  const { key } = useIdempotencyKey(JSON.stringify({ batchId, rows: rows.map(row => [row.id, row.revision]), note }));
  const mutation = useMutation({ mutationFn: () => submitMoreInfoPermissionRequestBatch(batchId, { note: note.trim(), expected_revisions: Object.fromEntries(rows.map(row => [row.id, row.revision])) }, key), onSuccess: async () => { setNote(''); notifySuccess(groupCopy.answered); await client.invalidateQueries({ queryKey: permissionRequestsMineKey }); await client.invalidateQueries({ queryKey: ['permission-requests'] }); }, onError: async error => { if (error instanceof ApiError && error.code === 'conflict.stale_write') await client.invalidateQueries({ queryKey: permissionRequestsMineKey }); } });
  return <div className="flex flex-col gap-2"><Label htmlFor={`batch-answer-${rowId}`}>{groupCopy.answer}</Label><Textarea id={`batch-answer-${rowId}`} value={note} maxLength={REASON_MAX} disabled={mutation.isPending} onChange={event => setNote(event.target.value)} /><Button type="button" disabled={mutation.isPending || !note.trim() || !ready} onClick={() => { if (ready) mutation.mutate(); }}>{groupCopy.batchAnswer}</Button>{membership.isError ? <p role="alert">{homeCopy.loadError}<Button type="button" onClick={() => void membership.refetch()}>{homeCopy.retry}</Button></p> : null}{mutation.isError ? <p role="alert">{mapHostedError(mutation.error, { lang }).message}</p> : null}</div>;
}

// The latest admin question comes from the owner detail, fetched only for a row that asks for more information.
// While it loads or if it fails, the row shows the hint alone.
/**
 * How a refused request ended, read from the owner detail. A rejection shows the reviewer's reason; an explicit deny keeps its reason
 * private and says so (the operator's record). The newest few rows read it up front; older ones reveal it on demand so a long history
 * costs no extra reads, and a failed read can be retried.
 */
function RefusalNote({ id, eager, label }: { id: string; eager: boolean; label: string }): React.ReactElement | null {
  const lang = useHostLang();
  const COPY = PERMISSION_REQUESTS_PAGE_TEXT[lang];
  const [revealed, setRevealed] = React.useState(false);
  const detail = useQuery({
    queryKey: permissionRequestOwnerDetailKey(id),
    queryFn: ({ signal }) => fetchPermissionRequestOwnerDetail(id, signal),
    enabled: eager || revealed,
    retry: false,
    behavior: withdrawOnRefusal<Awaited<ReturnType<typeof fetchPermissionRequestOwnerDetail>>>(),
  });
  if (!eager && !revealed) {
    return <div className="pt-1" data-row-actions=""><Button type="button" variant="secondary" size="sm" aria-label={`${COPY.refusalReasonShow}: ${label}`} onClick={() => setRevealed(true)}>{COPY.refusalReasonShow}</Button></div>;
  }
  if (detail.isError) {
    return <div className="flex flex-wrap items-center gap-2 pt-1" data-row-actions="">
      <span className="text-sm text-text-primary">{COPY.refusalReasonFailed}</span>
      <Button type="button" variant="secondary" size="sm" aria-label={`${COPY.refusalReasonRetry}: ${label}`} onClick={() => void detail.refetch()}>{COPY.refusalReasonRetry}</Button>
    </div>;
  }
  if (!detail.isSuccess) return <p className="text-xs text-text-muted">{COPY.refusalReasonLoading}</p>;
  const decision = detail.data.latest_admin_decision;
  if (decision?.outcome === 'denied') return <p className="text-sm text-text-primary">{COPY.refusalDenied}</p>;
  return <p className="text-sm text-text-primary">{decision?.reason ? `${COPY.refusalReason}: ${decision.reason}` : COPY.refusalNoReason}</p>;
}

function MoreInfoNote({ id, batch }: { id: string; batch: boolean }): React.ReactElement | null {
  const lang = useHostLang();
  const COPY = PERMISSION_REQUESTS_PAGE_TEXT[lang];
  const detail = useQuery({
    queryKey: permissionRequestOwnerDetailKey(id),
    queryFn: ({ signal }) => fetchPermissionRequestOwnerDetail(id, signal),
    retry: false,
    behavior: withdrawOnRefusal<Awaited<ReturnType<typeof fetchPermissionRequestOwnerDetail>>>(),
  });
  const question = detail.data?.latest_admin_question?.note;
  // A batch is answered in the field below, so only a single request needs the hint.
  if (question === undefined && batch) return null;
  return (
    <Callout tone="amber" size="compact" icon={<MessageCircleQuestion className="size-4" aria-hidden />}>
      {question !== undefined && <span className="block whitespace-pre-wrap text-sm text-text-primary">{COPY.adminQuestion}: {question}</span>}
      {!batch && <span className="block">{COPY.moreInfoHint}</span>}
    </Callout>
  );
}
