import { catalogMessages, itemBadgeMessages, itemMessages } from '../../messages';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n, useMenuAction, usePlatform, useQueryContext, useSessionDraft } from '@ap/kernel';
import { StatusChangeControl, type StatusChangeFields, type StatusChangeResult, type StatusChangeTarget, type StatusChangeValues } from '@ap/components';
import { FormField, Textarea } from '@ap/ui';
import { ITEM_LIMITS, PROCESSING_STATES, VERIFICATION_STATES, itemAssess, type AssessmentDimension, type ItemDetail } from '../../endpoints';
import { TONE } from './ItemBadges';
import { stateLabel } from './itemModel';
import { itemErrorText, mapItemErrors } from './itemWriteModel';

const STATES: Record<AssessmentDimension, readonly string[]> = { verification: VERIFICATION_STATES, processing: PROCESSING_STATES };
const TRIGGER = { verification: itemMessages.changeVerification, processing: itemMessages.changeProcessing } as const;
const KNOWN = ['dimension', 'newState', 'rationale'] as const;
const RATIONALE = 'rationale';
/**
 * Why a send came back unwritten as the control's `conflict` notice (its only unwritten answer): `changed` is the server's refusal for a
 * newer version, `waiting` the menu's own gate while the shown version is not confirmed current. The menu words each; neither asks for a refresh.
 */
type Unwritten = 'changed' | 'waiting';
const UNWRITTEN_TEXT = { changed: itemMessages.assessConflict, waiting: itemMessages.assessWaitLatest } as const;

/** The choice open on each axis with the rationale typed so far, '' included. */
type Choices = Readonly<Partial<Record<AssessmentDimension, { state: string; rationale: string }>>>;
const NO_CHOICES: Choices = {};
const noneOpen = (choices: Choices) => Object.keys(choices).length === 0;

/**
 * Holds the open choices of one Item above its answer, so they outlive a control that goes with that answer (#4702). A session draft like
 * the write draft: `ready: false` (the Item cannot be read now) withholds them without losing them, and they pass to a renewed session of
 * the same person. The key names Item and Scope, so a change of either starts empty; another person gets nothing.
 */
export function useAssessChoices(itemId: string, ready: boolean) {
  const { scopeId } = useQueryContext();
  return useSessionDraft<Choices>(`item:assess:${itemId}:${scopeId ?? ''}`, NO_CHOICES, { ready, isEqual: noneOpen });
}
export type AssessChoices = Pick<ReturnType<typeof useAssessChoices>, 0 | 1>;

/**
 * The rationale of one assessment choice: required, at most `ITEM_LIMITS.rationale` code points. The control's `confirmDiscard` holds the
 * address while a choice is made, so the typed text is guarded there.
 * `refusal` is the error code of the last refused send: the control only flags the field (its string clears on edit), and the text
 * follows the current language, so a language switch relabels it without another write.
 * The field reports its text to `onText` and its own presence to `onShown`.
 */
function AssessFields({ api, refusal, state, onText, onShown }: {
  api: StatusChangeFields; refusal: string | null; state: string; onText: (state: string, text: string) => void; onShown: (state: string | null) => void;
}) {
  const { lang, tx } = useI18n();
  const value = api.values[RATIONALE] ?? '';
  useEffect(() => { onShown(state); return () => onShown(null); }, [onShown, state]);
  useEffect(() => { onText(state, value); }, [onText, state, value]);
  const error = api.errors[RATIONALE] ? itemErrorText(refusal ?? '', lang) : undefined;
  // Leave room for the Textarea focus ring at the scrollable property column's edge.
  return <FormField className="me-1" label={tx(itemMessages.reason)} required error={error} hint={tx(itemMessages.rationaleHint(ITEM_LIMITS.rationale))}>
    {control => <Textarea {...control} value={value} disabled={api.disabled} onChange={event => { api.setValue(RATIONALE, event.target.value); }} />}
  </FormField>;
}

/**
 * 판단 변경 of one axis (#1197 s3b, #3808): the states other than the current one, each with the rationale field, written with the shown
 * Item version. `reloading`: the shown version is not confirmed current (re-read pending or failed), so a send waits unwritten.
 * `autoOpen` opens the control at mount (the old `drawer=assess` link); closing a typed draft or leaving the address asks first.
 */
