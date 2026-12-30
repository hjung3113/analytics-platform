import type { PanePlaces } from '../tabs/menuPick';
import { MAIN_PANE } from './sideSplit';

export const ALONE: PanePlaces = { [MAIN_PANE]: { visible: true, lone: true, group: 0 } };
export const pairPlaces = (side: string): PanePlaces => ({ ...ALONE, [side]: { visible: true, lone: true, group: 1 } });

/** A window that is open over the screens. No drawer or popover: the screens beside those can be used. */
export const OPEN_WINDOW = ':is([role="dialog"], [role="alertdialog"])[data-state="open"]:not([data-radix-popper-content-wrapper] *)';
/** What stands over the screens, open or closing: a window, a popover or a menu. No drawer, which has no such state. */
export const LAYER = ':is([role="dialog"], [role="alertdialog"])[data-state], [data-radix-popper-content-wrapper]';
/** A window or a popover that is still open. */
export const OPEN_LAYER = ':is([role="dialog"], [role="alertdialog"])[data-state="open"]';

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
