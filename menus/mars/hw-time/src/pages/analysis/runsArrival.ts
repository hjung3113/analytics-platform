import type { GlobalContext } from '@ap/contracts';
import type { MotionDrillPath } from './motionRangeSelection';

/**
 * Names one screen of source runs, as «최근 본 화면» tells screens apart (06 §6.4): applied conditions, step values and basis. The page on screen and the
 * destination of a request are named here and nowhere else. A selection, a check or a trend target is not another screen.
 */
export const runsScreenId = (context: GlobalContext, { type, motion, module }: MotionDrillPath, basis: string | null) =>
  JSON.stringify([context, type || null, motion || null, module || null, basis]);

/** The person asked for the runs of a screen. A new object each time, so asking again counts. */
export type RunsRequest = { screen: string };

export type RunsPage = {
  /** The Runs screen this page is, or `null`. */
  screen: string | null;
  /** The committed page itself. A new one means the person did something else. */
  page: unknown;
  /** The target of the runs is in the hierarchy and checked. */
  canRender: boolean;
  request: RunsRequest | null;
};

export type RunsArrival = Pick<RunsPage, 'screen' | 'page' | 'request'> & {
  /** What the screen asks for and has not got, because the runs could not render yet. */
  owed: 'show' | 'focus' | null;
};
export const NO_RUNS: RunsArrival = { screen: null, page: undefined, request: null, owed: null };

/**
 * One committed page. Reaching a Runs screen owes its table, also when the runs cannot render there. A request owes it with the focus, only on the screen
 * it names, and is used up by the first page after it whatever that shows. What is owed is given once, on the first page of the screen that can render.
 */
export function arriveAtRuns(was: RunsArrival, now: RunsPage): { next: RunsArrival; act: RunsArrival['owed'] } {
  const { screen, page, request, canRender } = now;
  let owed = was.owed;
  if (screen !== was.screen) owed = screen === null ? null : 'show';
  // The person went on on the same screen: the table still comes, without taking the focus from what they do.
  else if (owed && page !== was.page) owed = 'show';
  if (request !== was.request && request !== null && request.screen === screen) owed = 'focus';
  return { next: { screen, page, request, owed: canRender ? null : owed }, act: canRender ? owed : null };
}
