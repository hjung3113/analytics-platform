import { MOCK_MODULE_TYPES } from './moduleTypes';
/** Synthetic HTM judging of the mock server (#1794, #2328, #2329). The screen never judges; this file plays the server's part. */
import { rollUpHtm, type HtmJudgement, type HtmStatus } from '../endpoints';

/** The one Module type the mock judges, as a demo of the future Recipe-split state (advisor decision). Every other type is not judgeable yet. */
export const HTM_JUDGED_TYPE = 'LK';

const motionIndex = (typeId: string, motion: string) => {
  const type = MOCK_MODULE_TYPES.find(t => t.id === typeId);
  return type ? (type.motions as readonly string[]).indexOf(motion) : -1;
};

/** Synthetic bounds (seconds) of a judged type's Motion: a window around 2.4–4.0 s that varies by Motion; `null` for an unjudged type. */
export function htmBounds(typeId: string, motion: string): { lower: number; upper: number } | null {
  const index = motionIndex(typeId, motion);
  if (typeId !== HTM_JUDGED_TYPE || index < 0) return null;
  const lower = 2.4 + index * 0.35;
  return { lower, upper: lower + 1.6 };
}

/** The server judgement of one Motion average. */
export function judge(typeId: string, motion: string, value: number | null): HtmJudgement {
  const bounds = htmBounds(typeId, motion);
  if (!bounds) return { value, lower: null, upper: null, status: 'unjudgeable', reason: 'recipe-unsplit' };
  const status: HtmStatus = value === null ? 'unjudgeable' : value > bounds.upper ? 'over' : value < bounds.lower ? 'under' : 'normal';
  return { value, ...bounds, status, ...(status === 'unjudgeable' ? { reason: 'not-measured' as const } : {}) };
}

/** A Module's status: uses the shared roll-up rule (`over > under > unmeasured > normal > valued no-criteria`). */
export function rollUp(value: number | null, motions: readonly HtmJudgement[]): HtmJudgement {
  return rollUpHtm(value, motions);
}
