import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { isFocusUnclaimed } from '@ap/ui';
import { pageTitleOf } from './pageFocus';

/** Row keys per list on the page, in display order (the table row ids); null while the lists read. */
export type InPlaceDetailRows = Readonly<Record<string, readonly string[]>>;

export type InPlaceDetailOptions<S = unknown> = {
  rows: InPlaceDetailRows | null;
  /** False: `control` adds nothing, so the links keep their own navigation. */
  enabled: boolean;
  /** Re-reads the lists, for example after the detail saved a change. */
  refresh?: () => void;
  /**
   * Set by the open detail while another row would drop what the user typed: a plain click then waits, and the row opens when
   * the detail calls `proceed`, also after a re-read replaced the row. While it is null, a click opens the row at once.
   */
  leave?: RefObject<((next: S, proceed: () => void) => void) | null>;
};

/** Props for the row's opening link or button: a plain click opens the detail in place; a modifier or middle click is left alone. */
export type InPlaceDetailControl = {
  ref: (control: HTMLElement | null) => (() => void) | undefined;
  onClick: (event: MouseEvent<HTMLElement>) => void;
};

export type InPlaceDetail<S> = {
  /** The opened value; null = no detail. Pass it to a detail that stays mounted for the page's lifetime. */
  selected: S | null;
  /** The opened row key in this list, or null if closed or absent from the current rows. */
  activeRowId: (list: string) => string | null;
  control: (list: string, key: string, value: S) => Partial<InPlaceDetailControl>;
  /** The user closed the detail: focus returns to the opening control or its fallback. */
  close: () => void;
  /** Stable; calls the latest `refresh`. The selection stays. */
  refresh: () => void;
  /** The return target for the detail's own focus restore; kept on the opening control or its fallback. */
  returnFocusRef: RefObject<HTMLElement | null>;
};

type Opened<S> = { value: S; list: string; key: string; order: readonly string[]; page: HTMLElement | null };

const controlId = (list: string, key: string) => `${list}\n${key}`;

/** The opened row, else the next row of the list as it was opened, else the previous one, else the row now at its place, else none. */
function returnKey(opened: Opened<unknown>, keys: readonly string[]): string | null {
  if (keys.includes(opened.key)) return opened.key;
  const at = Math.max(opened.order.indexOf(opened.key), 0);
  return opened.order.slice(at + 1).find(key => keys.includes(key))
    ?? opened.order.slice(0, at).reverse().find(key => keys.includes(key))
    ?? keys[Math.min(at, keys.length - 1)]
    ?? null;
}

/** Focus nobody owns: the closed detail's content is gone, or it was parked on the page container or the place of the screen `target` is in. On another screen a person put it there. */
function focusIsParked(target: HTMLElement): boolean {
  const active = document.activeElement;
  if (!active?.isConnected || isFocusUnclaimed()) return true;
  if (active.matches('[data-platform-page-content]')) return (active.closest('[data-platform-page]') ?? active).contains(target);
  return active.matches('main, [data-side-screen]') && active.contains(target);
}

/**
 * A list page that opens a row's detail in place instead of navigating (06 §26 focus return). The selection is page memory,
 * never a URL key; the consumer mounts its detail once for the page's lifetime and passes `selected`, so state the detail
 * owns survives close and reopen. On close, and after each list answer while a detail is open, the return target is the
 * opening control, else the next row of the same list as it was when opened, else the previous row, else the page title
 * (`pageTitleOf`, also when the list body was replaced by a denial). Rows a virtual table mounts after the
 * answer take the target when they mount, and a close during a re-read moves focus once the rows are back. Focus moves only
 * while nobody holds it, and never out of another screen.
 */
export function useInPlaceDetail<S>({ rows, enabled, refresh, leave }: InPlaceDetailOptions<S>): InPlaceDetail<S> {
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const controls = useRef(new Map<string, HTMLElement>());
  const rowsRef = useRef(rows);
  const openedRef = useRef<Opened<S> | null>(null);
  const closing = useRef<Opened<S> | null>(null);
  const awaited = useRef<{ id: string; focus: boolean } | null>(null);
  const [opened, setOpened] = useState<Opened<S> | null>(null);
  const latestRefresh = useRef(refresh);
  useLayoutEffect(() => {
    latestRefresh.current = refresh;
    rowsRef.current = rows;
  });

  const land = useCallback((target: HTMLElement, focus: boolean) => {
    returnFocusRef.current = target;
    if (focus && focusIsParked(target)) target.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const subject = closing.current ?? opened;
    if (!subject || !rows) return;
    const focus = closing.current !== null;
    closing.current = null;
    awaited.current = null;
    const key = returnKey(subject, rows[subject.list] ?? []);
    if (key === null) {
      const heading = subject.page?.isConnected ? pageTitleOf(subject.page) : null;
      if (heading) land(heading, focus);
      return;
    }
    const id = controlId(subject.list, key);
    const control = controls.current.get(id);
    if (control?.isConnected) land(control, focus);
    else awaited.current = { id, focus };
  }, [opened, rows, land]);

  const close = useCallback(() => {
    closing.current = openedRef.current;
    openedRef.current = null;
    setOpened(null);
  }, []);
  const stableRefresh = useCallback(() => latestRefresh.current?.(), []);

  const control = useCallback((list: string, key: string, value: S): Partial<InPlaceDetailControl> => {
    if (!enabled) return {};
    const id = controlId(list, key);
    return {
      ref(element) {
        if (!element) return undefined;
        controls.current.set(id, element);
        if (awaited.current?.id === id) {
          const { focus } = awaited.current;
          awaited.current = null;
          land(element, focus);
        }
        return () => { if (controls.current.get(id) === element) controls.current.delete(id); };
      },
      onClick(event) {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const next: Opened<S> = {
          value, list, key, order: rowsRef.current?.[list] ?? [],
          page: event.currentTarget.closest<HTMLElement>('[data-platform-page]'),
        };
        const opener = event.currentTarget;
        const open = () => {
          returnFocusRef.current = opener;
          closing.current = null;
          awaited.current = null;
          openedRef.current = next;
          setOpened(next);
        };
        if (leave?.current) leave.current(value, open);
        else open();
      },
    };
  }, [enabled, land, leave]);

  function activeRowId(list: string): string | null {
    if (!opened || opened.list !== list || !rows?.[list]?.includes(opened.key)) return null;
    return opened.key;
  }

  return { selected: opened?.value ?? null, activeRowId, control, close, refresh: stableRefresh, returnFocusRef };
}
