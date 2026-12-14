import { useState } from 'react';
import { Button, copyText } from '@ap/ui';
import { useHostText } from '../../lib/host/host-text';
import { sharedText } from './messages';

export function CopyEvidenceButton({ text, label, disabled, describedBy }: { text: string; label: string; disabled?: boolean; describedBy?: string }) {
  const { tx } = useHostText();
  const [message, setMessage] = useState('');
  return <div className="flex flex-wrap items-center gap-2">
    <Button type="button" variant="secondary" size="toolbar" disabled={disabled} aria-describedby={describedBy} onClick={async () => {
      const copied = await copyText(text);
      setMessage(tx(copied ? sharedText.evidenceCopied : sharedText.evidenceCopyFailed));
    }}>{label}</Button>
    <span aria-live="polite" className="text-xs text-text-secondary empty:absolute">{message}</span>
  </div>;
}
