import { useState } from 'react';
import { Button, copyText } from '@ap/ui';
import { useHostText } from '../../lib/host/host-text';
import { sharedText } from './messages';

export function CopyEvidenceButton({ text, label }: { text: string; label: string }) {
  const { tx } = useHostText();
  const [message, setMessage] = useState('');
  return <div className="flex flex-wrap items-center gap-2">
    <Button type="button" variant="secondary" size="toolbar" onClick={async () => {
      const copied = await copyText(text);
      setMessage(tx(copied ? sharedText.evidenceCopied : sharedText.evidenceCopyFailed));
    }}>{label}</Button>
    <span aria-live="polite" className="text-xs text-text-secondary">{message}</span>
  </div>;
}
