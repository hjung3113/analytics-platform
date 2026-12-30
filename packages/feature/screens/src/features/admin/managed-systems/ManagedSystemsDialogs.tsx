import {
  Button,
  FormSurfaceSubmit,
  useFormSurface,
  Callout,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldLabel,
  FormField,
  Input,
  personFallbackLabel,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useImeEnterGuard,
  useValidatedSubmit,
} from '@ap/ui';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { GLOSSARY } from '../../../lib/copy/glossary';
import { MANAGED_SYSTEM_COPY } from '../../../lib/copy/managed-systems';
import { ADMIN_REGISTRY_COPY } from '../../../lib/copy/admin-registry';
import { hasFieldCode, slugFormatError } from '../lib/fieldErrors';
import type { ManagedSystemDto } from '../../../lib/api/registry-reads';
import type { ResolvedActor } from '../../../lib/api/actors';
import type {
  RegisterManagedSystemBody,
  UpdateManagedSystemBody,
} from '../../../lib/api/registry-writes';
import {
  archiveManagedSystem,
  registerManagedSystem,
  updateManagedSystem,
} from '../../../lib/api/registry-writes';
import { ApiError } from '../../../lib/api/types';
import { captureApiSession } from '../../../lib/api/client';
import { fromConfirmed } from '../../../lib/query/use-read';
import { armWrite } from '../../../lib/query/armWrite';
import type { SaveAttempt } from '../../../lib/query/use-save-frame';
import { readableActorLabel } from '../../../lib/cross-system/actor-labels';
import { ArchiveConfirmButton } from '../lib/ArchiveConfirmButton';
import { envelopeMessage } from '../lib/envelopeMessage.js';

import { useKnownOwnerTeam, useRegistryActorOptions } from './useManagedSystemsRegistry.js';

type OwnerSelection =
  | { kind: 'none' }
  | { kind: 'actor'; id: string }
  | { kind: 'team'; id: string };

function ownerSelection(
  row?: ManagedSystemDto,
  kind: 'owner' | 'reviewer' = 'owner',
): OwnerSelection {
  if (kind === 'reviewer') {
    if (row?.default_reviewer_actor_id) return { kind: 'actor', id: row.default_reviewer_actor_id };
    if (row?.default_reviewer_team_id) return { kind: 'team', id: row.default_reviewer_team_id };
    return { kind: 'none' };
  }
  if (row?.default_owner_actor_id) return { kind: 'actor', id: row.default_owner_actor_id };
  if (row?.default_owner_team_id) return { kind: 'team', id: row.default_owner_team_id };
  return { kind: 'none' };
}

function ownerSelectionValue(owner: OwnerSelection): string {
  return owner.kind === 'none' ? 'none' : `${owner.kind}:${owner.id}`;
}

function parseOwnerSelection(value: string): OwnerSelection {
  if (value === 'none') return { kind: 'none' };
  const separator = value.indexOf(':');
  const kind = value.slice(0, separator);
  const id = value.slice(separator + 1);
  return kind === 'team' ? { kind: 'team', id } : { kind: 'actor', id };
}

type DefaultErrors = Partial<Record<'owner' | 'reviewer', string>>;

/** The register and edit forms' values; owner and reviewer carry only server rejections (#2574). */
type RegistryFormValues = { name: string; externalKey: string; owner: OwnerSelection; reviewer: OwnerSelection };

function defaultFieldErrors(error: unknown): DefaultErrors {
  if (!(error instanceof ApiError) || !Array.isArray(error.detail?.fields)) return {};
  const result: DefaultErrors = {};
  for (const field of error.detail.fields as { path?: unknown; code?: unknown }[]) {
    if (!Array.isArray(field.path) || typeof field.code !== 'string') continue;
    if (!(field.code in MANAGED_SYSTEM_COPY.categories)) continue;
    const message =
      MANAGED_SYSTEM_COPY.categories[field.code as keyof typeof MANAGED_SYSTEM_COPY.categories];
    for (const kind of ['owner', 'reviewer'] as const) {
      if (
        field.path[0] === `default_${kind}_actor_id` ||
        field.path[0] === `default_${kind}_team_id`
      )
        result[kind] = message;
    }
  }
  return result;
}

