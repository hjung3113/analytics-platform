import { personFallbackLabel } from '@ap/contracts';
import { useI18n, usePlatform } from '@ap/kernel';
import { Button, Callout, DecisionReasonField, RadioGroup, RadioGroupItem, useImeEnterGuard } from '@ap/ui';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import {
  VF_CHOICES, WriteError, sameVfBinding, sharedText, vfConflictCode, vfReasonTooLong, vfReasonValidationError, vfText,
  type VfBinding, type VfChoice, type VfConflictCode, type VfDecision, type VfDraft, type WriteResult,
} from '@ap/feature-screens/operator-screens/log-lifecycle';
import type { VfDetail } from '../../endpoints';

type Lang = 'ko' | 'en';

function activeConflict(item: VfDetail, draft: VfDraft | undefined): VfConflictCode | null {
  if (!draft) return null;
  if (draft.conflict) return draft.conflict;
  if (draft.baseBinding && item.binding && !sameVfBinding(draft.baseBinding, item.binding)) return 'binding_stale';
  if (draft.baseVersion !== (item.decisionVersion ?? 0)) return 'supersedes_mismatch';
  return null;
}

function conflictTitle(code: VfConflictCode, latest: VfDecision | null, lang: Lang, actorId?: string): string {
  switch (code) {
    case 'supersedes_mismatch':
      if (!latest) return vfText.conflictSupersededGeneric[lang];
      const choice = vfText.choice[latest.choice][lang];
      if (latest.actor.id === actorId) return vfText.conflictAlreadyRecorded(choice)[lang];
      const actorLabel = personFallbackLabel({ id: latest.actor.id, displayName: latest.actor.displayName, unavailableText: vfText.otherUser[lang] });
      return vfText.conflictSuperseded(actorLabel, choice)[lang];
    case 'binding_stale':
      return vfText.conflictBindingStale[lang];
    case 'item_not_decidable':
      return vfText.conflictNotDecidable[lang];
    case 'decision_id_reused':
      return vfText.conflictIdReused[lang];
  }
}

/** A kept conflict whose item the latest read no longer lists: the person's own choice and a way to drop it. */
export function VfConflictOnly({ conflict, draft, onDismiss }: { conflict: VfConflictCode; draft: VfDraft; onDismiss(): void }) {
  const { lang, tx } = useI18n();
  const choiceLabel = draft.choice ? tx(vfText.choice[draft.choice]) : tx(vfText.none);
  return <Callout tone="amber" size="compact" title={conflictTitle(conflict, null, lang)}>
    <div className="grid gap-2">
      <p>{tx(vfText.conflictDraft(choiceLabel, draft.reason))}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="toolbar" variant="ghost" onClick={onDismiss}>{tx(vfText.dismiss)}</Button>
      </div>
    </div>
  </Callout>;
}

export type VfDecideSubmit = (choice: VfChoice, reason: string, options: { expectedVersion: number; binding: VfBinding }) => void;

/**
 * The decision part of the item detail (README §14): the summary first, «결정 바꾸기», the form, a conflict with the latest
 * decision beside the person's draft, and an answered failure. `unconfirmed` (the item's last write has no known result)
 * locks every new send from here; the status above the detail offers that write's same-request retry instead.
 */
