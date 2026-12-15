import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { toXlsx, useActionOutcome } from '@ap/components';
import { useI18n, useMenuAction } from '@ap/kernel';
import type { ActionResult } from '@ap/contracts';
import { Button, FormField, Input, Popover, PopoverContent, PopoverTrigger, useValidatedSubmit } from '@ap/ui';
import { WriteError } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { actionNamed, parseResultRecipient } from '../endpoints';
import { workspaceSendText as text } from './workspace-files.messages';

const DOWNLOAD_RELEASE_MS = 1000;
type SendFocusClaim = { phase: 'sending' | 'restore'; listener: AbortController };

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

export function WorkspaceSendForm({ roundId, sentLabel, submitLabel, disabledReason, reasonId, active = true, suspended, owner }: {
  roundId: string; sentLabel: string; submitLabel: string; active?: boolean; suspended?: boolean;
  disabledReason?: string; reasonId?: string; owner?: { canSend(): boolean; isCurrent(): boolean };
}) {
  const { t, tx } = useI18n();
  const action = useMenuAction(actionNamed('roundResultSend'));
  const outcome = useActionOutcome();
  const ownReasonId = useId();
  const reasonIsExternal = !!disabledReason && reasonId !== undefined;
  const disabledId = reasonIsExternal ? reasonId : ownReasonId;
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const sendFocus = useRef<SendFocusClaim | null>(null);
  const [recipient, setRecipient] = useState('');
  const [serverFieldError, setServerFieldError] = useState(false);
  const [failure, setFailure] = useState<ActionResult<Record<string, unknown>> | null>(null);
  const [transportError, setTransportError] = useState(false);
  const reason = disabledReason || (!action.ready ? tx(text.unavailable) : '');
  const canOpen = active && !suspended && !reason;
  const disabled = !canOpen || action.pending;
  if (open && (!active || (reason && !suspended))) setOpen(false);
  const live = useRef<{ canOpen: boolean; canSend: boolean } | null>(null);
  useLayoutEffect(() => {
    live.current = { canOpen, canSend: open && !disabled };
    return () => { live.current = null; };
  });
  const restoreAfterHold = useRef(false);
  useLayoutEffect(() => {
    if (!canOpen || !restoreAfterHold.current) return;
    restoreAfterHold.current = false;
    const button = trigger.current;
    if (button && button.ownerDocument.activeElement === button.ownerDocument.body) button.focus({ preventScroll: true });
  }, [canOpen]);

  const releaseFocusClaim = useCallback(() => {
    sendFocus.current?.listener.abort();
    sendFocus.current = null;
  }, []);
  useLayoutEffect(() => releaseFocusClaim, [releaseFocusClaim, roundId]);

  function claimFocus() {
    const doc = trigger.current?.ownerDocument;
    const ownsFocus = (target: EventTarget | null) =>
      target instanceof Node && (trigger.current?.contains(target) || dialog.current?.contains(target));
    releaseFocusClaim();
    if (!doc || !ownsFocus(doc.activeElement)) return;
    const listener = new AbortController();
    sendFocus.current = { phase: 'sending', listener };
    const releaseOnOutsideInteraction = (event: Event) => {
      if (!ownsFocus(event.target)) releaseFocusClaim();
    };
    doc.addEventListener('focusin', releaseOnOutsideInteraction, { capture: true, signal: listener.signal });
    doc.addEventListener('pointerdown', releaseOnOutsideInteraction, { capture: true, signal: listener.signal });
  }

  // The write refreshes the workspace admission read. The opener may be absent until the receipt can be shown.
  useLayoutEffect(() => {
    if (!active || reason) {
      releaseFocusClaim();
      return;
    }
    if (sendFocus.current?.phase !== 'restore' || suspended) return;
    releaseFocusClaim();
    const button = trigger.current;
    if (!button || button.ownerDocument.activeElement !== button.ownerDocument.body) return;
    button.focus({ preventScroll: true });
  }, [active, open, reason, releaseFocusClaim, suspended]);

  const validation = useValidatedSubmit<{ recipient: ReturnType<typeof parseResultRecipient> }>({
    validate: ({ recipient: parsed }) => 'code' in parsed ? { recipient: tx(text.recipientError[parsed.code]) } : {},
    onValid: async ({ recipient: parsed }) => {
      if ('code' in parsed) return;
      await receive(() => action.run({ roundId, recipient: parsed.text }));
    },
  });
  const blocked = disabled || !!failure?.retry;

  async function receive(run: () => Promise<ActionResult<Record<string, unknown>>>) {
    if (!live.current?.canSend || owner?.canSend() === false) return;
    claimFocus();
    try {
      const result = await run();
      if (owner?.isCurrent() === false) return;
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
        if (sendFocus.current) sendFocus.current.phase = 'restore';
        setOpen(false);
        setRecipient('');
        setFailure(null);
        setTransportError(false);
        setServerFieldError(false);
        validation.clearErrors();
      } else releaseFocusClaim();
    } catch (cause) {
      if (owner?.isCurrent() === false) return;
      releaseFocusClaim();
      if (!(cause instanceof Error && cause.name === 'AbortError')) setTransportError(true);
    }
  }

  if (!active) return null;

  const error = transportError && <p role="alert" className="text-sm text-text-danger-label">{tx(text.unavailable)}</p>;
  return <>
    <Popover open={open} onOpenChange={next => {
      if (!next || (live.current?.canOpen && owner?.canSend() !== false)) setOpen(next);
    }}>
      <PopoverTrigger asChild>
        <Button ref={trigger} type="button" variant="primary" size="toolbar" disabled={!canOpen}
          className={suspended ? 'invisible' : undefined} aria-hidden={suspended || undefined}
          aria-describedby={reason && !suspended ? disabledId : undefined}>{submitLabel}</Button>
      </PopoverTrigger>
      <PopoverContent ref={dialog} align="end" className="w-80" aria-label={submitLabel}
        onCloseAutoFocus={event => {
          if (!live.current || live.current.canOpen) return;
          event.preventDefault();
          restoreAfterHold.current = true;
        }}
        onOpenAutoFocus={event => {
          event.preventDefault();
          input.current?.focus();
          if (action.pending) claimFocus();
        }}>
        <form className="grid gap-2 break-keep" onSubmit={event => {
          if (blocked || !live.current?.canSend || owner?.canSend() === false) { event.preventDefault(); return; }
          setServerFieldError(false);
          setFailure(null);
          setTransportError(false);
          validation.handleSubmit({ recipient: parseResultRecipient(recipient) })(event);
        }}>
          <FormField label={tx(text.recipient)} required error={suspended ? undefined : validation.errors.recipient}
            action={<Button variant="primary" size="toolbar" type="submit" loading={action.pending} disabled={blocked}>{submitLabel}</Button>}
            {...(serverFieldError && !suspended ? { errorRole: 'alert' as const } : {})}>
            {control => <Input {...control} ref={input} inputSize="toolbar" value={recipient} readOnly={blocked}
              onChange={event => { setRecipient(event.currentTarget.value); setServerFieldError(false); validation.clearError('recipient'); }} />}
          </FormField>
          {!suspended && error}
          <WriteError result={suspended ? null : failure} retryDisabled={disabled} onRetry={() => {
            if (failure?.retry && !disabled) void receive(failure.retry);
          }} />
          <Button type="button" variant="ghost" size="toolbar" className="justify-self-end" onClick={() => setOpen(false)}>{t('cancel')}</Button>
        </form>
      </PopoverContent>
    </Popover>
    {!suspended && reason && !reasonIsExternal && <p id={disabledId} className="basis-full break-keep text-xs text-text-secondary">{reason}</p>}
    {!suspended && !open && (transportError || failure || serverFieldError) && <div className="basis-full break-keep">
      {error}
      <WriteError result={failure} />
      {serverFieldError && <p role="alert" className="text-sm text-text-danger-label">{validation.errors.recipient}</p>}
    </div>}
  </>;
}
