import type { DockBoundary } from './displayModel';
import type { DockEdit } from './dockTypes';
import type { Dir, LayoutAddress } from './engine/tree';
import type { DragPoint } from '../workspace/usePointerDrag';

export type Box = { width: number; height: number };
export type HeldLength = 'left' | 'top' | 'width' | 'height';
export type GestureKind = 'split' | 'row';
export type GesturePhase = 'Starting' | 'Held' | 'Pending' | 'Settling' | 'Closed';
export type EndReason = 'release' | 'cancel' | 'pointercancel' | 'contextmenu' | 'programmatic';
export type PaintLength = (element: HTMLElement | undefined, property: HeldLength, value: number, previous: number | undefined) => void;
export type HeldBody = { host: HTMLElement; body: HTMLElement; width: number; height: number };

export type RowSeparatorDescriptor = {
  kind: 'row';
  index: number;
  identity: string;
};

export type SplitSeparatorDescriptor = {
  kind: 'split';
  boundary: DockBoundary;
  address: LayoutAddress;
  identity: string;
};

export type SeparatorDescriptor = RowSeparatorDescriptor | SplitSeparatorDescriptor;

export type GestureControls = {
  isActive: () => boolean;
  paintLength: PaintLength;
};

export type BoundGestureAdapter = {
  kind: GestureKind;
  generation: string;
  revision: number;
  container: Element | undefined;
  frames: readonly HTMLElement[];
  held: HeldBody[];
  separators: { handle: HTMLElement }[];
  holdBox?: Box;
  endOnContextMenu?: boolean;
  settleReasons: readonly EndReason[];
  previewAt: (point: DragPoint, paintLength: PaintLength) => void;
  reconcile?: (paintLength: PaintLength) => void;
  reconcileRange?: () => void;
  captureProposal: () => unknown;
  materializeEdit: (proposal: unknown) => DockEdit | null;
  onStart?: (controls: GestureControls) => (() => void) | void;
  onMove?: (point: DragPoint) => void;
};

export type GestureRecord = {
  kind: GestureKind;
  phase: GesturePhase;
  pointerId: number;
  root: HTMLElement;
  surface: HTMLElement;
  source: HTMLElement;
  descriptor: SeparatorDescriptor;
  scope: string | undefined;
  gestureScope: object | undefined;
  generation: string;
  ownerRev: number;
  revision: number;
  report: (edit: DockEdit) => void;
  reportInterrupted?: (edit: Extract<DockEdit, { kind: 'resize' }>) => void;
  adapter: BoundGestureAdapter | null;
  proposal: unknown;
  terminalEvent: Event | undefined;
  previewInstalled: boolean;
  restored: boolean;
  notified: boolean;
  ownsTransport: boolean;
  committedLengths: Map<HTMLElement, Map<HeldLength, string>>;
  boxStyle: { width: string; height: string } | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  detachAdapter: (() => void) | undefined;
  stopAdapter: () => void;
};

export function rowSeparatorIdentity(index: number, before: readonly string[], after: readonly string[] | null): string {
  return JSON.stringify(['row', index, before, after === null ? 'last' : after]);
}

export function splitSeparatorIdentity(
  address: LayoutAddress,
  dir: Dir,
  index: number,
  before: readonly string[],
  after: readonly string[],
): string {
  return JSON.stringify(['split', address.row, address.path, dir, index, before, after]);
}

export function writeRange(handle: HTMLElement, min: string, max: string, now: string) {
  handle.setAttribute('aria-valuemin', min);
  handle.setAttribute('aria-valuemax', max);
  handle.setAttribute('aria-valuenow', now);
}

export function isNearestSource(source: HTMLElement, root: HTMLElement) {
  return source.isConnected && source.closest('[data-dock-layout]') === root;
}

export function measureHeldBodies(container: Element | undefined, root: HTMLElement): HeldBody[] {
  if (!container) return [];
  return [...container.querySelectorAll<HTMLElement>('[data-dock-panel][data-dock-visible="true"]')]
    .filter(host => host.closest('[data-dock-layout]') === root)
    .flatMap(host => {
      const body = host.querySelector<HTMLElement>(':scope > [data-dock-panel-content]');
      return body ? [{ host, body, width: host.clientWidth, height: host.clientHeight }] : [];
    });
}

