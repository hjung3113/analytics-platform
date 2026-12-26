import { createContext } from 'react';
import { lastAt } from '../itemAt';

// Measure the header's own width (#303, ADR-0035). Leave slack before reopening a stage
// so a width sitting on the boundary cannot open and close the same stage on every measurement.
const DESCRIPTION_YIELD_AT = 1000;
export const YIELD_SLACK = 32;

export const trustFoldOrder = ['problem', 'mixed', 'provisional'] as const;
/** `tight`: the last step of a head beside another screen, a shorter title and the page's action in `⋯` (#4523). */
type TrustFold = typeof trustFoldOrder[number] | 'tight';
// Release widths are relative to the space left after the fixed non-Trust chrome. `tight` shrinks that chrome, so its width is the band's.
type MeasuredStage = { stage: 'title' | TrustFold; releaseAt: number };
type TrustMeasurement = { name: string; parts: readonly TrustFold[] };

export const HeaderTrustYieldContext = createContext<readonly MeasuredStage[] | null>(null);
export type HeaderYield = { description: boolean; stages?: readonly MeasuredStage[] };
/** Header width (+1) at which overflow forced a stage; 0 = never forced. The stage opens again only YIELD_SLACK above it. */
export type HeaderYieldForced = { description: number };
type TitleLeadMeasurement = { key: object; overflows: boolean };
type LeadThresholds = { key: object; widths: HeaderYieldForced; yielded: HeaderYield; bandYielded: HeaderYield };
export type HeaderYieldState = { yielded: HeaderYield; forced: HeaderYieldForced; leadForced?: LeadThresholds; trustName?: string };

export const openHeaderYield: HeaderYieldState = {
  yielded: { description: false },
  forced: { description: 0 },
};

function isYielded(width: number, threshold: number, wasYielded: boolean) {
  return width < threshold + (wasYielded ? YIELD_SLACK : 0);
}

/**
 * Measure again after every change. The fixed description threshold and Scope lead measurement
 * can also fold the description. Once the description is folded, actual band overflow spends
 * the title floor and each available Trust stage in order.
 */
export function nextHeaderYield(
  width: number,
  prev: HeaderYieldState,
  bandOverflow: number,
  lead?: TitleLeadMeasurement,
  trust?: TrustMeasurement,
  stageWidth = width,
): HeaderYieldState {
  const previousBand = prev.leadForced?.bandYielded ?? prev.yielded;
  const previousLead = prev.leadForced?.key === lead?.key ? prev.leadForced : undefined;
  const trustName = trust?.name;
  const trustChanged = prev.trustName !== trustName;
  const forced = trustChanged ? { description: 0 } : { ...prev.forced };
  const bandYielded = { description: isYielded(width, Math.max(DESCRIPTION_YIELD_AT, forced.description), previousBand.description) };
  let leadForced: LeadThresholds | undefined;
  if (previousLead) {
    const threshold = previousLead.widths.description;
    const description = threshold > 0 && isYielded(width, threshold, previousLead.yielded.description);
    leadForced = { ...previousLead, yielded: { description }, bandYielded };
  }

  const stages = prev.yielded.stages;
  const releaseFrom = (room: number) => Math.ceil(room) + bandOverflow + YIELD_SLACK;
  let nextStages = stages;
  let description = bandYielded.description || !!leadForced?.yielded.description;
  if (stages?.length) {
    // The earlier stages stay in place until the last stage has reopened. A new Trust
    // summary changes the widths, so measure the reopened group before using old thresholds.
    description = true;
    const last = lastAt(stages);
    if (trustChanged) nextStages = undefined;
    else if (bandOverflow === 0 && (last.stage === 'tight' ? width : stageWidth) >= last.releaseAt) {
      nextStages = stages.length > 1 ? stages.slice(0, -1) : undefined;
    } else if (bandOverflow > 0) {
      const stage = trust?.parts[stages.length - 1];
      if (stage) nextStages = [...stages, { stage, releaseAt: releaseFrom(stage === 'tight' ? width : stageWidth) }];
    }
  } else if (bandOverflow > 0 && prev.yielded.description) {
    // The flex title has already been allowed to shrink. Pin the floor so that
    // freeing Trust width restores the Trust text before the title expands.
    description = true;
    nextStages = [{ stage: 'title', releaseAt: releaseFrom(stageWidth) }];
  } else {
    // When Scope changes, measure the reopened description before folding it again.
    const reopening = prev.leadForced && !previousLead && prev.yielded.description && !description;
    if (!description && !reopening && (bandOverflow > 0 || lead?.overflows)) {
      const threshold = Math.ceil(width) + 1;
      description = true;
      if (bandOverflow > 0) {
        forced.description = threshold;
        bandYielded.description = true;
      } else if (lead) {
        leadForced = { key: lead.key, widths: { description: threshold }, yielded: { description: true }, bandYielded };
      }
    }
  }

  return { yielded: { description, ...(nextStages && { stages: nextStages }) }, forced,
    ...(leadForced && { leadForced }), ...(trustName !== undefined && { trustName }) };
}
