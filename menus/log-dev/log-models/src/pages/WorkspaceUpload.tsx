import { FileAttachButton, type FileAttachBatchDropZoneOptions } from '@ap/components';
import type { Text, UploadedFile, UploadFileProfile } from '@ap/contracts';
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
  onReady(files: UploadedFile[]): void;
};

export function WorkspaceUpload({ profile, accept, limit, label, hint, reason, pending, disabled, notice, noticePlacement, onSelection, waitStatus, onReset, onReady }: WorkspaceUploadProps) {
  const { tx } = useI18n();
  const [generation, setGeneration] = useState(0);
  return <FileAttachButton generation={generation} profile={profile} accept={accept}
    disabled={disabled || pending || !!reason || !!notice} {...(reason ? { disabledReason: reason } : {})}
    dropZone={{ idleText: label, ...(hint ? { hint } : {}), maxFiles: limit, ...(onSelection ? { onFiles: onSelection } : {}),
      ...(waitStatus ? { waitStatus, sortPending: 'name' } : {}),
      ...(noticePlacement ? { noticePlacement } : {}), onBatchUploaded: onReady, onBatchCancelled: onReset }}>
    {({ button, rows }) => <>{button}
      {rows}
      {pending && <p role="status" className="text-xs text-text-secondary">{tx(text.batchBusy)}</p>}
      {notice}
      {notice && !pending && !disabled && <Button type="button" size="toolbar" variant="outline" className="justify-self-start" onClick={() => {
        setGeneration(value => value + 1);
        onReset();
      }}>{tx(text.clearBatch)}</Button>}
    </>}
  </FileAttachButton>;
}
