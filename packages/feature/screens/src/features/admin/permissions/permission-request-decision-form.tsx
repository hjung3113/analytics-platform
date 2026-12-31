import { personFallbackLabel } from '@ap/ui';
import {
  type PermissionRequestAdminDetail,
  isCapability,
  isDeclaredCapabilityId,
  isSensitiveCapability,
} from '@ap/feature-shared';
import { OutlineBadge } from '../../../ui/index';
import {
  Button,
  Checkbox,
  DatePicker,
  FieldList,
  FieldRow,
  Input,
  PanelSectionTitle,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  ToggleGroup,
  ToggleGroupItem,
  useFocusHome,
  useFormSurface,
  type FormExitRef,
} from '@ap/ui';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { evaluateScopeTarget, PermissionScopeCandidatesStatus, type ScopeTarget } from '../../../components/PermissionScopeTargetFields';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { useMeBridge } from '../../../lib/api/me';
import type { PermissionRequestDecisionAction } from '../../../lib/api/permission-admin';
import {
  PERMISSION_APPROVAL_SCOPE_COPY,
  PERMISSION_DECISION_TEXT,
  PERMISSION_REVIEW_TEXT,
  PERMISSION_SELF_APPROVAL_CAPTURE_TEXT,
} from '../../../lib/copy/admin-permissions';
import { PERMISSION_GROUP_TEXT } from '../../../lib/copy/permission-groups';
import { GRANT_DATE_MESSAGES } from '../../../lib/copy/permission-grants';
import { usePermissionScopeCandidates } from '../../../lib/api/permission-scope-candidates';
import {
  GRANT_SCOPE_TEXT,
  formatPermissionScopeTarget,
  requestedScopeTargetLabel,
} from '../../../lib/copy/permission-scope';
import { formatDateOnly } from '../../../lib/format/datetime';
import { useHostLang, useHostSeam } from '../../../lib/host/host-seam';

import { useConfirmedQueryValue } from '../../../lib/query/useConfirmedQueryValue';
import {
  useWorkspaceSettings,
  type PermissionSelfApproval,
  type WorkspaceSettings,
} from '../settings/use-workspace-settings.js';
import { ReviewCapabilityName } from './declared-capability-name.js';
import { offeredPermissionDecisionActions } from './permission-decision-actions';
import {
  judgeSelfTargetedPermissionAction,
  WORKSPACE_SETTINGS_QUERY_KEY,
} from './self-targeted-permission-policy.js';
import { useDecidePermissionRequest } from './useDecidePermissionRequest.js';

type ApprovalExpirationMode = 'keep' | 'change' | 'clear';
type ManagedScopeChoice = { kind: 'requested' } | { kind: 'picked' | 'unavailable'; value: string };

// Approval keeps the requested Site·공정 target unless a Site request is narrowed to one 공정 of the same site,
// the only change the server allows (ADR-0154; permissions.md «Request and decision fields»).
const REQUESTED_SCOPE = 'requested';
const ROOM_PREFIX = 'room:';

const DECISION_DRAFT_START: {
  action: PermissionRequestDecisionAction | null;
  reason: string;
  policyCitation: string;
  peerReviewerAbsence: string;
  expirationMode: ApprovalExpirationMode;
  scopeChoice: ManagedScopeChoice;
  scopeNarrow: string;
} = {
  action: null,
  reason: '',
  policyCitation: '',
  peerReviewerAbsence: '',
  expirationMode: 'keep',
  scopeChoice: { kind: 'requested' },
  scopeNarrow: REQUESTED_SCOPE,
};

