import { Fragment, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useMessages } from '@ap/kernel';
import {
  Button, DecisionReasonField, Label, RadioGroup, RadioGroupItem, StatusBadge,
  requiredDecisionReasonError, useImeEnterGuard, useValidatedSubmit, type Tone,
} from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';

export interface StatusChangeFields {
  values: Readonly<Record<string, string>>;
  setValue(key: string, value: string): void;
  errors: Readonly<Record<string, string>>;
  disabled: boolean;
}

export interface StatusChangeTarget {
  /** Unique within the declared targets. */
  id: string;
  label: string;
  tone: Tone;
  needsReason: boolean;
  renderFields?: (api: StatusChangeFields) => ReactNode;
}

export type StatusChangeValues = Record<string, string> & { reason?: string };
export type StatusChangeResult = 'ok' | 'conflict' | { fieldErrors: Record<string, string> };

export interface StatusChangeMessages {
  targetLabel?: string;
  reasonLabel?: string;
  requiredMark?: string;
  reasonRequired?: string;
  cancelLabel?: string;
  conflict?: string;
  error?: string;
}

export interface StatusChangeControlProps {
  current: { label: string; tone: Tone };
  triggerLabel?: string;
  targets: readonly StatusChangeTarget[];
  onSubmit(targetId: string, values: StatusChangeValues): Promise<StatusChangeResult>;
  disabled?: boolean;
  disabledReason?: string;
  /** Overrides for the active language. */
  messages?: StatusChangeMessages;
}

type Draft = { targetId: string | null; values: StatusChangeValues };
type Submission = 'idle' | 'pending' | 'conflict' | 'error';
const EMPTY_DRAFT: Draft = { targetId: null, values: {} };
// The shipped declaration infers the Korean default's literal type. The helper forwards any supplied message.
const validateRequiredReason = requiredDecisionReasonError as (value: string, message: string) => string | undefined;

/** An inline status change whose available actions and command come from the consumer. */
export function StatusChangeControl({ current, disabled, disabledReason, ...editor }: StatusChangeControlProps) {
  return (
    <div className="flex flex-col items-start gap-2">
      <StatusBadge tone={current.tone} dot>{current.label}</StatusBadge>
      {disabled && disabledReason && (
        <p className="text-xs text-text-muted">{disabledReason}</p>
      )}
      {!disabled && editor.targets.length > 0 && <StatusChangeEditor {...editor} />}
    </div>
  );
}

type EditorProps = Pick<StatusChangeControlProps, 'targets' | 'triggerLabel' | 'onSubmit' | 'messages'>;

