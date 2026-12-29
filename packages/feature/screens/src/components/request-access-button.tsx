import { isApiPathId } from '../lib/api/path';
import { captureApiSession } from '../lib/api/client';
import { fetchPermissionRequestOwnerDetail, permissionRequestOwnerDetailKey } from '../lib/api/permission-requests';
import { withdrawOnRefusal } from '../lib/query/refused-read';
// Slice 1 #5: functional Request access button.
//
// Generates a stable `Idempotency-Key` per logical intent — the key is
// memoized against `(capability, managedSystemId, attempt)` so a
// double-click, an in-flight React Query retry, or a Cmd-R after a stalled
// response sends the SAME key. The key is rotated to a new UUIDv4 only when
// a previous submission succeeded (FO ADR-0015:71-90: one key = one intent).
// On success or known-409 conflict the gate's permission-check query and
// the open-requests list query are invalidated so the UI re-renders without
// a manual reload. Other 4xx render an inline error message.
//
// Per AGENTS.md:69 the frontend never enforces backend permissions — this
// component only reacts to server responses.

import { Loader2 } from 'lucide-react';
import {
  Button,
  Callout,
  DatePicker,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Label,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  useFormSurface,
  useImeEnterGuard,
  type PermissionBlockedPanelProps,
} from '@ap/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { mapUnknownError } from '../lib/api/errorMapper';
import { mintIdempotencyKey } from '../lib/api/idempotency';
import {
  type CreatePermissionRequestBody,
  type CreatePermissionRequestSuccess,
  createPermissionRequest,
  fetchPermissionRequestsMine,
  permissionRequestsMineAllKey,
  permissionRequestsMineKey,

} from '../lib/api/permission-requests';
import { permissionRequestProgress } from '../lib/api/permission-request-progress';
import { permissionScopeCandidatesKey, usePermissionScopeCandidates } from '../lib/api/permission-scope-candidates';
import { ApiError } from '../lib/api/types';
import { FeatureTimestamp } from './FeatureTimestamp';
import {
  PermissionScopeCandidatesStatus,
  PermissionScopeTargetFields,
  evaluateScopeCandidates,
  evaluateScopeTarget,
} from './PermissionScopeTargetFields';
import { permissionCardExitAction } from './permission-card-actions';
import { PERMISSION_REQUEST_FLOW_COPY, PERMISSION_REQUESTS_PAGE_TEXT, REQUEST_ACCESS_DIALOG_TEXT } from '../lib/copy/permission-requests';
import { getCapabilityDisplayLabel } from '../lib/copy/capabilities';
import { GRANT_DATE_MESSAGES } from '../lib/copy/permission-grants';
import {
  GRANT_SCOPE_TEXT,
  type PermissionScopeTargetKind,
  formatPermissionScopeTarget,
  scopeTargetLabelOf,
} from '../lib/copy/permission-scope';
import { HostLink, useFollowHostHref, useHostPermissionLinks, useHostSeam, type HostSeam } from '../lib/host/host-seam';
import { HostHrefLink } from './HostHrefLink';
import { useManagedSystemNames } from '../lib/cross-system/useManagedSystemNames';
import { permissionCheckQueryKey } from '../lib/cross-system/usePermissionCheckBridge';
import { draftRecord, draftString, useFormDraftAcrossExpiry } from '../lib/session-draft/useFormDraftAcrossExpiry';
import { permissionRequestStatusText } from '../lib/copy/enum-labels';

/** A blocked Site or 공정 (ADR-0154 decision 6). A Site target lets the user pick the scope kind. */
export type RequestAccessScopeTarget =
  | { kind: 'site'; site: string }
  | { kind: 'site_room'; site: string; room: string };

export type RequestAccessButtonProps = RequestAccessButtonCommonProps &
  (
    | { capability: string; managedSystemId?: string; scopeTarget?: undefined }
    | { scopeTarget: RequestAccessScopeTarget; capability?: undefined; managedSystemId?: undefined }
  );