export function AssessControl({ axis, item, disabledReason, reloading, onConflict, choices, autoOpen = false }: {
  axis: AssessmentDimension; item: ItemDetail['item']; disabledReason: string | undefined; reloading: boolean; onConflict: () => void; choices?: AssessChoices | undefined; autoOpen?: boolean;
}) {
  const { lang, tx } = useI18n();
  const { toast } = usePlatform();
  const assess = useMenuAction(itemAssess);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [unwritten, setUnwritten] = useState<Unwritten>('changed');
  const kept = choices?.[0][axis], setChoices = choices?.[1];
  const current = axis === 'verification' ? item.verificationState : item.processingState;
  const keepText = useCallback((state: string, rationale: string) => setChoices?.(all => ({ ...all, [axis]: { state, rationale } })), [axis, setChoices]);
  // Leaving the panel (cancel, saved, withdrawn) drops the choice, and another choice replaces it. When the whole control goes with the
  // Item's answer this never runs, so the choice stays. A choice that became the current state is done with.
  const [shown, setShown] = useState<string | null>(null), lastShown = useRef<string | null>(null);
  const reached = kept?.state === current;
  useEffect(() => {
    const left = lastShown.current !== null && shown === null;
    lastShown.current = shown;
    if (left || reached) setChoices?.(({ [axis]: _left, ...rest }) => rest);
  }, [shown, reached, axis, setChoices]);
  // The control takes a kept choice at its mount only. One that mounted while no write may start (an older Revision) mounts once more when
  // writes open. Later closures keep the same control, since leaving its panel has dropped the choice.
  const [waiting, setWaiting] = useState(kept !== undefined && disabledReason !== undefined);
  if (waiting && disabledReason === undefined) setWaiting(false);
  const fieldsOf = (state: string) => function renderFields(api: StatusChangeFields) {
    return <AssessFields api={api} refusal={refusal} state={state} onText={keepText} onShown={setShown} />;
  };
  const targets: StatusChangeTarget[] = STATES[axis].filter(state => state !== current)
    .map(state => ({ id: state, label: stateLabel(axis, state, lang), tone: TONE[axis][state] ?? 'neutral', reason: 'forbidden', renderFields: fieldsOf(state) }));

  async function submit(newState: string, values: StatusChangeValues): Promise<StatusChangeResult> {
    const rationale = values[RATIONALE] ?? '';
    const local = rationale.trim() === '' ? 'required' : [...rationale].length > ITEM_LIMITS.rationale ? 'too_long' : null;
    if (local) {
      setRefusal(local);
      return { fieldErrors: { [RATIONALE]: itemErrorText(local, lang) } };
    }
    if (reloading) {
      setUnwritten('waiting');
      return 'conflict';
    }
    const result = await assess.run({ id: item.id, dimension: axis, newState, rationale }, { expectedVersion: item.version });
    switch (result.outcome) {
      case 'ok':
        toast(tx(itemMessages.assessmentChanged));
        return 'ok';
      case 'conflict':
        setUnwritten('changed');
        onConflict();
        return 'conflict';
      case 'invalid': {
        setRefusal(result.fieldErrors.find(error => error.path[0] === RATIONALE)?.code ?? null);
        const errors = mapItemErrors(result.fieldErrors, KNOWN, 0, lang);
        return { fieldErrors: { [RATIONALE]: errors[RATIONALE] ?? '' }, targetError: errors['newState'] ?? errors['dimension'] ?? errors['form'] };
      }
      case 'forbidden':
        return { fieldErrors: {}, targetError: tx(catalogMessages.forbidden) };
      case 'not_found':
        return { fieldErrors: {}, targetError: tx(itemMessages.itemNotFound) };
      case 'error':
        return { fieldErrors: {}, targetError: tx(catalogMessages.couldNotSaveRetry) };
      case 'unknown':
        return { fieldErrors: {}, targetError: tx(itemMessages.assessmentUnknown) };
    }
  }

  return <StatusChangeControl key={waiting ? 'waiting' : 'open'} current={{ label: `${tx(itemBadgeMessages.axis[axis])} · ${stateLabel(axis, current, lang)}`, tone: TONE[axis][current] ?? 'neutral' }}
    triggerLabel={tx(TRIGGER[axis])} targets={targets} onSubmit={submit} disabled={disabledReason !== undefined} disabledReason={disabledReason}
    messages={{ conflict: tx(UNWRITTEN_TEXT[unwritten]) }} defaultOpen={autoOpen} defaultSelection={kept && { targetId: kept.state, values: { [RATIONALE]: kept.rationale } }} confirmDiscard />;
}
