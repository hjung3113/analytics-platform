import { Button, Callout, FieldList, FieldRow, StatusBadge } from '@ap/ui';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { Disclosure } from './presentation';
import { vfCopy as copy } from './VfReview.messages';
import type { VfDecision, VfDetail, VfRow } from './VfReview.types';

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

export function VfReviewDrawer({ item, ruleLabels, onOpenRule }: {
  item: VfDetail; ruleLabels: Record<string, string>; onOpenRule(id: string): void;
}) {
  const references = [...new Set([item.contentRef?.locator, item.membersRef?.locator, ...item.evidenceRefs.map(ref => ref.locator)].filter(Boolean))];
  const decision = item.currentDecision ?? item.previousDecision;
  return <div className="grid min-w-0 gap-4 break-keep" data-testid="vf-review-drawer" data-vf-item={item.itemId}>
    <section className="grid gap-2 text-xs">
      <h3 className="break-all font-mono text-sm font-semibold">{item.itemId}</h3>
      <FieldList layout="inline">
        <FieldRow label={copy.kind}>{copy.kindLabel[item.reviewKind]} · {copy.kindLabel[item.itemKind]}</FieldRow>
        <FieldRow label={item.previousDecision ? copy.previousDecision : copy.decision}><VfDecisionBadges item={item} /></FieldRow>
      </FieldList>
      {decision ? <DecisionRecord decision={decision} reason={item.reason} /> : null}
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
    {item.decisions.length ? <Disclosure label={copy.decisionHistory}>
      <ol className="grid gap-2 text-xs">
        {item.decisions.map(entry => <li key={entry.decisionId}><strong>{copy.choice[entry.choice]}</strong><DecisionRecord decision={entry} reason={entry.reason} /></li>)}
      </ol>
      {item.hasMoreDecisions ? <p className="text-xs text-text-secondary">{copy.moreHistory}</p> : null}
    </Disclosure> : null}
  </div>;
}
