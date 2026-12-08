import { useId, useState, type FormEvent } from 'react';
import { Button, Callout, DecisionReasonField, FieldList, FieldRow, RadioGroup, RadioGroupItem, StatusBadge, useImeEnterGuard } from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import type { WriteResult } from './contracts';
import { Disclosure, WriteError } from './presentation';
import { sameVfBinding, vfConflictCode, vfReasonTooLong, vfReasonValidationError } from './VfReviewConflict';
import { sharedText } from './messages';
import { vfText } from './VfReview.messages';
import { VF_CHOICES, type VfBinding, type VfChoice, type VfConflictCode, type VfDecision, type VfDetail, type VfDraft, type VfRow } from './VfReview.types';
import { useHostText } from '../../lib/host/host-text';

function activeConflict(item: VfDetail, draft: VfDraft | undefined): VfConflictCode | null {
  if (!draft) return null;
  if (draft.conflict) return draft.conflict;
  if (draft.baseBinding && item.binding && !sameVfBinding(draft.baseBinding, item.binding)) return 'binding_stale';
  if (draft.baseVersion !== (item.decisionVersion ?? 0)) return 'supersedes_mismatch';
  return null;
}

function conflictTitle(code: VfConflictCode, latest: VfDecision | null, lang: 'ko' | 'en'): string {
  switch (code) {
    case 'supersedes_mismatch':
      return latest
        ? vfText.conflictSuperseded(latest.actor.displayName || vfText.otherUser[lang], vfText.choice[latest.choice][lang])[lang]
        : vfText.conflictSupersededGeneric[lang];
    case 'binding_stale':
      return vfText.conflictBindingStale[lang];
    case 'item_not_decidable':
      return vfText.conflictNotDecidable[lang];
    case 'decision_id_reused':
      return vfText.conflictIdReused[lang];
  }
}

export function VfDecisionBadges({ item }: { item: VfRow }) {
  const { tx } = useHostText();
  const decision = item.currentDecision ?? item.previousDecision;
  // A decision kept from an earlier binding (stale or missing item) reads as previous, as in the approved #3417 v2 prototype.
  const previous = !item.currentDecision;
  const status = item.reviewState === 'missing' ? tx(vfText.missing) : item.stale ? tx(vfText.staleItem) :
    item.reviewState === 'hold' ? tx(vfText.filters.hold) : tx(vfText.filters.pending);
  return <div className="flex flex-wrap items-center gap-1">
    {decision ? <StatusBadge tone={previous || decision.choice !== 'confirm' ? 'neutral' : 'success'}>{tx(vfText.choice[decision.choice])}{previous ? tx(vfText.previousMark) : null}</StatusBadge> : null}
    {!item.currentDecision || item.reviewState === 'hold' ? <StatusBadge tone={item.reviewState === 'missing' ? 'neutral' : 'warning'} variant="outline">{status}</StatusBadge> : null}
  </div>;
}

function DecisionRecord({ decision, reason }: { decision: VfDecision; reason: string | null }) {
  const { tx } = useHostText();
  return <FieldList layout="inline">
    <FieldRow label={tx(vfText.decidedBy)}>{decision.actor.displayName || '—'}</FieldRow>
    <FieldRow label={tx(vfText.decidedAt)}><FeatureTimestamp at={decision.recordedAt} notation="summary" /></FieldRow>
    <FieldRow label={tx(vfText.reason)}>{reason ?? '—'}</FieldRow>
  </FieldList>;
}

export function VfConflictOnlyDrawer({ itemId, conflict, draft, onDismiss }: {
  itemId: string; conflict: VfConflictCode; draft: VfDraft; onDismiss(): void;
}) {
  const { lang, tx } = useHostText();
  const choiceLabel = draft.choice ? tx(vfText.choice[draft.choice]) : tx(vfText.none);
  return <div className="grid min-w-0 gap-4 break-keep" data-testid="vf-review-drawer" data-vf-item={itemId}>
    <h3 className="break-all font-mono text-sm font-semibold">{itemId}</h3>
    <Callout tone="amber" size="compact" title={conflictTitle(conflict, null, lang)}>
      <div className="grid gap-2">
        <p>{tx(vfText.conflictDraft(choiceLabel, draft.reason))}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="toolbar" variant="ghost" onClick={onDismiss}>{tx(vfText.dismiss)}</Button>
        </div>
      </div>
    </Callout>
  </div>;
}

