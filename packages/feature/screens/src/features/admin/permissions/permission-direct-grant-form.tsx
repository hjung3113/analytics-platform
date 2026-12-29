import {
  adminModuleBypassFor,
  isCapability,
  isDeclaredCapabilityId,
  isTokenOnlyCapability,
  CAPABILITIES,
  PERMISSION_BATCH_MAX_ITEMS,
  type DeclaredCapabilityItem,
  type PermissionGrantAdminItem,
  type PermissionGrantOptions,
} from '@ap/feature-shared';
import {
  Button,
  Label,
  Checkbox,
  DatePicker,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  disambiguatePersonLabels,
  personFallbackLabel,
  useFormSurface,
  useSurfacePaused,
  type PersonLabelOption,
} from '@ap/ui';
import { GROUPED_SELECTION_MESSAGES, GroupedSelectionList } from '@ap/ui';
import { declaredSelectionItem, groupPermissionItems, permissionSelectionItem } from '../../../lib/copy/permission-selection';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import { adminDataBoundary, canAcceptAdminWrite } from '../../../lib/api/admin-read-denial';
import { useDeclaredCapabilities } from '../../../lib/api/declared-capabilities';
import { mapUnknownError } from '../../../lib/api/errorMapper';
import { mintIdempotencyKey } from '../../../lib/api/idempotency';
import { useMeBridge } from '../../../lib/api/me';
import { fetchPermissionGrantOptions, permissionGrantOptionsKey } from '../../../lib/api/permission-admin';
import { ApiError } from '../../../lib/api/types';
import { rejectedPermissionItem } from '../../../lib/api/permission-batch-error';
import { usePermissionGroups } from '../../../lib/api/permission-groups';
import { GRANT_DATE_MESSAGES, PERMISSION_GRANTS_COPY } from '../../../lib/copy/permission-grants';
import { getCapabilityDisplayLabel } from '../../../lib/copy/capabilities';
import {
  GRANT_SCOPE_TEXT,
  formatPermissionScopeTarget,
} from '../../../lib/copy/permission-scope';
import {
  PermissionScopeTargetFields,
  evaluateScopeTarget,
  scopeTargetMissing,
} from '../../../components/PermissionScopeTargetFields';
import { usePermissionScopeCandidates } from '../../../lib/api/permission-scope-candidates';
import { useWorkspaceActors } from '../../../lib/cross-system/useWorkspaceActors';
import { HostLink, useHostLang, useHostSeam, useOptionalHostNavigate } from '../../../lib/host/host-seam';
import { shortId } from '../../../lib/identity';

import { useConfirmedQueryValue } from '../../../lib/query/useConfirmedQueryValue';
import type { PermissionSelfApproval } from '../settings/use-workspace-settings.js';
import {
  judgeSelfTargetedPermissionAction,
  useConfirmedSessionActor,
} from './self-targeted-permission-policy.js';
import { useDirectPermissionGrant, useDirectPermissionGrantBatch } from './useDirectPermissionGrant.js';
import { PermissionGrantScopeSelect, type GrantScopeKind } from './permission-grant-scope-selects';

type DirectGrantCandidate = PermissionGrantOptions['candidates'][number];

export type DirectGrantDraft = {
  actorId: string;
  capability: string;
  managedSystemId: string | null;
  /** A Site or 공정 grant of `scope.read` (the blocked place's target, #3764); absent = a Managed System grant. */
  scope?: { kind: 'site' | 'site_room'; site: string; room: string };
  reason: string;
  expirationDate: string;
};

export type DirectGrantReadFollowUp = {
  actorId: string;
  managedSystemId: string | null;
  reason: string;
  expirationDate: string;
};

type GrantLang = keyof typeof PERMISSION_GRANTS_COPY;
type GrantCopy = (typeof PERMISSION_GRANTS_COPY)[GrantLang];

/** Names the grant unit too: a right granted per Site or process is another choice than the same right workspace-wide. */
function grantKey(capability: string, managedSystemId: string | null, perSite: boolean): string {
  return `${capability}|${perSite ? 'scope' : managedSystemId ?? 'workspace'}`;
}

function candidateKey(candidate: DirectGrantCandidate): string {
  return grantKey(candidate.capability, candidate.managed_system_id, candidate.scope_kinds !== undefined);
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((item) => set.has(item));
}

function presetScopeCandidates(candidates: DirectGrantCandidate[], capabilities: readonly string[], system: string) {
  if (!system) return [];
  return candidates.filter(candidate => {
    if (!capabilities.includes(candidate.capability)) return false;
    if (system === 'workspace') return candidate.managed_system_id === null;
    if (candidate.managed_system_id === system) return true;
    return candidate.managed_system_id === null && !candidates.some(item => item.capability === candidate.capability && item.managed_system_id !== null);
  });
}

type ActorOption = {
  id: string;
  display_name: string;
  email: string;
  actor_type: string;
};

function buildRecipientOptionLabels(
  allActors: readonly ActorOption[],
  copy: GrantCopy,
): ReadonlyMap<string, string> {
  const unavailableText = copy.personNameUnavailable;
  const entries: PersonLabelOption[] = allActors.map((actor) =>
    actor.actor_type === 'system'
      ? { id: actor.id, text: `${actor.display_name} · ${copy.directGrant.systemActorTag}` }
      : { id: actor.id, displayName: actor.display_name, email: actor.email, unavailableText },
  );
  const resolved = disambiguatePersonLabels(entries);
  const labels = new Map<string, string>();
  allActors.forEach((actor, index) => {
    const text = resolved[index];
    if (text !== undefined) labels.set(actor.id, text);
  });
  return labels;
}

function actorOptionLabel(
  actor: ActorOption,
  recipientLabels: ReadonlyMap<string, string>,
  copy: GrantCopy,
): string {
  const resolved = recipientLabels.get(actor.id);
  if (resolved !== undefined) return resolved;
  if (actor.actor_type === 'system') {
    return `${actor.display_name} · ${copy.directGrant.systemActorTag}`;
  }
  return personFallbackLabel({
    id: actor.id,
    displayName: actor.display_name,
    email: actor.email,
    unavailableText: copy.personNameUnavailable,
  });
}

