// Header's own width, not the viewport (#303, ADR-0035). Collapsing frees no container width, so the
// slack is what stops a width sitting on the boundary from opening and closing on every measure.
// The fixed widths are only a first guess; the left group's minimum is rem-based and grows with the star and
// the yielded description icon, so measured overflow forces whatever stage the widths missed (#398 UX-1).
const YIELD_AT = { description: 1000, trust: 840, badge: 760 } as const;
export const YIELD_SLACK = 32;

const STAGES = ['description', 'trust', 'badge'] as const;
export type HeaderYield = { description: boolean; trust: boolean; badge: boolean };
/** Header width (+1) at which overflow forced a stage; 0 = never forced. The stage opens again only YIELD_SLACK above it. */
export type HeaderYieldForced = { description: number; trust: number; badge: number };
type TitleLeadMeasurement = { key: object; overflows: boolean };
type LeadThresholds = { key: object; widths: HeaderYieldForced };
export type HeaderYieldState = { yielded: HeaderYield; forced: HeaderYieldForced; leadForced?: LeadThresholds };

export const openHeaderYield: HeaderYieldState = {
  yielded: { description: false, trust: false, badge: false },
  forced: { description: 0, trust: 0, badge: 0 },
};

/**
 * Yield order description → Data Trust summary → provisional badge (ADR-0035). Band and lead overflow are
 * measured after the previous state rendered. Either can close the next open stage.
 * A stage that overflow closed stays closed until the width is `YIELD_SLACK` above where it overflowed, so a
 * width on the boundary cannot flip it on every measure. Lead thresholds apply only to that lead's content.
 */
export function nextHeaderYield(width: number, prev: HeaderYieldState, bandOverflows: boolean, lead?: TitleLeadMeasurement): HeaderYieldState {
  const yielded = { ...prev.yielded };
  const forced = { ...prev.forced };
  const expiredLead = prev.leadForced?.key !== lead?.key ? prev.leadForced : undefined;
  let leadForced = expiredLead ? undefined : prev.leadForced;
  for (const stage of STAGES) {
    const at = Math.max(YIELD_AT[stage], forced[stage], leadForced?.widths[stage] ?? 0);
    const leadOnly = !forced[stage] && Boolean(expiredLead?.widths[stage]);
    const slack = prev.yielded[stage] && !leadOnly ? YIELD_SLACK : 0;
    yielded[stage] = width < at + slack;
  }
  // A later stage never closes while an earlier one is open.
  if (yielded.badge) yielded.trust = true;
  if (yielded.trust) yielded.description = true;
  // If expiring the lead reopens a stage, the next layout pass measures the reopened header.
  const reopening = expiredLead && STAGES.some(stage => prev.yielded[stage] && !yielded[stage]);
  if (!reopening && (bandOverflows || lead?.overflows)) {
    const stage = STAGES.find(name => !yielded[name]);
    if (stage) {
      yielded[stage] = true;
      const threshold = Math.ceil(width) + 1;
      if (bandOverflows) forced[stage] = threshold;
      else if (lead) {
        const widths = leadForced?.widths ?? openHeaderYield.forced;
        leadForced = { key: lead.key, widths: { ...widths, [stage]: threshold } };
      }
    }
  }
  return { yielded, forced, ...(leadForced && { leadForced }) };
}
