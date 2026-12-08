import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { vfItemView, type VfItemSelection } from '../vf-item-slot';

// Kept identical in menu-log-cross and menu-log-my-work: the two queues host the same injected view (#3809, ADR-0128).

/** Row keys per list on the page (`requestId:itemId`, the table row id); null while the list reads. */
export type VfItemRows = Readonly<Record<string, readonly string[]>>;
type Opened = { selection: VfItemSelection; scope: string; key: string; order: readonly string[] };

const controlId = (scope: string, key: string) => `${scope}\n${key}`;

/** The opened row, else the next row of the list as it was opened, else the previous one, else none (the heading; P10). */
function returnKey(opened: Opened, keys: readonly string[]): string | null {
  if (keys.includes(opened.key)) return opened.key;
  const at = Math.max(opened.order.indexOf(opened.key), 0);
  return opened.order.slice(at + 1).find(key => keys.includes(key))
    ?? opened.order.slice(0, at).reverse().find(key => keys.includes(key))
    ?? keys[Math.min(at, keys.length - 1)]
    ?? null;
}

/** Focus nobody owns: the closed drawer's content is gone, or the drawer parked focus on the page container. */
function focusIsParked(): boolean {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected || active.matches('main, [data-platform-page-content]');
}

/**
 * The queue's in-place host for the injected VF item view. Without a view (`vfItemView()` null) it adds nothing: no
 * handler, no element. With one, the view is mounted for the page's whole lifetime (its write owner survives close and
 * reopen) and the selection is page memory only, never a URL key.
 */
export function useVfItemDrawer({ refresh, rows }: { refresh: () => void; rows: VfItemRows | null }) {
  const View = vfItemView();
  const rootRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const controls = useRef(new Map<string, HTMLElement>());
  const rowsRef = useRef(rows);
  const openedRef = useRef<Opened | null>(null);
  const closing = useRef<Opened | null>(null);
  /** A virtual table mounts its rows after the list answer: the return target waits for its control to mount. */
  const awaited = useRef<{ id: string; focus: boolean } | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const latestRefresh = useRef(refresh);
  useLayoutEffect(() => {
    latestRefresh.current = refresh;
    rowsRef.current = rows;
  });

  const land = useCallback((target: HTMLElement, focus: boolean) => {
    returnFocusRef.current = target;
    if (focus && focusIsParked()) target.focus({ preventScroll: true });
  }, []);

  // With each list answer, point the return target at the opened row's control or its fallback. A close moves focus there
  // once the list has answered, also when the drawer closed while the list was still reading.
  useLayoutEffect(() => {
    const subject = closing.current ?? opened;
    if (!subject || !rows) return;
    const focus = closing.current !== null;
    closing.current = null;
    awaited.current = null;
    const key = returnKey(subject, rows[subject.scope] ?? []);
    if (key === null) {
      const heading = rootRef.current?.closest('[data-platform-page]')?.querySelector<HTMLElement>('h1');
      if (heading) land(heading, focus);
      return;
    }
    const id = controlId(subject.scope, key);
    const control = controls.current.get(id);
    if (control?.isConnected) land(control, focus);
    else awaited.current = { id, focus };
  }, [opened, rows, land]);

  const onClose = useCallback(() => {
    closing.current = openedRef.current;
    openedRef.current = null;
    setOpened(null);
  }, []);
  const onDecided = useCallback(() => latestRefresh.current(), []);

  /** Extra props for an item link the Round link verdict allows; a plain click opens the view instead of navigating. */
  const itemControl = useCallback((scope: string, selection: VfItemSelection) => {
    if (!View) return {};
    const key = `${selection.requestId}:${selection.itemId}`;
    const id = controlId(scope, key);
    return {
      ref(control: HTMLAnchorElement | null) {
        if (!control) return;
        controls.current.set(id, control);
        if (awaited.current?.id === id) {
          const { focus } = awaited.current;
          awaited.current = null;
          land(control, focus);
        }
        return () => { if (controls.current.get(id) === control) controls.current.delete(id); };
      },
      onClick(event: MouseEvent<HTMLAnchorElement>) {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const next = { selection, scope, key, order: rowsRef.current?.[scope] ?? [] };
        returnFocusRef.current = event.currentTarget;
        closing.current = null;
        awaited.current = null;
        openedRef.current = next;
        setOpened(next);
      },
    };
  }, [View, land]);

  const view: ReactNode = View
    ? <View selection={opened?.selection ?? null} onClose={onClose} onDecided={onDecided} returnFocusRef={returnFocusRef} />
    : null;
  return { rootRef, itemControl, view };
}