function localDateInputValue(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function isFutureApprovalExpiration(date: string, now = Date.now()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;

  const deadline = new Date(`${date}T23:59:59.000Z`);
  return (
    Number.isFinite(deadline.getTime()) &&
    deadline.toISOString().slice(0, 10) === date &&
    deadline.getTime() > now
  );
}

function hasExpirationFieldError(error: unknown): boolean {
  if (
    typeof error !== 'object' ||
    error === null ||
    !('code' in error) ||
    error.code !== 'validation.failed' ||
    !('detail' in error)
  ) {
    return false;
  }

  const detail = error.detail;
  if (typeof detail !== 'object' || detail === null || !('fields' in detail)) return false;

  const fields = detail.fields;
  return (
    Array.isArray(fields) &&
    fields.some(
      (field: unknown) =>
        typeof field === 'object' &&
        field !== null &&
        'path' in field &&
        Array.isArray(field.path) &&
        field.path.includes('expiration'),
    )
  );
}

export type SystemNamesRead = { isFetching: boolean; retry: () => void };

export function PermissionRequestDecisionForm({
  request,
  canDecide = true,
  footerTarget,
  batch,
  actorName,
  approvalSystemNames,
  systemNamesRead,
  scopeRadios = false,
  staleNoticeShown,
  discardedReason,
  onDraftChanged,
  onStaleConflict,
  onDecisionSucceeded,
  onActionPicked,
  onReviewCompleted,
  exitRef,
}: {
  request: PermissionRequestAdminDetail;
  canDecide?: boolean;
  /** Undefined keeps the submit action inline. Null waits for the hosted footer to mount. */
  footerTarget?: HTMLElement | null;
  batch?: { id: string; items: PermissionRequestAdminDetail[] };
  actorName?: string | undefined;
  approvalSystemNames?: Readonly<Record<string, string>> | undefined;
  systemNamesRead?: SystemNamesRead | undefined;
  scopeRadios?: boolean;
  staleNoticeShown?: boolean;
  discardedReason?: string;
  onDraftChanged?: (draft: { revision: number; nonEmpty: boolean; reason: string }) => void;
  onStaleConflict?: () => void;
  onDecisionSucceeded?: (result: { id: string; revision: number }) => void;
  onActionPicked?: () => void;
  onReviewCompleted?: () => void;
  exitRef?: FormExitRef;
}) {
  const { lang = 'ko' } = useHostSeam();
  const copy = PERMISSION_APPROVAL_SCOPE_COPY[lang];
  const decisionCopy = PERMISSION_DECISION_TEXT[lang];
  const groupCopy = PERMISSION_GROUP_TEXT[lang];
  const captureCopy = PERMISSION_SELF_APPROVAL_CAPTURE_TEXT[lang];
  const decisionFocusHome = useFocusHome<HTMLElement>();
  const availableActions = offeredPermissionDecisionActions(request, batch !== undefined);
  const [reviewBlocked, setReviewBlocked] = React.useState(false);
  const batchDecidable = batch?.items.filter(item => item.status === 'pending' || item.status === 'needs_more_info') ?? [];
  const grantable = batchDecidable.filter(item => item.allowed_actions.includes('approve') && !item.effective_access.decision.allow);
  const [startApproveIds] = React.useState(() => grantable.map(item => item.id));
  const [approveIds, setApproveIds] = React.useState(startApproveIds);
  const checksEdited = approveIds.length !== startApproveIds.length || startApproveIds.some(id => !approveIds.includes(id));
  const selectedBatchItems = grantable.filter(item => approveIds.includes(item.id));
  const approvalScopeCandidates = batch
    ? (selectedBatchItems[0]?.approval_scope_candidates ?? []).filter(candidate => selectedBatchItems.every(item => item.approval_scope_candidates.some(other => other.managed_system_id === candidate.managed_system_id && other.scope_kind === candidate.scope_kind && other.scope_site === candidate.scope_site && other.scope_room === candidate.scope_room)))
    : request.approval_scope_candidates;
  const managedScopeCandidates = approvalScopeCandidates.filter(
    candidate => candidate.scope_kind === undefined || candidate.scope_kind === 'managed_system',
  );
  const initialExpirationDate = request.requested_expiration?.slice(0, 10) ?? '';
  const [pickedAction, setPickedAction] = React.useState<PermissionRequestDecisionAction | null>(DECISION_DRAFT_START.action);
  const selectedAction = availableActions.find(({ value }) => value === pickedAction);
  const action = selectedAction?.value ?? null;
  // A withdrawn decision is not picked any more: offered again, it needs a new choice, and the reason stays.
  if (pickedAction !== action) setPickedAction(action);
  const [reason, setReason] = React.useState(DECISION_DRAFT_START.reason);
  const [reasonAttempted, setReasonAttempted] = React.useState(false);
  const reasonRef = React.useRef<HTMLTextAreaElement>(null);
  const [policyCitation, setPolicyCitation] = React.useState(DECISION_DRAFT_START.policyCitation);
  const [peerReviewerAbsence, setPeerReviewerAbsence] = React.useState(DECISION_DRAFT_START.peerReviewerAbsence);
  const [expirationMode, setExpirationMode] = React.useState<ApprovalExpirationMode>(DECISION_DRAFT_START.expirationMode);
  const [expirationValidationAttempted, setExpirationValidationAttempted] = React.useState(false);
  const [expirationFieldTouched, setExpirationFieldTouched] = React.useState(false);
  const [expirationDraftValid, setExpirationDraftValid] = React.useState(true);
  const [expirationDate, setExpirationDate] = React.useState(initialExpirationDate);
  const intent = React.useRef<{ fingerprint: string; key: string } | null>(null);
  const submitting = React.useRef(false);
  const [scopeChoice, setScopeChoice] = React.useState<ManagedScopeChoice>(DECISION_DRAFT_START.scopeChoice);
  const approvedItems = batch ? selectedBatchItems : [request];
  const candidateValue = (id: string | null) => id ?? 'workspace';
  const pickedScope = scopeChoice.kind === 'picked' ? scopeChoice.value : null;
  const pickedScopeUnsupported = pickedScope !== null && !managedScopeCandidates.some(
    candidate => candidateValue(candidate.managed_system_id) === pickedScope,
  );
  // Require another explicit choice even if a later checklist change or refresh brings this candidate back.
  if (pickedScopeUnsupported) setScopeChoice({ kind: 'unavailable', value: pickedScope });
  const scopeUnavailable = scopeChoice.kind === 'unavailable' || pickedScopeUnsupported;
  const scope = scopeUnavailable ? '' : pickedScope ?? REQUESTED_SCOPE;
  const hasManagedScope = approvedItems.some(item => requestedScopeTargetLabel(item, lang) === null);
  const overriddenSystem = pickedScope === 'workspace' ? null : pickedScope;
  const grantedManagedSystemId = hasManagedScope && pickedScope !== null && !scopeUnavailable
    && approvedItems.some(item => item.requested_managed_system_id !== overriddenSystem)
    ? overriddenSystem : undefined;
  const effectiveSystemId = (item: PermissionRequestAdminDetail) =>
    grantedManagedSystemId === undefined ? item.requested_managed_system_id : grantedManagedSystemId;
  const needsName = (id: string | null) => id !== null && !approvalSystemNames?.[id];
  const unresolvedGrant = approvedItems.some(item =>
    requestedScopeTargetLabel(item, lang) === null && needsName(effectiveSystemId(item)));
  const unresolvedCandidate = managedScopeCandidates.some(candidate => needsName(candidate.managed_system_id));
  const missingName = systemNamesRead?.isFetching ? copy.loading : copy.unavailable;
  const systemLabel = (id: string | null) => id === null ? copy.allSystems : approvalSystemNames?.[id] ?? missingName;
  const approvalTargetLabel = (item: PermissionRequestAdminDetail) =>
    requestedScopeTargetLabel(item, lang) ?? systemLabel(effectiveSystemId(item));
  const pickScope = (value: string) =>
    setScopeChoice(value === REQUESTED_SCOPE ? { kind: 'requested' } : { kind: 'picked', value });
  const previewId = React.useId();
  const refusalHelpId = React.useId();
  const showRefusalHelp = availableActions.some(({ value }) => value === 'reject') &&
    availableActions.some(({ value }) => value === 'deny');
  const showApprovalPreview = action === 'approve' && !scopeUnavailable
    && approvedItems.length > 0 && (batch !== undefined || hasManagedScope);
  // The scope and system-name blocks describe the button through its disabled reason below; the preview only when neither applies.
  const approvalDescriptionId =
    action === 'approve' && !scopeUnavailable && !unresolvedGrant && showApprovalPreview ? previewId : undefined;
  // The batch endpoint only takes a Managed System override and preserves each Site or room target.
  const siteRequest =
    !batch && request.requested_scope_kind === 'site' && request.requested_scope_site
      ? request.requested_scope_site
      : null;
  const [scopeNarrow, setScopeNarrow] = React.useState<string>(DECISION_DRAFT_START.scopeNarrow);
  const resetDraft = () => {
    setPickedAction(DECISION_DRAFT_START.action);
    setReason(DECISION_DRAFT_START.reason);
    setReasonAttempted(false);
    setPolicyCitation(DECISION_DRAFT_START.policyCitation);
    setPeerReviewerAbsence(DECISION_DRAFT_START.peerReviewerAbsence);
    setExpirationMode(DECISION_DRAFT_START.expirationMode);
    setExpirationDate(initialExpirationDate);
    setExpirationValidationAttempted(false);
    setExpirationFieldTouched(false);
    setExpirationDraftValid(true);
    setScopeChoice(DECISION_DRAFT_START.scopeChoice);
    setScopeNarrow(DECISION_DRAFT_START.scopeNarrow);
    setApproveIds(startApproveIds);
  };
  React.useEffect(() => {
    onDraftChanged?.({
      revision: request.revision,
      nonEmpty:
        action !== DECISION_DRAFT_START.action ||
        reason !== DECISION_DRAFT_START.reason ||
        policyCitation !== DECISION_DRAFT_START.policyCitation ||
        peerReviewerAbsence !== DECISION_DRAFT_START.peerReviewerAbsence ||
        expirationMode !== DECISION_DRAFT_START.expirationMode ||
        expirationDate !== initialExpirationDate ||
        scopeChoice.kind !== DECISION_DRAFT_START.scopeChoice.kind ||
        scopeNarrow !== DECISION_DRAFT_START.scopeNarrow ||
        checksEdited,
      reason,
    });
  }, [
    onDraftChanged,
    request.revision,
    initialExpirationDate,
    request.requested_managed_system_id,
    action,
    reason,
    policyCitation,
    peerReviewerAbsence,
    expirationMode,
    expirationDate,
    scopeChoice,
    scopeNarrow,
    checksEdited,
  ]);
  const mutation = useDecidePermissionRequest(
    (succeeded) => {
      submitting.current = false;
      if (succeeded) {
        markSavedRef.current();
        intent.current = null;
        onReviewCompleted?.();
      }
    },
    () => {
      setReviewBlocked(true);
      resetDraft();
      intent.current = null;
      onStaleConflict?.();
    },
    (result) => onDecisionSucceeded?.(result),
  );
  const hasDraft =
    action !== DECISION_DRAFT_START.action ||
    reason.trim() !== DECISION_DRAFT_START.reason ||
    policyCitation.trim() !== DECISION_DRAFT_START.policyCitation ||
    peerReviewerAbsence.trim() !== DECISION_DRAFT_START.peerReviewerAbsence ||
    expirationMode !== DECISION_DRAFT_START.expirationMode ||
    expirationDate !== initialExpirationDate ||
    scopeChoice.kind !== DECISION_DRAFT_START.scopeChoice.kind ||
    scopeNarrow !== DECISION_DRAFT_START.scopeNarrow ||
    checksEdited;
  const surface = useFormSurface({
    values: { action, reason, policyCitation, peerReviewerAbsence, expirationMode, expirationDate, scopeChoice, scopeNarrow, approveIds },
    dirty: hasDraft && !reviewBlocked && !mutation.isSuccess,
    active: true,
    modal: true,
    leaves: 'address',
    onSubmit: () => {},
    onRouteDiscard: resetDraft,
  });
  const markSavedRef = React.useRef(surface.markSaved);
  const requestExitRef = React.useRef(surface.requestExit);
  React.useLayoutEffect(() => {
    markSavedRef.current = surface.markSaved;
    requestExitRef.current = surface.requestExit;
  });
  React.useLayoutEffect(() => {
    if (!exitRef) return;
    exitRef.current = (proceed) => requestExitRef.current(proceed);
    return () => { exitRef.current = null; };
  }, [exitRef]);

  const me = useMeBridge();
  const offeredSite = action === 'approve' && siteRequest !== null && approvalScopeCandidates.some(
    (candidate) => candidate.scope_kind === 'site' && candidate.scope_site === siteRequest,
  ) ? siteRequest : null;
  const roomChosen = scopeNarrow.startsWith(ROOM_PREFIX);
  const scopeCandidates = usePermissionScopeCandidates(request.requested_capability, offeredSite !== null);
  const siteApproval = offeredSite !== null
    ? evaluateScopeTarget(scopeCandidates, {
        kind: 'site_room',
        site: offeredSite,
        room: roomChosen ? scopeNarrow.slice(ROOM_PREFIX.length) : '',
      }, 'grant', { showSite: false, copy: { ...GRANT_SCOPE_TEXT[lang], siteMissing: copy.reselectScope } })
    : null;
  const siteApprovalBlock = action === 'approve' && siteRequest !== null && siteApproval === null
    ? copy.reselectScope
    : roomChosen && siteApproval !== null && siteApproval.kind !== 'ready' ? siteApproval.notice : null;
  const workspaceSettings = useWorkspaceSettings();
  const confirmedSelfApproval = useConfirmedQueryValue<WorkspaceSettings, PermissionSelfApproval>(
    WORKSPACE_SETTINGS_QUERY_KEY,
    (settings) => settings.permission_self_approval,
  );
  const minExpirationDate = localDateInputValue(new Date());
  // A declared capability (ADR-0157): the server's registry marks it sensitive through the selected read's risk signals.
  const declaredSensitive =
    isDeclaredCapabilityId(request.requested_capability) &&
    request.risk_indicators.some((indicator) => indicator.code === 'sensitive_capability');
  const needsReason =
    (action === 'approve' && batch !== undefined && (batchDecidable.length > selectedBatchItems.length || selectedBatchItems.some(item => item.risk_indicators.some(indicator => indicator.code === 'sensitive_capability')))) ||
    (selectedAction?.needsReason ?? false) ||
    (action === 'approve' &&
      ((isCapability(request.requested_capability) &&
        isSensitiveCapability(request.requested_capability)) ||
        declaredSensitive));
  const isSelfApproval = request.administrative_authority.is_requester;
  const selfApprovalDecision = judgeSelfTargetedPermissionAction(
    { kind: 'known', isSelf: isSelfApproval },
    {
      recordPolicy: request.administrative_authority.permission_self_approval,
      currentPolicy: confirmedSelfApproval,
    },
  );
  const selfApprovalBlockedByPolicy = selfApprovalDecision.verdict !== 'allowed';
  const selfApprovalBlockReason =
    selfApprovalDecision.verdict === 'blocked'
      ? captureCopy.forbidden
      : selfApprovalDecision.verdict === 'unknown'
        ? selfApprovalDecision.cause === 'policy_pending'
          ? captureCopy.policyPending
          : captureCopy.policyUnavailable
        : null;
  const selfApprovalRetryVisible =
    selfApprovalDecision.verdict === 'unknown' && selfApprovalDecision.retry === 'policy';
  const selfApprovalPending =
    selfApprovalDecision.verdict === 'unknown' && selfApprovalDecision.cause === 'policy_pending';
  const showSelfApprovalCapture = isSelfApproval && action === 'approve';
  const selfApprovalReady =
    !showSelfApprovalCapture ||
    (policyCitation.trim().length >= 8 && peerReviewerAbsence.trim().length >= 8);
  const selfApprovalForbidden = showSelfApprovalCapture && selfApprovalBlockedByPolicy;
  const approvalExpirationChanged =
    action === 'approve' &&
    (expirationMode === 'clear'
      ? request.requested_expiration !== null
      : expirationMode === 'change' &&
        `${expirationDate}T23:59:59.000Z` !== request.requested_expiration);
  const expirationNeedsValidation =
    action === 'approve' &&
    expirationMode === 'change' &&
    (!expirationDraftValid || !isFutureApprovalExpiration(expirationDate));
  const expirationDateError =
    expirationNeedsValidation &&
    !isFutureApprovalExpiration(expirationDate) &&
    (expirationValidationAttempted || expirationFieldTouched)
      ? decisionCopy.expirationError
      : action === 'approve' &&
          expirationMode === 'change' &&
          expirationDraftValid &&
          hasExpirationFieldError(mutation.error)
        ? decisionCopy.expirationError
        : null;
  const submitDisabled =
    !canDecide ||
    (action === 'approve' && (scopeUnavailable || unresolvedGrant)) ||
    siteApprovalBlock !== null ||
    reviewBlocked ||
    action === null ||
    !selfApprovalReady ||
    selfApprovalForbidden ||
    mutation.isPending ||
    mutation.isSuccess ||
    mutation.error?.code === 'conflict.stale_write';
  // The submit sits in a footer far below the statuses that block it, so the button names the first block (#2574 variant b).
  // Not listed: the review-again alert sits just above, and the label itself says to pick a decision.
  const blockers: readonly [boolean, string][] = [
    [!canDecide, PERMISSION_REVIEW_TEXT.detailError[lang]],
    [action === 'approve' && scopeUnavailable, copy.reselectScope],
    [action === 'approve' && unresolvedGrant, missingName],
    [siteApprovalBlock !== null, siteApprovalBlock ?? ''],
    [selfApprovalForbidden, selfApprovalBlockReason ?? captureCopy.forbidden],
    [!selfApprovalReady, captureCopy.incomplete],
  ];
  const submitBlockedReason = blockers.find(([blocking]) => blocking)?.[1];

  React.useEffect(() => {
    intent.current = null;
    setScopeChoice({ kind: 'requested' });
    setScopeNarrow(REQUESTED_SCOPE);
    setPickedAction(null);
    setReason('');
    setReasonAttempted(false);
    setPolicyCitation('');
    setPeerReviewerAbsence('');
    setExpirationMode('keep');
    setExpirationValidationAttempted(false);
    setExpirationFieldTouched(false);
    setExpirationDraftValid(true);
    setExpirationDate(request.requested_expiration?.slice(0, 10) ?? '');
  }, [request.requested_expiration, request.requested_managed_system_id]);

  let reasonError: string | null = null;
  if (reasonAttempted && batch && action === 'approve' && !selectedBatchItems.length)
    reasonError = groupCopy.selectionRequired;
  else if (reasonAttempted && needsReason && !reason.trim())
    reasonError = action === 'reject' ? decisionCopy.rejectReasonRequired : decisionCopy.reasonRequired;

  function submit() {
    if (action === null || submitDisabled || submitting.current) return;
    if (batch && action === 'approve' && !selectedBatchItems.length) {
      setReasonAttempted(true);
      reasonRef.current?.focus();
      return;
    }
    if (needsReason && !reason.trim()) {
      setReasonAttempted(true);
      reasonRef.current?.focus();
      return;
    }
    if (
      action === 'approve' &&
      expirationMode === 'change' &&
      (!expirationDraftValid || !isFutureApprovalExpiration(expirationDate))
    ) {
      setExpirationValidationAttempted(true);
      return;
    }
    const args = {
      ...(batch ? { batch: { id: batch.id, revisions: Object.fromEntries(batchDecidable.map(item => [item.id, item.revision])), approveIds: selectedBatchItems.map(item => item.id) } } : {}),
      id: request.id,
      expectedRevision: request.revision,
      action,
      reason: reason.trim(),
      ...(action === 'approve' && grantedManagedSystemId !== undefined ? { grantedManagedSystemId } : {}),
      ...(roomChosen && siteApproval?.kind === 'ready'
        ? { grantedScope: { site: siteApproval.draft.site, room: siteApproval.draft.room } }
        : {}),
      ...(approvalExpirationChanged
        ? {
            expiration: expirationMode === 'clear' ? null : `${expirationDate}T23:59:59.000Z`,
          }
        : {}),
      ...(showSelfApprovalCapture
        ? {
            selfApproval: {
              policy_citation: policyCitation.trim(),
              peer_reviewer_absence: peerReviewerAbsence.trim(),
            },
          }
        : {}),
    };
    const fingerprint = JSON.stringify(args);
    if (intent.current?.fingerprint !== fingerprint)
      intent.current = { fingerprint, key: mintIdempotencyKey() };
    submitting.current = true;
    mutation.mutate({ ...args, idempotencyKey: intent.current.key });
  }

  const resetNotice =
    discardedReason !== undefined ? (
      <output
        className="text-sm text-text-secondary"
        data-testid="permission-decision-reset-notice"
      >
        <span className="block">{decisionCopy.decisionDraftReset}</span>
        {discardedReason ? (
          <span className="block whitespace-pre-wrap">
            {decisionCopy.discardedDecisionReason}: {discardedReason}
          </span>
        ) : null}
      </output>
    ) : null;
  if (availableActions.length === 0)
    return resetNotice ? (
      <section data-testid="permission-decision-section">{resetNotice}</section>
    ) : null;

  const submitAction = (
    <div className="flex flex-col gap-3">
      <Button
        type="button"
        onClick={submit}
        loading={mutation.isPending}
        disabled={submitDisabled}
        disabledReason={submitBlockedReason}
        aria-describedby={approvalDescriptionId}
        data-testid="permission-decision-submit"
      >
        {batch && action === 'approve' ? groupCopy.approve(selectedBatchItems.length) : showSelfApprovalCapture
          ? decisionCopy.submitSelfApproval
          : selectedAction
            ? decisionCopy.submitWithAction(decisionCopy.actions[selectedAction.value])
            : decisionCopy.submitSelect}
      </Button>
      <p className="text-xs text-text-muted">
        {decisionCopy.postApprovalNote}
      </p>
    </div>
  );

  return (
    <section
      className="flex flex-col gap-3 border-t border-border-subtle pt-5"
      data-testid="permission-decision-section"
      {...(footerTarget === undefined ? decisionFocusHome : {})}
    >
      <PanelSectionTitle>{decisionCopy.panelTitle}</PanelSectionTitle>
      {resetNotice}
      {/* The shared single-choice control, so the choices read as selectable and the pick shows (#2674). */}
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        appearance="filter"
        className="w-fit flex-wrap justify-start"
        aria-label={decisionCopy.choiceLabel}
        aria-describedby={showRefusalHelp ? refusalHelpId : undefined}
        value={action ?? ''}
        disabled={
          !canDecide ||
          reviewBlocked ||
          mutation.isPending ||
          mutation.isSuccess ||
          mutation.error?.code === 'conflict.stale_write'
        }
        onValueChange={(value) => {
          const picked = availableActions.find((candidate) => candidate.value === value);
          // A single choice stays picked: clicking the current one again does not clear it.
          if (!picked || picked.value === action) return;
          setPickedAction(picked.value);
          setReasonAttempted(false);
          setExpirationValidationAttempted(false);
          mutation.reset();
          onActionPicked?.();
        }}
      >
        {availableActions.map((candidate) => (
          <ToggleGroupItem
            key={candidate.value}
            value={candidate.value}
            appearance="selected-filter"
            disabled={candidate.value === 'approve' && selfApprovalBlockedByPolicy}
          >
            {decisionCopy.actions[candidate.value]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {showRefusalHelp && <p id={refusalHelpId} className="text-xs text-text-secondary">{decisionCopy.refusalChoices}</p>}
      {batch && action === 'approve' ? <fieldset className="flex flex-col gap-2"><legend className="text-sm font-medium">{groupCopy.checklist}</legend>{batch.items.map(item => <div key={item.id} className="flex items-center gap-2"><Checkbox id={`batch-approve-${item.id}`} checked={approveIds.includes(item.id) && grantable.some(candidate => candidate.id === item.id)} disabled={mutation.isPending || !grantable.some(candidate => candidate.id === item.id)} onCheckedChange={checked => {
        setApproveIds(previous => checked ? [...previous, item.id] : previous.filter(id => id !== item.id));
      }} /><label htmlFor={`batch-approve-${item.id}`}><ReviewCapabilityName id={item.requested_capability} />{item.effective_access.decision.allow ? ` · ${groupCopy.held}` : ''}</label></div>)}<p className="text-xs text-text-secondary">{groupCopy.unchecked}</p></fieldset> : null}
      {selfApprovalBlockedByPolicy && selfApprovalBlockReason !== null ? (
        selfApprovalRetryVisible ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-text-danger-label">
            <span>{selfApprovalBlockReason}</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void workspaceSettings.refetch()}
            >
              {PERMISSION_REVIEW_TEXT.retry[lang]}
            </Button>
          </div>
        ) : (
          <p className={selfApprovalPending ? 'text-xs text-text-secondary' : 'text-xs text-text-danger-label'}>
            {selfApprovalBlockReason}
          </p>
        )
      ) : null}
      <label
        className="flex flex-col gap-2 text-sm text-text-secondary"
        htmlFor="permission-decision-reason"
      >
        {decisionCopy.reasonLabel}{needsReason ? decisionCopy.reasonRequiredMark : decisionCopy.reasonOptionalMark}
        <Textarea
          id="permission-decision-reason"
          ref={reasonRef}
          aria-invalid={reasonError !== null}
          {...(reasonError ? { 'aria-describedby': 'permission-decision-reason-error' } : {})}
          disabled={mutation.isPending || reviewBlocked}
          maxLength={2000}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setReasonAttempted(false);
            onActionPicked?.();
          }}
          placeholder={decisionCopy.reasonPlaceholder}
        />
      </label>
      {reasonError ? (
        <p
          id="permission-decision-reason-error"
          role="alert"
          className="text-xs text-text-danger-label"
        >
          {reasonError}
        </p>
      ) : null}
      {!staleNoticeShown && (reviewBlocked || mutation.error?.code === 'conflict.stale_write') ? (
        <p role="alert" className="text-sm text-text-danger-label">
          {decisionCopy.reviewAgain}
        </p>
      ) : null}
      {siteApproval !== null && offeredSite !== null ? (
        <SiteApprovalScopeSelect
          site={offeredSite}
          target={siteApproval}
          refetch={scopeCandidates.refetch}
          value={scopeNarrow}
          onChange={setScopeNarrow}
          disabled={mutation.isPending}
        />
      ) : null}
      {action === 'approve' && (scopeUnavailable || (hasManagedScope && managedScopeCandidates.length > 0)) && (
        scopeRadios ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium text-text-secondary">{copy.scope}</legend>
            <RadioGroup aria-label={copy.scope} value={scope} onValueChange={pickScope} disabled={mutation.isPending || reviewBlocked}>
              <div className="flex items-center gap-2 text-sm text-text-secondary">
                <RadioGroupItem id="permission-approval-requested" value={REQUESTED_SCOPE} />
                <label htmlFor="permission-approval-requested">{copy.requestedScope}</label>
              </div>
              {managedScopeCandidates.map(candidate => {
                const value = candidateValue(candidate.managed_system_id);
                const id = `permission-approval-${value}`;
                return <div key={value} className="flex items-center gap-2 text-sm text-text-secondary">
                  <RadioGroupItem id={id} value={value} disabled={needsName(candidate.managed_system_id)} />
                  <label htmlFor={id}>{systemLabel(candidate.managed_system_id)}</label>
                </div>;
              })}
            </RadioGroup>
          </fieldset>
        ) : (
          <label htmlFor="permission-approval-scope" className="flex flex-col gap-2 text-sm text-text-secondary">
            {copy.scope}
            <Select value={scope} onValueChange={pickScope} disabled={mutation.isPending}>
              <SelectTrigger id="permission-approval-scope" aria-label={copy.scope}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value={REQUESTED_SCOPE}>{copy.requestedScope}</SelectItem>
                  {managedScopeCandidates.map(candidate => {
                    const value = candidateValue(candidate.managed_system_id);
                    return <SelectItem key={value} value={value} disabled={needsName(candidate.managed_system_id)}>
                      {systemLabel(candidate.managed_system_id)}
                    </SelectItem>;
                  })}
                </SelectGroup>
              </SelectContent>
            </Select>
          </label>
        )
      )}
      {action === 'approve' && scopeUnavailable && (
        <p role="status" className="text-sm text-text-muted">{copy.reselectScope}</p>
      )}
      {action === 'approve' && (unresolvedGrant || (unresolvedCandidate && systemNamesRead && !systemNamesRead.isFetching)) && (
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="text-sm text-text-muted">{missingName}</span>
          {systemNamesRead && !systemNamesRead.isFetching && (
            <Button type="button" variant="ghost" size="sm" onClick={systemNamesRead.retry}>{copy.retry}</Button>
          )}
        </div>
      )}
      {showApprovalPreview && (
        <div id={previewId}>
          <FieldList>
            <FieldRow label={copy.opens} inset="none">
              {approvedItems.map(item => <div key={item.id}>
                <ReviewCapabilityName id={item.requested_capability} />{' · '}
                {approvalTargetLabel(item)}
              </div>)}
            </FieldRow>
          </FieldList>
        </div>
      )}
      {action === 'approve' ? (
        <fieldset className="flex flex-col gap-2" data-testid="permission-approval-expiration">
          {/* FR-PERM-002 adds expiration decisions beyond the prototype's static decision actions. */}
          <legend className="text-sm font-medium text-text-secondary">{decisionCopy.approvalExpiration}</legend>
          <RadioGroup
            aria-label={decisionCopy.approvalExpiration}
            disabled={mutation.isPending || reviewBlocked}
            value={expirationMode}
            onValueChange={(value) => {
              setExpirationMode(value as ApprovalExpirationMode);
              setExpirationValidationAttempted(false);
              setExpirationFieldTouched(false);
              mutation.reset();
            }}
          >
            <div className="flex items-center gap-2 text-sm text-text-secondary">
              <RadioGroupItem id="permission-approval-expiration-keep" value="keep" />
              <label htmlFor="permission-approval-expiration-keep" className="cursor-pointer">
                {decisionCopy.keepExpirationPrefix}
                {request.requested_expiration
                  ? formatDateOnly(request.requested_expiration.slice(0, 10))
                  : decisionCopy.noExpiration}
              </label>
            </div>
            <div className="flex items-center gap-2 text-sm text-text-secondary">
              <RadioGroupItem id="permission-approval-expiration-change" value="change" />
              <label htmlFor="permission-approval-expiration-change" className="cursor-pointer">
                {decisionCopy.changeExpiration}
              </label>
            </div>
            <label
              className="flex flex-col gap-2 pl-6 text-sm text-text-secondary"
              htmlFor="permission-approval-expiration-date"
            >
              {decisionCopy.newExpiration}
              <DatePicker
                locale={lang}
                messages={GRANT_DATE_MESSAGES[lang]}
                id="permission-approval-expiration-date"
                min={minExpirationDate}
                aria-label={decisionCopy.newExpiration}
                value={expirationDate}
                showValidation={expirationValidationAttempted || expirationFieldTouched}
                onBlur={() => setExpirationFieldTouched(true)}
                onValidityChange={setExpirationDraftValid}
                onChange={(value) => {
                  setExpirationDate(value ?? '');
                  setExpirationValidationAttempted(false);
                  mutation.reset();
                }}
                disabled={expirationMode !== 'change' || mutation.isPending || reviewBlocked}
                aria-invalid={expirationDateError !== null}
                {...(expirationDateError
                  ? { 'aria-describedby': 'permission-approval-expiration-error' }
                  : {})}
              />
            </label>
            {expirationDateError ? (
              <p
                id="permission-approval-expiration-error"
                role="alert"
                className="pl-6 text-xs text-text-danger-label"
              >
                {expirationDateError}
              </p>
            ) : null}
            <div className="flex items-center gap-2 text-sm text-text-secondary">
              <RadioGroupItem id="permission-approval-expiration-clear" value="clear" />
              <label htmlFor="permission-approval-expiration-clear" className="cursor-pointer">
                {decisionCopy.noExpiration}
              </label>
            </div>
          </RadioGroup>
        </fieldset>
      ) : null}
      {showSelfApprovalCapture ? (
        <section
          className="flex flex-col gap-3 rounded-md border border-border-selected bg-surface-field p-3"
          data-testid="self-approval-audit-capture"
        >
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-text-primary">
              {decisionCopy.selfApprovalTitle}
            </span>
            <OutlineBadge>{decisionCopy.sensitiveBadge}</OutlineBadge>
          </div>
          <p className="text-xs leading-5 text-text-secondary">{captureCopy.intro}</p>
          <label
            className="flex flex-col gap-2 text-sm text-text-secondary"
            htmlFor="self-approval-policy-citation"
          >
            {decisionCopy.policyCitationLabel} <span className="text-text-danger-label">{decisionCopy.requiredMin8}</span>
            <Input
              id="self-approval-policy-citation"
              disabled={mutation.isPending || reviewBlocked}
              value={policyCitation}
              onChange={(event) => setPolicyCitation(event.target.value)}
              placeholder={decisionCopy.policyCitationPlaceholder}
            />
          </label>
          <label
            className="flex flex-col gap-2 text-sm text-text-secondary"
            htmlFor="self-approval-peer-reviewer-absence"
          >
            {decisionCopy.peerReviewerAbsenceLabel} <span className="text-text-danger-label">{decisionCopy.requiredMin8}</span>
            <Textarea
              id="self-approval-peer-reviewer-absence"
              disabled={mutation.isPending || reviewBlocked}
              value={peerReviewerAbsence}
              onChange={(event) => setPeerReviewerAbsence(event.target.value)}
              placeholder={decisionCopy.peerReviewerAbsencePlaceholder}
              rows={2}
            />
          </label>
          <div className="flex flex-col gap-1 rounded bg-surface-detail p-3 text-xs text-text-secondary">
            <span className="uppercase tracking-wide text-text-muted">
              {captureCopy.previewTitle}
            </span>
            <span>{captureCopy.recordedAs}</span>
            <span>
              {captureCopy.approver}: {personFallbackLabel({ id: me.data?.actor.id, displayName: me.data?.actor.display_name,
                email: me.data?.actor.email, pending: me.isPending, unavailableText: PERMISSION_REVIEW_TEXT.unknownName[lang] })}
              {' · '}
              {captureCopy.requester}: {actorName ?? decisionCopy.unknownUser}
            </span>
            <span>
              {captureCopy.permission}: <ReviewCapabilityName id={request.requested_capability} />
            </span>
            {!scopeUnavailable && (
              <span>{captureCopy.scope}: {approvalTargetLabel(request)}</span>
            )}
            <span>
              {captureCopy.policyCitation}: {policyCitation || captureCopy.required}
            </span>
            <span>
              {captureCopy.peerReviewerAbsence}:{' '}
              {peerReviewerAbsence
                ? `"${peerReviewerAbsence.slice(0, 56)}${peerReviewerAbsence.length > 56 ? '…' : ''}"`
                : captureCopy.required}
            </span>
          </div>
          {selfApprovalForbidden && selfApprovalBlockReason !== null ? (
            <p className={selfApprovalPending ? 'text-xs text-text-secondary' : 'text-xs text-text-danger-label'}>
              {selfApprovalBlockReason}
            </p>
          ) : null}
          <p className="text-xs text-text-muted">
            {decisionCopy.auditFooterNote}
          </p>
        </section>
      ) : null}
      {footerTarget === undefined ? submitAction : footerTarget && createPortal(submitAction, footerTarget)}
      {surface.confirmation}
    </section>
  );
}

