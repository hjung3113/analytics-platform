import { useId, useState } from 'react';
import { toXlsx, useActionOutcome } from '@ap/components';
import { useI18n, useMenuAction } from '@ap/kernel';
import type { ActionResult } from '@ap/contracts';
import { Button, FormField, Input, useValidatedSubmit } from '@ap/ui';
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

export function WorkspaceSendForm({ roundId, sentLabel, submitLabel, disabledReason, reasonId, suspended }: { roundId: string; sentLabel: string; submitLabel: string; suspended?: boolean; disabledReason?: string; reasonId?: string }) {
  const { tx } = useI18n();
  const action = useMenuAction(actionNamed('roundResultSend'));
  const outcome = useActionOutcome();
  const ownReasonId = useId();
  const disabledId = reasonId ?? ownReasonId;
  const [recipient, setRecipient] = useState('');
  const [serverFieldError, setServerFieldError] = useState(false);
  const [failure, setFailure] = useState<ActionResult<Record<string, unknown>> | null>(null);
  const [transportError, setTransportError] = useState(false);
  const reason = disabledReason || (!action.ready ? tx(text.unavailable) : '');
  const disabled = !!reason || action.pending || suspended === true;

  const validation = useValidatedSubmit<{ recipient: ReturnType<typeof parseResultRecipient> }>({
    validate: ({ recipient: parsed }) => 'code' in parsed ? { recipient: tx(text.recipientError[parsed.code]) } : {},
    onValid: async ({ recipient: parsed }) => {
      if ('code' in parsed) return;
      await receive(() => action.run({ roundId, recipient: parsed.text }));
    },
  });
  const blocked = disabled || !!failure?.retry;

  async function receive(run: () => Promise<ActionResult<Record<string, unknown>>>) {
    try {
      const result = await run();
      outcome.report(result.outcome === 'ok' ? { ok: true, value: result.data } : { ok: false, reason: 'unavailable' }, {
        success: sentLabel,
        onError: () => {
          const code = result.fieldErrors.find(item => item.path[0] === 'recipient')?.code;
          if (!result.retry && code && Object.hasOwn(text.recipientError, code)) {
            setFailure(null);
            setServerFieldError(true);
            validation.setServerErrors({ recipient: tx(text.recipientError[code as keyof typeof text.recipientError]) });
          } else setFailure(result);
        },
      });
      if (result.outcome === 'ok') { setRecipient(''); setFailure(null); }
    } catch (cause) {
      if (!(cause instanceof Error && cause.name === 'AbortError')) setTransportError(true);
    }
  }

  if (suspended) return null;

  return <form className="grid justify-items-start gap-1 break-keep" onSubmit={event => {
    if (blocked) { event.preventDefault(); return; }
    setServerFieldError(false);
    setFailure(null);
    setTransportError(false);
    validation.handleSubmit({ recipient: parseResultRecipient(recipient) })(event);
  }}>
    <div className="flex flex-wrap items-start gap-2">
      <FormField label={tx(text.recipient)} required error={validation.errors.recipient}
        {...(serverFieldError ? { errorRole: 'alert' as const } : {})} {...(reason ? { describedBy: disabledId } : {})}>
        {control => <Input {...control} value={recipient} disabled={blocked}
          onChange={event => { setRecipient(event.currentTarget.value); setServerFieldError(false); validation.clearError('recipient'); }} />}
      </FormField>
      <Button variant="primary" type="submit" className="mt-6" loading={action.pending} disabled={blocked} aria-describedby={reason ? disabledId : undefined}>{submitLabel}</Button>
    </div>
    <p id={disabledId} className="min-h-5 text-xs text-text-secondary">{reason}</p>
    {transportError && <p role="alert" className="text-sm text-text-danger-label">{tx(text.unavailable)}</p>}
    <WriteError result={failure} retryDisabled={disabled} onRetry={() => {
      if (failure?.retry && !disabled) void receive(failure.retry);
    }} />
  </form>;
}
