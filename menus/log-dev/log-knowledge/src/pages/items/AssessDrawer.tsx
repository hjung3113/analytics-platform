import { catalogMessages, commonMessages, itemBadgeMessages, itemMessages } from '../../messages';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import type { ActionResult, FieldError, Text } from '@ap/contracts';
import { useI18n, useMenuAction, usePlatform, useUnsavedGuard, type QueryState } from '@ap/kernel';
import { DetailDrawer } from '@ap/components';
import { Button, Callout, FormField, RadioGroup, RadioGroupItem, Textarea } from '@ap/ui';
import { ASSESSMENT_DIMENSIONS, ITEM_LIMITS, PROCESSING_STATES, VERIFICATION_STATES, itemAssess, type AssessmentDimension, type ItemDetail } from '../../endpoints';
import { StateBadge } from './ItemBadges';
import { Field, closeGuardCopy, useCloseGuard, useSyncedVersion } from './ItemFormParts';
import { itemNoLabel, ownerText, stateLabel } from './itemModel';
import { itemErrorText, mapItemErrors, type FormErrors } from './itemWriteModel';

const STATES: Record<AssessmentDimension, readonly string[]> = { verification: VERIFICATION_STATES, processing: PROCESSING_STATES };
const KNOWN = ['dimension', 'newState', 'rationale'] as const;

type ReloadQuery = Pick<QueryState<ItemDetail | null>, 'status' | 'completedAt' | 'response'>;

