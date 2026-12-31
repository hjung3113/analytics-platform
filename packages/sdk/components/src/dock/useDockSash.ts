import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { usePointerDrag, type DragPoint } from '../workspace/usePointerDrag';
import { canStartPointerPress } from '../workspace/pointerOwner';
import { observe, observing } from '../observation';
import type { DockEdit, DockRows } from './dockTypes';
import type { Layout } from './engine/tree';
import type { DockBoundary } from './displayModel';
import type { dockGeometry } from './layoutGeometry';
import { RESIZE_END } from './panelGeometry';
import {
  createGestureRecord,
  freezePreview,
  hasMatchingFrames,
  hasMatchingFrozenBodies,
  isNearestSource,
  isTerminalEventDispatching,
  paintRecordLength,
  releaseCapture,
  restorePreview,
  type Box,
  type GestureKind,
  type GestureRecord,
  type PaintLength,
  type SeparatorDescriptor,
} from './dockSashGesture';
import { bindRowGesture } from './dockSashRow';
import { bindSplitGesture } from './dockSashSplit';

export { EDGE_SCROLL_ZONE } from './dockSashRow';

/** States how a gesture that started ended. Call it before closing the record, so each one is stated once. `edited` says the edit was handed
 * out, not that its owner took it. */
function stateOutcome(record: GestureRecord, outcome: 'edited' | 'unchanged' | 'refused' | 'revoked') {
  if (!observing() || record.phase === 'Starting' || record.phase === 'Closed') return;
  observe('dock-gesture', { kind: record.kind, boundary: record.descriptor.identity, outcome });
}

function reportInterrupted(record: GestureRecord) {
  const { adapter, reportInterrupted: report } = record;
  if (!report || adapter?.kind !== 'split' || record.phase === 'Starting') return;
  const edit = adapter.materializeEdit(record.proposal ?? adapter.captureProposal());
  // Finish teardown before the host decides where to store the proposal.
  if (edit?.kind === 'resize') queueMicrotask(() => { report(edit); });
}

type Settings = {
  root: RefObject<HTMLElement | null>;
  surface: RefObject<HTMLElement | null>;
  committedSources: RefObject<ReadonlyMap<HTMLElement, SeparatorDescriptor>>;
  generation: string;
  rowGeneration: string;
  enabled: boolean;
  size: RefObject<Box | null>;
  geometry: ReturnType<typeof dockGeometry>;
  addressLayout: Layout;
  rows?: DockRows;
  readPx?: (value: number) => number;
  scope?: string;
  gestureScope?: object;
  visible?: ReadonlySet<string>;
  onEdit: (edit: DockEdit) => void;
  onInterruptedResize?: GestureRecord['reportInterrupted'];
};

