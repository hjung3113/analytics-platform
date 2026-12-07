import { Fragment, useCallback, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import {
  Button, DecisionReasonField, FormField, Input, Label, RadioGroup, RadioGroupItem, StatusBadge,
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
  reason: 'required' | 'optional' | 'forbidden';
  renderFields?: (api: StatusChangeFields) => ReactNode;
}

export type StatusChangeValues = Record<string, string> & { reason?: string };
export type StatusChangeResult = 'ok' | 'conflict' | {
  fieldErrors: Record<string, string>;
  /** Error for the target choice. Defaults to the error at fieldErrors.toState. */
  targetError?: string;
};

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

type TargetSelection = { targetId: string };
type Draft = { selection: TargetSelection | null; values: StatusChangeValues };
type Submission =
  | { kind: 'idle' | 'pending' | 'conflict' | 'error' }
  | { kind: 'invalid'; targetError: string | undefined; unlinked?: boolean };
const EMPTY_DRAFT: Draft = { selection: null, values: {} };

function ownsFocus(element: HTMLElement): boolean {
  const { activeElement, body } = element.ownerDocument;
  return activeElement === body || element.contains(activeElement);
}

/** An inline status change whose available actions and command come from the consumer. */
export function StatusChangeControl({ current, disabled, disabledReason, targets, triggerLabel, onSubmit, messages }: StatusChangeControlProps) {
  const { t } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const id = useId();
  const triggerId = `${id}-trigger`;
  const panelId = `${id}-panel`;
  const targetLabelId = `${id}-targets`;
  const targetErrorId = `${id}-target-error`;
  const controlRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const firstTargetRef = useRef<HTMLButtonElement>(null);
  const selectedTargetRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const editableSelection = useRef<TargetSelection | null>(null);
  const attachTrigger = useCallback((node: HTMLButtonElement | null) => {
    const previous = triggerRef.current;
    // A refresh can remove the trigger after a successful submission has already focused it.
    if (!node && previous && previous.ownerDocument.activeElement === previous) {
      statusRef.current?.focus();
    }
    triggerRef.current = node;
  }, []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [submission, setSubmission] = useState<Submission>({ kind: 'idle' });
  const available = !disabled && targets.length > 0;
  const open = available && draft !== null;
  const pending = submission.kind === 'pending';
  const { selection, values } = draft ?? EMPTY_DRAFT;
  const target = targets.find((option) => option.id === selection?.targetId);
  const ime = useImeEnterGuard();
  const { errors, handleSubmit, clearError, clearErrors, setServerErrors } = useValidatedSubmit<StatusChangeValues>({
    validate(nextValues) {
      if (target?.reason !== 'required') return {};
      return requiredDecisionReasonError(nextValues.reason ?? '') ? { reason: 'required' } : {};
    },
    async onValid(nextValues, event) {
      if (!target || !selection || editableSelection.current !== selection) return;
      editableSelection.current = null;
      restoreFocus.current = ownsFocus(event.currentTarget);
      setSubmission({ kind: 'pending' });
      const { reason, ...fields } = nextValues;
      const payload = target.reason !== 'forbidden' && reason?.trim() ? { ...fields, reason } : fields;
      let result: StatusChangeResult;
      try {
        result = await onSubmit(target.id, payload);
      } catch {
        editableSelection.current = selection;
        setSubmission({ kind: 'error' });
        return;
      }
      switch (result) {
        case 'ok':
          resetDraft(null);
          break;
        case 'conflict':
          editableSelection.current = selection;
          setSubmission({ kind: 'conflict' });
          break;
        default: {
          const { toState, ...fieldErrors } = result.fieldErrors;
          editableSelection.current = selection;
          setSubmission({ kind: 'invalid', targetError: result.targetError ?? toState });
          // Clearing the validation hook's form reference preserves focus the user moved elsewhere.
          const control = controlRef.current;
          if (control && !ownsFocus(control)) clearErrors();
          setServerErrors(fieldErrors);
        }
      }
    },
  });

  useLayoutEffect(() => {
    if (open) firstTargetRef.current?.focus();
  }, [open]);

  useLayoutEffect(() => {
    const form = formRef.current;
    if (!form || submission.kind !== 'invalid') return;
    if (submission.targetError) {
      if (ownsFocus(form)) selectedTargetRef.current?.focus();
    } else if (!submission.unlinked && !form.querySelector('[aria-invalid="true"]:not(:disabled)')) {
      setSubmission({ ...submission, unlinked: true });
    }
  }, [submission]);

  useLayoutEffect(() => {
    if (!restoreFocus.current || (open && pending)) return;
    restoreFocus.current = false;
    const control = controlRef.current;
    if (!control) return;
    const { activeElement, body } = control.ownerDocument;
    if (!open && ownsFocus(control)) {
      (triggerRef.current ?? statusRef.current)?.focus();
    } else if (open && activeElement === body) {
      (submitRef.current ?? firstTargetRef.current)?.focus();
    }
  }, [open, pending]);

  useLayoutEffect(() => {
    if (pending || draft === null) return;
    if (!available) resetDraft(null);
    else if (selection && !target) resetDraft(EMPTY_DRAFT);
  });

  function close() {
    restoreFocus.current = true;
    resetDraft(null);
  }

  function resetDraft(next: Draft | null) {
    editableSelection.current = next?.selection ?? null;
    clearErrors();
    setSubmission({ kind: 'idle' });
    setDraft(next);
  }

  function changeTarget(id: string) {
    resetDraft({ selection: { targetId: id }, values: {} });
  }

  function setValue(key: string, value: string) {
    // Clear an error only after checking that this callback still owns the draft.
    if (!selection || editableSelection.current !== selection) return;
    clearError(key);
    setDraft((current) => current?.selection === selection ? {
      ...current, values: { ...current.values, [key]: value },
    } : current);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    if (event.target !== event.currentTarget || event.defaultPrevented) return;
    event.preventDefault();
    if (!target || editableSelection.current !== selection) return;
    setSubmission({ kind: 'idle' });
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
  if (submission.kind === 'conflict') formError = messages?.conflict ?? m('statusChangeConflict');
  if (submission.kind === 'error' || (submission.kind === 'invalid' && submission.unlinked)) {
    formError = messages?.error ?? m('statusChangeError');
  }
  const targetError = submission.kind === 'invalid' ? submission.targetError : undefined;
  const { reason: reasonIssue, ...slotIssues } = errors;
  const fieldErrors = Object.fromEntries(Object.entries(slotIssues).filter((entry): entry is [string, string] => entry[1] !== undefined));
  const reasonLabel = messages?.reasonLabel ?? m('statusChangeReason');
  let reasonError = reasonIssue;
  if (reasonIssue && submission.kind === 'idle') {
    reasonError = messages?.reasonRequired ?? m('statusChangeReasonRequired');
  }

  return (
    <div ref={controlRef} className="flex flex-col items-start gap-2">
      <span ref={statusRef} tabIndex={-1} className="rounded-pill focus-visible:ring-2 focus-visible:ring-focus-ring">
        <StatusBadge tone={current.tone} dot>{current.label}</StatusBadge>
      </span>
      {disabled && disabledReason && (
        <p className="text-xs text-text-muted">{disabledReason}</p>
      )}
      {available && (
        <Button
          ref={attachTrigger}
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
      )}
      {open && (
        <form
          ref={formRef}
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
            <RadioGroup
              aria-labelledby={targetLabelId}
              aria-invalid={targetError ? true : undefined}
              aria-describedby={targetError ? targetErrorId : undefined}
              value={target?.id ?? null}
              onValueChange={changeTarget}
              disabled={pending}
            >
              {targets.map((option, index) => {
                const selected = option.id === target?.id;
                const optionId = `${id}-target-${index}`;
                let optionRef = index === 0 ? firstTargetRef : undefined;
                if (selected) optionRef = selectedTargetRef;
                return (
                  <div key={option.id} className="flex items-center gap-2">
                    <RadioGroupItem
                      ref={optionRef}
                      id={optionId}
                      value={option.id}
                      aria-describedby={selected && targetError ? targetErrorId : undefined}
                    />
                    <Label htmlFor={optionId}>
                      <StatusBadge tone={option.tone}>{option.label}</StatusBadge>
                    </Label>
                  </div>
                );
              })}
            </RadioGroup>
            {targetError && <p id={targetErrorId} className="break-keep text-xs text-text-danger-label">{targetError}</p>}
          </div>
          {target && (
            <Fragment key={target.id}>
              {target.renderFields?.({ values, setValue, errors: fieldErrors, disabled: pending })}
              {target.reason === 'required' && (
                <DecisionReasonField
                  kind="judgment"
                  value={values.reason ?? ''}
                  onChange={(value) => setValue('reason', value)}
                  disabled={pending}
                  error={reasonError}
                  messages={{
                    reasonLabel,
                    requiredMark: messages?.requiredMark ?? t('requiredMark'),
                  }}
                />
              )}
              {target.reason === 'optional' && (
                <FormField label={reasonLabel} error={reasonError}>
                  {(control) => (
                    <Input
                      {...control}
                      value={values.reason ?? ''}
                      disabled={pending}
                      onChange={(event) => setValue('reason', event.target.value)}
                    />
                  )}
                </FormField>
              )}
            </Fragment>
          )}
          {formError && <p role="alert" className="break-keep text-xs text-text-danger-label">{formError}</p>}
          <div className="flex flex-wrap gap-2">
            {target && <Button ref={submitRef} type="submit" size="sm" loading={pending}>{target.label}</Button>}
            <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={close}>
              {messages?.cancelLabel ?? t('cancel')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
