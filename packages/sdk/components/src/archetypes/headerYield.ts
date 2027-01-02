import { createContext } from 'react';
import { lastAt } from '../itemAt';

// Measure the header's own width (#303, ADR-0035). Leave slack before reopening a stage
// so a width sitting on the boundary cannot open and close the same stage on every measurement.
export const YIELD_SLACK = 32;

export const trustFoldOrder = ['problem', 'mixed', 'provisional'] as const;
/** `tight`: the last step of a head beside another screen, a shorter title and the page's action in `⋯` (#4523). */
type TrustFold = typeof trustFoldOrder[number] | 'tight';
// Release widths are relative to the space left after the fixed non-Trust chrome. `tight` shrinks that chrome, so its width is the band's.
type MeasuredStage = { stage: 'title' | TrustFold; releaseAt: number };
type TrustMeasurement = { name: string; parts: readonly TrustFold[] };

export const HeaderTrustYieldContext = createContext<readonly MeasuredStage[] | null>(null);
export type HeaderYield = { stages?: readonly MeasuredStage[] };
export type HeaderYieldState = { yielded: HeaderYield; trustName?: string };

export const openHeaderYield: HeaderYieldState = { yielded: {} };

/**
 * Measure again after every change. Band overflow spends the title floor and then each available Trust stage.
 */
export function nextHeaderYield(
  width: number,
  prev: HeaderYieldState,
  bandOverflow: number,
  trust?: TrustMeasurement,
  stageWidth = width,
): HeaderYieldState {
  const trustName = trust?.name;
  const stages = prev.yielded.stages;
  const releaseFrom = (room: number) => Math.ceil(room) + bandOverflow + YIELD_SLACK;
  let nextStages = stages;
  if (stages?.length) {
    // The earlier stages stay in place until the last stage has reopened. A new Trust
    // summary changes the widths, so measure the reopened group before using old thresholds.
    const last = lastAt(stages);
    if (prev.trustName !== trustName) nextStages = undefined;
    else if (bandOverflow === 0 && (last.stage === 'tight' ? width : stageWidth) >= last.releaseAt) {
      nextStages = stages.length > 1 ? stages.slice(0, -1) : undefined;
    } else if (bandOverflow > 0) {
      const stage = trust?.parts[stages.length - 1];
      if (stage) nextStages = [...stages, { stage, releaseAt: releaseFrom(stage === 'tight' ? width : stageWidth) }];
    }
  } else if (bandOverflow > 0) {
    // The flex title has already been allowed to shrink. Pin the floor so that
    // freeing Trust width restores the Trust text before the title expands.
    nextStages = [{ stage: 'title', releaseAt: releaseFrom(stageWidth) }];
  }

  return { yielded: nextStages ? { stages: nextStages } : {}, ...(trustName !== undefined && { trustName }) };
}
