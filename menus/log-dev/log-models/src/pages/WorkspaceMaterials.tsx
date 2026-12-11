import { FileLink } from '@ap/components';
import { WriteError, type WriteResult } from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { RoundWorkspace } from '@ap/contracts';
import { useI18n, useMenuAction, usePlatform } from '@ap/kernel';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, FormField, Textarea } from '@ap/ui';
import { useState } from 'react';
import { actionNamed, PROJECT_MATERIALS_PER_ATTACH, PROJECT_MATERIAL_UPLOAD_PROFILE, ROUND_MANAGE } from '../endpoints';
import { WorkspaceUpload } from './WorkspaceUpload';
import { workspaceFilesText as text } from './workspace-files.messages';

const deleteAction = actionNamed('projectMaterialDelete');
const ACCEPT = ['.doc', '.xls', '.ppt', '.json', '.xlsx', '.pptx', '.docx', '.pdf', '.txt', '.png', '.jpg', '.jpeg', '.gif', '.webp'] as const;
type Material = RoundWorkspace['materials']['rows'][number];
const missingReceipt: WriteResult = { outcome: 'unknown', data: null, fieldErrors: [], version: null };

export function WorkspaceMaterialUpload({ projectId }: { projectId: string }) {
  const { tx } = useI18n();
  const { can } = usePlatform();
  const attach = useMenuAction(actionNamed('projectMaterialAttach'));
  const [attachResult, setAttachResult] = useState<WriteResult | null>(null);
  const reportAttach = (result: WriteResult) => setAttachResult(result.outcome === 'ok' ? null : result);
  return <WorkspaceUpload profile={PROJECT_MATERIAL_UPLOAD_PROFILE} accept={ACCEPT} limit={PROJECT_MATERIALS_PER_ATTACH} label={text.materialDrop}
    hint={text.materialHint} reason={can(ROUND_MANAGE) ? undefined : tx(text.noPermission)} pending={attach.pending}
    notice={attachResult && <WriteError result={attachResult} retryDisabled={attach.pending}
      onRetry={() => { void attachResult.retry?.().then(reportAttach, () => setAttachResult(missingReceipt)); }} />}
    onReset={() => setAttachResult(null)} onReady={files => {
      void attach.run({ projectId, attachmentIds: files.map(file => file.id) }).then(reportAttach, () => setAttachResult(missingReceipt));
    }} />;
}

export function WorkspaceMaterials({ projectId, rows }: { projectId: string; rows: readonly Material[] }) {
  const { tx } = useI18n();
  const { can } = usePlatform();
  const remove = useMenuAction(deleteAction);
  const [deleting, setDeleting] = useState<Material | null>(null);
  const [reason, setReason] = useState('');
  const [deleteResult, setDeleteResult] = useState<WriteResult | null>(null);
  const close = () => { setDeleting(null); setReason(''); setDeleteResult(null); };
  const reportDelete = (result: WriteResult) => { if (result.outcome === 'ok') close(); else setDeleteResult(result); };
  return <>
    <h2 className="text-sm font-semibold">{tx(text.materials)}</h2>
    {rows.length ? <ul className="grid gap-1">{rows.map(file =>
      <li key={file.id} className="flex min-w-0 items-center justify-between gap-2">
        <FileLink id={file.id} name={file.name} />
        {can(deleteAction.permission) && <Button variant="ghost" size="toolbar" onClick={() => setDeleting(file)}>{tx(text.deleteFile(file.name))}</Button>}
      </li>)}</ul> : <p className="text-xs text-text-secondary">{tx(text.noMaterials)}</p>}
    {deleting && <Dialog open onOpenChange={open => { if (!open && !remove.pending) close(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{tx(text.deleteFile(deleting.name))}</DialogTitle><DialogDescription>{tx(text.materialDelete)}</DialogDescription></DialogHeader>
        <form className="grid gap-3" onSubmit={event => {
          event.preventDefault();
          if (deleteResult?.retry) return;
          void remove.run({ projectId, attachmentId: deleting.id, reason }).then(reportDelete, () => setDeleteResult(missingReceipt));
        }}>
          <FormField label={tx(text.reason)} required>{field => <Textarea {...field} value={reason} required onChange={event => setReason(event.target.value)} />}</FormField>
          {deleteResult && <WriteError result={deleteResult} retryDisabled={remove.pending}
            onRetry={() => { void deleteResult.retry?.().then(reportDelete, () => setDeleteResult(missingReceipt)); }} />}
          <DialogFooter><Button variant="destructive" type="submit" loading={remove.pending} disabled={!reason.trim() || !!deleteResult?.retry}>{tx(text.remove)}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>}
  </>;
}