interface RequestAccessButtonCommonProps {
  returnRouteIntent: string;
  /** Opt in to the request and exit slots when rendering a blocked card. */
  layout?: PermissionBlockedPanelProps['layout'];
  /** Open the exact target in this dialog and lock any Site or room fields. */
  exactScopeTarget?: boolean;
  onRequestSubmitted?: () => void;
  /** Uses a caller-owned trigger while this component retains the request dialog and flow. */
  renderTrigger?: (open: () => void, panel?: Partial<PermissionBlockedPanelProps>) => ReactNode;
  /** The exact target's open-request state, when supplied by the permission check. */
  pending?: boolean;
  /** Live eligibility of the checked denial that owns this request flow. */
  requestEligibility?: 'available' | 'pending' | 'in-review' | 'error' | 'unavailable' | undefined;
  /**
   * Controlled mode (the platform's blocked-place request slot, ADR-0154 decision 6): the caller owns the open state and
   * its own trigger, so no trigger and no wrapper are drawn. Absent = the component owns `open`.
   */
  open?: boolean;
  /** Observe dialog open changes or handle them in controlled mode. */
  onOpenChange?: (open: boolean) => void;
  /** Set after a settled allow so an open dialog closes and refreshes its source. */
  onAccessGranted?: () => void;
}

const SCOPE_CAPABILITY = 'scope.read';

/** What one submit posted, captured when the POST starts. */
interface PermissionRequestSubmission {
  body: CreatePermissionRequestBody;
  idempotencyKey: string;
}

/** The user's own requests (내 활동 › 권한 요청); the duplicate message points there. */
const REQUEST_STATUS_ROUTE = '/permission-requests';

const RECOVERABLE_CONFLICT_CODES = new Set([
  'conflict.capability_already_granted',
  'conflict.permission_request_duplicate',
]);

export function RequestAccessButton(props: RequestAccessButtonProps) {
  const { permissionRequestHref } = useHostPermissionLinks();
  const { useAccessRequestState } = useHostSeam();
  if (permissionRequestHref && useAccessRequestState && props.layout === 'card' && props.renderTrigger && props.capability &&
      props.open === undefined && !props.onRequestSubmitted && !props.exactScopeTarget) {
    return <RequestAccessLink key={JSON.stringify([props.capability, props.managedSystemId, props.returnRouteIntent])} {...props} capability={props.capability} renderTrigger={props.renderTrigger} useAccessRequestState={useAccessRequestState} />;
  }
  return <RequestAccessDialog {...props} />;
}

function useOpenRequest(capability: string, managedSystemId: string | undefined, { enabled, pending }: { enabled: boolean; pending?: boolean | undefined }) {
  const open = useQuery({
    queryKey: permissionRequestsMineKey,
    queryFn: ({ signal }) => fetchPermissionRequestsMine({ signal }),
    enabled: enabled && pending === undefined,
    retry: false,
  });
  const hasPending = pending ?? (open.isSuccess && permissionRequestProgress(open.data.requests, capability, managedSystemId) === 'pending');
  const statusKnown = pending !== undefined || (open.isSuccess && !open.isFetching);
  return { open, hasPending, statusKnown };
}

function RequestAccessLink({ capability, managedSystemId, pending, requestEligibility, renderTrigger, useAccessRequestState }: RequestAccessButtonCommonProps & {
  capability: string;
  managedSystemId?: string;
  renderTrigger: NonNullable<RequestAccessButtonCommonProps['renderTrigger']>;
  useAccessRequestState: NonNullable<HostSeam['useAccessRequestState']>;
}) {
  const { lang = 'ko' } = useHostSeam();
  const { permissionRequestHref, permissionHomeHref } = useHostPermissionLinks();
  const container = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();
  const canRequest = requestEligibility === undefined || requestEligibility === 'available';
  const mine = useQuery({
    queryKey: permissionRequestsMineAllKey,
    queryFn: ({ signal }) => fetchPermissionRequestsMine({ status: 'all', signal }),
    enabled: canRequest && pending !== true,
    retry: false,
  });
  const { open, hasPending, statusKnown } = useOpenRequest(capability, managedSystemId, { enabled: canRequest, pending });
  const names = useManagedSystemNames({ enabled: managedSystemId !== undefined });
  const system = managedSystemId ? names.get(managedSystemId) : undefined;
  const progress = permissionRequestProgress(
    mine.isSuccess ? mine.data.requests : [], capability, managedSystemId, { pending: hasPending },
  );
  const waiting = (!statusKnown && open.isFetching) || (mine.isFetching && !mine.isSuccess);
  const failed = !statusKnown || mine.isError;
  const read = waiting ? 'checking' : failed ? 'error' : undefined;
  const statusHref = hasPending ? permissionRequestHref?.({}) ?? null : null;
  const requestHref = !canRequest || hasPending || read !== undefined ? undefined : permissionRequestHref?.({
    capability,
    ...(managedSystemId !== undefined ? { managedSystemId } : {}),
  }) ?? null;
  const retry = () => {
    if (!statusKnown) {
      if (open.isFetching) void qc.cancelQueries({ queryKey: permissionRequestsMineKey, exact: true });
      void open.refetch();
    }
    if (mine.isError || (mine.isFetching && !mine.isSuccess)) {
      if (mine.isFetching) void qc.cancelQueries({ queryKey: permissionRequestsMineAllKey, exact: true });
      void mine.refetch();
    }
  };
  const request = useAccessRequestState({
    pending: hasPending,
    statusHref,
    ...(requestHref !== undefined ? { requestHref } : {}),
    ...(read !== undefined ? { read, retry } : {}),
    approvedPartial: progress === 'approved-partial',
  }, { lang, kind: 'link', container });
  const { href } = request;
  const missing = { permission: getCapabilityDisplayLabel(capability, [], lang), ...(system ? { system } : {}) };
  const follow = useFollowHostHref();
  const followLink = () => { if (href && !follow(href)) window.location.assign(href); };
  let action: ReactNode = null;
  if (request.checking) {
    action = <Button type="button" size="sm" variant="primary" {...request.focusProps} {...request.busyProps}>
      <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden />{request.label}
    </Button>;
  } else if (request.phase === 'error') {
    action = <>
      <span role="alert">{request.readMessage}</span>
      {request.showRetry && <Button type="button" variant="secondary" size="sm" {...request.focusProps} {...request.retryProps}>{request.retryLabel}</Button>}
    </>;
  } else if (href) {
    action = <Button asChild size="sm" variant={hasPending ? 'secondary' : 'primary'}>
      <HostHrefLink href={href} {...request.focusProps}>{request.label}</HostHrefLink>
    </Button>;
  }
  return <div ref={container} className="contents">{renderTrigger(followLink, {
    lang,
    requestStatus: request.requestStatus,
    missing,
    ...(request.checking && request.readMessage !== undefined ? { description: request.readMessage, announceBody: true } : {}),
    requestAction: action,
    exitAction: permissionCardExitAction(permissionHomeHref, lang),
  })}</div>;
}

