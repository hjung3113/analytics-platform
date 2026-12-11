import { FileAttachButton } from '@ap/components';
import type { Text, UploadFileProfile } from '@ap/contracts';
import { useI18n } from '@ap/kernel';
import { Button } from '@ap/ui';
import { useRef, useState, type ReactNode } from 'react';
import { admitWorkspaceBatch, type WorkspaceBatch } from './workspace-batch';
import { workspaceFilesText as text } from './workspace-files.messages';

export type WorkspaceUploadProps = {
  profile: UploadFileProfile;
  accept: readonly `.${string}`[];
  limit: number;
  label: Text;
  reason?: string | undefined;
  pending: boolean;
  notice?: ReactNode;
  onReset(): void;
  onReady(files: WorkspaceBatch['files']): void;
};
const emptyBatch = (): WorkspaceBatch => ({ expected: 0, rejected: false, files: [] });

export function WorkspaceUpload({ profile, accept, limit, label, reason, pending, notice, onReset, onReady }: WorkspaceUploadProps) {
  const { tx } = useI18n();
  const batch = useRef(emptyBatch());
  const locked = useRef(false);
  const [generation, setGeneration] = useState(0);
  const [refused, setRefused] = useState(false);
  return <FileAttachButton generation={generation} profile={profile} accept={accept}
    disabled={pending || !!reason || !!notice} {...(reason ? { disabledReason: reason } : {})}
    dropZone={{ idleText: label, maxFiles: limit, onFiles: (accepted, rejected) => {
      if (locked.current) return;
      const current = batch.current;
      current.expected += accepted.length;
      current.rejected ||= rejected.length > 0 || current.expected > limit;
      setRefused(current.rejected);
    } }}
    onUploaded={file => {
      if (locked.current) return;
      batch.current.files.push(file);
      admitWorkspaceBatch(batch.current, files => { locked.current = true; onReady(files); });
    }}>
    {({ button, rows }) => <>{button}{rows}
      {refused && <p role="alert" className="text-xs text-text-danger-label">{tx(text.batchRefused)}</p>}
      {pending && <p role="status" className="text-xs text-text-secondary">{tx(text.batchBusy)}</p>}
      {notice}
      {(rows || refused || notice) && !pending && <Button size="toolbar" variant="outline" className="justify-self-start" onClick={() => {
        batch.current = emptyBatch(); locked.current = false; setRefused(false); setGeneration(value => value + 1); onReset();
      }}>{tx(text.clearBatch)}</Button>}
    </>}
  </FileAttachButton>;
}