function StatusChangeEditor({ targets, triggerLabel, onSubmit, messages }: EditorProps) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const id = useId();
  const triggerId = `${id}-trigger`;
  const panelId = `${id}-panel`;
  const targetLabelId = `${id}-targets`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const firstTargetRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [submission, setSubmission] = useState<Submission>('idle');
  const open = draft !== null;
  const pending = submission === 'pending';
  const { targetId, values } = draft ?? EMPTY_DRAFT;
  const target = targets.find((option) => option.id === targetId);
  const ime = useImeEnterGuard();
  const { errors, handleSubmit, clearError, clearErrors, setServerErrors } = useValidatedSubmit<StatusChangeValues>({
    validate(nextValues) {
      if (!target?.needsReason) return {};
      const error = validateRequiredReason(nextValues.reason ?? '', messages?.reasonRequired ?? m('statusChangeReasonRequired'));
      return error ? { reason: error } : {};
    },
    async onValid(nextValues) {
      if (!target) return;
      setSubmission('pending');
      const { reason, ...fields } = nextValues;
      const payload = target.needsReason && reason !== undefined ? { ...fields, reason } : fields;
      let result: StatusChangeResult;
      try {
        result = await onSubmit(target.id, payload);
      } catch {
        setSubmission('error');
        return;
      }
      switch (result) {
        case 'ok':
          close();
          break;
        case 'conflict':
          setSubmission('conflict');
          break;
        default:
          setSubmission('idle');
          setServerErrors(result.fieldErrors);
      }
    },
  });

  if (targetId !== null && !target && !pending) setDraft(EMPTY_DRAFT);

  useLayoutEffect(() => {
    if (open) {
      firstTargetRef.current?.focus();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      triggerRef.current?.focus();
    }
  }, [open]);

  function close() {
    restoreFocus.current = true;
    clearErrors();
    setSubmission('idle');
    setDraft(null);
  }

  function changeTarget(id: string) {
    clearErrors();
    setSubmission('idle');
    setDraft({ targetId: id, values: {} });
  }

  function setValue(key: string, value: string) {
    if (!target || pending) return;
    clearError(key);
    setDraft((current) => current?.targetId === target.id ? {
      ...current, values: { ...current.values, [key]: value },
    } : current);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    if (event.target !== event.currentTarget || event.defaultPrevented) return;
    event.preventDefault();
    if (!target || pending) return;
    setSubmission('idle');
    handleSubmit(values)(event);
  }

  function handleEscape(event: KeyboardEvent<HTMLElement>) {
    if (!open || event.key !== 'Escape' || event.defaultPrevented) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!pending) close();
  }

  let formError: string | undefined;
  if (submission === 'conflict') formError = messages?.conflict ?? m('statusChangeConflict');
  if (submission === 'error') formError = messages?.error ?? m('statusChangeError');
  const fieldErrors = Object.fromEntries(Object.entries(errors).filter((entry): entry is [string, string] => entry[1] !== undefined));

  return (
    <>
      <Button
        ref={triggerRef}
        id={triggerId}
        type="button"
        size="sm"
        variant="secondary"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        disabled={pending}
        onClick={open ? close : () => setDraft(EMPTY_DRAFT)}
        onKeyDown={handleEscape}
      >
        {triggerLabel ?? m('statusChangeTrigger')}
      </Button>
      {open && (
        <form
          id={panelId}
          role="group"
          aria-labelledby={triggerId}
          className="grid w-full gap-3"
          onSubmit={submit}
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          onKeyDown={(event) => {
            ime.onKeyDown(event);
            handleEscape(event);
          }}
        >
          <div className="grid gap-1">
            <span id={targetLabelId} className="text-xs text-text-secondary">
              {messages?.targetLabel ?? m('statusChangeTarget')}
            </span>
            <RadioGroup aria-labelledby={targetLabelId} value={target?.id ?? null} onValueChange={changeTarget} disabled={pending}>
              {targets.map((option, index) => (
                <div key={option.id} className="flex items-center gap-2">
                  <RadioGroupItem ref={index === 0 ? firstTargetRef : undefined} id={`${id}-target-${index}`} value={option.id} />
                  <Label htmlFor={`${id}-target-${index}`}>
                    <StatusBadge tone={option.tone}>{option.label}</StatusBadge>
                  </Label>
                </div>
              ))}
            </RadioGroup>
          </div>
          {target && (
            <Fragment key={target.id}>
              {target.renderFields?.({ values, setValue, errors: fieldErrors, disabled: pending })}
              {target.needsReason && (
                <DecisionReasonField
                  kind="judgment"
                  value={values.reason ?? ''}
                  onChange={(value) => setValue('reason', value)}
                  disabled={pending}
                  error={errors.reason}
                  messages={{
                    reasonLabel: messages?.reasonLabel ?? m('statusChangeReason'),
                    requiredMark: messages?.requiredMark ?? m('statusChangeRequiredMark'),
                  }}
                />
              )}
            </Fragment>
          )}
          {formError && <p role="alert" className="break-keep text-xs text-text-danger-label">{formError}</p>}
          <div className="flex flex-wrap gap-2">
            {target && <Button type="submit" size="sm" loading={pending}>{target.label}</Button>}
            <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={close}>
              {messages?.cancelLabel ?? m('statusChangeCancel')}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
