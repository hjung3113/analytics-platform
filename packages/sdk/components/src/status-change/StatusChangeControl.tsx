import { Fragment, useCallback, useId, useLayoutEffect, useReducer, useRef, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import {
  Button, DecisionReasonField, FormField, Input, Label, RadioGroup, RadioGroupItem, StatusBadge,
  requiredDecisionReasonError, useImeEnterGuard, type Tone,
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
export type StatusChangeResult =
  | 'ok'
  | 'conflict'
  /** A rejection. Blank messages count as absent; with none left the control shows its generic error. */
  | {
      fieldErrors: Record<string, string>;
      /** Error for the target choice itself. */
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
  /** Called once per submit. A synchronous throw is handled like a rejected promise. */
  onSubmit(targetId: string, values: StatusChangeValues): Promise<StatusChangeResult>;
  disabled?: boolean;
  disabledReason?: string;
  /** Overrides for the active language. */
  messages?: StatusChangeMessages;
}

/** Each choice has a fresh identity that owns its draft, errors and field callbacks. */
interface Selection {
  readonly targetId: string;
}

type Outcome = StatusChangeResult | 'error';

interface Feedback {
  fields: Readonly<Record<string, string>>;
  reasonRequired?: true;
  target?: string;
  notice?: 'conflict' | 'error';
}
interface Panel {
  selection: Selection | null;
  values: StatusChangeValues;
  feedback: Feedback;
}

type FocusIntent =
  | { kind: 'enter' }
  | { kind: 'leave' }
  | { kind: 'invalid' }
  | { kind: 'settle'; feedback: Feedback };

interface State {
  panel: Panel | null;
  locked: boolean;
  focus: FocusIntent | null;
}

type Action =
  | { type: 'open' }
  | { type: 'cancel' }
  | { type: 'withdraw' }
  | { type: 'unavailable' }
  | { type: 'choose'; targetId: string }
  | { type: 'edit'; selection: Selection; key: string; value: string }
  | { type: 'invalid'; selection: Selection }
  | { type: 'submit'; selection: Selection }
  | { type: 'settle'; selection: Selection; outcome: Outcome }
  | { type: 'unlinked'; feedback: Feedback };

const NO_FEEDBACK: Feedback = { fields: {} };
const CHOOSING: Panel = { selection: null, values: {}, feedback: NO_FEEDBACK };
const CLOSED: State = { panel: null, locked: false, focus: null };
const INVALID_CONTROL = '[aria-invalid="true"]:not(:disabled)';

function hasMessage(message: unknown): message is string {
  return typeof message === 'string' && message.trim().length > 0;
}

function feedbackFor(outcome: Exclude<Outcome, 'ok'>): Feedback {
  if (outcome === 'conflict' || outcome === 'error') return { fields: {}, notice: outcome };
  const target = hasMessage(outcome.targetError) ? outcome.targetError : undefined;
  const fields = Object.fromEntries(
    Object.entries(outcome.fieldErrors).filter(([, message]) => hasMessage(message)),
  );
  if (target === undefined && Object.keys(fields).length === 0) return { fields, notice: 'error' };
  return { fields, target };
}

function reduceStatusChange(state: State, action: Action): State {
  const { panel } = state;
  switch (action.type) {
    // Declarations: they discard the selection at once and leave the request lock alone.
    case 'withdraw':
      return panel ? { ...state, panel: CHOOSING } : state;
    case 'unavailable':
      return { ...state, panel: null };
    // Every response unlocks the control. Failure feedback belongs to the selection that sent the request.
    case 'settle': {
      if (action.outcome === 'ok') {
        return { panel: null, locked: false, focus: { kind: 'settle', feedback: NO_FEEDBACK } };
      }
      if (!panel || panel.selection !== action.selection) {
        return { panel, locked: false, focus: { kind: 'settle', feedback: NO_FEEDBACK } };
      }
      const feedback = feedbackFor(action.outcome);
      return { panel: { ...panel, feedback }, locked: false, focus: { kind: 'settle', feedback } };
    }
    case 'unlinked':
      if (panel?.feedback !== action.feedback) return state;
      return { ...state, panel: { ...panel, feedback: { ...panel.feedback, notice: 'error' } } };
    default:
  }
  // User actions wait for the request to settle.
  if (state.locked) return state;
  switch (action.type) {
    case 'open':
      return panel ? state : { panel: CHOOSING, locked: false, focus: { kind: 'enter' } };
    case 'cancel':
      return panel ? { panel: null, locked: false, focus: { kind: 'leave' } } : state;
    case 'choose':
      return panel ? { ...state, panel: { ...CHOOSING, selection: { targetId: action.targetId } } } : state;
    default:
  }
  if (!panel || panel.selection !== action.selection) return state;
  switch (action.type) {
    case 'edit': {
      const { [action.key]: _cleared, ...fields } = panel.feedback.fields;
      const feedback = {
        ...panel.feedback,
        fields,
        reasonRequired: action.key === 'reason' ? undefined : panel.feedback.reasonRequired,
      };
      return { ...state, panel: { ...panel, values: { ...panel.values, [action.key]: action.value }, feedback } };
    }
    case 'invalid':
      return { ...state, panel: { ...panel, feedback: { fields: {}, reasonRequired: true } }, focus: { kind: 'invalid' } };
    case 'submit':
      return { ...state, panel: { ...panel, feedback: NO_FEEDBACK }, locked: true };
  }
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
  // Guard a second submit from the same render while the reducer update is pending.
  const inFlight = useRef(false);
  const attachTrigger = useCallback((node: HTMLButtonElement | null) => {
    const previous = triggerRef.current;
    // A refresh can remove the trigger after a successful submission has already focused it.
    if (!node && previous && previous.ownerDocument.activeElement === previous) {
      statusRef.current?.focus();
    }
    triggerRef.current = node;
  }, []);
  const [{ panel, locked, focus }, dispatch] = useReducer(reduceStatusChange, CLOSED);
  const available = !disabled && targets.length > 0;
  const selection = panel?.selection ?? null;
  const target = selection ? targets.find((option) => option.id === selection.targetId) : undefined;
  // Reconcile declarations in the render that withdraws the selection.
  if (panel && !available) dispatch({ type: 'unavailable' });
  else if (selection && !target) dispatch({ type: 'withdraw' });
  const { values, feedback } = panel ?? CHOOSING;
  const ime = useImeEnterGuard();

  useLayoutEffect(() => {
    const control = controlRef.current;
    if (!focus || !control) return;
    const form = formRef.current;
    const anchor = triggerRef.current ?? statusRef.current;
    const invalid = form?.querySelector<HTMLElement>(INVALID_CONTROL);
    if (focus.kind === 'enter') firstTargetRef.current?.focus();
    else if (focus.kind === 'leave') anchor?.focus();
    else if (focus.kind === 'invalid') invalid?.focus();
    else {
      const { feedback } = focus;
      const linked = feedback.target !== undefined || invalid != null;
      if (form && !linked && Object.keys(feedback.fields).length > 0) dispatch({ type: 'unlinked', feedback });
      const { activeElement, body } = control.ownerDocument;
      const dropped = activeElement === body;
      if (!dropped && !control.contains(activeElement)) return;
      if (!form) anchor?.focus();
      else if (feedback.target !== undefined) selectedTargetRef.current?.focus();
      else if (invalid) invalid.focus();
      else if (dropped) (submitRef.current ?? firstTargetRef.current)?.focus();
    }
  }, [focus]);

  async function send(sent: Selection, payload: StatusChangeValues) {
    if (inFlight.current) return;
    inFlight.current = true;
    dispatch({ type: 'submit', selection: sent });
    let outcome: Outcome;
    try {
      outcome = await (async () => onSubmit(sent.targetId, payload))();
    } catch {
      outcome = 'error';
    }
    inFlight.current = false;
    dispatch({ type: 'settle', selection: sent, outcome });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    if (event.target !== event.currentTarget || event.defaultPrevented) return;
    event.preventDefault();
    if (!target || !selection || locked) return;
    const { reason, ...fields } = values;
    if (target.reason === 'required' && requiredDecisionReasonError(reason ?? '')) {
      dispatch({ type: 'invalid', selection });
      return;
    }
    const payload = target.reason !== 'forbidden' && reason?.trim() ? { ...fields, reason } : fields;
    void send(selection, payload);
  }

  function setValue(key: string, value: string) {
    if (selection) dispatch({ type: 'edit', selection, key, value });
  }

  function handleEscape(event: KeyboardEvent<HTMLElement>) {
    if (!panel || event.key !== 'Escape' || event.defaultPrevented) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    event.stopPropagation();
    dispatch({ type: 'cancel' });
  }

  let formError: string | undefined;
  if (feedback.notice === 'conflict') formError = messages?.conflict ?? m('statusChangeConflict');
  if (feedback.notice === 'error') formError = messages?.error ?? m('statusChangeError');
  const targetError = feedback.target;
  const { reason: reasonIssue, ...fieldErrors } = feedback.fields;
  const reasonLabel = messages?.reasonLabel ?? m('statusChangeReason');
  const reasonError = feedback.reasonRequired ? messages?.reasonRequired ?? m('statusChangeReasonRequired') : reasonIssue;
  const open = panel !== null;
  const pending = locked;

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
          onClick={() => dispatch({ type: open ? 'cancel' : 'open' })}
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
              onValueChange={(targetId) => dispatch({ type: 'choose', targetId })}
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
            <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => dispatch({ type: 'cancel' })}>
              {messages?.cancelLabel ?? t('cancel')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
