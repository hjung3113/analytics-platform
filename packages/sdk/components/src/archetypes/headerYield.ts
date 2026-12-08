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
type LeadThresholds = { key: object; widths: HeaderYieldForced; yielded: HeaderYield; bandYielded: HeaderYield };
export type HeaderYieldState = { yielded: HeaderYield; forced: HeaderYieldForced; leadForced?: LeadThresholds };

export const openHeaderYield: HeaderYieldState = {
  yielded: { description: false, trust: false, badge: false },
  forced: { description: 0, trust: 0, badge: 0 },
};

function closeEarlierStages(yielded: HeaderYield) {
  if (yielded.badge) yielded.trust = true;
  if (yielded.trust) yielded.description = true;
}

function isYielded(width: number, threshold: number, wasYielded: boolean) {
  return width < threshold + (wasYielded ? YIELD_SLACK : 0);
}

/**
 * Yield order description → Data Trust summary → provisional badge (ADR-0035). Band and lead overflow are
 * measured after the previous state rendered. Either can close the next open stage.
 * A stage that overflow closed stays closed until the width is `YIELD_SLACK` above where it overflowed, so a
 * width on the boundary cannot flip it on every measure. Each source keeps its own restore slack. When a lead
 * has thresholds, keep the band state separately from the combined state rendered by the page.
 */
export function nextHeaderYield(width: number, prev: HeaderYieldState, bandOverflows: boolean, lead?: TitleLeadMeasurement): HeaderYieldState {
  const previousBand = prev.leadForced?.bandYielded ?? prev.yielded;
  const previousLead = prev.leadForced?.key === lead?.key ? prev.leadForced : undefined;
  const bandYielded = { ...previousBand };
  const forced = { ...prev.forced };
  for (const stage of STAGES) {
    bandYielded[stage] = isYielded(width, Math.max(YIELD_AT[stage], forced[stage]), previousBand[stage]);
  }
  closeEarlierStages(bandYielded);

  let yielded = bandYielded;
  let leadForced: LeadThresholds | undefined;
  if (previousLead) {
    const leadYielded = { ...previousLead.yielded };
    yielded = { ...bandYielded };
    for (const stage of STAGES) {
      const threshold = previousLead.widths[stage];
      leadYielded[stage] = threshold > 0 && isYielded(width, threshold, previousLead.yielded[stage]);
      yielded[stage] = bandYielded[stage] || leadYielded[stage];
    }
    closeEarlierStages(yielded);
    leadForced = { key: previousLead.key, widths: previousLead.widths, yielded: leadYielded, bandYielded };
  }

  // If expiring the lead reopens a stage, the next layout pass measures the reopened header.
  const reopening = prev.leadForced && !previousLead && STAGES.some(stage => prev.yielded[stage] && !yielded[stage]);
  if (!reopening && (bandOverflows || lead?.overflows)) {
    const stage = STAGES.find(name => !yielded[name]);
    if (stage) {
      const threshold = Math.ceil(width) + 1;
      if (bandOverflows) {
        forced[stage] = threshold;
        bandYielded[stage] = true;
        closeEarlierStages(bandYielded);
      } else if (lead) {
        if (!leadForced) yielded = { ...bandYielded };
        const leadYielded = leadForced?.yielded ?? { ...openHeaderYield.yielded };
        const widths = leadForced?.widths ?? openHeaderYield.forced;
        leadYielded[stage] = true;
        leadForced = { key: lead.key, widths: { ...widths, [stage]: threshold }, yielded: leadYielded, bandYielded };
      }
      yielded[stage] = true;
    }
  }
  return { yielded, forced, ...(leadForced && { leadForced }) };
}
