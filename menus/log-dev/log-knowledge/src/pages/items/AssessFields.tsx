import { catalogMessages, itemBadgeMessages, itemMessages } from '../../messages';
import { useEffect, useRef, useState } from 'react';
import { useI18n, useMenuAction, usePlatform } from '@ap/kernel';
import { StatusChangeControl, type StatusChangeFields, type StatusChangeResult, type StatusChangeTarget, type StatusChangeValues } from '@ap/components';
import { FormField, Textarea } from '@ap/ui';
import { ITEM_LIMITS, PROCESSING_STATES, VERIFICATION_STATES, itemAssess, type AssessmentDimension, type ItemDetail } from '../../endpoints';
import { TONE } from './ItemBadges';
import { stateLabel } from './itemModel';
import { itemErrorText, mapItemErrors } from './itemWriteModel';
import { rationaleSlot, type RationaleDraft } from './ItemWriteDrawer';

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

/**
 * The rationale of one assessment choice: required, at most `ITEM_LIMITS.rationale` code points. The control's `confirmDiscard` holds the
 * address while a choice is made, so the typed text is guarded there.
 * `refusal` is the error code of the last refused send: the control only flags the field (its string clears on edit), and the text
 * follows the current language, so a language switch relabels it without another write.
 * `kept` is the text of this choice (`slot`) held outside the control: the field starts from it and reports every edit and its own presence.
 */
function AssessFields({ api, refusal, slot, kept, onText, onShown }: {
  api: StatusChangeFields; refusal: string | null; slot: string; kept: string | undefined; onText: (text: string) => void; onShown: (slot: string | null) => void;
}) {
  const { lang, tx } = useI18n();
  const value = api.values[RATIONALE] ?? '';
  // The control starts every choice without a value; a field the person emptied holds ''.
  useEffect(() => { if (kept && api.values[RATIONALE] === undefined) api.setValue(RATIONALE, kept); }, [api, kept]);
  useEffect(() => { onShown(slot); return () => onShown(null); }, [onShown, slot]);
  const error = api.errors[RATIONALE] ? itemErrorText(refusal ?? '', lang) : undefined;
  // Leave room for the Textarea focus ring at the scrollable property column's edge.
  return <FormField className="me-1" label={tx(itemMessages.reason)} required error={error} hint={tx(itemMessages.rationaleHint(ITEM_LIMITS.rationale))}>
    {control => <Textarea {...control} value={value} disabled={api.disabled} onChange={event => { api.setValue(RATIONALE, event.target.value); onText(event.target.value); }} />}
  </FormField>;
}

/**
 * 판단 변경 of one axis (#1197 s3b, #3808): the states other than the current one, each with the rationale field, written with the shown
 * Item version. `reloading`: the shown version is not confirmed current (re-read pending or failed), so a send waits unwritten.
 * `autoOpen` opens the control at mount (the old `drawer=assess` link); closing a typed draft or leaving the address asks first.
 */
export function AssessControl({ axis, item, disabledReason, reloading, onConflict, rationales, autoOpen = false }: {
  axis: AssessmentDimension; item: ItemDetail['item']; disabledReason: string | undefined; reloading: boolean; onConflict: () => void; rationales?: RationaleDraft | undefined; autoOpen?: boolean;
}) {
  const { lang, tx } = useI18n();
  const { toast } = usePlatform();
  const assess = useMenuAction(itemAssess);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [unwritten, setUnwritten] = useState<Unwritten>('changed');
  const texts = rationales?.[0], setTexts = rationales?.[1];
  // Leaving a choice (another one, cancel, saved) drops its text. When the whole control goes with the Item's answer this never runs, so the text stays.
  const [shownSlot, setShownSlot] = useState<string | null>(null), lastSlot = useRef<string | null>(null);
  useEffect(() => {
    const left = lastSlot.current;
    lastSlot.current = shownSlot;
    if (left !== null && left !== shownSlot) setTexts?.(({ [left]: _left, ...rest }) => rest);
  }, [shownSlot, setTexts]);
  const fieldsOf = (state: string) => function renderFields(api: StatusChangeFields) {
    const slot = rationaleSlot(axis, state);
    return <AssessFields api={api} refusal={refusal} slot={slot} kept={texts?.[slot]} onText={text => setTexts?.(all => ({ ...all, [slot]: text }))} onShown={setShownSlot} />;
  };
  const current = axis === 'verification' ? item.verificationState : item.processingState;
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

  return <StatusChangeControl current={{ label: `${tx(itemBadgeMessages.axis[axis])} · ${stateLabel(axis, current, lang)}`, tone: TONE[axis][current] ?? 'neutral' }}
    triggerLabel={tx(TRIGGER[axis])} targets={targets} onSubmit={submit} disabled={disabledReason !== undefined} disabledReason={disabledReason}
    messages={{ conflict: tx(UNWRITTEN_TEXT[unwritten]) }} defaultOpen={autoOpen} confirmDiscard />;
}
