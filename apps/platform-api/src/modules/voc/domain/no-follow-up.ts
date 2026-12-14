export function noFollowUpActions(
  voc: { linked: boolean; eligible: boolean; writable: boolean } | undefined,
  context: { canTriage: boolean; hasDecision: boolean },
) {
  const { canTriage, hasDecision } = context;
  return {
    can_record: canTriage && voc?.eligible === true && !voc.linked && !hasDecision,
    // Withdrawal remains allowed after severity or link changes.
    can_withdraw: canTriage && hasDecision && voc?.writable === true,
  };
}