function RequestAccessDialog(props: RequestAccessButtonProps) {
  const ime = useImeEnterGuard();
  const qc = useQueryClient();
  const [ownOpen, setOwnOpen] = useState(false);
  // A recoverable conflict keeps the dialog open and says why: the message, and whether it is the duplicate (links to the status page).
  const [conflict, setConflict] = useState<{ message: string; duplicate: boolean } | null>(null);
  const controlled = props.open !== undefined;
  const card = !controlled && props.layout === 'card' && props.renderTrigger !== undefined;
  const cardHost = useRef<HTMLDivElement>(null);
  const receiptConfirm = useRef<HTMLButtonElement>(null);
  const open = controlled ? props.open === true : ownOpen;
  const setOpen = (next: boolean) => {
    setConflict(null);
    if (!controlled) setOwnOpen(next);
    props.onOpenChange?.(next);
  };
  const [reason, setReason] = useState('');
  const [expiration, setExpiration] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { canLink, lang = 'ko' } = useHostSeam();
  const copy = PERMISSION_REQUEST_FLOW_COPY[lang];
  const dialogCopy = REQUEST_ACCESS_DIALOG_TEXT[lang];
  const pageCopy = PERMISSION_REQUESTS_PAGE_TEXT[lang];
  const scopeCopy = GRANT_SCOPE_TEXT[lang];
  const tracksEligibility = props.requestEligibility !== undefined;
  const holdId = useId();
  const holdReason = {
    available: undefined,
    pending: copy.checkingEligibility,
    'in-review': copy.pendingExplanation,
    error: copy.eligibilityCheckError,
    unavailable: copy.requestUnavailable,
  }[props.requestEligibility ?? 'available'];
  const { permissionHomeHref } = useHostPermissionLinks();
  const scopeTarget = props.scopeTarget;
  const capability = scopeTarget ? SCOPE_CAPABILITY : props.capability;
  const needsOpenRequest = card && scopeTarget === undefined && props.pending === undefined;
  const { open: openRequests, hasPending, statusKnown } = useOpenRequest(capability, props.managedSystemId, {
    enabled: needsOpenRequest && (open || holdReason === undefined),
    pending: props.pending,
  });
  const initialScopeKind: PermissionScopeTargetKind | '' =
    scopeTarget?.kind === 'site_room' ? 'site_room' : '';
  const initialScopeRoom = scopeTarget?.kind === 'site_room' ? scopeTarget.room : '';
  const [draftScopeKind, setScopeKind] = useState<PermissionScopeTargetKind | ''>(initialScopeKind);
  const [draftScopeRoom, setScopeRoom] = useState(initialScopeRoom);
  const exactTarget = props.exactScopeTarget ? scopeTarget : undefined;
  const scopeKind = exactTarget?.kind ?? draftScopeKind;
  const scopeRoom = exactTarget ? initialScopeRoom : draftScopeRoom;
  const scopeTargetLabel =
    scopeTarget && scopeKind !== ''
      ? formatPermissionScopeTarget(scopeKind, scopeTarget.site, scopeRoom, lang)
      : null;
  const [submitted, setSubmitted] = useState<string | null>(null);
  const receipt = useQuery({
    queryKey: permissionRequestOwnerDetailKey(submitted ?? ''),
    queryFn: ({ signal }) => fetchPermissionRequestOwnerDetail(submitted ?? '', signal),
    enabled: open && isApiPathId(submitted),
    retry: false,
    behavior: withdrawOnRefusal<Awaited<ReturnType<typeof fetchPermissionRequestOwnerDetail>>>(),
  });
  const receiptDetail = receipt.data;
  const submittedScopeLabel = receiptDetail ? scopeTargetLabelOf({
    scope_kind: receiptDetail.requested_scope_kind,
    scope_site: receiptDetail.requested_scope_site,
    scope_room: receiptDetail.requested_scope_room,
  }, lang) : null;
  // Bumping `attempt` rotates the memoized Idempotency-Key, which we do
  // only after a successful submit (a new logical intent). Concurrent
  // clicks / TanStack Query retries within one intent share the same key.
  const [attempt, setAttempt] = useState(0);

  // Scope summary shows the Managed System name; the raw UUID is only a
  // fallback while the name is unresolved (#1170). Fetched when the dialog
  // opens so a blocked panel mount costs no extra request.
  const managedSystemNames = useManagedSystemNames({ enabled: open && !scopeTarget });
  const receiptSystemId = receiptDetail?.requested_managed_system_id;
  const receiptSystemName = receiptSystemId ? managedSystemNames.get(receiptSystemId) : undefined;
  const managedSystemName = props.managedSystemId
    ? managedSystemNames.get(props.managedSystemId)
    : undefined;

  // Kept across a session expiry (#1887) while the form is open: the typed reason, the chosen expiration and scope choice, per requested permission.
  const { discard: discardDraft } = useFormDraftAcrossExpiry({
    key: scopeTarget
      ? `permission-request:scope:${scopeTarget.site}:${scopeTarget.kind === 'site_room' ? scopeTarget.room : ''}`
      : `permission-request:${capability}:${props.managedSystemId ?? '*'}`,
    active: open,
    read: () =>
      open && submitted === null && (reason !== '' || expiration !== '')
        ? { reason, expiration, scopeKind, scopeRoom }
        : null,
    parse: (value) => {
      const record = draftRecord(value);
      const restoredReason = record === null ? null : draftString(record, 'reason');
      if (record === null || restoredReason === null) return null;
      const kind = draftString(record, 'scopeKind');
      const restoredKind: PermissionScopeTargetKind | null = kind === 'site' || kind === 'site_room' ? kind : null;
      return {
        reason: restoredReason,
        expiration: draftString(record, 'expiration') ?? '',
        scopeKind: restoredKind,
        scopeRoom: draftString(record, 'scopeRoom') ?? '',
      };
    },
    restore: (draft) => {
      setReason(draft.reason);
      setExpiration(draft.expiration);
      if (scopeTarget && !exactTarget && draft.scopeKind !== null) {
        setScopeKind(draft.scopeKind);
        setScopeRoom(draft.scopeRoom);
      }
    },
  });
  const closeDialog = () => {
    discardDraft();
    setOpen(false);
  };
  const dirty = submitted === null && (
    reason.trim().length > 0 ||
    expiration !== '' ||
    (!exactTarget && (draftScopeKind !== initialScopeKind || draftScopeRoom !== initialScopeRoom))
  );
  const surface = useFormSurface({
    values: { reason, expiration, draftScopeKind, draftScopeRoom },
    dirty,
    active: open || dirty,
    modal: true,
    leaves: 'path',
    onSubmit: () => {},
    onRouteDiscard: () => {
      setReason('');
      setExpiration('');
      closeDialog();
    },
  });
  const accessGranted = props.onAccessGranted !== undefined;
  const handleAccessGranted = useEffectEvent(() => {
    closeDialog();
    props.onAccessGranted?.();
  });
  useEffect(() => {
    if (open && accessGranted) handleAccessGranted();
  }, [open, accessGranted]);

  // The dep list here is an *intent key*, not a value dependency: one
  // Idempotency-Key per logical intent (FO ADR-0015:71-90). Narrowing it to what the
  // callback reads would stop rotating the key when the intent changes, and
  // widening it would rotate mid-intent — either way server-side idempotency
  // reconciliation breaks. The suppression must stay a single line to register.
  const idempotencyKey = useMemo(
    () => mintIdempotencyKey(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the dep list is the intent key (FO ADR-0015:71-90), see above
    [capability, props.managedSystemId, scopeTarget?.site, scopeKind, scopeRoom, attempt],
  );

  // A Site·공정 request refreshes the candidate read (its coverage); a capability request refreshes its check.
  const invalidateCheck = () =>
    scopeTarget
      ? qc.invalidateQueries({ queryKey: permissionScopeCandidatesKey })
      : qc.invalidateQueries({
          queryKey: permissionCheckQueryKey({
            capability,
            ...(props.managedSystemId !== undefined
              ? { managedSystemId: props.managedSystemId }
              : {}),
          }),
        });

  const mutation = useMutation<CreatePermissionRequestSuccess, unknown, PermissionRequestSubmission, () => boolean>({
    // Disable React Query's silent retries on this mutation — server-side
    // idempotency reconciliation is the only retry path we honor, and the
    // user explicitly clicks again if they want a new attempt.
    retry: false,
    mutationFn: async ({ body, idempotencyKey: key }) => {
      return await createPermissionRequest(body, { idempotencyKey: key });
    },
    onMutate: () => captureApiSession(),
    onSuccess: (result, _submission, current) => {
      if (!current?.()) return;
      discardDraft();
      setErrorMessage(null);
      setConflict(null);
      surface.markSaved();
      setSubmitted(result.id);
      setAttempt((n) => n + 1);
      void invalidateCheck();
      void qc.invalidateQueries({ queryKey: permissionRequestsMineKey });
      props.onRequestSubmitted?.();
    },
    onError: (err) => {
      if (err instanceof ApiError && RECOVERABLE_CONFLICT_CODES.has(err.envelope.code)) {
        // "The world has moved on": refetch so the gate re-renders with the truth, and tell the user
        // why nothing was created (the dialog stays open).
        setErrorMessage(null);
        const duplicate = err.envelope.code === 'conflict.permission_request_duplicate';
        setConflict({
          message: duplicate
            ? pageCopy.duplicateInReview
            : mapUnknownError(err, { lang }).message,
          duplicate,
        });
        void Promise.all([
          invalidateCheck(),
          qc.invalidateQueries({ queryKey: permissionRequestsMineKey }),
        ]);
        return;
      }
      if (err instanceof ApiError) {
        setErrorMessage(mapUnknownError(err, { lang }).message);
        return;
      }
      setErrorMessage(mapUnknownError(err, { lang }).message);
    },
  });
  useLayoutEffect(() => {
    if (tracksEligibility && submitted) receiptConfirm.current?.focus();
  }, [tracksEligibility, submitted]);
  const needsScopeCandidates = Boolean(open && scopeTarget);
  const scopeCandidates = usePermissionScopeCandidates(SCOPE_CAPABILITY, needsScopeCandidates);
  const scopeTargetState = needsScopeCandidates && scopeKind !== '' && scopeTarget
    ? evaluateScopeTarget(
        scopeCandidates,
        { kind: scopeKind, site: scopeTarget.site, room: scopeKind === 'site_room' ? scopeRoom : '' },
        'request',
        { copy: scopeCopy, showSite: Boolean(exactTarget) || scopeKind !== 'site_room' },
      )
    : null;
  const scopeReadState = scopeTargetState ?? (needsScopeCandidates ? evaluateScopeCandidates(scopeCandidates, scopeCopy) : null);
  let scopeHoldReason: string | undefined;
  if (scopeReadState !== null && scopeReadState.kind !== 'ready') {
    if (scopeReadState.kind === 'missing-room' && !exactTarget && scopeRoom === '') {
      scopeHoldReason = undefined;
    } else if (scopeReadState.kind === 'missing-site' || scopeReadState.kind === 'missing-room') {
      scopeHoldReason = copy.requestUnavailable;
    } else if (scopeTargetState?.kind === 'no-rooms' && !scopeTargetState.showSite) {
      scopeHoldReason = scopeTargetState.sites.length > 0 ? copy.requestUnavailable : scopeCopy.noSites;
    } else {
      scopeHoldReason = scopeReadState.notice;
    }
  }
  const scopeStatusId = `${holdId}-scope-status`;
  const inlineScopeReadStatus = scopeReadState?.kind === 'loading' || scopeReadState?.kind === 'error'
    ? { kind: scopeReadState.kind, notice: scopeReadState.notice }
    : null;
  const actionHeld = holdReason !== undefined || (tracksEligibility && mutation.isPending);
  const holdDescription = holdReason === undefined ? undefined : holdId;
  const holdNotice = holdReason !== undefined ? <p id={holdId} role="status">{holdReason}</p> : null;
  const effectiveHoldReason = holdReason ?? scopeHoldReason;
  const submitHeld = effectiveHoldReason !== undefined || (tracksEligibility && mutation.isPending);
  let submitHoldDescription: string | undefined;
  if (holdReason !== undefined) {
    submitHoldDescription = holdId;
  } else if (inlineScopeReadStatus) {
    submitHoldDescription = scopeStatusId;
  } else if (effectiveHoldReason !== undefined) {
    submitHoldDescription = holdId;
  }
  const showBottomHoldNotice =
    effectiveHoldReason !== undefined && (holdReason !== undefined || !inlineScopeReadStatus);
  const submitHoldNotice = showBottomHoldNotice ? <p id={holdId} role="status">{effectiveHoldReason}</p> : null;
  let scopeFields: ReactNode = null;
  if (inlineScopeReadStatus) {
    scopeFields = (
      <PermissionScopeCandidatesStatus id={scopeStatusId} state={inlineScopeReadStatus}
        refetch={scopeCandidates.refetch} retry={scopeCopy.retry} />
    );
  } else if (scopeTargetState && !exactTarget && scopeKind === 'site_room') {
    scopeFields = (
      <PermissionScopeTargetFields target={scopeTargetState}
        idPrefix="permission-request-scope"
        refetch={scopeCandidates.refetch}
        disabled={mutation.isPending}
        onChange={(next) => {
          setScopeRoom(next.room);
          setErrorMessage(null);
        }}
      />
    );
  }

  const dialog = (
      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : closeDialog())}>
        <DialogContent data-testid="permission-request-dialog" closeLabel={dialogCopy.close} onCloseAutoFocus={event => {
          if (!card || (!submitted && holdReason === undefined)) return;
          const current = cardHost.current?.querySelector('[data-request-status]')
            ?? (tracksEligibility ? cardHost.current : null);
          const target = current?.querySelector<HTMLElement>('[data-permission-status-link]')
            ?? current?.querySelector<HTMLElement>('[data-permission-home-link]')
            ?? current?.querySelector<HTMLElement>('h2, h3, h4');
          if (!target) return;
          event.preventDefault();
          if (target.tabIndex < 0) target.tabIndex = -1;
          target.focus();
        }}>
          {submitted ? (
            <>
              <DialogHeader>
                <DialogTitle>{dialogCopy.submittedTitle}</DialogTitle>
                <DialogDescription>{dialogCopy.submittedDescription}</DialogDescription>
              </DialogHeader>
              {receiptDetail ? <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
                <dt className="text-text-muted">{dialogCopy.requestId}</dt>
                <dd className="font-mono text-text-primary" data-testid="permission-request-id">
                  {receiptDetail.id}
                </dd>
                {submittedScopeLabel !== null ? (
                  <>
                    <dt className="text-text-muted">{scopeCopy.target}</dt>
                    <dd className="text-text-primary">{submittedScopeLabel}</dd>
                  </>
                ) : (
                  <>
                    <dt className="text-text-muted">{dialogCopy.permission}</dt>
                    <dd className="text-text-primary">{getCapabilityDisplayLabel(receiptDetail.requested_capability, [], lang)}</dd>
                    <dt className="text-text-muted">{dialogCopy.system}</dt>
                    <dd
                      className={
                        receiptSystemId && !receiptSystemName
                          ? 'font-mono text-text-primary'
                          : 'text-text-primary'
                      }
                    >
                      {receiptSystemId == null
                        ? dialogCopy.all
                        : (receiptSystemName ?? receiptSystemId)}
                    </dd>
                  </>
                )}
                <dt className="text-text-muted">{dialogCopy.reason}</dt>
                <dd className="text-text-primary">{receiptDetail.reason}</dd>
                <dt className="text-text-muted">{dialogCopy.status}</dt>
                <dd className="text-text-primary">
                  {permissionRequestStatusText[receiptDetail.status][lang]}
                </dd>
                <dt className="text-text-muted">{dialogCopy.requestedAt}</dt>
                <dd className="text-text-primary"><FeatureTimestamp at={receiptDetail.created_at} notation="summary" /></dd>
                {receiptDetail.requested_expiration ? (
                  <>
                    <dt className="text-text-muted">{dialogCopy.expiration}</dt>
                    <dd className="text-text-primary">{receiptDetail.requested_expiration}</dd>
                  </>
                ) : null}
              </dl> : receipt.isError ? <p role="status">{mapUnknownError(receipt.error, { lang }).message}</p> : null}
              {holdNotice}
              <DialogFooter>
                <Button
                  type="button"
                  variant="secondary"
                  aria-disabled={actionHeld || undefined}
                  aria-describedby={holdDescription}
                  className="aria-disabled:opacity-50"
                  onClick={() => {
                    if (actionHeld) return;
                    mutation.reset();
                    setSubmitted(null);
                    setReason('');
                    setExpiration('');
                    setScopeKind(initialScopeKind);
                    setScopeRoom(initialScopeRoom);
                  }}
                >
                  {dialogCopy.requestAnother}
                </Button>
                <Button ref={receiptConfirm} type="button" onClick={closeDialog}>
                  {dialogCopy.confirm}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{dialogCopy.dialogTitle}</DialogTitle>
                {/* eslint-disable-next-line shadcn/no-restyle -- the multi-clause permission instruction wraps at natural phrase boundaries */}
                <DialogDescription className="text-pretty">
                  {dialogCopy.dialogDescription}
                </DialogDescription>
              </DialogHeader>
              <form
                onKeyDown={ime.onKeyDown}
                onCompositionStart={ime.onCompositionStart}
                onCompositionEnd={ime.onCompositionEnd}
                className="space-y-3"
                data-testid="permission-request-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (submitHeld || mutation.isPending) return;
                  if (inlineScopeReadStatus) return;
                  if (scopeTarget && scopeKind === '') {
                    setErrorMessage(scopeCopy.kindMissing);
                    return;
                  }
                  if (scopeTargetState && scopeTargetState.kind !== 'ready') {
                    if (scopeTargetState.kind === 'missing-room' && !exactTarget && scopeRoom === '') {
                      setErrorMessage(scopeTargetState.notice);
                    }
                    return;
                  }
                  if (scopeTarget && scopeKind === 'site_room' && scopeRoom === '') {
                    setErrorMessage(scopeCopy.roomMissing);
                    return;
                  }
                  if (!reason.trim()) {
                    setErrorMessage(dialogCopy.reasonMissing);
                    return;
                  }
                  setErrorMessage(null);
                  setConflict(null);
                  mutation.mutate({
                    body: {
                      requested_capability: capability,
                      ...(scopeTarget && scopeKind !== ''
                        ? {
                            requested_scope_kind: scopeKind,
                            requested_scope_site: scopeTarget.site,
                            ...(scopeKind === 'site_room' ? { requested_scope_room: scopeRoom } : {}),
                          }
                        : {}),
                      ...(props.managedSystemId !== undefined
                        ? { requested_managed_system_id: props.managedSystemId }
                        : {}),
                      reason: reason.trim(),
                      ...(expiration ? { requested_expiration: `${expiration}T23:59:59.000Z` } : {}),
                      return_route_intent: props.returnRouteIntent,
                    },
                    idempotencyKey,
                  });
                }}
              >
                {scopeTarget ? (
                  <>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 rounded-md border border-border-subtle bg-surface-card p-3 text-sm">
                      <dt className="text-text-muted">{scopeCopy.target}</dt>
                      <dd className="text-text-primary">{exactTarget ? scopeTargetLabel : `Site ${scopeTarget.site}`}</dd>
                    </dl>
                    {!exactTarget && <div className="space-y-1">
                      <Label htmlFor="permission-request-scope-kind">
                        {scopeCopy.kind}
                      </Label>
                      <Select
                        value={scopeKind}
                        disabled={mutation.isPending}
                        onValueChange={(next) => {
                          setScopeKind(next as PermissionScopeTargetKind);
                          setErrorMessage(null);
                        }}
                      >
                        <SelectTrigger
                          id="permission-request-scope-kind"
                          aria-label={scopeCopy.kind}
                        >
                          <SelectValue placeholder={scopeCopy.kindPlaceholder} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            <SelectItem value="site">{scopeCopy.kindSite}</SelectItem>
                            <SelectItem value="site_room">
                              {scopeCopy.kindSiteRoom}
                            </SelectItem>
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </div>}
                    {scopeFields}
                  </>
                ) : (
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 rounded-md border border-border-subtle bg-surface-card p-3 text-sm">
                    <dt className="text-text-muted">{dialogCopy.permission}</dt>
                    <dd className="text-text-primary">
                      {getCapabilityDisplayLabel(capability, [], lang)}
                    </dd>
                    <dt className="text-text-muted">{dialogCopy.system}</dt>
                    <dd
                      className={
                        props.managedSystemId && !managedSystemName
                          ? 'font-mono text-text-primary'
                          : 'text-text-primary'
                      }
                    >
                      {props.managedSystemId === undefined
                        ? dialogCopy.all
                        : (managedSystemName ?? props.managedSystemId)}
                    </dd>
                  </dl>
                )}
                <div className="space-y-1">
                  <Label htmlFor="permission-request-reason">{dialogCopy.reasonRequiredLabel}</Label>
                  <Textarea
                    id="permission-request-reason"
                    maxLength={2000}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    data-testid="permission-request-reason"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="permission-request-expiration">{dialogCopy.expirationOptionalLabel}</Label>
                  <DatePicker
                    locale={lang}
                    messages={GRANT_DATE_MESSAGES[lang]}
                    id="permission-request-expiration"
                    aria-label={dialogCopy.expirationOptionalLabel}
                    value={expiration}
                    onChange={(value) => setExpiration(value ?? '')}
                    data-testid="permission-request-expiration"
                  />
                </div>
                {conflict ? (
                  <div role="status" data-testid="permission-request-conflict">
                    <Callout
                      tone="cyan"
                      action={
                        conflict.duplicate && canLink(REQUEST_STATUS_ROUTE) ? (
                          <HostLink
                            className="whitespace-nowrap text-accent-primary underline underline-offset-2"
                            to={REQUEST_STATUS_ROUTE}
                            onClick={() => setOpen(false)}
                          >
                            {pageCopy.duplicateStatusLink}
                          </HostLink>
                        ) : undefined
                      }
                    >
                      {conflict.message}
                    </Callout>
                  </div>
                ) : null}
                {errorMessage ? (
                  <p role="alert" className="text-sm text-accent-danger">
                    {errorMessage}
                  </p>
                ) : null}
                {submitHoldNotice}
                <DialogFooter>
                  <Button type="button" variant="secondary" onClick={closeDialog}>
                    {dialogCopy.cancel}
                  </Button>
                  <Button
                    type="submit"
                    disabled={(!tracksEligibility && mutation.isPending) || scopeHoldReason !== undefined}
                    aria-disabled={submitHeld || undefined}
                    aria-describedby={submitHoldDescription}
                    className="aria-disabled:opacity-50"
                  >
                    {dialogCopy.submit}
                  </Button>
                </DialogFooter>
              </form>
            </>
          )}
        </DialogContent>
      </Dialog>
  );

  // Controlled: the caller draws its own entry and owns where the dialog sits (outside any menu).
  if (controlled) return dialog;
  const openDialog = () => {
    if (holdReason !== undefined) return;
    if (card) setSubmitted(null);
    setOpen(true);
  };
  let panel: Partial<PermissionBlockedPanelProps> | undefined;
  if (card) {
    let requestAction: ReactNode = null;
    if (hasPending) {
      if (canLink(REQUEST_STATUS_ROUTE)) {
        requestAction = <Button asChild size="sm" variant="secondary"><HostLink to={REQUEST_STATUS_ROUTE} data-permission-status-link>{copy.viewMine}</HostLink></Button>;
      }
    } else if (needsOpenRequest && !statusKnown && openRequests.isFetching) {
      requestAction = <span role="status">{copy.checkingRequest}</span>;
    } else if (needsOpenRequest && !statusKnown) {
      requestAction = <>
        <span role="alert">{copy.requestCheckError}</span>
        <Button type="button" size="sm" variant="secondary" onClick={() => void openRequests.refetch()}>{copy.retry}</Button>
      </>;
    } else {
      requestAction = <Button type="button" size="sm" variant="primary" onClick={openDialog}>{copy.request}</Button>;
    }
    panel = {
      lang,
      requestStatus: hasPending ? 'pending' : 'none',
      ...(hasPending ? { description: copy.pendingExplanation } : {}),
      missing: { permission: getCapabilityDisplayLabel(capability, [], lang), ...(managedSystemName ? { system: managedSystemName } : {}) },
      requestAction,
      exitAction: permissionCardExitAction(permissionHomeHref, lang),
    };
  }
  return (
    <div ref={cardHost}>
      {props.renderTrigger !== undefined ? (
        props.renderTrigger(openDialog, panel)
      ) : (
        <Button variant="primary" size="md" onClick={() => setOpen(true)}>
          {copy.request}
        </Button>
      )}
      {dialog}
      {surface.confirmation}
    </div>
  );
}