export function hasMatchingFrozenBodies(record: GestureRecord) {
  const adapter = record.adapter;
  if (!adapter) return true;
  if (!adapter.container?.isConnected || !record.root.contains(adapter.container)) return false;
  const current = measureHeldBodies(adapter.container, record.root);
  return current.length === adapter.held.length
    && current.every((item, at) => item.host === adapter.held[at]?.host && item.body === adapter.held[at]?.body);
}

export function hasMatchingFrames(record: GestureRecord) {
  const adapter = record.adapter;
  if (!adapter) return true;
  if (!adapter.container?.isConnected) return false;
  if (record.kind !== 'row') return true;
  const frames = [...record.surface.querySelectorAll<HTMLElement>(':scope > :is([data-dock-group], [data-dock-split])')];
  return frames.length === adapter.frames.length
    && frames.every((frame, at) => frame === adapter.frames[at]);
}

export function paintRecordLength(record: GestureRecord, element: HTMLElement | undefined, property: HeldLength, value: number, previous: number | undefined) {
  if (!element || value === previous) return;
  let lengths = record.committedLengths.get(element);
  if (!lengths) {
    lengths = new Map();
    record.committedLengths.set(element, lengths);
  }
  if (!lengths.has(property)) lengths.set(property, element.style[property]);
  element.style[property] = `${value}px`;
}

export function freezePreview(record: GestureRecord, adapter: BoundGestureAdapter) {
  record.previewInstalled = true;
  record.restored = false;
  record.root.setAttribute('data-dock-resizing', '');
  if (adapter.holdBox) {
    record.boxStyle = { width: record.surface.style.width, height: record.surface.style.height };
    record.surface.setAttribute('data-dock-held', '');
    record.surface.style.width = `${adapter.holdBox.width}px`;
    record.surface.style.height = `${adapter.holdBox.height}px`;
  }
  adapter.held.forEach(({ host, body, width, height }) => {
    host.setAttribute('data-dock-frozen', '');
    body.style.width = `${width}px`;
    body.style.height = `${height}px`;
  });
}

export function releaseCapture(record: GestureRecord) {
  if (record.source.hasPointerCapture?.(record.pointerId)) {
    record.source.releasePointerCapture(record.pointerId);
  }
}

export function restorePreview(record: GestureRecord) {
  if (record.restored) return;
  record.restored = true;
  for (const [element, lengths] of record.committedLengths) {
    for (const [property, value] of lengths) element.style[property] = value;
  }
  record.committedLengths.clear();
  const adapter = record.adapter;
  if (adapter) {
    for (const { handle } of adapter.separators) {
      // React can commit new separator bounds while a held preview owns the ARIA attributes.
      const [min, max, now] = handle.dataset.dockSashBounds?.split(' ') ?? [];
      if (min !== undefined && max !== undefined && now !== undefined) writeRange(handle, min, max, now);
    }
    adapter.held.forEach(({ host, body }) => {
      host.removeAttribute('data-dock-frozen');
      body.style.width = '';
      body.style.height = '';
    });
  }
  if (record.boxStyle) {
    record.surface.removeAttribute('data-dock-held');
    Object.assign(record.surface.style, record.boxStyle);
    record.boxStyle = undefined;
  }
  record.root.removeAttribute('data-dock-resizing');
  releaseCapture(record);
}

export function isTerminalEventDispatching(event: Event | undefined) {
  return event !== undefined && event.eventPhase !== Event.NONE;
}

export function createGestureRecord(init: {
  kind: GestureKind;
  pointerId: number;
  root: HTMLElement;
  surface: HTMLElement;
  source: HTMLElement;
  descriptor: SeparatorDescriptor;
  scope: string | undefined;
  gestureScope: object | undefined;
  generation: string;
  ownerRev: number;
  revision: number;
  report: GestureRecord['report'];
  reportInterrupted?: GestureRecord['reportInterrupted'];
}): GestureRecord {
  const record: GestureRecord = {
    ...init,
    phase: 'Starting',
    adapter: null,
    proposal: undefined,
    terminalEvent: undefined,
    previewInstalled: false,
    restored: false,
    notified: false,
    ownsTransport: false,
    committedLengths: new Map(),
    boxStyle: undefined,
    timer: undefined,
    detachAdapter: undefined,
    stopAdapter: () => {
      record.detachAdapter?.();
      record.detachAdapter = undefined;
    },
  };
  return record;
}
