// Header's own width, not the viewport (#303, ADR-0035, #4036 amendment). Collapsing frees no container width,
// so the slack is what stops a width sitting on the boundary from opening and closing on every measure.
// Clear/unconfirmed Data Trust is icon-only at every width; confirmed-problem text and provisional/mixed badges
// never yield, so only the description folds to its info icon before the title truncates.
const DESCRIPTION_YIELD_AT = 1000;
export const YIELD_SLACK = 32;

export type HeaderYield = { description: boolean };
/** Header width (+1) at which overflow forced a stage; 0 = never forced. The stage opens again only YIELD_SLACK above it. */
export type HeaderYieldForced = { description: number };
type TitleLeadMeasurement = { key: object; overflows: boolean };
type LeadThresholds = { key: object; widths: HeaderYieldForced; yielded: HeaderYield; bandYielded: HeaderYield };
export type HeaderYieldState = { yielded: HeaderYield; forced: HeaderYieldForced; leadForced?: LeadThresholds };

export const openHeaderYield: HeaderYieldState = {
  yielded: { description: false },
  forced: { description: 0 },
};

function isYielded(width: number, threshold: number, wasYielded: boolean) {
  return width < threshold + (wasYielded ? YIELD_SLACK : 0);
}

/**
 * Header yield order (ADR-0035, #4036 amendment): description folds first; confirmed-problem text and
 * provisional/mixed badges never yield. Band and lead overflow are measured after the previous state rendered.
 * Either can fold description. A forced fold stays closed until the width is `YIELD_SLACK` above where it
 * overflowed, so a width on the boundary cannot oscillate.
 */
export function nextHeaderYield(width: number, prev: HeaderYieldState, bandOverflows: boolean, lead?: TitleLeadMeasurement): HeaderYieldState {
  const previousBand = prev.leadForced?.bandYielded ?? prev.yielded;
  const previousLead = prev.leadForced?.key === lead?.key ? prev.leadForced : undefined;
  const forced = { ...prev.forced };
  const bandYielded = { description: isYielded(width, Math.max(DESCRIPTION_YIELD_AT, forced.description), previousBand.description) };
  let leadForced: LeadThresholds | undefined;
  if (previousLead) {
    const threshold = previousLead.widths.description;
    const description = threshold > 0 && isYielded(width, threshold, previousLead.yielded.description);
    leadForced = { ...previousLead, yielded: { description }, bandYielded };
  }

  let description = bandYielded.description || !!leadForced?.yielded.description;
  // When the Scope changes and the description reopens, measure that reopened header before folding again.
  const reopening = prev.leadForced && !previousLead && prev.yielded.description && !description;
  if (!description && !reopening && (bandOverflows || lead?.overflows)) {
    const threshold = Math.ceil(width) + 1;
    description = true;
    if (bandOverflows) {
      forced.description = threshold;
      bandYielded.description = true;
    } else if (lead) {
      leadForced = { key: lead.key, widths: { description: threshold }, yielded: { description: true }, bandYielded };
    }
  }
  return { yielded: { description }, forced, ...(leadForced && { leadForced }) };
}