function formatRecipientSummary({
  recipient,
  directoryActor,
  directoryPending,
  actorType,
  copy,
}: {
  recipient: PermissionGrantOptions['recipient'];
  directoryActor: { display_name: string; email: string } | undefined;
  directoryPending: boolean;
  actorType: 'internal_member' | 'system' | undefined;
  copy: GrantCopy;
}): string {
  if (actorType === 'system') {
    return `${recipient.display_name} · ${copy.directGrant.systemActorTag}`;
  }
  const ownName = personFallbackLabel({
    id: recipient.id,
    displayName: recipient.display_name,
    unavailableText: '',
  });
  const name = personFallbackLabel({
    id: recipient.id,
    displayName: ownName || directoryActor?.display_name,
    email: directoryActor?.email,
    pending: directoryPending,
    unavailableText: copy.personNameUnavailable,
  });
  // Recipient type not yet confirmed by the workspace actor list: claim neither person nor system.
  if (actorType === undefined) return name;
  return `${name} · ${roleLevelLabel(recipient.role_level)}`;
}
function candidateLabel(
  candidate: DirectGrantCandidate,
  managedSystemNames: Record<string, string>,
  declared: readonly DeclaredCapabilityItem[],
  lang: GrantLang,
): string {
  const copy = PERMISSION_GRANTS_COPY[lang];
  // A Site·process candidate has no scope of its own yet; the chosen target names it.
  if (candidate.scope_kinds !== undefined) return getCapabilityDisplayLabel(candidate.capability, declared, lang);
  const scope = candidate.managed_system_id
    ? (managedSystemNames[candidate.managed_system_id] ??
      `${copy.directGrant.system} · ${shortId(candidate.managed_system_id)}`)
    : copy.workspaceAll;
  return `${getCapabilityDisplayLabel(candidate.capability, declared, lang)} · ${scope}`;
}

function toFutureExpiration(value: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const expiresAt = `${value}T23:59:59.000Z`;
  const timestamp = Date.parse(expiresAt);
  if (
    !Number.isFinite(timestamp) ||
    new Date(timestamp).toISOString().slice(0, 10) !== value ||
    timestamp <= Date.now()
  ) {
    return undefined;
  }
  return expiresAt;
}

function minimumExpirationDate(): string {
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  return Date.parse(`${today}T23:59:59.000Z`) > now
    ? today
    : new Date(now + 86_400_000).toISOString().slice(0, 10);
}

function conflictDestination(
  error: unknown,
  copy: GrantCopy['directGrant'],
): { href: string; label: string; closesDialog: boolean } | null {
  if (!(error instanceof ApiError) || !error.detail) return null;
  if (
    error.code === 'conflict.permission_request_duplicate' &&
    typeof error.detail.review_route === 'string'
  ) {
    return {
      href: error.detail.review_route,
      label: copy.reviewLink,
      closesDialog: false,
    };
  }
  if (
    error.code === 'conflict.capability_already_denied' &&
    typeof error.detail.lift_route === 'string'
  ) {
    return {
      href: error.detail.lift_route,
      label: copy.denyLink,
      closesDialog: true,
    };
  }
  return null;
}

