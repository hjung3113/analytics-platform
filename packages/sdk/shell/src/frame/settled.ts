import type { Arranged, PanePlaces } from '../tabs/menuPick';
import { MAIN_PANE } from './sideSplit';

/**
 * What the address asks for. A pair that is not `final` is a stand-in: the tab list has not told of this set of screens yet, and can still have a dock for it.
 * `unknown`: the list has not told of them, and nothing stands in.
 */
export type Target = { owner: string; tab: string | null; name: string } & (
  | { kind: 'one' }
  | { kind: 'pair'; side: string; final: boolean; share: number }
  | { kind: 'dock'; dock: Arranged['dock'] }
  | { kind: 'unknown'; several: boolean });
/** What is known of the dock: its code is on the way or failed, it `broke` as it drew this arrangement, or its last report is of an `old` one or of the one of `now`. */
export type DockAnswer = { kind: 'coming' } | { kind: 'failed' } | { kind: 'broke' } | { kind: 'old' } | { kind: 'now'; places: PanePlaces };

export const ALONE: PanePlaces = { [MAIN_PANE]: { visible: true, lone: true, group: 0 } };
export const pairPlaces = (side: string): PanePlaces => ({ ...ALONE, [side]: { visible: true, lone: true, group: 1 } });

/**
 * Where the screens of the address stand, or null until the arrangement that is drawn is the one that stays. All that is done to the focus for an address takes
 * this value. `page`: the address has a menu screen; without one neither the list nor the dock tells of the tab. `shown` is what is drawn now.
 * The type of each input is closed: a new way to draw has to say here what it settles.
 */
export function settledOf(target: Target, dock: DockAnswer, page: boolean, shown: PanePlaces): PanePlaces | null {
  if (!page) return shown;
  switch (target.kind) {
    case 'one': return ALONE;
    case 'pair': return target.final ? pairPlaces(target.side) : null;
    // With several side screens only a dock can come, and none does once its code has failed.
    case 'unknown': return target.several && dock.kind === 'failed' ? shown : null;
    case 'dock': switch (dock.kind) {
      case 'coming': case 'old': return null;
      case 'failed': case 'broke': return shown;
      case 'now': return dock.places;
    }
  }
}

/**
 * The screen that takes a lost focus: the first of `prefer` that is in front, else the first screen, or the one in front of it. Where its whole group is out of
 * sight, the one that is seen.
 */
export function heirOf(settled: PanePlaces, prefer: readonly string[] = []): string {
  const seen = Object.keys(settled).filter(pane => settled[pane]?.visible);
  const wanted = prefer.find(pane => seen.includes(pane));
  if (wanted !== undefined) return wanted;
  const main = settled[MAIN_PANE];
  if (!main || main.visible) return MAIN_PANE;
  return seen.find(pane => settled[pane]?.group === main.group) ?? seen[0] ?? MAIN_PANE;
}
