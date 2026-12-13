import { useId, useLayoutEffect, useRef, useState } from 'react';
import { toXlsx, useActionOutcome } from '@ap/components';
import { useI18n, useMenuAction } from '@ap/kernel';
import type { ActionResult } from '@ap/contracts';
import { Button, FormField, Input, Popover, PopoverContent, PopoverTrigger, useValidatedSubmit } from '@ap/ui';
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
  const { t, tx } = useI18n();
  const action = useMenuAction(actionNamed('roundResultSend'));
  const outcome = useActionOutcome();
  const ownReasonId = useId();
  const reasonIsExternal = !!disabledReason && reasonId !== undefined;
  const disabledId = reasonIsExternal ? reasonId : ownReasonId;
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const sendFocus = useRef<'sending' | 'restore' | null>(null);
  const [recipient, setRecipient] = useState('');
  const [serverFieldError, setServerFieldError] = useState(false);
  const [failure, setFailure] = useState<ActionResult<Record<string, unknown>> | null>(null);
  const [transportError, setTransportError] = useState(false);
  const reason = disabledReason || (!action.ready ? tx(text.unavailable) : '');
  const disabled = !!reason || action.pending || suspended === true;
  if (open && (suspended || reason)) setOpen(false);

  // The write refreshes the workspace admission read. The opener may be absent until the receipt can be shown.
  useLayoutEffect(() => {
    if (sendFocus.current !== 'restore' || suspended) return;
    sendFocus.current = null;
    const button = trigger.current;
    if (!button || reason || button.ownerDocument.activeElement !== button.ownerDocument.body) return;
    button.focus({ preventScroll: true });
  }, [open, reason, suspended]);

  function changeOpen(next: boolean) {
    if (!next) sendFocus.current = null;
    setOpen(next);
  }

  const validation = useValidatedSubmit<{ recipient: ReturnType<typeof parseResultRecipient> }>({
    validate: ({ recipient: parsed }) => 'code' in parsed ? { recipient: tx(text.recipientError[parsed.code]) } : {},
    onValid: async ({ recipient: parsed }) => {
      if ('code' in parsed) return;
      await receive(() => action.run({ roundId, recipient: parsed.text }));
    },
  });
  const blocked = disabled || !!failure?.retry;

  async function receive(run: () => Promise<ActionResult<Record<string, unknown>>>) {
    sendFocus.current = 'sending';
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
      if (result.outcome === 'ok') {
        if (sendFocus.current === 'sending') sendFocus.current = 'restore';
        setOpen(false);
        setRecipient('');
        setFailure(null);
        setTransportError(false);
        setServerFieldError(false);
        validation.clearErrors();
      } else sendFocus.current = null;
    } catch (cause) {
      sendFocus.current = null;
      if (!(cause instanceof Error && cause.name === 'AbortError')) setTransportError(true);
    }
  }

  if (suspended) return null;

  const error = transportError && <p role="alert" className="text-sm text-text-danger-label">{tx(text.unavailable)}</p>;
  return <>
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button ref={trigger} type="button" variant="primary" size="toolbar" disabled={!!reason} aria-describedby={reason ? disabledId : undefined}>{submitLabel}</Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80" aria-label={submitLabel}
        onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); }}>
        <form className="grid gap-2 break-keep" onSubmit={event => {
          if (blocked) { event.preventDefault(); return; }
          setServerFieldError(false);
          setFailure(null);
          setTransportError(false);
          validation.handleSubmit({ recipient: parseResultRecipient(recipient) })(event);
        }}>
          <FormField label={tx(text.recipient)} required error={validation.errors.recipient}
            action={<Button variant="primary" size="toolbar" type="submit" loading={action.pending} disabled={blocked}>{submitLabel}</Button>}
            {...(serverFieldError ? { errorRole: 'alert' as const } : {})}>
            {control => <Input {...control} ref={input} inputSize="toolbar" value={recipient} readOnly={blocked}
              onChange={event => { setRecipient(event.currentTarget.value); setServerFieldError(false); validation.clearError('recipient'); }} />}
          </FormField>
          {error}
          <WriteError result={failure} retryDisabled={disabled} onRetry={() => {
            if (failure?.retry && !disabled) void receive(failure.retry);
          }} />
          <Button type="button" variant="ghost" size="toolbar" className="justify-self-end" onClick={() => changeOpen(false)}>{t('cancel')}</Button>
        </form>
      </PopoverContent>
    </Popover>
    {reason && !reasonIsExternal && <p id={disabledId} className="basis-full break-keep text-xs text-text-secondary">{reason}</p>}
    {!open && (transportError || failure || serverFieldError) && <div className="basis-full break-keep">
      {error}
      <WriteError result={failure} />
      {serverFieldError && <p role="alert" className="text-sm text-text-danger-label">{validation.errors.recipient}</p>}
    </div>}
  </>;
}
