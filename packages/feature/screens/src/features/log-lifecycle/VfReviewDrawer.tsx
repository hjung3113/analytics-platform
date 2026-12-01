import { useId, useState, type FormEvent } from 'react';
import { Button, Callout, DecisionReasonField, FieldList, FieldRow, RadioGroup, RadioGroupItem, StatusBadge, requiredDecisionReasonError, useImeEnterGuard } from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import type { WriteResult } from './contracts';
import { Disclosure, WriteError } from './presentation';
import { sameVfBinding, vfConflictCode } from './VfReviewConflict';
import { vfCopy as copy } from './VfReview.messages';
import { VF_REASON_MAX_LENGTH } from '@ap/feature-shared';
import { VF_CHOICES, type VfBinding, type VfChoice, type VfConflictCode, type VfDecision, type VfDetail, type VfDraft, type VfRow } from './VfReview.types';

const CONTROL_OR_LINE_BREAK = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** The server counts the trimmed reason in Unicode code points (`vfHumanReason`), not UTF-16 units as HTML `maxLength` would. */
function reasonTooLong(value: string): boolean {
  return [...value.trim()].length > VF_REASON_MAX_LENGTH;
}

function reasonValidationError(value: string): string | undefined {
  const required = requiredDecisionReasonError(value);
  if (required) return required;
  if (CONTROL_OR_LINE_BREAK.test(value)) return copy.reasonMalformed;
  if (reasonTooLong(value)) return copy.reasonTooLong(VF_REASON_MAX_LENGTH);
  return undefined;
}

function activeConflict(item: VfDetail, draft: VfDraft | undefined): VfConflictCode | null {
  if (!draft) return null;
  if (draft.conflict) return draft.conflict;
  if (draft.baseBinding && item.binding && !sameVfBinding(draft.baseBinding, item.binding)) return 'binding_stale';
  if (draft.baseVersion !== (item.decisionVersion ?? 0)) return 'supersedes_mismatch';
  return null;
}

function conflictTitle(code: VfConflictCode, latest: VfDecision | null): string {
  switch (code) {
    case 'supersedes_mismatch':
      return latest ? copy.conflictSuperseded(latest.actor.displayName || copy.otherUser, copy.choice[latest.choice]) : copy.conflictSupersededGeneric;
    case 'binding_stale':
      return copy.conflictBindingStale;
    case 'item_not_decidable':
      return copy.conflictNotDecidable;
    case 'decision_id_reused':
      return copy.conflictIdReused;
  }
}

export function VfDecisionBadges({ item }: { item: VfRow }) {
  const decision = item.currentDecision ?? item.previousDecision;
  // A decision kept from an earlier binding (stale or missing item) reads as previous, as in the approved #3417 v2 prototype.
  const previous = !item.currentDecision;
  const status = item.reviewState === 'missing' ? copy.missing : item.stale ? copy.staleItem :
    item.reviewState === 'hold' ? copy.filters.hold : copy.filters.pending;
  return <div className="flex flex-wrap items-center gap-1">
    {decision ? <StatusBadge tone={previous || decision.choice !== 'confirm' ? 'neutral' : 'success'}>{copy.choice[decision.choice]}{previous ? copy.previousMark : null}</StatusBadge> : null}
    {!item.currentDecision || item.reviewState === 'hold' ? <StatusBadge tone={item.reviewState === 'missing' ? 'neutral' : 'warning'} variant="outline">{status}</StatusBadge> : null}
  </div>;
}

function DecisionRecord({ decision, reason }: { decision: VfDecision; reason: string | null }) {
  return <FieldList layout="inline">
    <FieldRow label={copy.decidedBy}>{decision.actor.displayName || '—'}</FieldRow>
    <FieldRow label={copy.decidedAt}><FeatureTimestamp at={decision.recordedAt} notation="summary" /></FieldRow>
    <FieldRow label={copy.reason}>{reason ?? '—'}</FieldRow>
  </FieldList>;
}