export function PermissionDirectGrantForm({
  open,
  draft,
  selectionContext,
  managedSystemNames,
  activeGrants,
  cacheReturnedGrant,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  draft?: DirectGrantDraft;
  selectionContext: string;
  managedSystemNames: Record<string, string>;
  activeGrants: PermissionGrantAdminItem[];
  cacheReturnedGrant: (item: PermissionGrantAdminItem) => void;
  onOpenChange: (open: boolean) => void;
  onCreated: (
    item: PermissionGrantAdminItem,
    submittedContext: string,
    followUp: DirectGrantReadFollowUp | null,
  ) => void;
}) {
  const copy = PERMISSION_GRANTS_COPY[useHostLang()];
  const directGrant = copy.directGrant;
  const actors = useWorkspaceActors({ retry: false });
  const navigate = useOptionalHostNavigate();
  const [actorId, setActorId] = React.useState('');
  const [recipientKind, setRecipientKind] = React.useState<'person' | 'system'>('person');
  const [recipientKindEdited, setRecipientKindEdited] = React.useState(false);
  const [fieldsDirty, setFieldsDirty] = React.useState(false);
  const [pendingOwner, setPendingOwner] = React.useState<symbol | null>(null);
  const busy = pendingOwner !== null;
  const setPendingFor = React.useCallback((owner: symbol, nextPending: boolean) => {
    setPendingOwner((current) => (nextPending ? owner : current === owner ? null : current));
  }, []);
  const paused = useSurfacePaused();
  const [seenOpen, setSeenOpen] = React.useState(open);
  const [seenDraft, setSeenDraft] = React.useState(draft);
  if (open !== seenOpen || draft !== seenDraft) {
    setSeenOpen(open);
    setSeenDraft(draft);
    setRecipientKindEdited(false);
    setFieldsDirty(false);
    if (!open) {
      setActorId('');
      setRecipientKind('person');
    } else if (draft) setActorId(draft.actorId);
  }
  // #1806: restore a draft recipient's kind from the workspace actor list
  // once the list names its type; a system Actor draft must not reopen as a
  // person. Until then the form claims neither person nor system.
  React.useEffect(() => {
    if (!open || !draft || actorId !== draft.actorId) return;
    const actor = (actors.actors ?? []).find((item) => item.id === draft.actorId);
    if (!actor) return;
    setRecipientKind(actor.actor_type === 'system' ? 'system' : 'person');
  }, [open, draft, actorId, actors.actors]);
  const actorSelectId = React.useId();
  const recipientKindSelectId = React.useId();
  const grantOptionsQuery = useQuery({
    queryKey: permissionGrantOptionsKey(actorId),
    queryFn: ({ signal }) => fetchPermissionGrantOptions(actorId, signal),
    enabled: open && actorId !== '',
    retry: false,
    staleTime: 0,
  });
  const grantOptions =
    open &&
    actorId !== '' &&
    !grantOptionsQuery.isPending &&
    grantOptionsQuery.data?.recipient.id === actorId
      ? grantOptionsQuery.data
      : undefined;
  const recipientOptionLabels = React.useMemo(
    () => buildRecipientOptionLabels(actors.actors ?? [], copy),
    [actors.actors, copy],
  );
  const recipientActors = React.useMemo(
    () =>
      (actors.actors ?? []).filter((actor) =>
        recipientKind === 'system'
          ? actor.actor_type === 'system'
          : actor.actor_type !== 'system',
      ),
    [actors.actors, recipientKind],
  );
  // Look the recipient up across the whole workspace actor list: a restored
  // draft recipient stays typed and labeled even while its kind filter has
  // not caught up yet.
  const selectedActor = (actors.actors ?? []).find((actor) => actor.id === actorId);

  const prefilledDraft = draft?.actorId === actorId ? draft : undefined;
  const draftActor = draft ? (actors.actors ?? []).find((item) => item.id === draft.actorId) : undefined;
  const baselineRecipientKind: 'person' | 'system' = draft
    ? draftActor?.actor_type === 'system'
      ? 'system'
      : 'person'
    : 'person';
  const outerDirty =
    actorId !== (draft?.actorId ?? '') ||
    (recipientKindEdited && recipientKind !== baselineRecipientKind);
  const dirty = open && (outerDirty || fieldsDirty);

  const surface = useFormSurface({
    values: { actorId, recipientKind, fieldsDirty },
    dirty,
    active: open,
    modal: true,
    leaves: 'address',
    onSubmit: () => {},
    onClose: () => onOpenChange(false),
  });

  React.useEffect(() => {
    if (open) return;
    setPendingOwner(null);
  }, [open]);

  function handleActorChange(nextActorId: string) {
    if (busy || nextActorId === actorId) return;
    const proceed = () => {
      setFieldsDirty(false);
      setActorId(nextActorId);
    };
    if (fieldsDirty) surface.requestExit(proceed);
    else proceed();
  }
  function handleRecipientKindChange(kind: string) {
    if (busy) return;
    const nextKind = kind === 'system' ? 'system' : 'person';
    if (nextKind === recipientKind) return;
    const stillSelectable = (actors.actors ?? []).some(
      (actor) =>
        actor.id === actorId &&
        (nextKind === 'system'
          ? actor.actor_type === 'system'
          : actor.actor_type !== 'system'),
    );
    const proceed = () => {
      setRecipientKindEdited(true);
      setRecipientKind(nextKind);
      if (!stillSelectable) {
        setFieldsDirty(false);
        setActorId('');
      }
    };
    if (fieldsDirty && !stillSelectable) surface.requestExit(proceed);
    else proceed();
  }

  function handleCreated(
    item: PermissionGrantAdminItem,
    submittedContext: string,
    followUp: DirectGrantReadFollowUp | null,
  ) {
    surface.markSaved();
    setFieldsDirty(false);
    onCreated(item, submittedContext, followUp);
  }

  function handleLeaveLink(event: React.MouseEvent<HTMLElement>, href: string, closesDialog: boolean) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    if (dirty) {
      event.preventDefault();
      surface.requestExit(() => {
        if (closesDialog) onOpenChange(false);
        navigate?.(href);
      });
      return;
    }
    if (closesDialog) onOpenChange(false);
  }

  function retryActors() {
    void actors.refetch();
  }

  function retryGrantOptions() {
    void grantOptionsQuery.refetch();
  }

  return (
    <>
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          if (paused) onOpenChange(false);
          else surface.requestExit();
        } else onOpenChange(true);
      }}
    >
      {open ? (
        <DialogContent
          className="flex max-h-screen flex-col break-keep"
          closeLabel={directGrant.cancel}
          data-testid="permission-direct-grant-dialog"
        >
          <DialogHeader className="shrink-0">
            <DialogTitle>{directGrant.title}</DialogTitle>
            <DialogDescription>{directGrant.description}</DialogDescription>
          </DialogHeader>
          <div className="flex shrink-0 flex-col gap-4">
            <label
              className="flex flex-col gap-2 text-sm text-text-secondary"
              htmlFor={recipientKindSelectId}
            >
              {directGrant.recipientKindLabel}
              <Select
                value={recipientKind}
                onValueChange={handleRecipientKindChange}
                disabled={busy}
              >
                <SelectTrigger
                  id={recipientKindSelectId}
                  aria-label={directGrant.recipientKindLabel}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="person">
                      {directGrant.recipientKindPerson}
                    </SelectItem>
                    <SelectItem value="system">
                      {directGrant.recipientKindSystem}
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </label>
            <label
              className="flex flex-col gap-2 text-sm text-text-secondary"
              htmlFor={actorSelectId}
            >
              {directGrant.actorLabel}
              <Select value={actorId} onValueChange={handleActorChange} disabled={busy}>
                <SelectTrigger id={actorSelectId} aria-label={directGrant.actorLabel}>
                  <SelectValue placeholder={directGrant.actorPlaceholder}>
                    {selectedActor ? actorOptionLabel(selectedActor, recipientOptionLabels, copy) : undefined}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {recipientActors.map((actor) => (
                      <SelectItem key={actor.id} value={actor.id}>
                        {actorOptionLabel(actor, recipientOptionLabels, copy)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </label>
            {recipientKind === 'system' &&
            !actors.isPending &&
            !actors.isError &&
            recipientActors.length > 0 ? (
              <p
                className="text-xs text-text-muted"
                data-testid="direct-grant-system-actor-note"
              >
                {directGrant.systemActorNote}
              </p>
            ) : null}
            {actors.isPending ? (
              <p className="text-xs text-text-muted">{directGrant.actorLoading}</p>
            ) : null}
            {actors.isError ? (
              <div className="flex items-center gap-2 text-xs text-text-danger-label">
                <p>{directGrant.actorError}</p>
                <Button type="button" size="sm" variant="ghost" onClick={retryActors}>
                  {directGrant.retry}
                </Button>
              </div>
            ) : null}
            {!actors.isPending && !actors.isError && recipientActors.length === 0 ? (
              <p className="text-xs text-text-muted">{directGrant.actorEmpty}</p>
            ) : null}
            {actorId !== '' && grantOptionsQuery.isPending ? (
              <p className="text-xs text-text-muted">{directGrant.optionLoading}</p>
            ) : null}
            {actorId !== '' && grantOptionsQuery.isError ? (
              <div className="flex items-center gap-2 text-xs text-text-danger-label">
                <p>{directGrant.optionError}</p>
                <Button type="button" size="sm" variant="ghost" onClick={retryGrantOptions}>
                  {directGrant.retry}
                </Button>
              </div>
            ) : null}
            {grantOptions && grantOptions.candidates.length === 0 ? (
              <p className="text-xs text-text-muted">{directGrant.optionEmpty}</p>
            ) : null}
          </div>
          {grantOptions && grantOptions.candidates.length > 0 ? (
            <DirectGrantFields
              key={grantOptions.recipient.id}
              options={grantOptions}
              managedSystemNames={managedSystemNames}
              activeGrants={activeGrants}
              recipientActorType={selectedActor?.actor_type}
              recipientDirectoryActor={selectedActor}
              recipientActorPending={actors.isPending}
              selectionContext={selectionContext}
              cacheReturnedGrant={cacheReturnedGrant}
              onClose={() => surface.requestExit()}
              onCreated={handleCreated}
              onPendingChange={setPendingFor}
              onDirtyChange={setFieldsDirty}
              onLeaveLink={handleLeaveLink}
              {...(prefilledDraft
                ? {
                    initialCandidateKey: grantKey(prefilledDraft.capability, prefilledDraft.managedSystemId, prefilledDraft.scope !== undefined),
                    ...(prefilledDraft.scope ? { initialScope: prefilledDraft.scope } : {}),
                    initialReason: prefilledDraft.reason,
                    initialExpirationDate: prefilledDraft.expirationDate,
                  }
                : {})}
            />
          ) : (
            <DialogFooter className="shrink-0">
              <Button type="button" variant="secondary" onClick={() => surface.requestExit()}>
                {directGrant.cancel}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      ) : null}
    </Dialog>
    {surface.confirmation}
    </>
  );
}

function DirectGrantFields({
  options,
  managedSystemNames,
  recipientActorType,
  recipientDirectoryActor,
  recipientActorPending,
  activeGrants,
  selectionContext,
  cacheReturnedGrant,
  onClose,
  onCreated,
  onPendingChange,
  onDirtyChange,
  onLeaveLink,
  initialCandidateKey = '',
  initialScope,
  initialReason = '',
  initialExpirationDate = '',
}: {
  options: PermissionGrantOptions;
  managedSystemNames: Record<string, string>;
  /** Known from the workspace actor list; `undefined` while unconfirmed. */
  recipientActorType: 'internal_member' | 'system' | undefined;
  recipientDirectoryActor: { display_name: string; email: string } | undefined;
  recipientActorPending: boolean;
  activeGrants: PermissionGrantAdminItem[];
  selectionContext: string;
  cacheReturnedGrant: (item: PermissionGrantAdminItem) => void;
  onClose: () => void;
  onCreated: (
    item: PermissionGrantAdminItem,
    submittedContext: string,
    followUp: DirectGrantReadFollowUp | null,
  ) => void;
  onPendingChange: (owner: symbol, pending: boolean) => void;
  onDirtyChange: (dirty: boolean) => void;
  onLeaveLink: (event: React.MouseEvent<HTMLElement>, href: string, closesDialog: boolean) => void;
  initialCandidateKey?: string;
  initialScope?: { kind: 'site' | 'site_room'; site: string; room: string };
  initialReason?: string;
  initialExpirationDate?: string;
}) {
  const client = useQueryClient();
  const me = useMeBridge();
  const { signedInActorId, identityPending } = useConfirmedSessionActor(me);
  const { canLink, lang = 'ko' } = useHostSeam();
  const copy = PERMISSION_GRANTS_COPY[lang];
  const directGrant = copy.directGrant;
  const scopeCopy = GRANT_SCOPE_TEXT[lang];
  const [selectedCandidateKeys, setSelectedCandidateKeys] = React.useState<string[]>(initialCandidateKey ? [initialCandidateKey] : []);
  const [submittedCandidates, setSubmittedCandidates] = React.useState<DirectGrantCandidate[]>([]);
  const [grantScopeKind, setGrantScopeKind] = React.useState<GrantScopeKind>(initialScope?.kind ?? 'managed_system');
  const groups = usePermissionGroups({ kind: 'operator' }, grantScopeKind === 'managed_system');
  const [presetSystem, setPresetSystem] = React.useState('');
  const [presetOrigin, setPresetOrigin] = React.useState<string | null>(null);
  const [scopeSite, setScopeSite] = React.useState(initialScope?.site ?? '');
  const [scopeRoom, setScopeRoom] = React.useState(initialScope?.room ?? '');
  // Advisory candidates that name the Site·공정 kinds: `scope.read` and the declared capabilities granted that way
  // (ADR-0192). Their catalog values come from the candidate read.
  const scopeCandidates = options.candidates.filter((candidate) => candidate.scope_kinds !== undefined);
  const scopeReadCandidate = scopeCandidates.find((candidate) => candidate.capability === 'scope.read');
  const systemCandidates = options.candidates.filter((candidate) => candidate.scope_kinds === undefined);
  // ADR-0157: declared capabilities come from the server's grant options (already filtered by the recipient's Role Level).
  const declaredCandidateIds = [...new Set(systemCandidates.map((candidate) => candidate.capability).filter(isDeclaredCapabilityId))];
  const declared = useDeclaredCapabilities(options.candidates.some((candidate) => isDeclaredCapabilityId(candidate.capability)));
  const scopeGrant = grantScopeKind !== 'managed_system' ? grantScopeKind : null;
  const scopeDraft =
    scopeGrant !== null ? { kind: scopeGrant, site: scopeSite, room: scopeRoom } : null;
  const [reason, setReason] = React.useState(initialReason);
  const [expirationDate, setExpirationDate] = React.useState(initialExpirationDate);
  const [expirationDraftValid, setExpirationDraftValid] = React.useState(true);
  const [governanceConfirmed, setGovernanceConfirmed] = React.useState(false);
  const [policyCitation, setPolicyCitation] = React.useState('');
  const [peerReviewerAbsence, setPeerReviewerAbsence] = React.useState('');
  const mounted = React.useRef(false);
  const submitting = React.useRef(false);
  const intent = React.useRef<{ fingerprint: string; key: string } | null>(null);
  const summaryId = React.useId();
  const reasonId = React.useId();
  const expirationId = React.useId();
  const governanceId = React.useId();
  const policyCitationId = React.useId();
  const peerReviewerAbsenceId = React.useId();
  const mutation = useDirectPermissionGrant(cacheReturnedGrant);
  const batchMutation = useDirectPermissionGrantBatch(cacheReturnedGrant);
  const pending = mutation.isPending || batchMutation.isPending;

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const fieldsDirty =
    !sameStringSet(selectedCandidateKeys, initialCandidateKey ? [initialCandidateKey] : []) ||
    grantScopeKind !== (initialScope?.kind ?? 'managed_system') ||
    scopeSite !== (initialScope?.site ?? '') ||
    scopeRoom !== (initialScope?.room ?? '') ||
    presetOrigin !== null ||
    presetSystem !== '' ||
    reason.trim() !== initialReason.trim() ||
    expirationDate !== initialExpirationDate ||
    !expirationDraftValid ||
    governanceConfirmed ||
    policyCitation.trim().length > 0 ||
    peerReviewerAbsence.trim().length > 0;
  const onDirtyChangeRef = React.useRef(onDirtyChange);
  React.useLayoutEffect(() => {
    onDirtyChangeRef.current = onDirtyChange;
  });
  React.useEffect(() => {
    onDirtyChangeRef.current(fieldsDirty);
    return () => onDirtyChangeRef.current(false);
  }, [fieldsDirty]);

  // What can be sent is what the present mode offers in the last read. A key that is no longer offered blocks sending
  // until the next choice, which drops it.
  const offeredCandidates = scopeGrant !== null ? scopeCandidates : systemCandidates;
  const stillOffered = (keys: string[]) => keys.filter(key => offeredCandidates.some(item => candidateKey(item) === key));
  const selectedCandidates = selectedCandidateKeys.flatMap(key => {
    const candidate = offeredCandidates.find(item => candidateKey(item) === key);
    return candidate ? [candidate] : [];
  });
  const selectedCandidate = selectedCandidates[0];
  // With `scope.read` alone there is nothing to choose. A choice the server no longer offers must stay correctable.
  const showScopeCapabilities = scopeCandidates.some(candidate => candidate !== scopeReadCandidate) ||
    (scopeCandidates.length > 0 && selectedCandidate === undefined);
  const showScopeTarget = scopeGrant !== null && !(showScopeCapabilities && !selectedCandidate);
  const scopeCapability = selectedCandidate?.capability ?? 'scope.read';
  const scopeCatalog = usePermissionScopeCandidates(scopeCapability, showScopeTarget);
  // Until the catalog has been read once there is nothing to judge a linked target against; the server still decides.
  const missingScope = scopeDraft === null ? null : scopeTargetMissing(scopeDraft);
  const scopeReady = scopeDraft === null || (missingScope === null && (scopeCatalog.data === undefined ||
    evaluateScopeTarget({ isPending: false, isError: false, data: scopeCatalog.data }, scopeDraft, 'grant').kind === 'ready'));
  // With no Site or process on offer the form shows no field to choose in, so the footer gives that cause.
  const offeredScope = scopeDraft === null || !showScopeTarget ? null : evaluateScopeTarget(scopeCatalog, scopeDraft, 'grant', { copy: scopeCopy });
  const labelOf = (candidate: DirectGrantCandidate) => candidateLabel(candidate, managedSystemNames, declared, lang);
  let missingScopeNotice: string | null = null;
  let selectedSummary = directGrant.noneSelected;
  if (scopeDraft && selectedCandidate) {
    if (!scopeReady && offeredScope !== null && (offeredScope.kind === 'loading' || offeredScope.kind === 'error' || offeredScope.kind === 'no-sites' || offeredScope.kind === 'no-rooms')) {
      missingScopeNotice = offeredScope.notice;
    } else if (missingScope === 'site') {
      missingScopeNotice = scopeDraft.kind === 'site_room' ? scopeCopy.siteAndRoomMissing : scopeCopy.siteMissing;
    } else if (missingScope === 'room') {
      missingScopeNotice = scopeCopy.roomMissing;
    }
    if (missingScopeNotice !== null) {
      selectedSummary = `${labelOf(selectedCandidate)} · ${missingScopeNotice}`;
    } else if (scopeReady) {
      const scopeLabel = formatPermissionScopeTarget(scopeDraft.kind, scopeDraft.site, scopeDraft.room, lang);
      selectedSummary = directGrant.selected(`${labelOf(selectedCandidate)} · ${scopeLabel}`);
    }
  } else if (selectedCandidate) {
    selectedSummary = directGrant.selected(selectedCandidates.map(labelOf).join(', '));
  }
  // The Admin role satisfies a capability only where a module bypass says so (`CAPABILITY_META.adminModuleBypass`);
  // elsewhere the grant changes what the Admin holds, so the note covers the chosen targets only when all are bypassed.
  const adminAlreadyHolds = options.recipient.role_level === 'admin'
    && selectedCandidates.length > 0
    && selectedCandidates.every(candidate => isCapability(candidate.capability) && adminModuleBypassFor(candidate.capability) !== 'none');
  const originGroup = (groups.data ?? []).find(group => group.id === presetOrigin && selectedCandidates.length > 0 && selectedCandidates.every(candidate => presetScopeCandidates(systemCandidates, group.capabilities, presetSystem).includes(candidate)));
  const batch = scopeGrant === null && (selectedCandidates.length > 1 || originGroup !== undefined);
  const overLimit = selectedCandidateKeys.length > PERMISSION_BATCH_MAX_ITEMS;
  const rejectedCandidate = rejectedPermissionItem(batchMutation.error, submittedCandidates);
  // Held = an active (non-expired) grant the screen already loaded for this recipient that still authorizes.
  // A department-rule grant the rule policy excludes (`authorizes: false`, #2409) authorizes nothing: the tuple
  // stays grantable, and the notice names that row separately.
  const matchingGrants = (candidate: DirectGrantCandidate) => activeGrants.filter(
    (item) =>
      item.actor_id === options.recipient.id &&
      (item.expires_at === null || Date.parse(item.expires_at) > Date.now()) &&
      grantKey(item.capability, item.managed_system_id, (item.scope_kind ?? 'managed_system') !== 'managed_system') === candidateKey(candidate),
  );
  const heldEntries = systemCandidates.flatMap((candidate) => {
    const grant = matchingGrants(candidate).find(item => item.authorizes !== false);
    return grant ? [{ grant, candidate }] : [];
  });
  const excludedRuleEntries = systemCandidates.flatMap((candidate) => {
    if (heldEntries.some(entry => entry.candidate === candidate)) return [];
    const grant = matchingGrants(candidate).find(item => item.authorizes === false);
    return grant ? [{ grant, candidate }] : [];
  });
  const optionsQueryKey = permissionGrantOptionsKey(options.recipient.id);
  const confirmedGrantOptions = useConfirmedQueryValue<PermissionGrantOptions>(
    optionsQueryKey,
    (data) => (data.recipient.id === options.recipient.id ? data : undefined),
  );
  const confirmedSelfPolicy = useConfirmedQueryValue<PermissionGrantOptions, PermissionSelfApproval>(
    optionsQueryKey,
    (data) => {
      if (data.recipient.id !== options.recipient.id) return undefined;
      if (data.self_policy === 'allowed' && !data.self_approval_required) return undefined;
      return data.self_policy;
    },
  );
  const selfGrantDecision = judgeSelfTargetedPermissionAction(
    {
      kind: 'compare',
      targetActorId: options.recipient.id,
      signedInActorId,
      identityPending,
    },
    { currentPolicy: confirmedSelfPolicy },
  );
  const isSelfGrant = selfGrantDecision.isSelf === true;
  const selfGrantForbidden = selfGrantDecision.verdict === 'blocked';
  const selfIdentityPending =
    selfGrantDecision.verdict === 'unknown' && selfGrantDecision.cause === 'identity_pending';
  const selfIdentityFailed =
    selfGrantDecision.verdict === 'unknown' && selfGrantDecision.cause === 'identity_failed';
  const selfPolicyPending =
    selfGrantDecision.verdict === 'unknown' && selfGrantDecision.cause === 'policy_pending';
  const selfPolicyUnconfirmed =
    selfGrantDecision.verdict === 'unknown' && selfGrantDecision.cause === 'policy_failed';
  const optionsPending = confirmedGrantOptions.state === 'unknown';
  const selfEnvelopeRequired = isSelfGrant && options.self_policy === 'allowed';
  const selfEnvelopeReady =
    !selfEnvelopeRequired ||
    (policyCitation.trim().length > 0 && peerReviewerAbsence.trim().length > 0);
  const governanceRequired = selectedCandidates.some(candidate => candidate.governance_required);
  const expiration = expirationDate === '' ? undefined : toFutureExpiration(expirationDate);
  const expirationInvalid =
    !expirationDraftValid || (expirationDate !== '' && expiration === undefined);
  const expirationReady = expirationDate === '' || expiration !== undefined;
  // A denied voc.read prerequisite only shows its guidance and deny-list link: the grant itself stays allowed, as before #2420.
  const preflightBlocked = selectedCandidates.some(candidate => candidate.preflight.state !== 'available');
  const reasonReady = reason.trim().length > 0 && reason.trim().length <= 2000;
  const blocked = directGrant.blocked;
  // The one source of «권한 부여» being disabled: every blocking condition names itself, so a new condition cannot disable the
  // button without a reason (#2574). Order follows the form, top to bottom.
  const blockers: readonly [boolean, string | { describedBy: string }][] = [
    [selfIdentityPending, directGrant.sessionLoading],
    [selfIdentityFailed, directGrant.sessionUnavailable],
    [optionsPending, directGrant.optionLoading],
    [selectedCandidate === undefined || selectedCandidates.length !== selectedCandidateKeys.length, blocked.select],
    [!scopeReady, missingScopeNotice === null ? blocked.select : { describedBy: summaryId }],
    [overLimit, directGrant.batchLimit(PERMISSION_BATCH_MAX_ITEMS)],
    [preflightBlocked, blocked.preflight],
    [selfGrantForbidden, directGrant.selfForbidden],
    [selfPolicyPending, directGrant.optionLoading],
    [selfPolicyUnconfirmed, directGrant.selfPolicyUnavailable],
    [!reasonReady, blocked.reason],
    [!expirationReady || expirationInvalid, blocked.expiration],
    [!selfEnvelopeReady, blocked.selfEnvelope],
    [governanceRequired && !governanceConfirmed, blocked.governance],
    [pending, blocked.pending],
  ];
  const submitBlockedReason = blockers.find(([blocking]) => blocking)?.[1];
  const canSubmit = submitBlockedReason === undefined;
  const submitError = batchMutation.error ?? mutation.error;
  const submitErrorDestination = conflictDestination(submitError, directGrant);
  const mappedError = submitError ? mapUnknownError(submitError, { lang }).message : null;

  function clearErrorAndUpdate(update: () => void) {
    mutation.reset();
    batchMutation.reset();
    update();
  }

  function submit() {
    if (!canSubmit || submitting.current || !selectedCandidate) return;
    const body = {
      actor_id: options.recipient.id,
      capability: selectedCandidate.capability,
      ...(selectedCandidate.managed_system_id !== null
        ? { managed_system_id: selectedCandidate.managed_system_id }
        : {}),
      ...(scopeDraft !== null
        ? {
            scope_kind: scopeDraft.kind,
            scope_site: scopeDraft.site,
            ...(scopeDraft.kind === 'site_room' ? { scope_room: scopeDraft.room } : {}),
          }
        : {}),
      ...(expiration !== undefined ? { expires_at: expiration } : {}),
      reason: reason.trim(),
      ...(selfEnvelopeRequired
        ? {
            self_approval: {
              policy_citation: policyCitation.trim(),
              peer_reviewer_absence: peerReviewerAbsence.trim(),
            },
          }
        : {}),
    };
    const batchBody = {
      ...(originGroup ? { permission_group_id: originGroup.id } : {}),
      actor_id: body.actor_id,
      items: selectedCandidates.map(candidate => ({ capability: candidate.capability,
        ...(candidate.managed_system_id !== null ? { managed_system_id: candidate.managed_system_id } : {}) })),
      reason: body.reason,
      ...(body.expires_at !== undefined ? { expires_at: body.expires_at } : {}),
      ...(body.self_approval !== undefined ? { self_approval: body.self_approval } : {}),
    };
    const fingerprint = JSON.stringify(batch ? batchBody : body);
    if (intent.current?.fingerprint !== fingerprint) {
      intent.current = { fingerprint, key: mintIdempotencyKey() };
    }
    const idempotencyKey = intent.current.key;
    const submittedContext = selectionContext;
    const readPrerequisite = selectedCandidate.prerequisites?.find(
      (item) => item.capability === 'voc.read',
    );
    const followUp: DirectGrantReadFollowUp | null =
      readPrerequisite?.state === 'missing'
        ? {
            actorId: options.recipient.id,
            managedSystemId: readPrerequisite.managed_system_id,
            reason: reason.trim(),
            expirationDate,
          }
        : null;
    const pendingToken = Symbol('direct-grant-submit');
    submitting.current = true;
    onPendingChange(pendingToken, true);
    setSubmittedCandidates(selectedCandidates);
    const boundary = adminDataBoundary(client);
    const request = batch
      ? batchMutation.mutateAsync({ body: batchBody, idempotencyKey }).then(result => result.items[0])
      : mutation.mutateAsync({ body, idempotencyKey });
    void request
      .then((item) => {
        intent.current = null;
        if (mounted.current && item && canAcceptAdminWrite(client, boundary)) {
          onCreated(item, submittedContext, batch ? null : followUp);
        }
      })
      .catch(() => {
        // The draft and its idempotency key remain available for an explicit retry.
      })
      .finally(() => {
        submitting.current = false;
        onPendingChange(pendingToken, false);
      });
  }

  return (
    <>
      <section className="flex min-h-0 flex-col gap-4 overflow-y-auto" data-testid="direct-grant-fields">
        <p className="text-xs text-text-muted" data-testid="direct-grant-recipient">
          {formatRecipientSummary({
            recipient: options.recipient,
            directoryActor: recipientDirectoryActor,
            directoryPending: recipientActorPending,
            actorType: recipientActorType,
            copy,
          })}
        </p>
        {adminAlreadyHolds ? (
          <p className="text-sm text-text-secondary" data-testid="direct-grant-admin-note">
            {directGrant.adminRoleNote}
          </p>
        ) : null}
        {scopeCandidates.length > 0 ? (
          <PermissionGrantScopeSelect<GrantScopeKind>
            label={scopeCopy.kind}
            value={grantScopeKind}
            choices={[
              { value: 'managed_system', label: scopeCopy.kindSystem },
              { value: 'site', label: scopeCopy.kindSite },
              { value: 'site_room', label: scopeCopy.kindSiteRoom },
            ]}
            onChange={kind => clearErrorAndUpdate(() => {
              setGrantScopeKind(kind);
              setScopeSite('');
              setScopeRoom('');
              // The chosen capability survives a change between Site and Site·공정.
              setSelectedCandidateKeys(keys => {
                if (kind === 'managed_system') return [];
                if (scopeGrant !== null && selectedCandidate) return keys;
                return scopeReadCandidate ? [candidateKey(scopeReadCandidate)] : [];
              });
              setGovernanceConfirmed(false);
              setPolicyCitation('');
              setPeerReviewerAbsence('');
            })}
            disabled={pending}
          />
        ) : null}
        {scopeDraft !== null && showScopeCapabilities ? (
          <div className="flex flex-col gap-2">
            <Label>{directGrant.permission}</Label>
            <GroupedSelectionList mode="single" density="compact" hideDisabled required
              messages={{ ...GROUPED_SELECTION_MESSAGES[lang], hiddenItems: directGrant.hiddenItems }}
              aria-label={directGrant.permission} searchPlaceholder={directGrant.searchCapabilities}
              groups={groupPermissionItems(scopeCandidates.map(candidate => {
                const { capability } = candidate;
                const item = isDeclaredCapabilityId(capability) ? declaredSelectionItem(capability, declared, lang) : permissionSelectionItem(capability, lang);
                return { ...item, capability, id: candidateKey(candidate) };
              }), lang)}
              value={selectedCandidate ? candidateKey(selectedCandidate) : null}
              onChange={key => {
                if (pending || key === selectedCandidateKeys[0]) return;
                clearErrorAndUpdate(() => {
                  setSelectedCandidateKeys([key]);
                  setScopeSite('');
                  setScopeRoom('');
                  setGovernanceConfirmed(false);
                  setPolicyCitation('');
                  setPeerReviewerAbsence('');
                });
              }} />
          </div>
        ) : null}
        {scopeDraft !== null ? (!showScopeTarget ? null : (
          <PermissionScopeTargetFields
            idPrefix="direct-grant-scope"
            capability={scopeCapability}
            mode="grant"
            draft={scopeDraft}
            onChange={(next) =>
              clearErrorAndUpdate(() => {
                setScopeSite(next.site);
                setScopeRoom(next.room);
              })
            }
            disabled={pending}
          />
        )) : (
        <div className="flex flex-col gap-3">
        {groups.isError ? <p role="status">{directGrant.groupReadError}</p> : null}
        {presetOrigin ? <PermissionGrantScopeSelect
          label={directGrant.groupSystem}
          value={presetSystem}
          choices={[...new Set(systemCandidates.map(candidate => candidate.managed_system_id ?? 'workspace'))].map(id => ({
            value: id,
            label: id === 'workspace' ? copy.workspaceAll : managedSystemNames[id] ?? directGrant.system,
          }))}
          onChange={system => {
            setPresetSystem(system);
            const group = groups.data?.find(item => item.id === presetOrigin);
            if (!group) return;
            const keys = presetScopeCandidates(systemCandidates, group.capabilities, system).filter(candidate => !heldEntries.some(entry => entry.candidate === candidate)).map(candidateKey);
            setSelectedCandidateKeys(previous => [...new Set([...stillOffered(previous).filter(key => !group.capabilities.some(capability => key.startsWith(`${capability}|`))), ...keys])]);
          }}
          disabled={pending}
          placeholder={directGrant.systemPlaceholder}
        /> : null}
        <GroupedSelectionList mode="multiple" density="compact" hideDisabled selectionSummary="chips"
          presets={(groups.data ?? []).map(group => {
            const candidates = presetScopeCandidates(systemCandidates, group.capabilities, presetSystem);
            const missing = group.capabilities.filter(capability => !candidates.some(candidate => candidate.capability === capability));
            return { id: group.id, label: group.name, description: !presetSystem ? directGrant.pickSystemFirst : missing.length ? `${directGrant.groupMissing}: ${missing.map(capability => getCapabilityDisplayLabel(capability, declared, lang)).join(', ')}` : group.description ?? directGrant.operatorGroup, itemIds: candidates.map(candidateKey), onApply: () => setPresetOrigin(group.id) };
          })}
          // The preview counts rows for the chosen system; before one is chosen it would read as «nothing to add».
          presetPreview={Boolean(presetSystem)}
          messages={{ ...GROUPED_SELECTION_MESSAGES[lang], hiddenItems: directGrant.hiddenItems }}
          aria-label={directGrant.optionLabel} searchPlaceholder={directGrant.searchCapabilities}
          groups={groupPermissionItems([...CAPABILITIES, ...declaredCandidateIds].flatMap(capability => {
            const item = isDeclaredCapabilityId(capability) ? declaredSelectionItem(capability, declared, lang) : permissionSelectionItem(capability, lang);
            const candidates = systemCandidates.filter(candidate => candidate.capability === capability);
            if (candidates.length === 0) return [{ ...item, capability, disabledReason: directGrant.noGrantCandidate }];
            return candidates.map(candidate => ({ ...item, capability, id: candidateKey(candidate), label: labelOf(candidate),
              ...(rejectedCandidate && candidateKey(rejectedCandidate) === candidateKey(candidate) ? { badge: { label: directGrant.rejected, tone: 'danger' as const } } : {}),
              ...(heldEntries.some(entry => entry.candidate === candidate) ? { disabledReason: directGrant.alreadyGranted } : {}) }));
          }), lang)}
          value={selectedCandidateKeys} onChange={value => { if (!pending) clearErrorAndUpdate(() => {
            setPresetOrigin(null);
            setSelectedCandidateKeys(stillOffered(value));
            setGovernanceConfirmed(false);
            setPolicyCitation('');
            setPeerReviewerAbsence('');
          }); }} />
          {presetSystem ? (groups.data ?? []).map(group => {
            const candidates = presetScopeCandidates(systemCandidates, group.capabilities, presetSystem);
            const missing = group.capabilities.filter(capability => !candidates.some(candidate => candidate.capability === capability));
            return missing.length ? <p key={group.id} className="text-xs text-text-secondary">{group.name}: {directGrant.groupMissing}: {missing.map(capability => getCapabilityDisplayLabel(capability, declared, lang)).join(', ')}</p> : null;
          }) : null}
        </div>
        )}
        {overLimit ? <p role="alert" className="text-sm text-text-danger-label">{directGrant.batchLimit(PERMISSION_BATCH_MAX_ITEMS)}</p> : null}
        {rejectedCandidate && mappedError ? <div role="alert" className="flex flex-col gap-1 text-sm text-text-danger-label">
          <p>{labelOf(rejectedCandidate)}: {mappedError}</p>
          {/* A row refused for an open request or a deny keeps the same recovery link the single grant shows. */}
          {submitErrorDestination && canLink(submitErrorDestination.href) ? <HostLink className="w-fit text-accent-primary underline underline-offset-2"
            to={submitErrorDestination.href} onClick={(event) => onLeaveLink(event, submitErrorDestination.href, submitErrorDestination.closesDialog)}>{submitErrorDestination.label}</HostLink> : null}
        </div> : null}
        {selectedCandidate && isCapability(selectedCandidate.capability) && isTokenOnlyCapability(selectedCandidate.capability) ? (
          <p className="text-xs text-text-secondary" data-testid="direct-grant-token-only-hint">
            {directGrant.tokenOnlyHint}
          </p>
        ) : null}
        {heldEntries.length > 0 || excludedRuleEntries.length > 0 ? (
          <div
            className="flex flex-col gap-1 text-sm text-text-secondary"
            data-testid="direct-grant-held"
          >
            {heldEntries.length > 0 ? <p>{directGrant.alreadyGrantedNote}</p> : null}
            {excludedRuleEntries.length > 0 ? <p>{directGrant.excludedRuleNote}</p> : null}
            {[
              ...heldEntries.map(entry => ({ ...entry, label: directGrant.alreadyGrantedLink })),
              ...excludedRuleEntries.map(entry => ({ ...entry, label: directGrant.excludedRuleGrant })),
            ].map(({ grant, candidate, label }) => {
              const to = `/admin/permissions/grants?selected=${grant.id}`;
              return canLink(to) ? (
                <HostLink
                  key={grant.id}
                  className="w-fit text-accent-primary underline underline-offset-2"
                  to={to}
                  onClick={(event) => onLeaveLink(event, to, true)}
                >
                  {labelOf(candidate)} · {label}
                </HostLink>
              ) : null;
            })}
          </div>
        ) : null}
        {selectedCandidates.map(candidate => {
          const preflight = candidate.preflight;
          const read = candidate.prerequisites?.find(item => item.capability === 'voc.read');
          const matchingRead = systemCandidates.find(item => item.capability === 'voc.read' && item.managed_system_id === read?.managed_system_id);
          const canAddRead = read?.state === 'missing' && matchingRead?.preflight.state === 'available' &&
            !heldEntries.some(entry => entry.candidate === matchingRead) &&
            !selectedCandidateKeys.includes(candidateKey(matchingRead));
          const readLift = matchingRead?.preflight;
          let guidance: string | undefined;
          let destination: string | undefined;
          let linkLabel: string = directGrant.denyLink;
          let closesDialog = true;
          if (preflight.state === 'request_review') {
            guidance = directGrant.preflightReview;
            destination = preflight.review_route;
            linkLabel = directGrant.reviewLink;
            closesDialog = false;
          } else if (preflight.state === 'deny_lift') {
            guidance = directGrant.preflightDeny;
            destination = preflight.lift_route;
          } else if (read?.state === 'denied') {
            guidance = directGrant.deniedReadPrerequisite;
            destination = readLift?.state === 'deny_lift' ? readLift.lift_route : '/admin/permissions/grants?tab=denies';
          }
          return <div key={candidateKey(candidate)} className="flex flex-col gap-1 text-sm text-text-secondary">
            {guidance ? <p>{labelOf(candidate)}: <span>{guidance}</span></p> : null}
            {destination && canLink(destination) ? <HostLink className="w-fit text-accent-primary underline underline-offset-2"
              to={destination} onClick={(event) => onLeaveLink(event, destination, closesDialog)}>{linkLabel}</HostLink> : null}
            {read?.state === 'missing' ? <p>{labelOf(candidate)}: <span>{directGrant.missingReadPrerequisite}</span></p> : null}
            {canAddRead && matchingRead ? <Button type="button" variant="ghost" size="sm" disabled={pending}
              onClick={() => clearErrorAndUpdate(() => setSelectedCandidateKeys(keys => [...keys, candidateKey(matchingRead)]))}>
              {directGrant.selectRead}</Button> : null}
          </div>;
        })}
        <label className="flex flex-col gap-2 text-sm text-text-secondary" htmlFor={reasonId}>
          {directGrant.reasonLabel}
          <Textarea
            id={reasonId}
            maxLength={2000}
            value={reason}
            onChange={(event) => clearErrorAndUpdate(() => setReason(event.target.value))}
            placeholder={directGrant.reasonPlaceholder}
            disabled={pending}
          />
        </label>
        <label className="flex flex-col gap-2 text-sm text-text-secondary" htmlFor={expirationId}>
          {directGrant.expirationLabel}
          <DatePicker
            locale={lang}
            messages={GRANT_DATE_MESSAGES[lang]}
            id={expirationId}
            aria-label={directGrant.expirationLabel}
            value={expirationDate}
            onChange={(value) => clearErrorAndUpdate(() => setExpirationDate(value ?? ''))}
            onValidityChange={setExpirationDraftValid}
            min={minimumExpirationDate()}
            showValidation={expirationInvalid}
            aria-invalid={expirationInvalid}
            disabled={pending}
          />
          <span className="text-xs text-text-muted">{directGrant.expirationHelp}</span>
          <span className="text-xs text-text-muted">{directGrant.reissueHelp}</span>
        </label>
        {governanceRequired ? (
          <section className="flex flex-col gap-3 rounded-md border border-border-selected bg-surface-field p-3">
            <p className="text-xs leading-5 text-text-secondary">
              {directGrant.governanceDescription}
            </p>
            <div className="flex items-start gap-2 text-sm text-text-secondary">
              <Checkbox
                id={governanceId}
                checked={governanceConfirmed}
                onCheckedChange={(checked) =>
                  clearErrorAndUpdate(() => setGovernanceConfirmed(checked === true))
                }
                disabled={pending}
              />
              <label htmlFor={governanceId} className="cursor-pointer">
                {directGrant.governanceConfirm}
              </label>
            </div>
          </section>
        ) : null}
        {selfGrantForbidden ? (
          <p className="text-sm text-text-danger-label">{directGrant.selfForbidden}</p>
        ) : null}
        {selfPolicyUnconfirmed ? (
          <p className="text-sm text-text-danger-label">{directGrant.selfPolicyUnavailable}</p>
        ) : null}
        {selfEnvelopeRequired ? (
          <section className="flex flex-col gap-3 rounded-md border border-border-selected bg-surface-field p-3">
            <p className="text-xs font-semibold text-text-primary">
              {directGrant.selfEnvelopeTitle}
            </p>
            <label
              className="flex flex-col gap-2 text-sm text-text-secondary"
              htmlFor={policyCitationId}
            >
              {directGrant.policyCitationLabel}
              <Input
                id={policyCitationId}
                value={policyCitation}
                onChange={(event) =>
                  clearErrorAndUpdate(() => setPolicyCitation(event.target.value))
                }
                disabled={pending || selfGrantForbidden}
              />
            </label>
            <label
              className="flex flex-col gap-2 text-sm text-text-secondary"
              htmlFor={peerReviewerAbsenceId}
            >
              {directGrant.peerReviewerAbsenceLabel}
              <Textarea
                id={peerReviewerAbsenceId}
                value={peerReviewerAbsence}
                onChange={(event) =>
                  clearErrorAndUpdate(() => setPeerReviewerAbsence(event.target.value))
                }
                disabled={pending || selfGrantForbidden}
                rows={2}
              />
            </label>
          </section>
        ) : null}
        {selfIdentityPending ? (
          <p className="text-xs text-text-muted">{directGrant.sessionLoading}</p>
        ) : null}
        {selfIdentityFailed ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-text-danger-label">
            <span>{directGrant.sessionUnavailable}</span>
            <Button type="button" variant="secondary" size="sm" onClick={() => void me.refetch()}>
              {directGrant.retry}
            </Button>
          </div>
        ) : null}
        {mappedError && !rejectedCandidate ? (
          <div role="alert" className="flex flex-col gap-1 text-sm text-text-danger-label">
            <p>{mappedError}</p>
            {submitErrorDestination && canLink(submitErrorDestination.href) ? (
              <HostLink
                className="w-fit text-accent-primary underline underline-offset-2"
                to={submitErrorDestination.href}
                onClick={(event) => onLeaveLink(event, submitErrorDestination.href, submitErrorDestination.closesDialog)}
              >
                {submitErrorDestination.label}
              </HostLink>
            ) : null}
          </div>
        ) : null}
      </section>
      {/* Outside the scroll area: the chosen permission stays in view while the reason and audit fields below the list are filled (#1842 M2). */}
      <p id={summaryId} className="shrink-0 break-keep text-xs text-text-secondary" data-testid="direct-grant-selected">
        {selectedSummary}
      </p>
      <DialogFooter className="shrink-0">
        <Button type="button" variant="secondary" onClick={onClose}>
          {directGrant.cancel}
        </Button>
        <Button
          type="button"
          onClick={submit}
          loading={pending}
          disabled={!canSubmit}
          disabledReason={typeof submitBlockedReason === 'string' ? submitBlockedReason : undefined}
          aria-describedby={typeof submitBlockedReason === 'object' ? submitBlockedReason.describedBy : undefined}
          data-testid="direct-grant-submit"
        >
          {directGrant.submit}
        </Button>
      </DialogFooter>
    </>
  );
}

function roleLevelLabel(roleLevel: PermissionGrantOptions['recipient']['role_level']): string {
  switch (roleLevel) {
    case 'admin':
      return 'Admin';
    case 'developer':
      return 'Developer';
    case 'user':
      return 'User';
  }
}
