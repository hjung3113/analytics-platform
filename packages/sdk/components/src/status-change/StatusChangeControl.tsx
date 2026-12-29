import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import {
  Button, DecisionReasonField, FormSurfaceHost, FormSurfaceSubmit, useFormSurface, FormField, Input, Label, RadioGroup, RadioGroupItem, StatusBadge,
  requiredDecisionReasonError, type Tone,
  isFocusUnclaimed,
} from '@ap/ui';
import { useDetailReading } from '../drawer/DetailRegions';
import { STATUS_CHANGE_MESSAGES } from './messages';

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
  /** Opens the panel at mount when the control can change the status. Read at mount only, like an uncontrolled default. */
  defaultOpen?: boolean;
  /**
   * Starts with this declared target chosen and these values, with the panel open. Read at mount only, like `defaultOpen`, and ignored when
   * the control cannot change the status then or the target is not declared. It counts as input the person made, so the discard question and
   * the leave guard apply, and nothing is submitted. It moves no focus; with `defaultOpen` the chosen target takes it.
   */
  defaultSelection?: { targetId: string; values?: StatusChangeValues };
  /**
   * By default, 취소, Escape and the open trigger ask before discarding a chosen target and its values. The platform shell also asks before
   * leaving the address. A reload or closing the tab uses the browser question in either host. A submit in flight asks for none of these.
   * Withdrawing the target or disabling the control still discards at once.
   */
  confirmDiscard?: boolean;
}

/** Each choice has a fresh identity that owns its draft, errors and field callbacks. */
interface Selection {
  readonly targetId: string;
}

export type DeferredStatusChangeControlProps = Omit<StatusChangeControlProps, 'onSubmit'> & {
  /** Return 'deferred' to unlock the form while keeping the current selection and draft. */
  onSubmit(targetId: string, values: StatusChangeValues): Promise<StatusChangeResult | 'deferred'>;
};

type Outcome = StatusChangeResult | 'deferred' | 'error';

interface Feedback {
  fields: Readonly<Record<string, string>>;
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
  | { kind: 'discarded' }
  | { kind: 'settle'; feedback: Feedback };

interface ValidationFocusHold {
  movedOutside: boolean;
  intent?: FocusIntent;
}

interface State {
  panel: Panel | null;
  locked: boolean;
  focus: FocusIntent | null;
  /** The panel was there at mount without `defaultOpen`: its form takes no focus of its own. Fixed until the panel is opened again. */
  quiet?: boolean;
}

type Action =
  | { type: 'open' }
  | { type: 'cancel' }
  | { type: 'withdraw' }
  | { type: 'unavailable' }
  | { type: 'choose'; targetId: string }
  | { type: 'edit'; selection: Selection; key: string; value: string }
  | { type: 'attempt'; selection: Selection }
  | { type: 'submit'; selection: Selection }
  | { type: 'settle'; selection: Selection; outcome: Outcome }
  | { type: 'unlinked'; feedback: Feedback };

const NO_FEEDBACK: Feedback = { fields: {} };
const CHOOSING: Panel = { selection: null, values: {}, feedback: NO_FEEDBACK };
const CLOSED: State = { panel: null, locked: false, focus: null };
const INVALID_CONTROL = '[aria-invalid="true"]:not(:disabled)';

function isParkedFocus(control: HTMLElement): boolean {
  const { activeElement } = control.ownerDocument;
  return isFocusUnclaimed(control.ownerDocument) || activeElement === control.closest('[role="dialog"]');
}

/** Values belong to the selection (choosing another target clears them), so a chosen target is the panel's input. */
function hasInput(panel: Panel): boolean {
  return panel.selection !== null;
}

function hasMessage(message: unknown): message is string {
  return typeof message === 'string' && message.trim().length > 0;
}

function feedbackFor(outcome: Exclude<Outcome, 'ok' | 'deferred'>): Feedback {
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
    // Declarations and a confirmed leave: they discard the selection at once and leave the request lock alone.
    case 'withdraw':
      return panel ? { ...state, panel: CHOOSING } : state;
    case 'unavailable':
      return { ...state, panel: null };
    // Every response unlocks the control. Failure feedback belongs to the selection that sent the request.
    case 'settle': {
      if (action.outcome === 'deferred') return { ...state, locked: false };
      if (action.outcome === 'ok') {
        return { panel: null, locked: false, focus: { kind: 'settle', feedback: NO_FEEDBACK } };
      }
      if (!panel || panel.selection !== action.selection) {
        return { ...state, locked: false, focus: { kind: 'settle', feedback: NO_FEEDBACK } };
      }
      const feedback = feedbackFor(action.outcome);
      return { ...state, panel: { ...panel, feedback }, locked: false, focus: { kind: 'settle', feedback } };
    }
    case 'unlinked':
      if (panel?.feedback !== action.feedback) return state;
      return { ...state, panel: { ...panel, feedback: { ...panel.feedback, notice: 'error' } } };
    case 'attempt':
    case 'cancel':
    case 'choose':
    case 'edit':
    case 'open':
    case 'submit':
    default:
  }
  // User actions wait for the request to settle.
  if (state.locked) return state;
  switch (action.type) {
    case 'open':
      return panel ? state : { panel: CHOOSING, locked: false, focus: { kind: 'enter' } };
    case 'cancel':
      if (!panel) return state;
      return { panel: null, locked: false, focus: { kind: 'discarded' } };
    case 'choose':
      return panel ? { ...state, panel: { ...CHOOSING, selection: { targetId: action.targetId } } } : state;
    case 'attempt':
    case 'edit':
    case 'submit':
    default:
  }
  if (!panel || panel.selection !== action.selection) return state;
  switch (action.type) {
    case 'edit': {
      const { [action.key]: _cleared, ...fields } = panel.feedback.fields;
      const feedback = {
        ...panel.feedback,
        fields,
      };
      return { ...state, panel: { ...panel, values: { ...panel.values, [action.key]: action.value }, feedback } };
    }
    case 'attempt':
      return { ...state, panel: { ...panel, feedback: NO_FEEDBACK }, focus: null };
    case 'submit':
      return { ...state, locked: true };
  }
}