/** #1289 node i: the server refuses a registry-owned external key (`platform`, `space:*`) with this field code. */
function externalKeyFieldError(error: unknown): string | null {
  return hasFieldCode(error, 'external_key', 'reserved_external_key') ? MANAGED_SYSTEM_COPY.externalKeyReserved : null;
}

function OwnerSelect({
  value,
  onChange,
  knownTeamId,
  knownActor,
  knownActorPending = false,
  testId,
  reviewer = false,
  disabled = false,
  managedSystemId,
  error,
}: {
  value: OwnerSelection;
  onChange: (value: OwnerSelection) => void;
  // `exactOptionalPropertyTypes` is on — callers pass `?? undefined` for systems
  // with no team owner, so the property must accept an explicit undefined.
  knownTeamId?: string | undefined;
  knownActor?: ResolvedActor | undefined;
  knownActorPending?: boolean;
  testId: string;
  reviewer?: boolean;
  disabled?: boolean;
  managedSystemId?: string;
  error?: string;
}) {
  const actorOptions = useRegistryActorOptions(managedSystemId, reviewer);
  const knownTeam = useKnownOwnerTeam(knownTeamId);
  const currentActorMissing = value.kind === 'actor' && !actorOptions.data?.some((actor) => actor.id === value.id);
  const currentActorLabel = personFallbackLabel({
    displayName: knownActor ? readableActorLabel(knownActor) : undefined,
    pending: actorOptions.isPending || knownActorPending,
  });

  return (
    <div className="space-y-1">
      <FieldLabel htmlFor={testId} tone="secondary">
        {reviewer ? MANAGED_SYSTEM_COPY.reviewerOptional : MANAGED_SYSTEM_COPY.ownerOptional}
      </FieldLabel>
      <Select
        disabled={disabled}
        value={ownerSelectionValue(value)}
        onValueChange={(next) => onChange(parseOwnerSelection(next))}
      >
        <SelectTrigger
          id={testId}
          data-testid={testId}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${testId}-error` : reviewer ? `${testId}-hint` : undefined}
        >
          <SelectValue placeholder="(미지정)">{currentActorMissing && !actorOptions.isSuccess ? currentActorLabel : undefined}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value="none">(미지정)</SelectItem>
            {knownTeam ? (
              <SelectItem value={`team:${knownTeam.id}`}>{knownTeam.name}</SelectItem>
            ) : null}
            {(actorOptions.data ?? []).map((actor) => (
              <SelectItem key={actor.id} value={`actor:${actor.id}`} disabled={!actor.eligible}>
                {readableActorLabel(actor) ||
                  (value.kind === 'actor' && value.id === actor.id ? currentActorLabel : personFallbackLabel({}))}
                {!actor.eligible ? ` · ${MANAGED_SYSTEM_COPY.categories.ineligible_actor}` : ''}
              </SelectItem>
            ))}
            {actorOptions.isSuccess && currentActorMissing ? (
              <SelectItem value={`actor:${value.id}`} disabled>
                {currentActorLabel} ·{' '}
                {MANAGED_SYSTEM_COPY.categories.ineligible_actor}
              </SelectItem>
            ) : null}
          </SelectGroup>
        </SelectContent>
      </Select>
      {reviewer ? (
        <p id={`${testId}-hint`} className="text-xs text-text-muted">
          {MANAGED_SYSTEM_COPY.reviewerHint}
        </p>
      ) : null}
      {error ? (
        <p id={`${testId}-error`} className="text-xs text-accent-danger">
          {error}
        </p>
      ) : null}
      {actorOptions.isError ? (
        <Callout
          tone="red"
          title={MANAGED_SYSTEM_COPY.candidatesError}
          action={
            <Button
              type="button"
              variant="subtle"
              size="sm"
              onClick={() => void actorOptions.refetch()}
            >
              {MANAGED_SYSTEM_COPY.retry}
            </Button>
          }
        >
          {MANAGED_SYSTEM_COPY.candidatesErrorHint}
        </Callout>
      ) : null}
    </div>
  );
}

function RegisterDialog({
  open,
  prefill,
  isBlocked,
  begin,
  refresh,
  onOpenChange,
}: {
  open: boolean;
  /** Archived row being re-registered under the same slug, if any. */
  prefill?: ManagedSystemDto | null;
  isBlocked: (slug: string) => boolean;
  begin: (slug: string) => SaveAttempt;
  refresh: () => void;
  onOpenChange: (v: boolean) => void;
}) {
  const ime = useImeEnterGuard();
  const [slug, setSlug] = useState(prefill?.slug ?? '');
  const [name, setName] = useState(prefill?.name ?? '');
  const [externalKey, setExternalKey] = useState(prefill?.external_key ?? '');
  const [owner, setOwner] = useState<OwnerSelection>({ kind: 'none' });
  const [reviewer, setReviewer] = useState<OwnerSelection>({ kind: 'none' });
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const draft = useRef(0);

  function changeOpen(next: boolean) {
    if (!next) draft.current += 1;
    onOpenChange(next);
  }

  const mutation = useMutation({
    mutationFn: async ({ body, attempt }: { body: RegisterManagedSystemBody; attempt: SaveAttempt }) => {
      await registerManagedSystem(body);
      if (!attempt.saved()) return false;
      refresh();
      return true;
    },
    onError: (_error, { attempt }) => attempt.failed(),
  });
  const blocked = mutation.isPending || isBlocked(slug);
  const register = useValidatedSubmit<RegistryFormValues & { slug: string }>({
    validate: (values) => ({
      ...(values.slug.trim() ? {} : { slug: ADMIN_REGISTRY_COPY.slugRequired }),
      ...(values.name.trim() ? {} : { name: ADMIN_REGISTRY_COPY.nameRequired }),
    }),
    onValid: () => {
      if (blocked || submitting.current) return;
      const body: RegisterManagedSystemBody = { slug, name };
      if (externalKey.length > 0) body.external_key = externalKey;
      if (owner.kind === 'actor') body.default_owner_actor_id = owner.id;
      if (owner.kind === 'team') body.default_owner_team_id = owner.id;
      if (reviewer.kind === 'actor') body.default_reviewer_actor_id = reviewer.id;
      if (reviewer.kind === 'team') body.default_reviewer_team_id = reviewer.id;
      const submittedDraft = draft.current;
      const ownsSession = captureApiSession();
      const ownsDraft = () => ownsSession() && draft.current === submittedDraft;
      submitting.current = true;
      mutation.mutate({ body, attempt: begin(body.slug) }, {
        onSuccess: (saved) => {
          if (!saved || !ownsDraft()) return;
          setSlug('');
          setName('');
          setExternalKey('');
          setOwner({ kind: 'none' });
          setReviewer({ kind: 'none' });
          setError(null);
          changeOpen(false);
        },
        onError: (err) => {
          if (!ownsDraft()) return;
          const badSlug = slugFormatError(err);
          const reservedKey = externalKeyFieldError(err);
          // Field rejections go on their fields with the first one focused (#3173, #2574); anything else stays the dialog message.
          register.setServerErrors({ ...defaultFieldErrors(err), ...(badSlug ? { slug: badSlug } : {}), ...(reservedKey ? { externalKey: reservedKey } : {}) });
          setError(badSlug || reservedKey ? null : envelopeMessage(err));
        },
        onSettled: () => { submitting.current = false; },
      });
    },
  });

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent data-testid="ms-register-dialog">
        <DialogHeader>
          <DialogTitle>{prefill ? '보관된 시스템 재등록' : '시스템 등록'}</DialogTitle>
          <DialogDescription>
            {prefill
              ? `보관된 "${prefill.slug}"를 같은 슬러그로 다시 등록합니다. 보관 해제가 아니라 새 레코드가 만들어지며, 기존 VOC·Finding·Task 등 과거 참조는 보관된 시스템에 그대로 남습니다.`
              : '새 시스템을 레지스트리에 추가합니다.'}
          </DialogDescription>
        </DialogHeader>
        <form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
          data-testid="create-managed-system-form"
          className="space-y-3"
          noValidate
          onSubmit={(e) => {
            setError(null);
            register.handleSubmit({ slug, name, externalKey, owner, reviewer })(e);
          }}
        >
          <FormField id="ms-create-slug" label="슬러그" required requiredMark="text" error={register.errors.slug}>
            {(control) => (
              <Input
                {...control}
                value={slug}
                onChange={(e) => {
                  setSlug(e.target.value);
                  register.clearError('slug');
                }}
                data-testid="create-slug"
              />
            )}
          </FormField>
          <FormField id="ms-create-name" label="이름" required requiredMark="text" error={register.errors.name}>
            {(control) => (
              <Input
                {...control}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  register.clearError('name');
                }}
                data-testid="create-name"
              />
            )}
          </FormField>
          <FormField id="ms-create-external-key" label="외부 키 (선택)" error={register.errors.externalKey}>
            {(control) => (
              <Input
                {...control}
                value={externalKey}
                onChange={(e) => {
                  setExternalKey(e.target.value);
                  register.clearError('externalKey');
                }}
                data-testid="create-external-key"
              />
            )}
          </FormField>
          <OwnerSelect
            value={owner}
            onChange={(next) => {
              setOwner(next);
              register.clearError('owner');
            }}
            testId="create-default-owner"
            {...(register.errors.owner ? { error: register.errors.owner } : {})}
          />
          <OwnerSelect
            value={reviewer}
            onChange={(next) => {
              setReviewer(next);
              register.clearError('reviewer');
            }}
            {...(register.errors.reviewer ? { error: register.errors.reviewer } : {})}
            testId="create-default-reviewer"
            reviewer
          />
          {error && (
            <p data-testid="create-error" className="text-sm text-accent-danger">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => changeOpen(false)}
              data-testid="create-cancel"
            >
              취소
            </Button>
            <Button type="submit" disabled={blocked} data-testid="create-submit">
              등록
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditDialog({
  target,
  confirmedTarget,
  resolvedActors,
  actorsPending,
  onOpenChange,
  onCloseAutoFocus,
  onReregister,
  onStale,
  onSaved,
}: {
  target: ManagedSystemDto | null;
  confirmedTarget: ManagedSystemDto | undefined;
  resolvedActors: readonly ResolvedActor[] | undefined;
  actorsPending: boolean;
  onOpenChange: (v: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onReregister: (target: ManagedSystemDto) => void;
  onStale?: (targetId: string) => Promise<ManagedSystemDto | undefined>;
  onSaved: () => Promise<void>;
}) {
  if (!target) return null;
  return <EditForm key={target.id} {...{ target, confirmedTarget, resolvedActors, actorsPending, onOpenChange, onCloseAutoFocus, onReregister, onStale, onSaved }} />;
}

function EditForm({
  target,
  confirmedTarget,
  resolvedActors,
  actorsPending,
  onOpenChange,
  onCloseAutoFocus,
  onReregister,
  onStale,
  onSaved,
}: {
  target: ManagedSystemDto;
  confirmedTarget: ManagedSystemDto | undefined;
  resolvedActors: readonly ResolvedActor[] | undefined;
  actorsPending: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: ((event: Event) => void) | undefined;
  onReregister: (target: ManagedSystemDto) => void;
  onStale: ((targetId: string) => Promise<ManagedSystemDto | undefined>) | undefined;
  onSaved: () => Promise<void>;
}) {
  // Snapshot the record the form started from so a background re-read does not silently hide a concurrent edit (#4821).
  const [base, setBase] = useState(target);
  const [staleReload, setStaleReload] = useState<'idle' | 'loading' | 'failed' | 'retrying'>('idle');
  const [reloadNotice, setReloadNotice] = useState<{ kind: 'loading' | 'failed' | 'loaded'; seq: number } | null>(null);
  const mountedRef = useRef(true);
  const reloadSeqRef = useRef(0);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const moveFocusAfterReloadRef = useRef(false);
  const errorId = `ms-edit-error-${target.slug}`;
  const isArchived = base.archived_at !== null;
  const [name, setName] = useState(target.name);
  const [externalKey, setExternalKey] = useState(target.external_key ?? '');
  const [owner, setOwner] = useState<OwnerSelection>(() => ownerSelection(target));
  const [reviewer, setReviewer] = useState<OwnerSelection>(() =>
    ownerSelection(target, 'reviewer'),
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (!moveFocusAfterReloadRef.current || staleReload !== 'idle') return;
    moveFocusAfterReloadRef.current = false;
    const selector = isArchived
      ? `[data-testid="reregister-${target.slug}"]`
      : `[data-testid="save-${target.slug}"]`;
    formRef.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  }, [isArchived, staleReload, target.slug]);

  function applyFreshBase(prevBase: ManagedSystemDto, fresh: ManagedSystemDto) {
    setName((current) => (current === prevBase.name ? fresh.name : current));
    setExternalKey((current) =>
      current === (prevBase.external_key ?? '') ? (fresh.external_key ?? '') : current,
    );
    setOwner((current) =>
      ownerSelectionValue(current) === ownerSelectionValue(ownerSelection(prevBase))
        ? ownerSelection(fresh)
        : current,
    );
    setReviewer((current) =>
      ownerSelectionValue(current) === ownerSelectionValue(ownerSelection(prevBase, 'reviewer'))
        ? ownerSelection(fresh, 'reviewer')
        : current,
    );
    setBase(fresh);
  }

  function reloadStale(prevBase: ManagedSystemDto, fromRetry = false) {
    const seq = ++reloadSeqRef.current;
    setStaleReload(fromRetry ? 'retrying' : 'loading');
    setReloadNotice({ kind: 'loading', seq });
    if (!onStale) {
      setStaleReload('failed');
      setReloadNotice({ kind: 'failed', seq });
      return;
    }
    void onStale(target.id).then(
      (fresh) => {
        if (!mountedRef.current || reloadSeqRef.current !== seq) return;
        if (fresh) {
          if (retryButtonRef.current !== null && document.activeElement === retryButtonRef.current) {
            moveFocusAfterReloadRef.current = true;
          }
          applyFreshBase(prevBase, fresh);
          setStaleReload('idle');
          setReloadNotice({ kind: 'loaded', seq });
        } else {
          setStaleReload('failed');
          setReloadNotice({ kind: 'failed', seq });
        }
      },
      () => {
        if (!mountedRef.current || reloadSeqRef.current !== seq) return;
        setStaleReload('failed');
        setReloadNotice({ kind: 'failed', seq });
      },
    );
  }

  const dirty =
    name !== base.name ||
    externalKey !== (base.external_key ?? '') ||
    ownerSelectionValue(owner) !== ownerSelectionValue(ownerSelection(base)) ||
    ownerSelectionValue(reviewer) !== ownerSelectionValue(ownerSelection(base, 'reviewer'));
  const updateMutation = useMutation({
    mutationFn: async () => {
      const body: UpdateManagedSystemBody = {};
      if (base.updated_at) body.expected_updated_at = base.updated_at;
      if (name !== base.name) body.name = name;
      const nextKey = externalKey.length > 0 ? externalKey : null;
      if (nextKey !== base.external_key) body.external_key = nextKey;
      if (ownerSelectionValue(owner) !== ownerSelectionValue(ownerSelection(base))) {
        body.default_owner_actor_id = owner.kind === 'actor' ? owner.id : null;
        body.default_owner_team_id = owner.kind === 'team' ? owner.id : null;
      }
      if (
        ownerSelectionValue(reviewer) !== ownerSelectionValue(ownerSelection(base, 'reviewer'))
      ) {
        body.default_reviewer_actor_id = reviewer.kind === 'actor' ? reviewer.id : null;
        body.default_reviewer_team_id = reviewer.kind === 'team' ? reviewer.id : null;
      }
      return updateManagedSystem(target.id, body);
    },
    onSuccess: async () => {
      edit.markSaved();
      setError(null);
      setStaleReload('idle');
      setReloadNotice(null);
      await onSaved();
    },
    onError: (err) => {
      if (
        err instanceof ApiError &&
        (err.code === 'conflict.stale_write' || err.code === 'conflict.record_archived')
      ) {
        setError(
          err.code === 'conflict.stale_write'
            ? MANAGED_SYSTEM_COPY.staleWriteConflict
            : envelopeMessage(err),
        );
        reloadStale(base);
        return;
      }
      const reservedKey = externalKeyFieldError(err);
      // Owner/reviewer and reserved-key rejections go on their fields, the first focused (#3173, #2574); anything else stays the dialog message.
      edit.setServerErrors({ ...defaultFieldErrors(err), ...(reservedKey ? { externalKey: reservedKey } : {}) });
      setError(reservedKey ? null : envelopeMessage(err));
    },
  });
  const editTarget = fromConfirmed({ target: { confirmed: confirmedTarget } }, ({ target }) => target);
  const save = armWrite({ target: editTarget }, ({ target }) =>
    target.archived_at === null && !isArchived && staleReload === 'idle'
      ? () => updateMutation.mutateAsync().catch(() => {})
      : undefined,
  );
  // A blank name is caught on the field, focused, before the server's dialog-level rejection (#2574 variant a+c).
  const edit = useFormSurface<RegistryFormValues>({
    modal: true,
    onClose: () => onOpenChange(false),
    values: { name, externalKey, owner, reviewer },
    dirty,
    disabledReason: staleReload !== 'idle'
      ? { describedBy: errorId }
      : !save
        ? '시스템을 불러오지 못했습니다.'
        : name.trim() ? undefined : ADMIN_REGISTRY_COPY.nameRequired,
    validate: (values) => (values.name.trim() ? {} : { name: ADMIN_REGISTRY_COPY.nameRequired }),
    onSubmitAttempt: () => {
      if (staleReload === 'idle') {
        setError(null);
        setReloadNotice(null);
      }
    },
    onSubmit: async () => {
      // The mutation's onError already publishes the field or form message.
      await save?.();
    },
  });

  const archiveMutation = useMutation({
    mutationFn: async () => archiveManagedSystem(target.id),
    onSuccess: async () => {
      setError(null);
      await onSaved();
    },
    onError: (err) => {
      edit.setServerErrors(defaultFieldErrors(err));
      setError(envelopeMessage(err));
    },
  });
  const archive = armWrite({ target: editTarget }, ({ target }) =>
    target.archived_at === null && !archiveMutation.isPending && !edit.pending
      ? () => archiveMutation.mutate()
      : undefined,
  );
  const confirmedArchived = reloadNotice?.kind === 'loaded' && base.archived_at !== null ? base : undefined;
  const reregisterTarget = fromConfirmed({ target: { confirmed: confirmedArchived ?? confirmedTarget } }, ({ target }) => target);
  const reregister = armWrite({ target: reregisterTarget }, ({ target }) =>
    target.archived_at !== null ? () => onReregister(target) : undefined,
  );

  return (
    <Dialog open onOpenChange={edit.onOpenChange}>
      <DialogContent data-testid="ms-edit-dialog" onOpenAutoFocus={edit.onOpenAutoFocus}
        {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}>
      <DialogHeader>
        <DialogTitle>{base.name} 설정</DialogTitle>
        <DialogDescription>
          <span className="font-mono text-xs">managed-system/{target.slug}</span>
        </DialogDescription>
      </DialogHeader>
      <form
        {...edit.formProps}
        ref={(node) => {
          formRef.current = node;
          const surfaceRef = edit.formProps.ref;
          if (typeof surfaceRef === 'function') surfaceRef(node);
          else if (surfaceRef && 'current' in surfaceRef) {
            (surfaceRef as { current: HTMLFormElement | null }).current = node;
          }
        }}
        data-testid={`edit-managed-system-form-${target.slug}`}
        className="space-y-3"
      >

        <FormField id={`ms-edit-name-${target.slug}`} label="이름" required={!isArchived} requiredMark="text" error={edit.errors.name}>
          {(control) => (
            <Input
              {...control}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                edit.clearError('name');
              }}
              readOnly={isArchived || edit.pending}
              data-testid={`name-input-${target.slug}`}
            />
          )}
        </FormField>
        <OwnerSelect
          value={owner}
          onChange={(next) => {
            setOwner(next);
            edit.clearError('owner');
          }}
          knownTeamId={base.default_owner_team_id ?? undefined}
          knownActor={owner.kind === 'actor' ? resolvedActors?.find(actor => actor.id === owner.id) : undefined}
          knownActorPending={owner.kind === 'actor' && owner.id === base.default_owner_actor_id && actorsPending}
          managedSystemId={target.id}
          {...(edit.errors.owner ? { error: edit.errors.owner } : {})}
          disabled={isArchived || edit.pending}
          testId={`edit-default-owner-${target.slug}`}
        />
        <OwnerSelect
          value={reviewer}
          onChange={(next) => {
            setReviewer(next);
            edit.clearError('reviewer');
          }}
          knownTeamId={base.default_reviewer_team_id ?? undefined}
          knownActor={reviewer.kind === 'actor' ? resolvedActors?.find(actor => actor.id === reviewer.id) : undefined}
          knownActorPending={reviewer.kind === 'actor' && reviewer.id === base.default_reviewer_actor_id && actorsPending}
          managedSystemId={target.id}
          {...(edit.errors.reviewer ? { error: edit.errors.reviewer } : {})}
          disabled={isArchived || edit.pending}
          testId={`edit-default-reviewer-${target.slug}`}
          reviewer
        />
        <FormField id={`ms-edit-key-${target.slug}`} label="외부 키" error={edit.errors.externalKey}>
          {(control) => (
            <Input
              {...control}
              value={externalKey}
              onChange={(e) => {
                setExternalKey(e.target.value);
                edit.clearError('externalKey');
              }}
              readOnly={isArchived || edit.pending}
              data-testid={`external-key-input-${target.slug}`}
            />
          )}
        </FormField>
        {error && (
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <p id={errorId} role="alert" data-testid={`row-error-${target.slug}`} className="text-sm text-accent-danger">
                {error}
              </p>
              {(staleReload === 'failed' || staleReload === 'retrying') && (
                <Button
                  ref={retryButtonRef}
                  type="button"
                  variant="secondary"
                  size="sm"
                  aria-busy={staleReload === 'retrying' || undefined}
                  aria-disabled={staleReload === 'retrying' || undefined}
                  className="shrink-0 aria-disabled:opacity-50"
                  onClick={() => {
                    if (staleReload !== 'retrying') reloadStale(base, true);
                  }}
                >
                  {MANAGED_SYSTEM_COPY.retry}
                </Button>
              )}
            </div>
            {reloadNotice && (
              <p key={reloadNotice.seq} role="status" className="text-xs text-text-muted">
                {reloadNotice.kind === 'loading'
                  ? '불러오는 중…'
                  : reloadNotice.kind === 'failed'
                    ? '최신 내용을 불러오지 못했습니다. 지금 보이는 내용은 그대로입니다.'
                    : '최신 내용을 불러왔습니다.'}
              </p>
            )}
          </div>
        )}
        {isArchived && (
          <p
            className="text-sm text-text-muted"
            data-testid={`archived-immutable-note-${target.slug}`}
          >
            보관된 시스템은 수정할 수 없고 보관 해제도 지원하지 않습니다. 실수로 보관했다면 같은
            슬러그로 다시 등록하세요 — 새 레코드가 만들어지고, 과거 참조는 이 보관된 시스템에 그대로
            남습니다.
          </p>
        )}
        <DialogFooter className="justify-between">
          {isArchived ? (
            <span className="text-sm text-text-muted">이미 보관됨</span>
          ) : (
            <ArchiveConfirmButton
              name={target.name}
              disabled={!archive}
              onConfirm={() => archive?.()}
              testId={`archive-${target.slug}`}
            />
          )}
          {isArchived ? (
            // No Save: PATCH against an archived row is 409 conflict.record_archived
            // by contract (FO ADR-0019 §A), so offering it can only fail.
            <Button
              type="button"
              disabled={!reregister}
              onClick={reregister}
              data-testid={`reregister-${target.slug}`}
            >
              같은 슬러그로 재등록
            </Button>
          ) : (
            <FormSurfaceSubmit {...edit.submitProps} data-testid={`save-${target.slug}`}>
              {GLOSSARY.save}
            </FormSurfaceSubmit>
          )}
        </DialogFooter>
      </form>
    </DialogContent>
    {edit.confirmation}
    </Dialog>
  );
}

export { EditDialog, RegisterDialog };
