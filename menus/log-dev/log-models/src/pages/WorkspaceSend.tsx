import { useId, useState } from 'react';
import { toXlsx, useActionOutcome } from '@ap/components';
import { useI18n, useMenuAction } from '@ap/kernel';
import type { ActionResult } from '@ap/contracts';
import { Button, FormField, Input } from '@ap/ui';
import { WriteError } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { actionNamed, parseResultRecipient } from '../endpoints';
import { workspaceSendText as text } from './workspace-files.messages';

const DOWNLOAD_RELEASE_MS = 1000;

export async function exportWorkspaceResults(seq: number, headers: string[], rows: string[][], info: [string, string][], lang: 'ko' | 'en', signal: AbortSignal) {
  const blob = await toXlsx(headers, rows, info, lang);
  if (signal.aborted) return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `round-${seq}-results.xlsx`;
  try { link.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_RELEASE_MS); }
}

export function WorkspaceSendForm({ roundId, sentLabel, disabledReason, reasonId, suspended }: { roundId: string; sentLabel: string; suspended?: boolean; disabledReason?: string; reasonId?: string }) {
  const { tx } = useI18n();
  const action = useMenuAction(actionNamed('roundResultSend'));
  const outcome = useActionOutcome();
  const ownReasonId = useId();
  const disabledId = reasonId ?? ownReasonId;
  const [recipient, setRecipient] = useState('');
  const [error, setError] = useState<keyof typeof text.recipientError | null>(null);
  const [failure, setFailure] = useState<ActionResult<Record<string, unknown>> | null>(null);
  const [transportError, setTransportError] = useState(false);
  const reason = disabledReason || (!action.ready ? tx(text.unavailable) : '');
  const disabled = !!reason || action.pending || suspended === true;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || failure?.retry) return;
    const parsed = parseResultRecipient(recipient);
    setFailure(null);
    setTransportError(false);
    if ('code' in parsed) { setError(parsed.code); return; }
    setError(null);
    await receive(() => action.run({ roundId, recipient: parsed.text }));
  }

  async function receive(run: () => Promise<ActionResult<Record<string, unknown>>>) {
    try {
      const result = await run();
      outcome.report(result.outcome === 'ok' ? { ok: true, value: result.data } : { ok: false, reason: 'unavailable' }, {
        success: sentLabel,
        onError: () => {
          const code = result.fieldErrors.find(item => item.path[0] === 'recipient')?.code;
          if (code && Object.hasOwn(text.recipientError, code)) setError(code as keyof typeof text.recipientError);
          else setFailure(result);
        },
      });
      if (result.outcome === 'ok') { setRecipient(''); setFailure(null); }
    } catch (cause) {
      if (!(cause instanceof Error && cause.name === 'AbortError')) setTransportError(true);
    }
  }

  if (suspended) return null;

  return <form className="grid justify-items-start gap-1 break-keep" onSubmit={submit}>
    <div className="flex flex-wrap items-start gap-2">
      <FormField label={tx(text.recipient)} required showRequiredMark={false} error={error && tx(text.recipientError[error])}
        errorRole="alert" {...(reason ? { describedBy: disabledId } : {})}>
        {control => <Input {...control} value={recipient} disabled={disabled || !!failure?.retry}
          onChange={event => { setRecipient(event.currentTarget.value); setError(null); }} />}
      </FormField>
      <Button variant="primary" type="submit" className="mt-6" disabled={disabled || !!failure?.retry} aria-describedby={reason ? disabledId : undefined}>{sentLabel}</Button>
    </div>
    <p id={disabledId} className="min-h-5 text-xs text-text-secondary">{reason}</p>
    {transportError && <p role="alert" className="text-sm text-text-danger-label">{tx(text.unavailable)}</p>}
    <WriteError result={failure} retryDisabled={disabled} onRetry={() => {
      if (failure?.retry && !disabled) void receive(failure.retry);
    }} />
  </form>;
}