function AssessForm({ detail, onReload, guard, rationale, setRationale, reloadQuery, reloaded }: {
  detail: ItemDetail; onReload: () => void; guard: ReturnType<typeof useCloseGuard>;
  rationale: string; setRationale: (value: string) => void; reloadQuery: ReloadQuery; reloaded: boolean;
}) {
  const { lang, tx } = useI18n();
  const { setPage, toast } = usePlatform();
  const assess = useMenuAction(itemAssess);
  const uid = useId();
  const { item } = detail;
  const [baseVersion] = useState(item.version);
  const [dimension, setDimension] = useState<AssessmentDimension>('verification');
  const [newState, setNewState] = useState('');
  const [showReloadNotice, setShowReloadNotice] = useState(reloaded);
  const [reload, setReload] = useState<{ start: ReloadQuery; loadingSeen: boolean; failed: boolean } | null>(null);
  const [validation, setValidation] = useState<
    | { kind: 'server'; fields: readonly FieldError[] }
    | { kind: 'local'; requireState: boolean; reasonError: 'required' | 'too_long' | null }
    | null
  >(null);
  const errors: FormErrors = validation?.kind === 'server' ? mapItemErrors(validation.fields, KNOWN, 0, lang) : {};
  if (validation?.kind === 'local') {
    if (validation.requireState) errors['newState'] = tx(itemMessages.chooseNewState);
    if (validation.reasonError) errors['rationale'] = itemErrorText(validation.reasonError, lang);
  }
  const [conflict, setConflict] = useState(false);
  const [failed, setFailed] = useState<Text | null>(null);
  // A failed submit moves focus to the first invalid input (components.md §13 FormField: errors carry no live role).
  const formRef = useRef<HTMLFormElement>(null);
  const [focusFirstInvalid, setFocusFirstInvalid] = useState(0);
  useEffect(() => {
    if (focusFirstInvalid === 0) return;
    const invalid = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    const target = invalid?.getAttribute('role') === 'radiogroup' ? invalid.querySelector<HTMLElement>('[role="radio"]:not([disabled])') : invalid;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'center' });
  }, [focusFirstInvalid]);
  // The retained rationale is still unsaved after a keyed remount, not the new form's clean baseline.
  const { markDirty } = guard;
  useEffect(() => { markDirty(dimension !== 'verification' || newState !== '' || rationale !== ''); }, [dimension, newState, rationale, markDirty]);
  if (reload && !reload.failed) {
    if (reloadQuery.status === 'refreshing' || reloadQuery.status === 'loading') {
      if (!reload.loadingSeen) setReload({ ...reload, loadingSeen: true });
    } else if (reloadQuery.status === 'done' && (reload.loadingSeen || reloadQuery.completedAt !== reload.start.completedAt || reloadQuery.response !== reload.start.response)) {
      // A newer version remounts this form. Completion without that remount is a failed/unchanged read.
      setReload({ ...reload, failed: true });
    }
  }
  const current = (axis: AssessmentDimension) => (axis === 'verification' ? item.verificationState : item.processingState);

  function settle(res: ActionResult<unknown>) {
    if (res.outcome === 'ok') { setValidation(null); setConflict(false); setFailed(null); toast(tx(itemMessages.assessmentChanged)); guard.release(() => setPage({ drawer: null })); return; }
    if (res.outcome === 'conflict') { setConflict(true); return; }
    if (res.outcome === 'invalid' && res.fieldErrors.length > 0) {
      setValidation({ kind: 'server', fields: res.fieldErrors });
      setFailed(null);
      setFocusFirstInvalid(n => n + 1);
      return;
    }
    setValidation(null);
    setFailed(res.outcome === 'unknown' ? itemMessages.assessmentUnknown : catalogMessages.couldNotSaveRetry);
  }
  const save = () => {
    const requireState = newState === '';
    const reasonError = rationale.trim() === '' ? 'required' : [...rationale].length > ITEM_LIMITS.rationale ? 'too_long' : null;
    if (requireState || reasonError) {
      setValidation({ kind: 'local', requireState, reasonError });
      setFocusFirstInvalid(n => n + 1);
      return;
    }
    setValidation(null);
    void assess.run({ id: item.id, dimension, newState, rationale }, { expectedVersion: baseVersion }).then(settle).catch(() => undefined);
  };

  return <form ref={formRef} className="flex min-h-full flex-col gap-4" noValidate onSubmit={event => { event.preventDefault(); if (!assess.pending && !conflict) save(); }}>
    {conflict && <Callout tone="amber" title={tx(commonMessages.changedFirst)}
      action={<Button type="button" size="sm" variant="secondary" disabled={reload !== null && !reload.failed} onClick={() => { setReload({ start: reloadQuery, loadingSeen: false, failed: false }); setValidation(null); onReload(); }}>{tx(catalogMessages.reload)}</Button>}>
      {reload ? reload.failed ? tx(itemMessages.stateLoadFailed) : tx(itemMessages.loadingState) : tx(itemMessages.reloadStateHelp)}
    </Callout>}
    {showReloadNotice && <p role="status" className="text-sm text-text-secondary">{tx(itemMessages.reloadedState)}</p>}
    {failed && <Callout tone="red" title={tx(catalogMessages.couldNotSave)}>{tx(failed)}</Callout>}
    {errors['form'] && <Callout tone="red" title={tx(catalogMessages.couldNotSave)}><span role="alert">{errors['form']}</span></Callout>}
    <section aria-label={tx(itemMessages.currentAssessment)} className="grid gap-1.5 rounded-md border border-border-subtle bg-surface-card p-3">
      <h3 className="text-xs font-semibold text-text-secondary">{tx(itemMessages.currentAssessment)}</h3>
      <div className="flex flex-wrap items-center gap-1.5">
        {ASSESSMENT_DIMENSIONS.map(axis => <StateBadge key={axis} axis={axis} value={current(axis)} />)}
      </div>
    </section>
    <Field id={`${uid}-dimension`} label={tx(itemMessages.assessmentAxis)} required error={errors['dimension']}>
      <RadioGroup appearance="segmented" aria-label={tx(itemMessages.assessmentAxis)} value={dimension} onValueChange={next => { setShowReloadNotice(false); setDimension(next as AssessmentDimension); setNewState(''); setValidation(null); }}>
        {ASSESSMENT_DIMENSIONS.map(axis => <RadioGroupItem key={axis} appearance="segmented" value={axis}>{tx(itemBadgeMessages.axis[axis])}</RadioGroupItem>)}
      </RadioGroup>
    </Field>
    <Field id={`${uid}-newState`} label={tx(itemMessages.newState)} required error={errors['newState']}>
      <RadioGroup aria-label={tx(itemMessages.newState)} value={newState} onValueChange={next => { setShowReloadNotice(false); setNewState(next); }} aria-invalid={errors['newState'] !== undefined} aria-describedby={errors['newState'] ? `${uid}-newState-error` : undefined}>
        {STATES[dimension].map(state => {
          const isCurrent = state === current(dimension), id = `${uid}-state-${state}`;
          return <div key={state} className="flex items-center gap-2 text-sm">
            <RadioGroupItem id={id} value={state} disabled={isCurrent} />
            <label htmlFor={id} className={isCurrent ? 'text-text-muted' : 'text-text-primary'}>{stateLabel(dimension, state, lang)}{isCurrent && <span className="ml-1.5 text-xs text-text-muted">{tx(itemMessages.current)}</span>}</label>
          </div>;
        })}
      </RadioGroup>
    </Field>
    <FormField id={`${uid}-rationale`} label={tx(itemMessages.reason)} required error={errors['rationale']} hint={tx(itemMessages.rationaleHint(ITEM_LIMITS.rationale))}>
      {control => <Textarea {...control} value={rationale} onChange={e => { setShowReloadNotice(false); setRationale(e.target.value); }} />}
    </FormField>
    <div className="sticky bottom-0 z-10 -mx-5 mt-auto flex items-center justify-end gap-2 border-t border-border-subtle bg-surface-detail px-5 py-3">
      <Button type="button" variant="secondary" onClick={guard.request}>{tx(commonMessages.cancel)}</Button>
      <Button type="submit" disabled={assess.pending || conflict}>{assess.pending ? tx(commonMessages.saving) : tx(itemMessages.changeAssessment)}</Button>
    </div>
  </form>;
}

/** 판단 변경 (#1197 s3b): one axis, its new state (the current one disabled), a required rationale; the item's version guards the write. */
export function AssessDrawer({ detail, onReload, onClose, reloadQuery, returnFocusRef }: { detail: ItemDetail; onReload: () => void; onClose: () => void; reloadQuery: ReloadQuery; returnFocusRef?: RefObject<HTMLElement | null> }) {
  const { tx } = useI18n();
  const { synced, sync } = useSyncedVersion(detail.item.version);
  const [initialVersion] = useState(synced);
  const [rationale, setRationale] = useState('');
  const guard = useCloseGuard(onClose, closeGuardCopy(tx));
  useUnsavedGuard(guard.dirty && !guard.released, { leaves: 'address' });
  return <>
    <DetailDrawer id={itemNoLabel(detail.item.itemNo)} title={tx(itemMessages.changeAssessment)} subtitle={ownerText(detail.item.owner)} copyPage={null} onClose={guard.request} returnFocusRef={returnFocusRef}
      tabs={[{ id: 'form', label: tx(commonMessages.content), content: <AssessForm key={synced} detail={detail} guard={guard} rationale={rationale} setRationale={setRationale} reloadQuery={reloadQuery} reloaded={synced !== initialVersion} onReload={() => { sync(); onReload(); }} /> }]} />
    {guard.dialog}
  </>;
}