// Room names for narrowing come only from the candidate read (ADR-0154 decision 5); the selected detail carries
// the requested target alone. Mounted only while a Site request is being approved.
function SiteApprovalScopeSelect({
  site,
  target,
  refetch,
  value,
  onChange,
  disabled,
}: {
  site: string;
  target: ScopeTarget;
  refetch: () => unknown;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const lang = useHostLang();
  const decisionCopy = PERMISSION_DECISION_TEXT[lang];
  const scopeCopy = GRANT_SCOPE_TEXT[lang];
  const { kind, rooms } = target;
  const shownValue = value === REQUESTED_SCOPE || rooms.includes(target.draft.room) ? value : '';
  return (
    <>
      <label
        htmlFor="permission-approval-scope"
        className="flex flex-col gap-2 text-sm text-text-secondary"
      >
        {decisionCopy.approvalScope}
        <Select value={shownValue} onValueChange={onChange} disabled={disabled}>
          <SelectTrigger id="permission-approval-scope" aria-label={decisionCopy.approvalScope}>
            <SelectValue placeholder={scopeCopy.roomPlaceholder} />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value={REQUESTED_SCOPE}>{formatPermissionScopeTarget('site', site, undefined, lang)}</SelectItem>
              {rooms.map((room) => (
                <SelectItem key={room} value={`${ROOM_PREFIX}${room}`}>
                  {formatPermissionScopeTarget('site_room', site, room, lang)}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </label>
      {kind === 'error' ? (
        <PermissionScopeCandidatesStatus id="permission-approval-scope-status"
          state={{ kind, notice: target.notice }} refetch={refetch} retry={scopeCopy.retry} />
      ) : null}
    </>
  );
}
