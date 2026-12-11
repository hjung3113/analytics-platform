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
  rowAlertHint?: Text | undefined;
  onSelection?: FileAttachBatchDropZoneOptions['onFiles'];
  onReset(): void;
  onReady(files: UploadedFile[]): void;
};

export function WorkspaceUpload({ profile, accept, limit, label, hint, reason, pending, disabled, notice, rowAlertHint, onSelection, onReset, onReady }: WorkspaceUploadProps) {
  const { tx } = useI18n();
  const [generation, setGeneration] = useState(0);
  return <FileAttachButton generation={generation} profile={profile} accept={accept}
    disabled={disabled || pending || !!reason || !!notice} {...(reason ? { disabledReason: reason } : {})}
    dropZone={{ idleText: label, ...(hint ? { hint } : {}), maxFiles: limit, ...(onSelection ? { onFiles: onSelection } : {}), onBatchUploaded: onReady }}>
    {({ button, rows }) => <>{button}
      {rows && rowAlertHint ? <>
        <div className="peer">{rows}</div>
        <p className="hidden t-caption text-text-secondary peer-has-[[role=alert]]:block">{tx(rowAlertHint)}</p>
      </> : rows}
      {pending && <p role="status" className="text-xs text-text-secondary">{tx(text.batchBusy)}</p>}
      {notice}
      {(rows || notice) && !pending && !disabled && <Button type="button" size="toolbar" variant="outline" className="justify-self-start" onClick={() => {
        setGeneration(value => value + 1);
        onReset();
      }}>{tx(text.clearBatch)}</Button>}
    </>}
  </FileAttachButton>;
}
