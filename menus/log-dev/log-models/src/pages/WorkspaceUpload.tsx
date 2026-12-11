import { FileAttachButton } from '@ap/components';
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
  notice?: ReactNode;
  onReset(): void;
  onReady(files: UploadedFile[]): void;
};

export function WorkspaceUpload({ profile, accept, limit, label, hint, reason, pending, notice, onReset, onReady }: WorkspaceUploadProps) {
  const { tx } = useI18n();
  const [generation, setGeneration] = useState(0);
  return <FileAttachButton generation={generation} profile={profile} accept={accept}
    disabled={pending || !!reason || !!notice} {...(reason ? { disabledReason: reason } : {})}
    dropZone={{ idleText: label, ...(hint ? { hint } : {}), maxFiles: limit, onBatchUploaded: onReady }}>
    {({ button, rows }) => <>{button}{rows}
      {pending && <p role="status" className="text-xs text-text-secondary">{tx(text.batchBusy)}</p>}
      {notice}
      {(rows || notice) && !pending && <Button size="toolbar" variant="outline" className="justify-self-start" onClick={() => {
        setGeneration(value => value + 1);
        onReset();
      }}>{tx(text.clearBatch)}</Button>}
    </>}
  </FileAttachButton>;
}