export type VfReviewDrawerWrite = WriteResult | null;
export type VfReviewDrawerSubmit = (choice: VfChoice, reason: string, options: { expectedVersion: number; binding: VfBinding }) => void;

/**
 * The item detail with its decision form. `unconfirmed` (the item's last write has no known result) locks every new send
 * from here; the write owner's status region above the detail offers that write's same-request retry instead.
 */
export function VfReviewDrawer({ item, ruleLabels, onOpenRule, canDecide = false, draft, pending = false, writeResult = null, unconfirmed = false, onChangeDraft, onDismissDraft, onSubmit, onRetryWrite }: {
  item: VfDetail; ruleLabels: Record<string, string>; onOpenRule(id: string): void;
  canDecide?: boolean; draft?: VfDraft | undefined; pending?: boolean; writeResult?: VfReviewDrawerWrite; unconfirmed?: boolean;
  onChangeDraft?(draft: VfDraft): void; onDismissDraft?(): void;
  onSubmit?: VfReviewDrawerSubmit | undefined;
  onRetryWrite?(): void;
}) {
  const { lang, tx } = useHostText();
  const [checked, setChecked] = useState(false);
  const formId = useId();
  const ime = useImeEnterGuard();
  const references = [...new Set([item.contentRef?.locator, item.membersRef?.locator, ...item.evidenceRefs.map(ref => ref.locator)].filter(Boolean))];
  const decision = item.currentDecision ?? item.previousDecision;
  const version = item.decisionVersion ?? 0;
  const itemDecidable = canDecide && item.reviewState === 'decidable';
  const conflict = activeConflict(item, draft);
  const input: VfDraft = draft ?? { choice: '', reason: '', baseVersion: version, baseBinding: item.binding ?? null };
  const showForm = itemDecidable && !conflict && (!!draft || !item.currentDecision);
  const choiceError = checked && !input.choice;
  const reasonError = vfReasonValidationError(input.reason, lang, vfText.reasonRequired);
  // An unconfirmed write is shown (with its retry) by the write owner's status region, not here.
  const nonConflictError = writeResult && writeResult.outcome !== 'ok' && writeResult.outcome !== 'unknown' && !vfConflictCode(writeResult) ? writeResult : null;
  const roundClosedError = nonConflictError?.outcome === 'invalid' && nonConflictError.fieldErrors[0]?.code === 'round_closed';
  const locked = pending || unconfirmed || nonConflictError?.outcome === 'error';
  // The answered failure stays visible whether or not the re-read still offers the form (a closed Round or a lost right hides it).
  const failure = roundClosedError ? <p role="alert" className="text-xs text-text-danger-label">{tx(vfText.roundClosed)}</p>
    : nonConflictError ? <>
      <WriteError result={nonConflictError} {...(onRetryWrite ? { onRetry: () => { if (canDecide) onRetryWrite(); } } : {})} retryDisabled={pending || !canDecide} />
      {/* A re-read took the right away: say why the same-request recheck waits (recheck R3). */}
      {nonConflictError.retry && onRetryWrite && !canDecide ? <p className="text-xs text-text-secondary">{tx(vfText.recheckRefused)}</p> : null}
    </> : null;

  const updateDraft = (patch: Partial<VfDraft>) => {
    onChangeDraft?.({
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
    onSubmit?.(input.choice, input.reason, { expectedVersion: input.baseVersion, binding: input.baseBinding ?? item.binding });
  }

  function handleReRecord() {
    if (!input.choice || reasonError || pending || unconfirmed || !itemDecidable || !item.binding) return;
    onSubmit?.(input.choice, input.reason, { expectedVersion: version, binding: item.binding });
  }

  const choiceLabel = input.choice ? tx(vfText.choice[input.choice]) : tx(vfText.none);
  return <div className="grid min-w-0 gap-4 break-keep" data-testid="vf-review-drawer" data-vf-item={item.itemId}>
    <section className="grid gap-2 text-xs">
      <h3 className="break-all font-mono text-sm font-semibold">{item.itemId}</h3>
      <FieldList layout="inline">
        <FieldRow label={tx(vfText.kind)}>{tx(vfText.kindLabel[item.reviewKind])} · {tx(vfText.kindLabel[item.itemKind])}</FieldRow>
        <FieldRow label={tx(item.previousDecision ? vfText.previousDecision : vfText.decision)}><VfDecisionBadges item={item} /></FieldRow>
      </FieldList>
      {decision ? <DecisionRecord decision={decision} reason={item.reason} /> : null}
      {showForm ? null : failure}
    </section>
    <section className="grid gap-2 text-xs" aria-label={tx(vfText.evidence)}>
      <h3 className="font-semibold">{tx(vfText.evidence)}</h3>
      <FieldList layout="inline">
        {references.length ? <FieldRow label={tx(vfText.evidenceRef)}><span className="break-all font-mono text-xs">{references.join(' · ')}</span></FieldRow> : null}
        {item.candidateReasonCode ? <FieldRow label={tx(vfText.candidateReason)}>{item.candidateReasonCode}</FieldRow> : null}
        {item.ruleResultIds.length ? <FieldRow label={tx(vfText.ruleResult)}><div className="flex flex-wrap gap-1">
          {item.ruleResultIds.map(id => <Button key={id} type="button" variant="link" size="toolbar" className="h-auto whitespace-normal text-left" onClick={() => onOpenRule(id)}>{tx(vfText.openRule(ruleLabels[id] ?? id))}</Button>)}
        </div></FieldRow> : null}
      </FieldList>
    </section>
    {item.reviewState === 'hold' ? <Callout tone="amber" size="compact" title={tx(vfText.holdReason)}>{[item.holdReasonCode, tx(vfText.holdNext)].filter(Boolean).join(' · ')}</Callout> : null}
    {item.reviewState === 'missing' ? <p className="text-xs text-text-secondary">{tx(vfText.gone)}</p> : null}
    {conflict ? <Callout tone="amber" size="compact" title={conflictTitle(conflict, decision, lang)}>
      <div className="grid gap-2">
        {decision ? <p>{tx(vfText.conflictLatest(tx(vfText.choice[decision.choice]), decision.actor.displayName || '—', item.reason))}</p> : null}
        <p>{tx(vfText.conflictDraft(choiceLabel, input.reason))}</p>
        <div className="flex flex-wrap gap-2">
          {itemDecidable && !unconfirmed ? <Button type="button" size="toolbar" variant="secondary" disabled={!input.choice || !!reasonError || pending} onClick={handleReRecord}>{pending ? tx(vfText.saving) : tx(vfText.reRecord)}</Button> : null}
          <Button type="button" size="toolbar" variant="ghost" disabled={pending} onClick={() => { setChecked(false); onDismissDraft?.(); }}>{tx(vfText.dismiss)}</Button>
        </div>
      </div>
    </Callout> : null}
    {itemDecidable && !showForm && !conflict ? <div><Button type="button" size="toolbar" variant="secondary" onClick={() => updateDraft({})}>{tx(vfText.edit)}</Button></div> : null}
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
        onChange={reason => updateDraft({ reason })} error={checked || vfReasonTooLong(input.reason) ? reasonError : undefined} messages={{ reasonLabel: tx(vfText.reasonOneLine), requiredMark: tx(sharedText.requiredMark) }} />
      {failure}
      <Button type="submit" size="toolbar" variant="primary" className="w-full" disabled={locked}>{pending ? tx(vfText.saving) : tx(vfText.save)}</Button>
    </form> : null}
    {item.decisions.length ? <Disclosure label={tx(vfText.decisionHistory)}>
      <ol className="grid gap-2 text-xs">
        {item.decisions.map(entry => <li key={entry.decisionId}><strong>{tx(vfText.choice[entry.choice])}</strong><DecisionRecord decision={entry} reason={entry.reason} /></li>)}
      </ol>
      {item.hasMoreDecisions ? <p className="text-xs text-text-secondary">{tx(vfText.moreHistory)}</p> : null}
    </Disclosure> : null}
  </div>;
}
