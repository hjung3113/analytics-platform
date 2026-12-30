// CreateClusterModal reports the new cluster's selection and scope to its host.

import { useCreateVocCluster } from '../../hooks/useCreateVocCluster';
import { captureApiSession } from '../../../../lib/api/client';
import { errorMapper } from '../../../../lib/api/errorMapper';
import { fetchCapabilityScopeViaClient } from '../../../../lib/api/permission-reads';
import { fetchManagedSystems } from '../../../../lib/api/registry-reads';
import { type ApiError, isPermissionDenied } from '../../../../lib/api/types';
import { CLUSTER_CREATE_COPY } from '../../../../lib/copy/voc-cluster';
import { useHostSeam } from '../../../../lib/host/host-seam';
import type { CreateVocClusterRequest } from '@ap/feature-shared';
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  useFormSurface,
} from '@ap/ui';
import { useQuery } from '@tanstack/react-query';
import * as React from 'react';
import { useState } from 'react';

const NO_MANAGED_SYSTEM = '__none__';

type CreateClusterModalProps = {
  open: boolean;
  onClose: () => void;
  onCreated: (id: string, managedSystemId: string) => void;
  onAcknowledged?: (id: string, managedSystemId: string, acknowledged: number | undefined) => void;
};

export function CreateClusterModal(props: CreateClusterModalProps): React.ReactElement {
  const mutation = useCreateVocCluster();
  return <CreateClusterDialog {...props} mutation={mutation} />;
}

