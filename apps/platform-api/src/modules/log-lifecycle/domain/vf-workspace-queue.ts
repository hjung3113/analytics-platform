export function vfQueueReconfirmation<D>(
  row: { staleReconfirmEligible: boolean; previousDecision: D | null }, roundStatus: 'open' | 'closed',
) {
  return row.staleReconfirmEligible && row.previousDecision
    ? { decision: row.previousDecision, roundClosed: roundStatus === 'closed' }
    : null;
}