function stateAtMount({ disabled, targets, defaultOpen, defaultSelection }: StatusChangeSurfaceProps): State {
  if (disabled || targets.length === 0) return CLOSED;
  const focus: FocusIntent | null = defaultOpen ? { kind: 'enter' } : null;
  if (defaultSelection && targets.some((option) => option.id === defaultSelection.targetId)) {
    const { targetId, values } = defaultSelection;
    return { panel: { ...CHOOSING, selection: { targetId }, values: { ...values } }, locked: false, focus, quiet: !defaultOpen };
  }
  return defaultOpen ? { panel: CHOOSING, locked: false, focus } : CLOSED;
}

/** An inline status change whose available actions and command come from the consumer. */
export function StatusChangeControl(props: StatusChangeControlProps) {
  return <StatusChangeSurface {...props} />;
}

/** An inline status change whose command can defer submission and keep the draft. */
export function DeferredStatusChangeControl(props: DeferredStatusChangeControlProps) {
  return <StatusChangeSurface {...props} allowDeferred />;
}

type StatusChangeSurfaceProps = DeferredStatusChangeControlProps & { allowDeferred?: boolean };

function StatusChangeSurface(props: StatusChangeSurfaceProps) {
  const { lang } = useI18n();
  return <FormSurfaceHost lang={lang}><StatusChangeForm {...props} /></FormSurfaceHost>;
}

