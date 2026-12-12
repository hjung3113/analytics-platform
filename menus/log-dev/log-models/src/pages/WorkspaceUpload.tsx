import { FileAttachButton, type FileAttachBatchDropZoneOptions, type FileAttachHandoffDropZoneOptions } from '@ap/components';
import type { Text, UploadFileProfile } from '@ap/contracts';
import { useI18n } from '@ap/kernel';
import { Button } from '@ap/ui';
import { useState, type ReactNode } from 'react';
import { workspaceFilesText as text } from './workspace-files.messages';

type WorkspaceUploadProps = {
  profile: UploadFileProfile;
  accept: readonly `.${string}`[];
  limit: number;
  label: Text;
  hint?: Text;
  reason?: string | undefined;
  pending: boolean;
  disabled?: boolean;
  notice?: ReactNode;
  noticePlacement?: FileAttachBatchDropZoneOptions['noticePlacement'];
  onSelection?: FileAttachBatchDropZoneOptions['onFiles'];
  waitStatus?: FileAttachBatchDropZoneOptions['waitStatus'];
  onReset(): void;
} & (Pick<FileAttachBatchDropZoneOptions, 'onBatchUploaded' | 'onBatchHandoff'>
  | Pick<FileAttachHandoffDropZoneOptions, 'onBatchUploaded' | 'onBatchHandoff'>);

export function WorkspaceUpload({ profile, accept, limit, label, hint, reason, pending, disabled, notice, noticePlacement, onSelection, waitStatus, onReset, ...receiver }: WorkspaceUploadProps) {
  const { tx } = useI18n();
  const [generation, setGeneration] = useState(0);
  const logs = profile === 'log-archive';
  return <FileAttachButton generation={generation} profile={profile} accept={accept}
    disabled={disabled || pending || !!reason || !!notice} {...(reason ? { disabledReason: reason } : {})}
    dropZone={{ idleText: label, ...(hint ? { hint } : {}), maxFiles: limit, ...(onSelection ? { onFiles: onSelection } : {}),
      ...(waitStatus ? { waitStatus, sortPending: 'name' } : {}),
      ...(noticePlacement ? { noticePlacement } : {}), ...receiver, onBatchCancelled: onReset }}>
    {({ button, rows }) => <>{button}
      {rows}
      {pending && <p role="status" className="text-xs text-text-secondary">{tx(text.batchBusy)}</p>}
      {notice}
      {notice && !pending && !disabled && <Button type="button" size="toolbar" variant="outline" className="justify-self-start" onClick={() => {
        setGeneration(value => value + 1);
        onReset();
      }}>{tx(logs ? text.clearLogBatch : text.clearBatch)}</Button>}
    </>}
  </FileAttachButton>;
}