export function VfDecide({ item, canDecide, draft, pending, writeResult, submittedReason, unconfirmed, onChangeDraft, onDismissDraft, onSubmit, onRetryWrite }: {
  item: VfDetail; canDecide: boolean; draft: VfDraft | undefined; pending: boolean; writeResult: WriteResult | null; unconfirmed: boolean;
  submittedReason?: string | undefined;
  onChangeDraft(draft: VfDraft): void; onDismissDraft(): void; onSubmit: VfDecideSubmit; onRetryWrite(): void;
}) {
  const { lang, tx } = useI18n();
  const { user } = usePlatform();
  const [checked, setChecked] = useState(false);
  const formId = useId();
  const ime = useImeEnterGuard();
  const decision = item.currentDecision ?? item.previousDecision;
  const version = item.decisionVersion ?? 0;
  const itemDecidable = canDecide && item.reviewState === 'decidable';
  const conflict = activeConflict(item, draft);
  const input: VfDraft = draft ?? { choice: '', reason: '', baseVersion: version, baseBinding: item.binding ?? null };
  const showForm = itemDecidable && !conflict && (!!draft || !item.currentDecision);
  const choiceError = checked && !input.choice;
  const reasonError = vfReasonValidationError(input.reason, lang, vfText.reasonRequired, 'utf16');
  // An unconfirmed write is shown (with its retry) by the status above the detail, not here.
  const nonConflictError = writeResult && writeResult.outcome !== 'ok' && writeResult.outcome !== 'unknown' && !vfConflictCode(writeResult) ? writeResult : null;
  const roundClosedError = nonConflictError?.outcome === 'invalid' && nonConflictError.fieldErrors[0]?.code === 'round_closed';
  const locked = pending || unconfirmed || nonConflictError?.outcome === 'error';
  // The answered failure stays visible whether or not the re-read still offers the form (a closed Round or a lost right hides it).
  let failure: ReactNode = null;
  if (roundClosedError) failure = <p role="alert" className="text-xs text-text-danger-label">{tx(vfText.roundClosed)}</p>;
  else if (nonConflictError) failure = <>
    <WriteError result={nonConflictError} onRetry={() => { if (canDecide) onRetryWrite(); }} retryDisabled={pending || !canDecide} />
    {/* A re-read took the right away: say why the same-request recheck waits (recheck R3). */}
    {nonConflictError.retry && !canDecide ? <p className="text-xs text-text-secondary">{tx(vfText.recheckRefused)}</p> : null}
  </>;
  if (submittedReason && (roundClosedError || nonConflictError?.outcome === 'forbidden')) {
    failure = <>{failure}<p>{submittedReason}</p></>;
  }

  const updateDraft = (patch: Partial<VfDraft>) => {
    onChangeDraft({
      choice: patch.choice ?? input.choice,
      reason: patch.reason ?? input.reason,
      baseVersion: draft?.baseVersion ?? version,
      baseBinding: draft?.baseBinding ?? item.binding ?? null,
    });
  };

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setChecked(true);
    if (!input.choice || reasonError || conflict || locked || !item.binding) return;
    onSubmit(input.choice, input.reason, { expectedVersion: input.baseVersion, binding: input.baseBinding ?? item.binding });
  }

  function handleReRecord() {
    if (!input.choice || reasonError || pending || unconfirmed || !itemDecidable || !item.binding) return;
    onSubmit(input.choice, input.reason, { expectedVersion: version, binding: item.binding });
  }

  const choiceLabel = input.choice ? tx(vfText.choice[input.choice]) : tx(vfText.none);
  const editable = itemDecidable && !showForm && !conflict;
  if (!showForm && !failure && !conflict && !editable) return null;
  return <section className="grid min-w-0 gap-3" aria-label={tx(vfText.decisionLegend)}>
    {showForm ? null : failure}
    {conflict ? <Callout tone="amber" size="compact" title={conflictTitle(conflict, decision, lang, user.id)}>
      <div className="grid gap-2">
        {decision ? <p>{tx(vfText.conflictLatest(tx(vfText.choice[decision.choice]), personFallbackLabel({ id: decision.actor.id, displayName: decision.actor.displayName, unavailableText: tx(sharedText.unknownName) }), item.reason))}</p> : null}
        <p>{tx(vfText.conflictDraft(choiceLabel, input.reason))}</p>
        <div className="flex flex-wrap gap-2">
          {itemDecidable && !unconfirmed ? <Button type="button" size="toolbar" variant="secondary" disabled={!input.choice || !!reasonError || pending} onClick={handleReRecord}>{pending ? tx(vfText.saving) : tx(vfText.reRecord)}</Button> : null}
          <Button type="button" size="toolbar" variant="ghost" disabled={pending} onClick={() => { setChecked(false); onDismissDraft(); }}>{tx(vfText.dismiss)}</Button>
        </div>
      </div>
    </Callout> : null}
    {editable ? <div><Button type="button" size="toolbar" variant="secondary" onClick={() => updateDraft({})}>{tx(vfText.edit)}</Button></div> : null}
    {showForm ? <form noValidate onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid min-w-0 gap-3" onSubmit={handleFormSubmit}>
      <fieldset disabled={locked}>
        <legend className="mb-2 text-sm">{tx(vfText.decisionLegend)}</legend>
        <RadioGroup aria-label={tx(vfText.decisionLegend)} required value={input.choice} orientation="horizontal"
          aria-invalid={choiceError || undefined} aria-describedby={choiceError ? `${formId}-choice-error` : undefined}
          onValueChange={value => {
            const choice = VF_CHOICES.find(option => option === value);
            if (choice) updateDraft({ choice });
          }}>
          {VF_CHOICES.map(option => <label key={option} className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <RadioGroupItem value={option} aria-label={tx(vfText.choice[option])} aria-describedby={`${formId}-${option}`} />
            {tx(vfText.choice[option])}
            <span id={`${formId}-${option}`} className="text-xs text-text-secondary">{tx(vfText.choiceHelp[option])}</span>
          </label>)}
        </RadioGroup>
        {choiceError ? <p id={`${formId}-choice-error`} role="alert" className="text-xs text-text-danger-label">{tx(vfText.selectDecision)}</p> : null}
      </fieldset>
      <DecisionReasonField kind="judgment" id={`${formId}-reason`} value={input.reason} disabled={locked}
        onChange={reason => updateDraft({ reason })} error={checked || vfReasonTooLong(input.reason, 'utf16') ? reasonError : undefined} messages={{ reasonLabel: tx(vfText.reasonOneLine), requiredMark: tx(sharedText.requiredMark) }} />
      {failure}
      <Button type="submit" size="toolbar" variant="primary" className="w-full" disabled={locked}>{pending ? tx(vfText.saving) : tx(vfText.save)}</Button>
    </form> : null}
  </section>;
}