function StatusChangeForm(props: StatusChangeSurfaceProps) {
  const { current, disabled, disabledReason, targets, triggerLabel, onSubmit, messages, confirmDiscard = true, allowDeferred } = props;
  const reading = useDetailReading();
  const { t } = useI18n();
  const m = useMessages(STATUS_CHANGE_MESSAGES);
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
  const validationHold = useRef<ValidationFocusHold | null>(null);
  const handledSettlement = useRef<FocusIntent | null>(null);
  const attachTrigger = useCallback((node: HTMLButtonElement | null) => {
    const previous = triggerRef.current;
    // A refresh can remove the trigger after a successful submission has already focused it.
    if (!node && previous && previous.ownerDocument.activeElement === previous) {
      statusRef.current?.focus();
    }
    triggerRef.current = node;
  }, []);
  const available = !disabled && targets.length > 0;
  const [{ panel, locked, focus, quiet }, dispatch] = useReducer(reduceStatusChange, props, stateAtMount);
  const selection = panel?.selection ?? null;
  const target = selection ? targets.find((option) => option.id === selection.targetId) : undefined;
  // Reconcile declarations in the render that withdraws the selection.
  if (panel && !available) dispatch({ type: 'unavailable' });
  else if (selection && !target) dispatch({ type: 'withdraw' });
  const { values, feedback } = panel ?? CHOOSING;
  const reasonRequired = target?.reason === 'required' && requiredDecisionReasonError(values.reason ?? '')
    ? messages?.reasonRequired ?? m('statusChangeReasonRequired')
    : undefined;
  const surface = useFormSurface<StatusChangeValues>({
    active: panel !== null,
    values,
    dirty: confirmDiscard && !locked && panel !== null && hasInput(panel),
    onClose: () => dispatch({ type: 'cancel' }),
    disabledReason: reasonRequired,
    onSubmitAttempt: () => { if (selection) dispatch({ type: 'attempt', selection }); },
    validate: () => reasonRequired ? { reason: reasonRequired } : {},
    onSubmit: async ({ reason, ...fields }) => {
      if (!target || !selection) return;
      const payload = target.reason !== 'forbidden' && reason?.trim() ? { ...fields, reason } : fields;
      await send(selection, payload);
    },
  });
  const { ref: attachSurfaceForm } = surface.formProps;
  const attachForm = useCallback((node: HTMLFormElement | null) => {
    formRef.current = node;
    // The surface focuses the first field of a form it is given.
    if (!quiet) attachSurfaceForm(node);
  }, [attachSurfaceForm, quiet]);

  useLayoutEffect(() => {
    if (focus?.kind === 'enter') (selectedTargetRef.current ?? firstTargetRef.current)?.focus();
  }, [focus]);

  useLayoutEffect(() => {
    const control = controlRef.current;
    if (!reading || !control) return;
    const hold: ValidationFocusHold = { movedOutside: false };
    validationHold.current = hold;
    const trackFocus = () => {
      if (!isParkedFocus(control) && !control.contains(control.ownerDocument.activeElement)) hold.movedOutside = true;
    };
    trackFocus();
    // Remember a move even if that control later loses focus.
    control.ownerDocument.addEventListener('focusin', trackFocus, true);
    return () => control.ownerDocument.removeEventListener('focusin', trackFocus, true);
  }, [reading]);

  useLayoutEffect(() => {
    const hold = validationHold.current;
    if (!reading) validationHold.current = null;
    const control = controlRef.current;
    if (focus?.kind !== 'settle' || !control) return;
    const replay = !reading && hold?.intent === focus;
    if (!replay && handledSettlement.current === focus) return;
    handledSettlement.current = focus;

    const form = formRef.current;
    const invalid = form?.querySelector<HTMLElement>(INVALID_CONTROL);
    const { feedback: settledFeedback } = focus;
    const invalidTarget = settledFeedback.target !== undefined ? selectedTargetRef.current : invalid;
    if (replay) {
      if (feedback === settledFeedback && !hold.movedOutside && isParkedFocus(control)) invalidTarget?.focus();
      return;
    }
    const linked = settledFeedback.target !== undefined || invalid != null;
    if (form && !linked && Object.keys(settledFeedback.fields).length > 0) {
      dispatch({ type: 'unlinked', feedback: settledFeedback });
    }
    if (reading) {
      if (hold && invalidTarget && feedback === settledFeedback) hold.intent = focus;
      return;
    }

    const { activeElement } = control.ownerDocument;
    const dropped = isFocusUnclaimed(control.ownerDocument);
    if (!dropped && !control.contains(activeElement)) return;
    if (!form) (triggerRef.current ?? statusRef.current)?.focus();
    else if (settledFeedback.target !== undefined || invalid) invalidTarget?.focus();
    else if (dropped) (submitRef.current ?? firstTargetRef.current)?.focus();
  }, [focus, feedback, reading]);

  // The discard question traps focus until its passive effects drop the trap, so the trigger takes focus after them.
  useEffect(() => {
    if (focus?.kind === 'discarded') (triggerRef.current ?? statusRef.current)?.focus();
  }, [focus]);

  async function send(sent: Selection, payload: StatusChangeValues) {
    dispatch({ type: 'submit', selection: sent });
    let outcome: Outcome;
    try {
      outcome = await (async () => onSubmit(sent.targetId, payload))();
      if (outcome === 'deferred' && !allowDeferred) outcome = 'error';
    } catch {
      outcome = 'error';
    }
    dispatch({ type: 'settle', selection: sent, outcome });
  }

  function setValue(key: string, value: string) {
    if (key === 'reason') surface.clearError('reason');
    if (selection) dispatch({ type: 'edit', selection, key, value });
  }

  function handleEscape(event: KeyboardEvent<HTMLElement>) {
    if (!panel || event.key !== 'Escape' || event.defaultPrevented) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    event.stopPropagation();
    surface.requestExit();
  }

  let formError: string | undefined;
  if (feedback.notice === 'conflict') formError = messages?.conflict ?? m('statusChangeConflict');
  if (feedback.notice === 'error') formError = messages?.error ?? m('statusChangeError');
  const targetError = feedback.target;
  const { reason: reasonIssue, ...fieldErrors } = feedback.fields;
  const reasonLabel = messages?.reasonLabel ?? m('statusChangeReason');
  const reasonError = surface.errors.reason ? messages?.reasonRequired ?? m('statusChangeReasonRequired') : reasonIssue;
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
          onClick={() => {
            if (open) surface.requestExit();
            else dispatch({ type: 'open' });
          }}
          onKeyDown={handleEscape}
        >
          {triggerLabel ?? m('statusChangeTrigger')}
        </Button>
      )}
      {open && (
        <form
          {...surface.formProps}
          ref={attachForm}
          id={panelId}
          role="group"
          aria-labelledby={triggerId}
          className="grid w-full gap-3"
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
              onValueChange={(targetId) => { surface.clearErrors(); dispatch({ type: 'choose', targetId }); }}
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
            {target && <FormSurfaceSubmit ref={submitRef} size="sm" {...surface.submitProps}>{target.label}</FormSurfaceSubmit>}
            <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => surface.requestExit()}>
              {messages?.cancelLabel ?? t('cancel')}
            </Button>
          </div>
        </form>
      )}
      {surface.confirmation}
    </div>
  );
}
