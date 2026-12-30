import { GLOSSARY } from '../../../lib/copy/glossary';
import { ReadAgainButton, type RereadFailure } from '../../../components/RereadFailedNotice';
import { ManagedSystemPicker, type PickerOption } from '../../../ui/index';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldLabel,
  FormField,
  Input,
  useImeEnterGuard,
  useValidatedSubmit,
} from '@ap/ui';
import { useState } from 'react';

import type { AnalyticsAreaDto } from '../../../lib/api/registry-reads';
import type { UpdateAnalyticsAreaBody } from '../../../lib/api/registry-writes';
import { ArchiveConfirmButton } from '../lib/ArchiveConfirmButton';
import { ADMIN_REGISTRY_COPY } from '../../../lib/copy/admin-registry';
import { slugFormatError } from '../lib/fieldErrors';
import {
  useArchiveAnalyticsAreaMutation,
  useRegisterAnalyticsAreaMutation,
  useUpdateAnalyticsAreaMutation,
} from './useAnalyticsAreaMutations.js';

export function RegisterDialog({
  ctx,
  msOptions,
  canWrite,
  readFailure,
  onOpenChange,
  onSaved,
}: {
  ctx: { open: boolean; msId: string | null };
  msOptions: PickerOption[];
  canWrite: boolean;
  readFailure: RereadFailure | null;
  onOpenChange: (v: boolean) => void;
  onSaved: () => Promise<void>;
}) {
  return (
    <Dialog open={ctx.open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="aa-register-dialog">
        {ctx.open && (
          <RegisterForm
            key={ctx.msId ?? 'none'}
            msOptions={msOptions}
            canWrite={canWrite}
            readFailure={readFailure}
            initialMsId={ctx.msId}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RegisterForm({
  msOptions,
  canWrite,
  readFailure,
  initialMsId,
  onSaved,
}: {
  msOptions: PickerOption[];
  canWrite: boolean;
  readFailure: RereadFailure | null;
  initialMsId: string | null;
  onSaved: () => Promise<void>;
}) {
  const ime = useImeEnterGuard();
  const [msId, setMsId] = useState<string | null>(initialMsId);
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const mutation = useRegisterAnalyticsAreaMutation({
    onSaved: async () => {
      setError(null);
      await onSaved();
    },
    onErrorMessage: (message, err) => {
      // A rejected slug format goes on the slug field, focused; anything else stays the dialog message (#3173, #2574 variant c).
      const badSlug = slugFormatError(err);
      create.setServerErrors(badSlug ? { slug: badSlug } : {});
      setError(badSlug ? null : message);
    },
  });
  const systemAvailable = msId === null || msOptions.some(option => option.id === msId);
  const create = useValidatedSubmit<{ managedSystem: string | null; slug: string; name: string }>({
    validate: (values) => ({
      ...(values.managedSystem ? {} : { managedSystem: '시스템을 선택해 주세요.' }),
      ...(values.slug.trim() ? {} : { slug: ADMIN_REGISTRY_COPY.slugRequired }),
      ...(values.name.trim() ? {} : { name: ADMIN_REGISTRY_COPY.nameRequired }),
    }),
    onValid: ({ managedSystem, slug: nextSlug, name: nextName }) => {
      if (canWrite && systemAvailable && managedSystem) mutation.mutate({ managed_system_id: managedSystem, slug: nextSlug, name: nextName });
    },
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle>분석 영역 생성</DialogTitle>
        <DialogDescription>
          시스템 하위에 새 분석 영역을 등록합니다.
        </DialogDescription>
      </DialogHeader>
      {readFailure && (
        <div className="flex items-center gap-2">
          <p role="alert">시스템을 불러오지 못했습니다.</p>
          <ReadAgainButton failure={readFailure} />
        </div>
      )}
      <form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
        data-testid="create-analytics-area-form"
        className="space-y-3"
        noValidate
        onSubmit={(e) => {
          setError(null);
          create.handleSubmit({ managedSystem: msId, slug, name })(e);
        }}
      >
        {/* A fieldset (biome's useSemanticElements rejects a div with role="group"). The first-invalid focus lands on it (tabIndex
            -1) and it hands focus to the chosen system option (else the first), so the user can choose at once; the options stay the tab stops. */}
        <fieldset
          className="grid content-start gap-1.5"
          tabIndex={-1}
          onFocus={(event) => {
            if (event.target !== event.currentTarget) return;
            const options = event.currentTarget;
            (options.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ?? options.querySelector<HTMLElement>('[role="radio"]'))?.focus();
          }}
          aria-labelledby="aa-create-managed-system-label"
          aria-describedby={create.errors.managedSystem ? 'aa-create-managed-system-error' : undefined}
          {...(create.errors.managedSystem ? { 'aria-invalid': true } : {})}
          aria-required="true"
        >
          <FieldLabel id="aa-create-managed-system-label" required requiredMark="text">
            시스템
          </FieldLabel>
          <ManagedSystemPicker
            options={msOptions}
            value={msId}
            onChange={(next) => {
              setMsId(next);
              create.clearError('managedSystem');
            }}
            testId="create-ms-picker"
          />
          {create.errors.managedSystem && (
            <p id="aa-create-managed-system-error" className="text-xs text-text-danger-label break-keep">
              {create.errors.managedSystem}
            </p>
          )}
        </fieldset>
        <FormField id="aa-create-slug" label="슬러그" required requiredMark="text" error={create.errors.slug}>
          {(control) => (
            <Input
              {...control}
              value={slug}
              onChange={(e) => {
                setSlug(e.target.value);
                create.clearError('slug');
              }}
              data-testid="create-aa-slug"
            />
          )}
        </FormField>
        <FormField id="aa-create-name" label="이름" required requiredMark="text" error={create.errors.name}>
          {(control) => (
            <Input
              {...control}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                create.clearError('name');
              }}
              data-testid="create-aa-name"
            />
          )}
        </FormField>
        {error && (
          <p data-testid="create-aa-error" className="text-sm text-accent-danger">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button type="submit" disabled={!canWrite || !systemAvailable || mutation.isPending} data-testid="create-aa-submit">
            등록
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

export function EditDialog({
  target,
  canWrite,
  readFailure,
  onOpenChange,
  onCloseAutoFocus,
  onSaved,
}: {
  target: AnalyticsAreaDto | null;
  canWrite: boolean;
  readFailure: RereadFailure | null;
  onOpenChange: (v: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onSaved: () => Promise<void>;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="aa-edit-dialog"
        {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
      >
        {target && <EditForm key={target.id} target={target} canWrite={canWrite} readFailure={readFailure} onSaved={onSaved} />}
      </DialogContent>
    </Dialog>
  );
}

function EditForm({
  target,
  canWrite,
  readFailure,
  onSaved,
}: {
  target: AnalyticsAreaDto;
  canWrite: boolean;
  readFailure: RereadFailure | null;
  onSaved: () => Promise<void>;
}) {
  const ime = useImeEnterGuard();
  const [name, setName] = useState(target.name);
  const [error, setError] = useState<string | null>(null);

  const updateMutation = useUpdateAnalyticsAreaMutation({
    targetId: target.id,
    onSaved: async () => {
      setError(null);
      await onSaved();
    },
    onErrorMessage: setError,
  });

  const archiveMutation = useArchiveAnalyticsAreaMutation({
    targetId: target.id,
    onSaved: async () => {
      setError(null);
      await onSaved();
    },
    onErrorMessage: setError,
  });
  // A blank name is caught on the field, focused, before the server's dialog-level rejection (#2574 variant a+c).
  const edit = useValidatedSubmit<{ name: string }>({
    validate: (values) => (values.name.trim() ? {} : { name: ADMIN_REGISTRY_COPY.nameRequired }),
    onValid: ({ name: nextName }) => {
      if (!canWrite) return;
      const body: UpdateAnalyticsAreaBody = {};
      if (nextName !== target.name) body.name = nextName;
      updateMutation.mutate(body);
    },
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle>{target.name} 편집</DialogTitle>
        <DialogDescription>
          <span className="font-mono text-xs">analytics-area/{target.slug}</span>
        </DialogDescription>
      </DialogHeader>
      {readFailure && (
        <div className="flex items-center gap-2">
          <p role="alert">분석 영역을 불러오지 못했습니다.</p>
          <ReadAgainButton failure={readFailure} />
        </div>
      )}
      <form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
        data-testid={`edit-analytics-area-form-${target.slug}`}
        className="space-y-3"
        noValidate
        onSubmit={(e) => {
          setError(null);
          edit.handleSubmit({ name })(e);
        }}
      >
        <FormField id={`aa-edit-name-${target.slug}`} label="이름" required requiredMark="text" error={edit.errors.name}>
          {(control) => (
            <Input
              {...control}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                edit.clearError('name');
              }}
              data-testid={`aa-name-input-${target.slug}`}
            />
          )}
        </FormField>
        {error && (
          <p data-testid={`aa-row-error-${target.slug}`} className="text-sm text-accent-danger">
            {error}
          </p>
        )}
        <DialogFooter className="justify-between">
          {target.archived_at === null ? (
            <ArchiveConfirmButton
              name={target.name}
              disabled={!canWrite || archiveMutation.isPending}
              onConfirm={() => { if (canWrite) archiveMutation.mutate(); }}
              testId={`aa-archive-${target.slug}`}
            />
          ) : (
            <span className="text-sm text-text-muted">이미 보관됨</span>
          )}
          <Button
            type="submit"
            disabled={!canWrite || updateMutation.isPending}
            data-testid={`aa-save-${target.slug}`}
          >
            {GLOSSARY.save}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
