import type { DragPoint } from '../workspace/usePointerDrag';
import { measuredPairBounds } from './displayModel';
import { dockTrackBoxes, measureDock, type dockGeometry } from './layoutGeometry';
import { attachSashProbe } from './sashProbe';
import {
  measureHeldBodies,
  writeRange,
  type BoundGestureAdapter,
  type Box,
  type PaintLength,
  type SplitSeparatorDescriptor,
} from './dockSashGesture';

export type SplitProposal = { tracks: number[] };

export function bindSplitGesture(params: {
  root: HTMLElement;
  source: HTMLElement;
  descriptor: SplitSeparatorDescriptor;
  origin: DragPoint;
  dimensions: Box;
  scrollbarHeight?: number;
  geometry: ReturnType<typeof dockGeometry>;
  generation: string;
  revision: number;
}): BoundGestureAdapter | null {
  const { root, source, descriptor, origin: originPoint, dimensions, scrollbarHeight, geometry, generation, revision } = params;
  const { boundary, address } = descriptor;
  const split = measureDock(geometry, dimensions, { scrollbarHeight }).splits.find(item =>
    item.path.length === boundary.path.length && item.path.every((index, at) => index === boundary.path[at]));
  const branch = source.parentElement;
  const first = split?.tracks[boundary.index];
  if (!split || !branch?.hasAttribute('data-dock-split') || first === undefined || split.tracks[boundary.index + 1] === undefined) {
    return null;
  }
  const vertical = boundary.dir === 'row';
  const coordinate = (pointer: DragPoint) => vertical ? pointer.clientX : pointer.clientY;
  const origin = coordinate(originPoint);
  const startTracks = [...split.tracks];
  const minimums = [...split.minimums];
  const held = measureHeldBodies(branch, root);
  let tracks = startTracks;
  let trackBoxes = dockTrackBoxes(tracks);
  const frames = [...branch.querySelectorAll<HTMLElement>(':scope > :is([data-dock-group], [data-dock-split])')];
  const separators = [...branch.querySelectorAll<HTMLElement>(':scope > [data-dock-sash-index]')].map(handle => ({
    handle, index: Number(handle.dataset.dockSashIndex),
  }));
  const position = vertical ? 'left' : 'top';
  const extent = vertical ? 'width' : 'height';

  const applyDelta = (delta: number, paintLength: PaintLength) => {
    const next = pushTracks(startTracks, minimums, boundary.index, delta);
    if (next.every((value, index) => tracks[index] === value)) return;
    const nextBoxes = dockTrackBoxes(next);
    // These lengths apply to the frames alone. A nested split's committed
    // percentages keep following its containing frame without inheriting a change.
    nextBoxes.forEach(({ offset, extent: trackExtent }, index) => {
      const before = trackBoxes[index];
      paintLength(frames[index], position, offset, before?.offset);
      // A track narrower than its share of the gap has no visible width. CSS clamps the settled length there, but drops a negative assignment.
      paintLength(frames[index], extent, Math.max(0, trackExtent), before && Math.max(0, before.extent));
    });
    for (const { handle, index } of separators) {
      const after = nextBoxes[index + 1];
      if (after) paintLength(handle, position, after.separator, trackBoxes[index + 1]?.separator);
      if (tracks[index] === next[index] && tracks[index + 1] === next[index + 1]) continue;
      const before = next[index] ?? 0;
      const pair = before + (next[index + 1] ?? 0);
      if (pair <= 0) continue;
      const { min, max, now } = measuredPairBounds(pair, Math.round(before / pair * 100), minimums[index] ?? 0, minimums[index + 1] ?? 0);
      writeRange(handle, String(min), String(max), String(now));
    }
    tracks = next;
    trackBoxes = nextBoxes;
  };

  return {
    kind: 'split',
    generation,
    revision,
    container: branch,
    frames,
    held,
    separators,
    holdBox: dimensions,
    endOnContextMenu: true,
    settleReasons: ['release', 'pointercancel', 'contextmenu'],
    previewAt: (point, paintLength) => {
      applyDelta(Math.round(coordinate(point) - origin), paintLength);
    },
    captureProposal: (): SplitProposal => ({ tracks: [...tracks] }),
    materializeEdit: proposal => {
      const { tracks: proposed } = proposal as SplitProposal;
      if (proposed.every((value, index) => startTracks[index] === value)) return null;
      return {
        kind: 'resize',
        path: address,
        px: [...proposed],
        index: boundary.index,
        limits: minimums.map(minimum => ({ minimum, maximum: Infinity })),
      };
    },
    onStart: ({ isActive, paintLength }) => attachSashProbe(root, (panelId, width) => {
      if (!isActive() || !vertical || !boundary.before.includes(panelId) || !Number.isFinite(width)) return;
      applyDelta(Math.round(width - first), paintLength);
    }),
  };
}

/** Consume the space on the shrinking side, nearest siblings first. */
export function pushTracks(start: number[], minimums: number[], index: number, delta: number) {
  const tracks = [...start];
  const step = delta < 0 ? -1 : 1;
  const growing = delta < 0 ? index + 1 : index;
  let remaining = Math.abs(delta);
  for (let at = growing + step; at >= 0 && at < tracks.length && remaining > 0; at += step) {
    const current = tracks[at] ?? 0;
    const available = Math.max(0, current - Math.max(1, minimums[at] ?? 0));
    const taken = Math.min(remaining, available);
    tracks[at] = current - taken;
    tracks[growing] = (tracks[growing] ?? 0) + taken;
    remaining -= taken;
  }
  return tracks;
}
