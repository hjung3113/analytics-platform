import { useLayoutEffect, useRef, type FocusEvent } from 'react';

const AREA = 'data-focus-keeper';
const isOff = (control: Element) => control.matches(':disabled');

/**
 * Moves focus on when the control that held it inside an area left the page or was switched off, so it never stays on `document.body`.
 * Focus that is anywhere else is not taken. A control that comes back on gets its focus back; `next` names the place for one that is gone, or
 * `null` to wait for a later render. Spread the result on the area; an area inside another one keeps its own focus.
 */
export function useFocusKeeper(next: (area: HTMLElement) => HTMLElement | null) {
  const held = useRef<{ area: HTMLElement; control: HTMLElement } | null>(null);
  useLayoutEffect(() => {
    if (!held.current) return;
    const { area, control } = held.current, active = document.activeElement;
    if (active === control) return;
    if (active && active !== document.body) { held.current = null; return; }
    if (control.isConnected) { if (!isOff(control)) control.focus(); return; }
    const target = next(area);
    if (!target) return;
    held.current = null;
    target.focus();
  });
  return {
    [AREA]: '',
    onFocus: ({ target, currentTarget }: FocusEvent<HTMLElement>) => {
      if (target instanceof HTMLElement && target.closest(`[${AREA}]`) === currentTarget) held.current = { area: currentTarget, control: target };
    },
    onBlur: ({ target }: FocusEvent<HTMLElement>) => {
      if (target.isConnected && !isOff(target)) held.current = null;
    },
  };
}

/** The heading of the page `area` is on: the place that stays while its content is replaced. */
export const pageHeading = (area: HTMLElement) => area.closest('[data-platform-page]')?.querySelector<HTMLElement>('h1') ?? null;
