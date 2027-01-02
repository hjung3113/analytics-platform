import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import { Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@ap/ui';
import {
  clampGeometry, FLOATING_MIN_SIZE, placeGeometry, resizeGeometry, sizeGeometry, stepGeometry,
  type FloatingArea, type FloatingGeometry, type FloatingHandle, type FloatingPlacePreset, type FloatingSize, type FloatingSizePreset,
} from './geometry';

/** Every user-facing string of the frame; the caller supplies them (ko/en), the package has no defaults. */
export type FloatingWindowLabels = {
  titleBar: string;
  menu: string;
  positionGroup: string;
  sizeGroup: string;
  place: Record<FloatingPlacePreset, string>;
  size: Record<FloatingSizePreset, string>;
  handle: Record<FloatingHandle, string>;
  moved: (x: number, y: number) => string;
  resized: (width: number, height: number) => string;
};

/** `window` = free window; `fill` = fills the whole area (narrow-width replacement); `off` = no frame, children only. Children never remount on a mode change. */
export type FloatingWindowMode = 'window' | 'fill' | 'off';

export type FloatingWindowProps = {
  /** Where the window may live, measured by the caller relative to the positioned container this component sits in. */
  area: FloatingArea;
  /** Controlled geometry relative to `area`; shown clamped, never rewritten. */
  geometry: FloatingGeometry;
  /** Called with the next geometry on pointer-up, key and menu commits only (never per pointer move). */
  onGeometryChange: (next: FloatingGeometry) => void;
  minSize?: FloatingSize;
  mode: FloatingWindowMode;
  title: ReactNode;
  titleId: string;
  /** Host buttons at the right end of the title bar (minimise, maximise, close). */
  actions?: ReactNode;
  /** Extra items appended to the `⋯` menu (DropdownMenuItem children). */
  menuExtra?: ReactNode;
  /** Allow positioned overlays inside the window (such as an attached dropdown) to extend past the window's edges. */
  allowOverflow?: boolean;
  labels: FloatingWindowLabels;
  children: ReactNode;
};

export type FloatingWindowHandle = { focusTitleBar: () => void };

const HANDLES: { dir: FloatingHandle; cls: string }[] = [
  { dir: 'n', cls: 'inset-x-2 top-0 h-1.5 cursor-ns-resize' }, { dir: 's', cls: 'inset-x-2 bottom-0 h-1.5 cursor-ns-resize' },
  { dir: 'e', cls: 'inset-y-2 right-0 w-1.5 cursor-ew-resize' }, { dir: 'w', cls: 'inset-y-2 left-0 w-1.5 cursor-ew-resize' },
  { dir: 'nw', cls: 'left-0 top-0 size-3 cursor-nwse-resize' }, { dir: 'ne', cls: 'right-0 top-0 size-3 cursor-nesw-resize' },
  { dir: 'sw', cls: 'bottom-0 left-0 size-3 cursor-nesw-resize' }, { dir: 'se', cls: 'bottom-0 right-0 size-3 cursor-nwse-resize' },
];
const PLACES: FloatingPlacePreset[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center'];
const SIZES: FloatingSizePreset[] = ['small', 'medium', 'large'];
const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
const ANNOUNCE_DELAY_MS = 300;

type Gesture = { pointerId: number; kind: 'move' | FloatingHandle; startX: number; startY: number; start: FloatingGeometry; last: FloatingGeometry; stop: () => void };

/**
 * A non-modal window frame (06 §13): no backdrop, no focus trap, no outside-click close. Drawn `absolute` inside the caller's positioned container.
 * Without `minSize`, in `window` mode each dimension below 640 × 420 px is raised to that default minimum independently, capped by the available `area`.
 * Pointer drags keep their coordinates in local state and report once on release; keys and the `⋯` menu report immediately (WCAG 2.5.7: every drag has a button/key path).
 */
export const FloatingWindow = /*#__PURE__*/ forwardRef<FloatingWindowHandle, FloatingWindowProps>(function FloatingWindow(props, ref) {
  const { area, geometry, onGeometryChange, mode, title, titleId, actions, menuExtra, allowOverflow = false, labels, children } = props;
  const minSize = props.minSize ?? FLOATING_MIN_SIZE;
  const [live, setLive] = useState<FloatingGeometry | null>(null);
  const [message, setMessage] = useState('');
  const gesture = useRef<Gesture | null>(null);
  const titleBar = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useImperativeHandle(ref, () => ({ focusTitleBar: () => { titleBar.current?.focus(); } }), []);
  useEffect(() => () => { clearTimeout(timer.current); }, []);
  // A gesture belongs to the window frame; leaving `window` mode drops it so a stale draft never masks the controlled geometry.
  if (mode !== 'window' && live) setLive(null);
  useEffect(() => () => gesture.current?.stop(), [mode]);

  const shown = clampGeometry(live ?? geometry, area, minSize);
  const announce = (from: FloatingGeometry, to: FloatingGeometry) => {
    const text = to.width !== from.width || to.height !== from.height ? labels.resized(to.width, to.height) : labels.moved(to.x, to.y);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { setMessage(text); }, ANNOUNCE_DELAY_MS);
  };
  const commit = (next: FloatingGeometry) => {
    if (next.x === shown.x && next.y === shown.y && next.width === shown.width && next.height === shown.height) return;
    onGeometryChange(next);
    announce(shown, next);
  };

  const begin = (kind: Gesture['kind']) => (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button, [role="menuitem"]')) return;
    const target = event.currentTarget;
    const { pointerId, clientX: startX, clientY: startY } = event;
    gesture.current?.stop();
    target.setPointerCapture?.(pointerId);
    const listeners = new AbortController();
    const stop = () => {
      gesture.current = null;
      listeners.abort();
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
      setLive(null);
    };
    const owner = target.ownerDocument.defaultView;
    const capture = { capture: true, signal: listeners.signal };
    owner?.addEventListener('keydown', key => {
      if (key.key !== 'Escape') return;
      key.preventDefault();
      key.stopPropagation();
      stop();
    }, capture);
    owner?.addEventListener('blur', stop, { signal: listeners.signal });
    owner?.addEventListener('pointerdown', press => {
      if (press.button !== 0 || press.pointerId !== pointerId) stop();
    }, capture);
    gesture.current = { pointerId, kind, startX, startY, start: shown, last: shown, stop };
  };
  const drag = (event: PointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    if ((event.buttons & ~1) !== 0) {
      g.stop();
      return;
    }
    const dx = event.clientX - g.startX;
    const dy = event.clientY - g.startY;
    g.last = g.kind === 'move' ? clampGeometry({ ...g.start, x: g.start.x + dx, y: g.start.y + dy }, area, minSize) : resizeGeometry(g.kind, g.start, dx, dy, area, minSize);
    setLive(g.last);
  };
  const end = (event: PointerEvent<HTMLElement>, apply: boolean) => {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    g.stop();
    if (apply) {
      const last = clampGeometry(g.last, area, minSize);
      const moved = last.x !== g.start.x || last.y !== g.start.y || last.width !== g.start.width || last.height !== g.start.height;
      if (moved) { onGeometryChange(last); announce(g.start, last); }
    }
  };
  const pointerProps = (kind: Gesture['kind']) => ({
    onPointerDown: begin(kind), onPointerMove: drag,
    onPointerUp: (event: PointerEvent<HTMLElement>) => { end(event, true); },
    onPointerCancel: (event: PointerEvent<HTMLElement>) => { end(event, false); },
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => { end(event, false); },
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || !ARROWS.has(event.key) || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    commit(stepGeometry(shown, event.key as 'ArrowLeft', event.shiftKey, event.altKey, area, minSize));
  };

  const windowed = mode === 'window';
  const showTitleBar = mode !== 'off';
  const box = mode === 'fill' ? { x: 0, y: 0, width: area.width, height: area.height } : shown;
  return (
    <div
      role={showTitleBar ? 'group' : undefined}
      aria-labelledby={showTitleBar ? titleId : undefined}
      data-floating-mode={mode}
      data-floating-window={mode === 'off' ? undefined : ''}
      className={cn(
        mode === 'off'
          ? 'contents'
          : 'absolute isolate left-(--fw-left) top-(--fw-top) z-40 flex h-(--fw-height) w-(--fw-width) flex-col bg-surface-card',
        mode !== 'off' && !allowOverflow && 'overflow-hidden',
        windowed && 'rounded-md border border-border-subtle shadow-lg',
      )}
      style={mode === 'off' ? undefined : ({ '--fw-left': `${String(area.left + box.x)}px`, '--fw-top': `${String(area.top + box.y)}px`, '--fw-width': `${String(box.width)}px`, '--fw-height': `${String(box.height)}px` } as CSSProperties)}
    >
      {showTitleBar ? (
        <div
          ref={titleBar} role={windowed ? 'group' : undefined} tabIndex={windowed ? 0 : -1} aria-label={windowed ? labels.titleBar : undefined}
          onKeyDown={windowed ? onKeyDown : undefined} {...(windowed ? pointerProps('move') : {})}
          className={cn(
            'flex h-10 shrink-0 items-center gap-1 border-b border-border-subtle bg-surface-sunken px-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring',
            windowed && allowOverflow && 'rounded-t-md',
            windowed && 'cursor-move touch-none',
          )}
        >
          <span id={titleId} className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
          {windowed && <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="sm" aria-label={labels.menu}><Ellipsis className="size-3.5" aria-hidden />{labels.menu}</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{labels.positionGroup}</DropdownMenuLabel>
              {PLACES.map(preset => <DropdownMenuItem key={preset} onSelect={() => { commit(placeGeometry(preset, shown, area, minSize)); }}>{labels.place[preset]}</DropdownMenuItem>)}
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{labels.sizeGroup}</DropdownMenuLabel>
              {SIZES.map(preset => <DropdownMenuItem key={preset} onSelect={() => { commit(sizeGeometry(preset, shown, area, minSize)); }}>{labels.size[preset]}</DropdownMenuItem>)}
              {menuExtra ? <><DropdownMenuSeparator />{menuExtra}</> : null}
            </DropdownMenuContent>
          </DropdownMenu>}
          {actions}
        </div>
      ) : null}
      <div className={mode === 'off' ? 'contents' : 'min-h-0 flex-1'}>{children}</div>
      {windowed ? HANDLES.map(h => (
        <div key={h.dir} data-resize={h.dir} aria-hidden title={labels.handle[h.dir]} className={cn('absolute z-30 touch-none', h.cls)} {...pointerProps(h.dir)} />
      )) : null}
      <div aria-live="polite" className="sr-only">{message}</div>
    </div>
  );
});