export function CreateClusterDialog({
  open,
  onClose,
  onCreated,
  onAcknowledged,
  mutation,
}: CreateClusterModalProps & { mutation: ReturnType<typeof useCreateVocCluster> }): React.ReactElement {
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [managedSystemId, setManagedSystemId] = useState('');
  const [managedSystemError, setManagedSystemError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const managedSystemTriggerRef = React.useRef<HTMLButtonElement>(null);

  const systemsQuery = useQuery({
    queryKey: ['managed-systems', { includeArchived: false }] as const,
    queryFn: ({ signal }) => fetchManagedSystems({ includeArchived: false, signal }),
    retry: false,
  });

  // Same capability the backend checks on create (finding.manage). Narrowing is UX only;
  // while the scope is pending the picker is disabled; if the scope query errors every system
  // stays listed and the server stays the authority (a 403 shows CLUSTER_CREATE_COPY.denied).
  const scopeQuery = useQuery({
    queryKey: ['permission-scope', 'finding.manage'] as const,
    queryFn: ({ signal }) => fetchCapabilityScopeViaClient('finding.manage', { signal }),
    enabled: open,
    retry: false,
  });
  const scope = scopeQuery.data?.scope;
  const allowedSystems = (systemsQuery.data?.items ?? []).filter(
    (s) => scope?.kind !== 'scoped' || scope.managed_system_ids.includes(s.id),
  );
  // A selection made before the scope narrowed counts as empty.
  const selectedSystemId = allowedSystems.some((s) => s.id === managedSystemId)
    ? managedSystemId
    : '';

  const { notifyError } = useHostSeam();

  function closeAndReset() {
    setTitle('');
    setSummary('');
    setManagedSystemId('');
    setManagedSystemError(null);
    setError(null);
    mutation.reset();
    onClose();
  }

  function submit() {
    if (mutation.isPending) return;
    setError(null);
    if (!title.trim()) return;
    if (selectedSystemId === '') {
      setManagedSystemError('시스템을 선택하세요.');
      managedSystemTriggerRef.current?.focus();
      return;
    }
    setManagedSystemError(null);
    const body: CreateVocClusterRequest = {
      title,
      primary_managed_system_id: selectedSystemId,
      ...(summary.trim() ? { summary } : {}),
    };
    const ownsSession = captureApiSession();
    mutation.mutate(body, {
      onSuccess: (cluster, _body, context) => {
        if (!ownsSession()) return;
        onAcknowledged?.(cluster.id, body.primary_managed_system_id, context?.acknowledged);
        surface.markSaved();
        closeAndReset();
        onCreated(cluster.id, body.primary_managed_system_id);
      },
      onError: (err: ApiError) => {
        if (!ownsSession()) return;
        const permissionDenied: boolean = isPermissionDenied(err);
        const message = permissionDenied
          ? CLUSTER_CREATE_COPY.denied
          : errorMapper(err.envelope).message;
        setError(message);
        notifyError(message);
      },
    });
  }

  const surface = useFormSurface({
    values: { title, summary, selectedSystemId },
    dirty: title.trim().length > 0 || summary.trim().length > 0 || selectedSystemId !== '',
    active: open,
    modal: true,
    validate: () => (title.trim() ? {} : { title: 'required' }),
    onSubmit: () => { submit(); },
    onClose: closeAndReset,
    onRouteDiscard: closeAndReset,
  });

  return (
    <>
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen && !mutation.isPending) surface.requestExit();
      }}
    >
      <DialogContent data-testid="create-cluster-modal">
        <DialogHeader>
          <DialogTitle>반복 VOC 생성</DialogTitle>
        </DialogHeader>
        <form
          {...surface.formProps}
          id="create-cluster-form"
          data-testid="create-cluster-form"
          className="flex flex-col gap-4"
        >
          {/* Title */}
          <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor="cluster-title" tone="secondary">
              제목 <span aria-hidden>*</span>
            </FieldLabel>
            <Input
              id="cluster-title"
              required
              value={title}
              placeholder="반복 VOC 제목을 입력하세요."
              onChange={(e) => setTitle(e.target.value)}
              data-testid="cluster-title-input"
            />
          </div>

          {/* Summary */}
          <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor="cluster-summary" tone="secondary">
              요약 (선택)
            </FieldLabel>
            <Textarea
              id="cluster-summary"
              rows={3}
              value={summary}
              placeholder="반복 VOC에 대한 간단한 설명을 입력하세요."
              onChange={(e) => setSummary(e.target.value)}
              data-testid="cluster-summary-input"
            />
          </div>

          {/* Managed System */}
          <div className="flex flex-col gap-1.5">
            <FieldLabel htmlFor="cluster-managed-system" tone="secondary">
              시스템 <span aria-hidden>*</span>
            </FieldLabel>
            <Select
              value={selectedSystemId || NO_MANAGED_SYSTEM}
              disabled={scopeQuery.isPending}
              onValueChange={(value) => {
                setManagedSystemId(value === NO_MANAGED_SYSTEM ? '' : value);
                setManagedSystemError(null);
              }}
            >
              <SelectTrigger
                ref={managedSystemTriggerRef}
                id="cluster-managed-system"
                aria-label="시스템"
                aria-required="true"
                aria-invalid={managedSystemError !== null}
                {...(managedSystemError
                  ? { 'aria-describedby': 'cluster-managed-system-error' }
                  : {})}
                data-testid="cluster-managed-system-select"
                appearance="field"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_MANAGED_SYSTEM}>시스템 선택…</SelectItem>
                {allowedSystems.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {managedSystemError ? (
              <p
                id="cluster-managed-system-error"
                role="alert"
                className="text-sm text-accent-danger"
              >
                {managedSystemError}
              </p>
            ) : null}
          </div>

          {error && (
            <p data-testid="create-cluster-error" className="text-sm text-accent-danger">
              {error}
            </p>
          )}
        </form>

        <DialogFooter spacing="compact">
          <Button
            type="button"
            variant="secondary"
            onClick={() => surface.requestExit()}
            disabled={mutation.isPending}
            data-testid="create-cluster-cancel"
          >
            취소
          </Button>
          <Button
            type="submit"
            form="create-cluster-form"
            disabled={mutation.isPending}
            data-testid="create-cluster-submit"
          >
            생성
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {surface.confirmation}
    </>
  );
}
