import { useCallback, useLayoutEffect, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { shieldDrag, usePointerDrag } from '../workspace/usePointerDrag';
import type { DockEngineProps } from './DockEngine';
import type { DockDrop, DockEdit } from './dockTypes';
import type { DrawnGroup } from './layoutGeometry';
import { topLevelRows } from './displayModel';
import { dockLineClip, landingClip, type MoveBox } from './dockMoveGeometry';
import { DOCK_CONTENT_BAND, DOCK_EDGE_BAND } from './dockPresentation';

type Side = Exclude<DockDrop['position'], 'center'>;
function side(x: number, y: number, rect: DOMRect, dx: number, dy: number): Side | undefined {
  if (x < rect.left + dx) return 'left';
  if (x > rect.right - dx) return 'right';
  if (y < rect.top + dy) return 'top';
  if (y > rect.bottom - dy) return 'bottom';
}

export function useNativeDockDrag({
  surface, containerRef, layout, layoutScope, gestureScope, generation, floating, rows, canDropAt, onDrop: commitDrop, interactive,
}: Pick<DockEngineProps, 'containerRef' | 'layout' | 'layoutScope' | 'gestureScope' | 'floating' | 'rows' | 'canDropAt' | 'interactive'> & {
  surface: RefObject<HTMLElement | null>;
  generation: string;
  onDrop: (edit: Extract<DockEdit, { kind: 'drop' }>) => void;
}) {
  const drag = useRef<{ origin: HTMLElement; frame: Element; panels: string[]; whole: boolean; commit: typeof commitDrop } | null>(null);
  const preview = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [tabDrag, setTabDrag] = useState(false);
  const dragging = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { start, cancel } = usePointerDrag<NonNullable<ReturnType<typeof locate>>, never>();
  const unshieldNative = useRef<(() => void) | undefined>(undefined);
  const stop = useCallback(() => {
    unshieldNative.current?.();
    unshieldNative.current = undefined;
    clearTimeout(dragging.current);
    containerRef.current?.removeAttribute('data-dock-dragging');
    drag.current = null;
    if (preview.current) preview.current.hidden = true;
    setTabDrag(false);
    containerRef.current?.querySelector('[data-dock-drop-below]')?.removeAttribute('data-dock-drop-accepted');
  }, [containerRef]);
  useLayoutEffect(() => {
    const root = surface.current?.closest('[data-dock-layout]');
    if (!root) return;
    const end = stop;
    const viewport = root.ownerDocument.defaultView;
    viewport?.addEventListener('dragend', end);
    viewport?.addEventListener('drop', end);
    return () => {
      cancel();
      end();
      viewport?.removeEventListener('dragend', end);
      viewport?.removeEventListener('drop', end);
    };
  }, [surface, layoutScope, gestureScope, generation, interactive, cancel, stop]);

  useLayoutEffect(() => {
    if (drag.current && !drag.current.origin.isConnected) stop();
  });

  const begin = (origin: Element, group: DrawnGroup['group'], panelId?: string) => {
    const frame = origin.closest('[data-dock-group]');
    if (!interactive || !(origin instanceof HTMLElement) || !frame || origin.closest('[data-dock-layout]') !== containerRef.current) return false;
    const whole = panelId === undefined;
    const panels = whole ? group.panels : [panelId];
    if (panels.includes(floating?.peekId ?? '')) return false;
    drag.current = { origin, frame, panels, whole, commit: commitDrop };
    // A browser gives a drag up when the page changes under the pointer while it starts.
    clearTimeout(dragging.current);
    dragging.current = setTimeout(() => { containerRef.current?.setAttribute('data-dock-dragging', ''); }, 0);
    if (!whole && rows?.dropBelowLabel) setTabDrag(true);
    return true;
  };
  const startDrag = (event: DragEvent, { group }: DrawnGroup, panelId?: string, origin = event.currentTarget as HTMLElement) => {
    if (event.defaultPrevented || !begin(origin, group, panelId)) return;
    unshieldNative.current?.();
    if (containerRef.current) unshieldNative.current = shieldDrag(containerRef.current);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', '');
    }
  };

  const locate = (event: { target: EventTarget | null; clientX: number; clientY: number }): { edit: Extract<DockEdit, { kind: 'drop' }>; box?: DOMRect; bounds?: DOMRect; clip?: MoveBox; position?: DockDrop['position'] | 'tab' } | undefined => {
    const source = drag.current;
    const root = containerRef.current;
    const element = event.target;
    if (!source || !root || !interactive || !(element instanceof Element) || element.closest('[data-dock-layout]') !== root
      || !root.contains(source.origin) || source.origin.closest('[data-dock-group]') !== source.frame) return;
    if (source.whole) {
      const current = [...source.frame.querySelectorAll<HTMLElement>(':scope > .dv-tabs-and-actions-container [data-tab-panel-id]')].map(tab => tab.dataset.tabPanelId);
      if (source.panels.length !== current.length || source.panels.some((id, index) => current[index] !== id)) return;
    }
    const { panels, whole } = source;
    if (element.closest('[data-dock-drop-below]') && rows?.dropBelowLabel) {
      if (whole) return;
      return { edit: { kind: 'drop', panels, whole, target: { below: topLevelRows(layout).length } } };
    }
    const frame = element.closest<HTMLElement>('[data-dock-group]');
    const overTab = element.closest('[data-tab-panel-id]');
    const header = element.closest('.dv-tabs-and-actions-container');
    const bounds = root.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    const edge = !overTab && bounds.width > 0 && bounds.height > 0 ? side(x, y, bounds, DOCK_EDGE_BAND, DOCK_EDGE_BAND) : undefined;
    if (frame?.hasAttribute('data-dock-floating') && !edge) return;
    const tabs = Array.from(frame?.querySelectorAll<HTMLElement>(':scope > .dv-tabs-and-actions-container [data-tab-panel-id]') ?? []);
    const ids = tabs.flatMap(tab => tab.dataset.tabPanelId ?? []);
    const anchor = ids.find(id => !panels.includes(id));
    if (!edge && !anchor) return;
    const box = edge ? bounds : frame?.getBoundingClientRect();
    const content = !header && !edge ? frame?.querySelector<HTMLElement>(':scope > .dv-content-container')?.getBoundingClientRect() : undefined;
    const body = content && content.width > 0 ? content : box;
    const position: DockDrop['position'] = edge ?? (!header && body ? side(x, y, body, body.width * DOCK_CONTENT_BAND, body.height * DOCK_CONTENT_BAND) : undefined) ?? 'center';
    const id = panels[0];
    if (!whole && id && canDropAt && !canDropAt({ panelId: id, targetGroupPanelIds: edge ? [] : ids, position })) return;
    const target = edge ? { root: edge } : anchor ? { panelId: anchor, position } : undefined;
    if (!target) return;
    const remaining = tabs.filter(tab => !panels.includes(tab.dataset.tabPanelId ?? ''));
    const after = header && position === 'center' ? remaining.findIndex(tab => { const rect = tab.getBoundingClientRect(); return x < rect.left + rect.width / 2; }) : undefined;
    const tabIndex = after === -1 ? remaining.length : after;
    if (!whole && id && ids.includes(id) && position === 'center' && (tabIndex === undefined || tabIndex === ids.indexOf(id))) return;
    const edit = { kind: 'drop' as const, panels, whole, target, tabIndex };
    const clip = edge ? undefined : dockLineClip(root, frame);
    if (tabIndex !== undefined && !edge) {
      const before = remaining[tabIndex]?.getBoundingClientRect();
      const last = remaining.at(-1)?.getBoundingClientRect();
      const reference = before ?? last;
      if (reference) return { edit, box: new DOMRect(before?.left ?? reference.right, reference.top, 2, reference.height), position: 'tab', bounds, clip };
    }
    return { edit, box, position, bounds, clip };
  };

  const onDragOver = (event: DragEvent | globalThis.DragEvent) => {
    const target = locate(event);
    if (event.dataTransfer && (drag.current || event.currentTarget === strip.current)) event.dataTransfer.dropEffect = target ? 'move' : 'none';
    if (target) event.preventDefault();
    paint(target);
  };
  const paint = (target: ReturnType<typeof locate>) => {
    const marker = preview.current;
    const root = containerRef.current;
    if (!marker || !root) return;
    const box = target?.box;
    root.querySelector('[data-dock-drop-below]')?.toggleAttribute('data-dock-drop-accepted', !!target && 'below' in target.edit.target);
    marker.hidden = !box;
    if (!box) return;
    const { position, bounds } = target;
    if (!bounds) return;
    marker.dataset.dockNativeTarget = position ?? 'center';
    const width = box.width / (position === 'left' || position === 'right' ? 2 : 1);
    const height = box.height / (position === 'top' || position === 'bottom' ? 2 : 1);
    const x = position === 'right' ? box.right - width : box.left;
    const y = position === 'bottom' ? box.bottom - height : box.top;
    Object.assign(marker.style, {
      left: `${x - bounds.left}px`, top: `${y - bounds.top}px`,
      clipPath: landingClip({ x, y, width, height }, target.clip),
      width: `${width}px`, height: `${height}px`,
    });
  };
  const onDragLeave = (event: DragEvent) => {
    const next = event.relatedTarget;
    if (next instanceof Element && event.currentTarget.contains(next) && next.closest('[data-dock-layout]') === containerRef.current) return;
    paint(undefined);
  };
  const onDrop = (event: DragEvent | globalThis.DragEvent) => {
    const commit = drag.current?.commit;
    const target = locate(event);
    stop();
    if (!target || !commit) return;
    event.preventDefault();
    commit(target.edit);
  };
  useLayoutEffect(() => {
    const element = strip.current;
    if (!element) return;
    const enter = (event: Event) => event.stopPropagation();
    const over = (event: globalThis.DragEvent) => { event.stopPropagation(); onDragOver(event); };
    const leave = () => element.removeAttribute('data-dock-drop-accepted');
    const drop = (event: globalThis.DragEvent) => { event.stopPropagation(); onDrop(event); };
    element.addEventListener('dragenter', enter);
    element.addEventListener('dragover', over);
    element.addEventListener('dragleave', leave);
    element.addEventListener('drop', drop);
    return () => {
      element.removeEventListener('dragenter', enter);
      element.removeEventListener('dragover', over);
      element.removeEventListener('dragleave', leave);
      element.removeEventListener('drop', drop);
    };
  });
  const live = useRef({ begin, locate, paint, stop });
  useLayoutEffect(() => { live.current = { begin, locate, paint, stop }; });
  const startPointer = (event: ReactPointerEvent, entry: DrawnGroup, panelId?: string, origin = event.currentTarget as HTMLElement) => {
    if (event.pointerType !== 'touch' && event.pointerType !== 'pen') return;
    const root = containerRef.current;
    if (!root || event.defaultPrevented || origin.closest('[data-dock-layout]') !== root) return;
    const doc = origin.ownerDocument;
    start(event.nativeEvent, {
      source: origin,
      isSourceAvailable: () => origin.isConnected && origin.closest('[data-dock-layout]') === root,
      sourceAttributes: [],
      shield: root,
      previewMode: 'imperative',
      freshRelease: true,
      samePreview: Object.is,
      onStart: () => { live.current.begin(origin, entry.group, panelId); },
      previewAt: point => {
        const target = live.current.locate({ clientX: point.clientX, clientY: point.clientY, target: doc.elementFromPoint(point.clientX, point.clientY) });
        live.current.paint(target);
        return target ?? null;
      },
      onDrop: target => {
        drag.current?.commit(target.edit);
        return undefined;
      },
      onEnd: () => { live.current.stop(); },
    });
  };
  return { startDrag, startPointer, events: { onDragOver, onDragLeave, onDrop }, preview, strip, tabDrag };
}