export function useDockSash(settings: Settings) {
  const { start, cancel } = usePointerDrag<DragPoint, never>();
  const live = useRef(settings);
  const slotRef = useRef<GestureRecord | null>(null);
  const mountedRef = useRef(false);
  const ownerRevRef = useRef(0);
  const splitRevRef = useRef(0);
  const rowRevRef = useRef(0);

  const getRevision = useCallback((kind: GestureKind) => (
    kind === 'split' ? splitRevRef.current : rowRevRef.current
  ), []);

  const clearTimer = useCallback((record: GestureRecord) => {
    if (record.timer !== undefined) {
      clearTimeout(record.timer);
      record.timer = undefined;
    }
  }, []);

  const revoke = useCallback((record: GestureRecord | null, layoutChanged = false) => {
    if (!record || record.phase === 'Closed') return;
    if (layoutChanged) reportInterrupted(record);
    clearTimer(record);
    record.stopAdapter();
    const hadPreview = record.previewInstalled && !record.notified;
    const ownsTransport = record.ownsTransport;
    stateOutcome(record, 'revoked');
    record.phase = 'Closed';
    record.ownsTransport = false;
    if (slotRef.current === record) slotRef.current = null;
    if (ownsTransport) cancel();
    if (record.previewInstalled) {
      restorePreview(record);
      record.previewInstalled = false;
    }
    if (hadPreview) {
      record.notified = true;
      record.root.dispatchEvent(new Event(RESIZE_END));
    }
  }, [cancel, clearTimer]);

  const isCompatibleOwner = useCallback((record: GestureRecord) => {
    const current = live.current;
    return mountedRef.current
      && current.root.current === record.root
      && current.surface.current === record.surface
      && current.enabled
      && current.scope === record.scope
      && current.gestureScope === record.gestureScope
      && ownerRevRef.current === record.ownerRev;
  }, []);

  const isCompatibleTarget = useCallback((record: GestureRecord) => {
    const resolved = live.current.committedSources.current.get(record.source);
    return isNearestSource(record.source, record.root)
      && resolved !== undefined
      && resolved.kind === record.descriptor.kind
      && resolved.identity === record.descriptor.identity;
  }, []);

  const isCompatibleBaseline = useCallback((record: GestureRecord) => {
    const current = live.current;
    const generation = record.kind === 'split' ? current.generation : current.rowGeneration;
    if (generation !== record.generation || getRevision(record.kind) !== record.revision) return false;
    return hasMatchingFrames(record) && hasMatchingFrozenBodies(record);
  }, [getRevision]);

  const canCommit = useCallback((record: GestureRecord) => (
    slotRef.current === record
    && record.phase === 'Settling'
    && isCompatibleOwner(record)
    && isCompatibleTarget(record)
    && isCompatibleBaseline(record)
  ), [isCompatibleOwner, isCompatibleTarget, isCompatibleBaseline]);

  const settle = useCallback((record: GestureRecord) => {
    if (slotRef.current !== record || record.phase !== 'Pending') return;
    clearTimer(record);
    record.stopAdapter();
    record.phase = 'Settling';
    const shouldNotify = record.previewInstalled && !record.notified;
    restorePreview(record);
    record.previewInstalled = false;
    try {
      if (shouldNotify) {
        record.notified = true;
        // Let synchronous and urgent batched updates scheduled by resize-end commit before the write gate runs.
        flushSync(() => { record.root.dispatchEvent(new Event(RESIZE_END)); });
      } else {
        flushSync(() => {});
      }
    } catch (error) {
      revoke(record);
      throw error;
    }
    if (!canCommit(record)) {
      if (slotRef.current === record) reportInterrupted(record);
      if (slotRef.current === record) slotRef.current = null;
      stateOutcome(record, 'refused');
      record.phase = 'Closed';
      return;
    }
    const edit = record.adapter?.materializeEdit(record.proposal) ?? null;
    stateOutcome(record, edit ? 'edited' : 'unchanged');
    // Consume permission before calling out into the edit pipeline.
    record.phase = 'Closed';
    if (slotRef.current === record) slotRef.current = null;
    if (!edit) return;
    flushSync(() => { record.report(edit); });
  }, [canCommit, clearTimer, revoke]);

  useLayoutEffect(() => { live.current = settings; });
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      revoke(slotRef.current, true);
      cancel();
    };
  }, [cancel, revoke]);
  useLayoutEffect(() => () => {
    ownerRevRef.current += 1;
    revoke(slotRef.current, true);
  }, [revoke, settings.scope, settings.gestureScope, settings.enabled, settings.root, settings.surface]);
  useLayoutEffect(() => () => {
    splitRevRef.current += 1;
    if (slotRef.current?.kind === 'split') revoke(slotRef.current, true);
  }, [revoke, settings.generation]);
  useLayoutEffect(() => () => {
    rowRevRef.current += 1;
    if (slotRef.current?.kind === 'row') revoke(slotRef.current);
  }, [revoke, settings.rowGeneration]);
  useLayoutEffect(() => {
    const record = slotRef.current;
    if (!record || record.phase === 'Closed') return;
    if (!isCompatibleOwner(record) || !isCompatibleTarget(record) || (record.adapter !== null && !isCompatibleBaseline(record))) {
      revoke(record, true);
      return;
    }
    if (record.phase === 'Held') {
      record.adapter?.reconcile?.((element, property, value, previous) => {
        paintRecordLength(record, element, property, value, previous);
      });
    } else if (record.phase === 'Pending') {
      record.adapter?.reconcileRange?.();
    }
  });

  const begin = useCallback((event: PointerEvent, kind: GestureKind, source: HTMLElement | null) => {
    const initial = live.current;
    const root = initial.root.current;
    const box = initial.surface.current;
    const press = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      isPrimary: event.isPrimary,
      clientX: event.clientX,
      clientY: event.clientY,
      button: event.button ?? 0,
    };
    if (!mountedRef.current || !root || !box || !source || !initial.enabled || !canStartPointerPress(press, root)) return;
    if (!isNearestSource(source, root)) return;
    const expected = initial.committedSources.current.get(source);
    if (!expected || expected.kind !== kind) return;

    const ownerRev = ownerRevRef.current;
    const scope = initial.scope;
    const gestureScope = initial.gestureScope;
    const expectedSplitGen = initial.generation;
    const expectedSplitRev = splitRevRef.current;

    const occupant = slotRef.current;
    if (occupant) {
      if (occupant.phase !== 'Pending' || isTerminalEventDispatching(occupant.terminalEvent)) return;
      // Drain pending urgent React work before checking compatibility on the rapid-press path.
      flushSync(() => {});
      if (slotRef.current === occupant && occupant.phase === 'Pending') settle(occupant);
    }

    const current = live.current;
    if (
      slotRef.current !== null
      || !mountedRef.current
      || current.root.current !== root
      || current.surface.current !== box
      || !current.enabled
      || current.scope !== scope
      || current.gestureScope !== gestureScope
      || ownerRevRef.current !== ownerRev
      || !isNearestSource(source, root)
    ) return;
    if (kind === 'split' && (current.generation !== expectedSplitGen || splitRevRef.current !== expectedSplitRev)) return;

    const afterSettle = current.committedSources.current.get(source);
    if (!afterSettle || afterSettle.kind !== expected.kind || afterSettle.identity !== expected.identity) return;

    const record = createGestureRecord({
      kind,
      pointerId: press.pointerId,
      root,
      surface: box,
      source,
      descriptor: afterSettle,
      scope,
      gestureScope,
      generation: kind === 'split' ? current.generation : current.rowGeneration,
      ownerRev,
      revision: getRevision(kind),
      report: current.onEdit,
      reportInterrupted: current.onInterruptedResize,
    });
    slotRef.current = record;

    // Reserve Starting before focus so synchronous focus/blur listeners cannot steal or bypass ownership,
    // and never take pointer capture if focus invalidates the press.
    if (kind === 'row') {
      source.focus();
      if (
        slotRef.current !== record
        || record.phase !== 'Starting'
        || !isCompatibleOwner(record)
        || !isCompatibleTarget(record)
        || live.current.rowGeneration !== record.generation
        || rowRevRef.current !== record.revision
      ) {
        revoke(record);
        return;
      }
    }

    const postFocus = live.current;
    const resolved = postFocus.committedSources.current.get(source);
    if (!resolved || resolved.kind !== record.descriptor.kind || resolved.identity !== record.descriptor.identity) {
      revoke(record);
      return;
    }
    record.descriptor = resolved;

    const line = source.closest<HTMLElement>('[data-dock-split][data-dock-scrolls]');
    const adapter = resolved.kind === 'split'
      ? bindSplitGesture({
        root,
        source,
        descriptor: resolved,
        origin: press,
        dimensions: postFocus.size.current ?? root.getBoundingClientRect(),
        scrollbarHeight: line && root.contains(line) ? line.offsetHeight - line.clientHeight : undefined,
        geometry: postFocus.geometry,
        generation: postFocus.generation,
        revision: splitRevRef.current,
      })
      : postFocus.rows
        ? bindRowGesture({
          root,
          box,
          source,
          descriptor: resolved,
          origin: press,
          rows: postFocus.rows,
          generation: postFocus.rowGeneration,
          revision: rowRevRef.current,
          readLive: () => ({ rows: live.current.rows, readPx: live.current.readPx }),
        })
        : null;
    if (!adapter) {
      revoke(record);
      return;
    }
    record.adapter = adapter;
    record.generation = adapter.generation;
    record.revision = adapter.revision;

    const paintLength: PaintLength = (element, property, value, previous) => {
      paintRecordLength(record, element, property, value, previous);
    };
    const isHeld = () => slotRef.current === record && record.phase === 'Held';

    const started = start(press, {
      source,
      sourceAttributes: [],
      isSourceAvailable: () => isNearestSource(source, root)
        && live.current.committedSources.current.get(source)?.identity === record.descriptor.identity,
      immediate: true,
      coalesce: true,
      freshRelease: 'last',
      endOnContextMenu: adapter.endOnContextMenu,
      shield: root,
      previewMode: 'imperative',
      samePreview: Object.is,
      onStart: () => {
        if (slotRef.current !== record || record.phase !== 'Starting') return;
        record.ownsTransport = true;
        if (!isCompatibleOwner(record) || !isCompatibleTarget(record) || !isCompatibleBaseline(record)) {
          revoke(record);
          return;
        }
        record.phase = 'Held';
        freezePreview(record, adapter);
        const detach = adapter.onStart?.({ isActive: isHeld, paintLength });
        if (detach) record.detachAdapter = detach;
      },
      onMove: point => {
        if (isHeld()) adapter.onMove?.(point);
      },
      previewAt: point => {
        if (isHeld()) adapter.previewAt(point, paintLength);
        return point;
      },
      onDrop: () => undefined,
      onEnd: (reason, last, terminalEvent) => {
        if (slotRef.current !== record || record.phase !== 'Held') return;
        record.ownsTransport = false;
        if (!adapter.settleReasons.includes(reason)) {
          revoke(record);
          return;
        }
        record.stopAdapter();
        // Wait for any Scope or layout change from the same event before allowing the edit.
        if (reason !== 'release') adapter.previewAt(last, paintLength);
        record.proposal = adapter.captureProposal();
        record.terminalEvent = terminalEvent;
        record.phase = 'Pending';
        releaseCapture(record);
        record.timer = setTimeout(() => { settle(record); }, 0);
      },
    });
    if (!started) {
      revoke(record);
      return;
    }
    if (slotRef.current === record && (record.phase === 'Held' || record.phase === 'Pending')) {
      event.preventDefault();
    }
  }, [getRevision, isCompatibleBaseline, isCompatibleOwner, isCompatibleTarget, revoke, settle, start]);

  const pressSash = useCallback((event: PointerEvent, _boundary: DockBoundary) => {
    const target = event.target;
    const source = target instanceof Element ? target.closest<HTMLElement>('[data-dock-separator]') : null;
    begin(event, 'split', source);
  }, [begin]);

  const pressRow = useCallback((event: PointerEvent, _index: number) => {
    const target = event.target;
    const source = target instanceof Element ? target.closest<HTMLElement>('[data-dock-row-separator]') : null;
    begin(event, 'row', source);
  }, [begin]);

  return { pressSash, pressRow };
}
