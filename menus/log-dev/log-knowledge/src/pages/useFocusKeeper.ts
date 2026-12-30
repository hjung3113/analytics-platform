import { useLayoutEffect, useRef, type FocusEvent } from 'react';
import { isFocusUnclaimed } from '@ap/ui';

const AREA = 'data-focus-keeper';
const isOff = (control: Element) => control.matches(':disabled');

/**
 * Moves focus on when the control that held it inside an area left the page or stays switched off, so it never stays on `document.body` or on a
 * dead control. Focus that is anywhere else is not taken. While the area is `busy`, or the control is inside an `aria-busy` part of it, a control
 * that is off is waited for and gets its focus back when it comes on again. `next` names the place for one that is gone or stays off, or `null`
 * to wait for a later render. Spread the result on the area; an area inside another one keeps its own focus, and the outer one takes over
 * when the inner area leaves the page as a whole.
 */
export function useFocusKeeper(busy: boolean, next: (area: HTMLElement, control: HTMLElement) => HTMLElement | null) {
  const held = useRef<{ area: HTMLElement; control: HTMLElement; inner: Element | null } | null>(null);
  useLayoutEffect(() => {
    if (!held.current) return;
    const { area, control, inner } = held.current, active = document.activeElement;
    // Some browsers leave focus on a control that is switched off, others drop it to the body.
    if (!isFocusUnclaimed() && active !== control) { held.current = null; return; }
    if (inner?.isConnected) return;
    if (control.isConnected) {
      if (!isOff(control)) { if (active !== control) control.focus(); return; }
      if (busy || control.closest('[aria-busy="true"]')) return;
    }
    const target = next(area, control);
    if (!target) return;
    held.current = null;
    target.focus();
  });
  return {
    [AREA]: '',
    onFocus: ({ target, currentTarget }: FocusEvent<HTMLElement>) => {
      // React also reports focus in a portal drawn from here; that place is not in this area.
      if (!(target instanceof HTMLElement) || !currentTarget.contains(target)) return;
      let inner: Element | null = null;
      for (let area = target.closest(`[${AREA}]`); area && area !== currentTarget; area = area.parentElement?.closest(`[${AREA}]`) ?? null) inner = area;
      held.current = { area: currentTarget, control: target, inner };
    },
    onBlur: ({ target }: FocusEvent<HTMLElement>) => {
      if (target.isConnected && !isOff(target)) held.current = null;
    },
  };
}

/** The nearest control that is on, around one inside `area` that stays off. */
export function nearbyControl(area: HTMLElement, control: HTMLElement): HTMLElement | null {
  for (let part = control.parentElement; part && part !== area; part = part.parentElement) {
    const found = part.querySelector<HTMLElement>('button:enabled');
    if (found) return found;
  }
  return null;
}

/** The heading of the page `area` is on: the place that stays while its content is replaced. */
export const pageHeading = (area: HTMLElement) => area.closest('[data-platform-page]')?.querySelector<HTMLElement>('h1') ?? null;