export function VfConflictOnlyDrawer({ itemId, conflict, draft, onDismiss }: {
  itemId: string; conflict: VfConflictCode; draft: VfDraft; onDismiss(): void;
}) {
  const choiceLabel = draft.choice ? copy.choice[draft.choice] : copy.none;
  return <div className="grid min-w-0 gap-4 break-keep" data-testid="vf-review-drawer" data-vf-item={itemId}>
    <h3 className="break-all font-mono text-sm font-semibold">{itemId}</h3>
    <Callout tone="amber" size="compact" title={conflictTitle(conflict, null)}>
      <div className="grid gap-2">
        <p>{copy.conflictDraft(choiceLabel, draft.reason)}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="toolbar" variant="ghost" onClick={onDismiss}>{copy.dismiss}</Button>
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
  const reasonError = reasonValidationError(input.reason);
  // An unconfirmed write is shown (with its retry) by the write owner's status region, not here.
  const nonConflictError = writeResult && writeResult.outcome !== 'ok' && writeResult.outcome !== 'unknown' && !vfConflictCode(writeResult) ? writeResult : null;
  const roundClosedError = nonConflictError?.outcome === 'invalid' && nonConflictError.fieldErrors[0]?.code === 'round_closed';
  const locked = pending || unconfirmed || nonConflictError?.outcome === 'error';
  // The answered failure stays visible whether or not the re-read still offers the form (a closed Round or a lost right hides it).
  const failure = roundClosedError ? <p role="alert" className="text-xs text-text-danger-label">{copy.roundClosed}</p>
    : nonConflictError ? <WriteError result={nonConflictError} {...(onRetryWrite ? { onRetry: onRetryWrite } : {})} retryDisabled={pending} /> : null;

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

  const choiceLabel = input.choice ? copy.choice[input.choice] : copy.none;
  return <div className="grid min-w-0 gap-4 break-keep" data-testid="vf-review-drawer" data-vf-item={item.itemId}>
    <section className="grid gap-2 text-xs">
      <h3 className="break-all font-mono text-sm font-semibold">{item.itemId}</h3>
      <FieldList layout="inline">
        <FieldRow label={copy.kind}>{copy.kindLabel[item.reviewKind]} · {copy.kindLabel[item.itemKind]}</FieldRow>
        <FieldRow label={item.previousDecision ? copy.previousDecision : copy.decision}><VfDecisionBadges item={item} /></FieldRow>
      </FieldList>
      {decision ? <DecisionRecord decision={decision} reason={item.reason} /> : null}
      {showForm ? null : failure}
    </section>
    <section className="grid gap-2 text-xs" aria-label={copy.evidence}>
      <h3 className="font-semibold">{copy.evidence}</h3>
      <FieldList layout="inline">
        {references.length ? <FieldRow label={copy.evidenceRef}><span className="break-all font-mono text-xs">{references.join(' · ')}</span></FieldRow> : null}
        {item.candidateReasonCode ? <FieldRow label={copy.candidateReason}>{item.candidateReasonCode}</FieldRow> : null}
        {item.ruleResultIds.length ? <FieldRow label={copy.ruleResult}><div className="flex flex-wrap gap-1">
          {item.ruleResultIds.map(id => <Button key={id} type="button" variant="link" size="toolbar" className="h-auto whitespace-normal text-left" onClick={() => onOpenRule(id)}>{copy.openRule(ruleLabels[id] ?? id)}</Button>)}
        </div></FieldRow> : null}
      </FieldList>
    </section>
    {item.reviewState === 'hold' ? <Callout tone="amber" size="compact" title={copy.holdReason}>{[item.holdReasonCode, copy.holdNext].filter(Boolean).join(' · ')}</Callout> : null}
    {item.reviewState === 'missing' ? <p className="text-xs text-text-secondary">{copy.gone}</p> : null}
    {conflict ? <Callout tone="amber" size="compact" title={conflictTitle(conflict, decision)}>
      <div className="grid gap-2">
        {decision ? <p>{copy.conflictLatest(copy.choice[decision.choice], decision.actor.displayName || '—', item.reason)}</p> : null}
        <p>{copy.conflictDraft(choiceLabel, input.reason)}</p>
        <div className="flex flex-wrap gap-2">
          {itemDecidable && !unconfirmed ? <Button type="button" size="toolbar" variant="secondary" disabled={!input.choice || !!reasonError || pending} onClick={handleReRecord}>{pending ? copy.saving : copy.reRecord}</Button> : null}
          <Button type="button" size="toolbar" variant="ghost" disabled={pending} onClick={() => { setChecked(false); onDismissDraft?.(); }}>{copy.dismiss}</Button>
        </div>
      </div>
    </Callout> : null}
    {itemDecidable && !showForm && !conflict ? <div><Button type="button" size="toolbar" variant="secondary" onClick={() => updateDraft({})}>{copy.edit}</Button></div> : null}
    {showForm ? <form noValidate onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="grid min-w-0 gap-3" onSubmit={handleFormSubmit}>
      <fieldset disabled={locked}>
        <legend className="mb-2 text-sm">{copy.decisionLegend}</legend>
        <RadioGroup aria-label={copy.decisionLegend} required value={input.choice} orientation="horizontal"
          aria-invalid={choiceError || undefined} aria-describedby={choiceError ? `${formId}-choice-error` : undefined}
          onValueChange={value => {
            const choice = VF_CHOICES.find(option => option === value);
            if (choice) updateDraft({ choice });
          }}>
          {VF_CHOICES.map(option => <label key={option} className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <RadioGroupItem value={option} aria-label={copy.choice[option]} aria-describedby={`${formId}-${option}`} />
            {copy.choice[option]}
            <span id={`${formId}-${option}`} className="text-xs text-text-secondary">{copy.choiceHelp[option]}</span>
          </label>)}
        </RadioGroup>
        {choiceError ? <p id={`${formId}-choice-error`} role="alert" className="text-xs text-text-danger-label">{copy.selectDecision}</p> : null}
      </fieldset>
      <DecisionReasonField kind="judgment" id={`${formId}-reason`} value={input.reason} disabled={locked}
        onChange={reason => updateDraft({ reason })} error={checked || reasonTooLong(input.reason) ? reasonError : undefined} messages={{ reasonLabel: copy.reasonOneLine }} />
      {failure}
      <Button type="submit" size="toolbar" variant="primary" className="w-full" disabled={locked}>{pending ? copy.saving : copy.save}</Button>
    </form> : null}
    {item.decisions.length ? <Disclosure label={copy.decisionHistory}>
      <ol className="grid gap-2 text-xs">
        {item.decisions.map(entry => <li key={entry.decisionId}><strong>{copy.choice[entry.choice]}</strong><DecisionRecord decision={entry} reason={entry.reason} /></li>)}
      </ol>
      {item.hasMoreDecisions ? <p className="text-xs text-text-secondary">{copy.moreHistory}</p> : null}
    </Disclosure> : null}
  </div>;
}
