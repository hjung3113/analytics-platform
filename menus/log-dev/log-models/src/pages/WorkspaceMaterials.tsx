import { FileLink } from '@ap/components';
import { WriteError, type WriteResult } from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { RoundWorkspace } from '@ap/contracts';
import { formatFileSize, useI18n, useMenuAction, usePlatform } from '@ap/kernel';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField, FormSurfaceSubmit, Textarea, useFormSurface } from '@ap/ui';
import { useId, useState, type ReactNode } from 'react';
import { actionNamed, PROJECT_MATERIALS_PER_ATTACH, PROJECT_MATERIAL_UPLOAD_PROFILE, ROUND_MANAGE } from '../endpoints';
import { WorkspaceUpload } from './WorkspaceUpload';
import { workspaceFilesText as text } from './workspace-files.messages';

const deleteAction = actionNamed('projectMaterialDelete');
export const WORKSPACE_MATERIAL_EXTENSIONS = ['.doc', '.xls', '.ppt', '.json', '.xlsx', '.pptx', '.docx', '.pdf', '.txt', '.png', '.jpg', '.jpeg', '.gif', '.webp'] as const;
type Material = RoundWorkspace['materials']['rows'][number];
const missingReceipt: WriteResult = { outcome: 'unknown', data: null, fieldErrors: [], version: null };

export function WorkspaceMaterialUpload({ projectId }: { projectId: string }) {
  const { tx } = useI18n();
  const { can } = usePlatform();
  const attach = useMenuAction(actionNamed('projectMaterialAttach'));
  const [attachResult, setAttachResult] = useState<WriteResult | null>(null);
  const reportAttach = (result: WriteResult) => setAttachResult(result.outcome === 'ok' ? null : result);
  return <WorkspaceUpload profile={PROJECT_MATERIAL_UPLOAD_PROFILE} accept={WORKSPACE_MATERIAL_EXTENSIONS} limit={PROJECT_MATERIALS_PER_ATTACH} label={text.materialDrop}
    hint={text.materialHint} reason={can(ROUND_MANAGE) ? undefined : tx(text.noPermission)} pending={attach.pending}
    notice={attachResult && <WriteError result={attachResult} retryDisabled={attach.pending}
      onRetry={() => { void attachResult.retry?.().then(reportAttach, () => setAttachResult(missingReceipt)); }} />}
    onReset={() => setAttachResult(null)} onBatchUploaded={files => {
      void attach.run({ projectId, attachmentIds: files.map(file => file.id) }).then(reportAttach, () => setAttachResult(missingReceipt));
    }} />;
}

export function WorkspaceMaterials({ projectId, rows }: { projectId: string; rows: readonly Material[] | null }) {
  const { tx } = useI18n();
  const { can } = usePlatform();
  const [deleting, setDeleting] = useState<Material | null>(null);
  const canDelete = can(deleteAction.permission);
  const target = deleting && (rows ? rows.find(file => file.id === deleting.id) : deleting);
  if (deleting && (!canDelete || !target)) setDeleting(null);
  return <>
    {rows && (rows.length ? <ul className="grid gap-1">{rows.map(file =>
      <WorkspaceFileRow key={file.id} id={file.id} name={file.name} size={file.sizeBytes}
        action={canDelete && <Button variant="ghost" size="toolbar" onClick={() => setDeleting(file)}>{tx(text.deleteFile(file.name))}</Button>} />
    )}</ul> : <p className="text-xs text-text-secondary">{tx(text.noMaterials)}</p>)}
    {canDelete && target && <MaterialDeleteDialog key={target.id} projectId={projectId} material={target} suspended={rows === null} onClose={() => setDeleting(null)} />}
  </>;
}

export function WorkspaceFileRow({ id, name, size, action }: {
  id: string; name: string; size: number | undefined; action: ReactNode;
}) {
  return <li className="flex min-w-0 items-center gap-2 text-sm">
    <FileLink id={id} name={name} />
    {size !== undefined && <span className="t-caption shrink-0 tabular-nums text-text-secondary">{formatFileSize(size)}</span>}
    {action && <div className="ml-auto shrink-0">{action}</div>}
  </li>;
}

function MaterialDeleteDialog({ projectId, material, suspended, onClose }: { projectId: string; material: Material; suspended: boolean; onClose: () => void }) {
  const { tx } = useI18n();
  const remove = useMenuAction(deleteAction);
  const [reason, setReason] = useState('');
  const [deleteResult, setDeleteResult] = useState<WriteResult | null>(null);
  const deleteErrorId = useId();
  const reportDelete = (result: WriteResult) => {
    if (result.outcome === 'ok') {
      surface.markSaved();
      onClose();
    } else {
      setDeleteResult(result);
    }
  };
  const surface = useFormSurface({
    modal: true,
    active: !suspended,
    values: { reason },
    defaults: { reason: '' },
    onClose,
    disabledReason: deleteResult?.retry ? { describedBy: deleteErrorId } : undefined,
    onSubmitAttempt: () => { if (!deleteResult?.retry) setDeleteResult(null); },
    validate: ({ reason }) => reason.trim() ? {} : { reason: tx(text.materialDelete) },
    onSubmit: ({ reason }) => remove.run({ projectId, attachmentId: material.id, reason })
      .then(reportDelete, () => setDeleteResult(missingReceipt)),
  });
  const pending = surface.pending || remove.pending;
  if (suspended) return null;
  return <Dialog open onOpenChange={open => { if (!pending) surface.onOpenChange(open); }}>
    <DialogContent onOpenAutoFocus={surface.onOpenAutoFocus}>
      <DialogHeader><DialogTitle>{tx(text.deleteFile(material.name))}</DialogTitle><DialogDescription>{tx(text.materialDelete)}</DialogDescription></DialogHeader>
      <form className="grid gap-3" {...surface.formProps}>
        <FormField label={tx(text.reason)} required error={surface.errors.reason}>
          {field => <Textarea {...field} value={reason} readOnly={pending} onChange={event => {
            setReason(event.target.value);
            surface.clearError('reason');
          }} />}
        </FormField>
        {deleteResult && <div id={deleteErrorId}>
          <WriteError result={deleteResult} retryDisabled={pending}
            onRetry={() => { void deleteResult.retry?.().then(reportDelete, () => setDeleteResult(missingReceipt)); }} />
        </div>}
        <DialogFooter><FormSurfaceSubmit variant="destructive" {...surface.submitProps} pending={pending}>{tx(text.remove)}</FormSurfaceSubmit></DialogFooter>
      </form>
    </DialogContent>
    {surface.confirmation}
  </Dialog>;
}
