import { useLayoutEffect, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { prefersReducedMotion, subscribeMotion } from '@ap/ui';
import { usePointerDrag, type DragPoint } from '../workspace/usePointerDrag';
import type { DockDrop } from './dockTypes';
import type { FreeGroup } from './engine/tree';
import { boxOf, DOCK_MOVE_POSITIONS, DOCK_MOVE_TAB as TAB, groupAt, landingCaption, movableDockTab, moveTarget, offsetFrom, pointerPoint, type GroupBox, type MoveBox, type MoveEdit, type Point } from './dockMoveGeometry';

const LIFT_OPACITY = 0.8;
const LIFT_LAYER = 22;
const NEIGHBOR_MS = 220;
const SETTLE_MS = 440;
const SPRING_RATE = Math.sqrt(430);
const SETTLE_SAMPLES = 28;
const STILL = { x: 0, y: 0 };
const FULL = { right: 0, bottom: 0 };

type Crop = typeof FULL;
type Pose = { offset: Point; crop: Crop };
type NeighborPose = Pose & { box: MoveBox };
type Effect = { animations: Animation[]; from: NeighborPose; to: NeighborPose; backing?: HTMLElement };
type Surface = GroupBox & { frame: HTMLElement; body: HTMLElement | null; slot: HTMLElement | null; active: string };
export type DockMovePress = (event: PointerEvent, beforeMeasure?: (event: PointerEvent) => void) => boolean;
type Placement = { group: FreeGroup; box: MoveBox };
type Preview = { key: string; edit: MoveEdit; position: DockDrop['position']; places: readonly Placement[]; landing: MoveBox };
type Visual = { frame: MoveBox; body?: MoveBox };
type Options = {
  root: RefObject<HTMLElement | null>;
  generation: unknown;
  gridGeneration: unknown;
  project?: (edit: MoveEdit) => readonly Placement[] | null;
  judge?: (drop: DockDrop) => boolean;
  label: (position: DockDrop['position'], id: string) => string;
  captionText?: string;
  title: (id: string) => string;
  onDrop: (edit: MoveEdit) => void;
  onSettled?: () => void;
};

const REST: Pose = { offset: STILL, crop: FULL };
const translate = ({ x, y }: Point) => `translate(${x}px, ${y}px)`;
const add = (point: Point, offset: Point): Point => ({ x: point.x + offset.x, y: point.y + offset.y });
const cropTo = (from: MoveBox, to: MoveBox): Crop => ({
  right: Math.max(0, from.width - to.width),
  bottom: Math.max(0, from.height - to.height),
});

function owned(root: HTMLElement, selector: string) {
  return [...root.querySelectorAll<HTMLElement>(selector)].filter(element => element.closest('[data-dock-layout]') === root);
}

function surfacesOf(root: HTMLElement): Surface[] {
  const bodies = new Map(owned(root, '[data-dock-panel][data-dock-visible="true"]').map(element =>
    [element.dataset.dockPanel, element.closest<HTMLElement>('.dv-render-overlay')]));
  return owned(root, '.dv-groupview:not([data-dock-floating])').flatMap(frame => {
    const header = frame.querySelector<HTMLElement>(':scope > .dv-tabs-and-actions-container');
    const active = header?.querySelector<HTMLElement>(`${TAB}[aria-selected="true"]`)?.dataset.tabPanelId;
    if (!header || !active) return [];
    return [{
      frame, active, box: boxOf(frame), header: boxOf(header),
      body: bodies.get(active) ?? null,
      slot: frame.querySelector<HTMLElement>(':scope > .dv-content-container'),
      tabs: [...header.querySelectorAll<HTMLElement>(TAB)].flatMap(tab => {
        const id = tab.dataset.tabPanelId;
        return id === undefined ? [] : [{ id, box: boxOf(tab) }];
      }),
      locked: frame.classList.contains('dv-locked-groupview'),
    }];
  });
}

function decoration(root: HTMLElement, attribute: string, text?: string) {
  const element = root.ownerDocument.createElement('div');
  element.inert = true;
  element.setAttribute('aria-hidden', 'true');
  element.setAttribute(attribute, '');
  if (text) element.textContent = text;
  root.append(element);
  return element;
}

function position(element: HTMLElement, box: MoveBox, origin: Point) {
  const { x, y } = offsetFrom(box, origin);
  Object.assign(element.style, { left: `${x}px`, top: `${y}px`, width: `${box.width}px`, height: `${box.height}px` });
}

const clipPath = (crop: Crop) => `inset(0 ${crop.right}px ${crop.bottom}px 0 round var(--radius-xl))`;
const keyframe = ({ offset, crop }: Pose): Keyframe => ({ transform: translate(offset), clipPath: clipPath(crop) });

function holdStyle(element: HTMLElement, key: Keyframe) {
  const animation = element.animate([key, key], { duration: 1, fill: 'both' });
  animation.pause();
  animation.currentTime = 0;
  return animation;
}

function poseFrames(surface: Surface, poses: Pose[], lifted: boolean) {
  return [surface.frame, surface.body, surface.slot].flatMap((element) => {
    if (!element) return [];
    const frames = poses.map(pose => {
      // Dockview reads this empty slot to position its independently retained body.
      if (element === surface.slot) return { transform: translate(offsetFrom(STILL, pose.offset)) };
      return { ...keyframe(pose), ...(lifted && { opacity: LIFT_OPACITY, zIndex: LIFT_LAYER }) };
    });
    return [{ element, frames }];
  });
}

function visualPose(effect: Effect): NeighborPose {
  const { animations, from, to } = effect;
  const t = animations[0]?.effect?.getComputedTiming().progress ?? 0;
  const mix = (start: number, end: number) => start + (end - start) * t;
  return { offset: { x: mix(from.offset.x, to.offset.x), y: mix(from.offset.y, to.offset.y) },
    crop: { right: mix(from.crop.right, to.crop.right), bottom: mix(from.crop.bottom, to.crop.bottom) },
    box: { x: mix(from.box.x, to.box.x), y: mix(from.box.y, to.box.y),
      width: mix(from.box.width, to.box.width), height: mix(from.box.height, to.box.height) } };
}

function spring(progress: number, displacement: number, velocity: number) {
  if (progress === 1 || displacement === 0) return 0;
  const seconds = progress * SETTLE_MS / 1000;
  // Keep the initial velocity when the critically damped solution stays on the approach side.
  const slope = velocity + SPRING_RATE * displacement;
  const offset = (displacement + slope * seconds) * Math.exp(-SPRING_RATE * seconds);
  return Math.sign(offset) === Math.sign(displacement) ? offset : 0;
}

function settle(element: HTMLElement, from: MoveBox, to: MoveBox, velocity: Point, { opacity, slot }: { opacity?: [number, number]; slot?: HTMLElement | null } = {}) {
  const delta = offsetFrom(from, to);
  const crop = cropTo(to, from);
  if (Math.hypot(delta.x, delta.y, crop.right, crop.bottom) < 0.5 && !opacity) return [];
  const frames = Array.from({ length: SETTLE_SAMPLES }, (_, index) => {
    const t = index / (SETTLE_SAMPLES - 1);
    return {
      ...keyframe({ offset: { x: spring(t, delta.x, velocity.x), y: spring(t, delta.y, velocity.y) },
        crop: { right: crop.right * (1 - t), bottom: crop.bottom * (1 - t) } }),
      ...(opacity && { opacity: opacity[0] + (opacity[1] - opacity[0]) * t, zIndex: LIFT_LAYER }),
    };
  });
  const options = { duration: SETTLE_MS };
  const animation = element.animate(frames, options);
  if (!slot) return [animation];
  const anchor = slot.animate(frames.map((_, index) => {
    const t = index / (SETTLE_SAMPLES - 1);
    return { transform: translate({ x: -spring(t, delta.x, velocity.x), y: -spring(t, delta.y, velocity.y) }) };
  }), options);
  return [animation, anchor];
}

function withCrop(box: MoveBox, crop: Crop) {
  return { ...box, width: box.width - crop.right, height: box.height - crop.bottom };
}

function samePreview(a: Preview | null, b: Preview | null) {
  if (!a || !b) return a === b;
  return a.key === b.key && JSON.stringify(a.places) === JSON.stringify(b.places);
}

function sameTabGeometry(surface: Surface) {
  const header = surface.frame.querySelector<HTMLElement>(':scope > .dv-tabs-and-actions-container');
  if (!header) return false;
  const frame = boxOf(surface.frame);
  // The held animation translates the whole frame. Compare header and tab boxes relative to it.
  const sameBox = (element: HTMLElement, initial: MoveBox) => {
    const current = boxOf(element);
    const before = offsetFrom(initial, surface.box);
    const after = offsetFrom(current, frame);
    const layoutPrecision = 1 / 64;
    return Math.abs(current.width - initial.width) <= layoutPrecision
      && Math.abs(current.height - initial.height) <= layoutPrecision
      && Math.abs(after.x - before.x) <= layoutPrecision && Math.abs(after.y - before.y) <= layoutPrecision;
  };
  const tabs = [...header.querySelectorAll<HTMLElement>(TAB)];
  return sameBox(header, surface.header) && tabs.length === surface.tabs.length
    && surface.tabs.every(({ id, box }, index) => tabs[index]?.dataset.tabPanelId === id && sameBox(tabs[index], box));
}

export function useDockMove(options: Options) {
  const live = useRef(options);
  const clearHeld = useRef<(() => void) | null>(null);
  const clearSettle = useRef<(() => void) | null>(null);
  const { start, cancel, clearStatus, status } = usePointerDrag<Preview, never>();
  useLayoutEffect(() => { live.current = options; });
  useLayoutEffect(() => {
    cancel();
    clearStatus();
    clearSettle.current?.();
  }, [options.generation, cancel, clearStatus]);
  useLayoutEffect(() => {
    const root = options.root.current;
    const fonts = root?.ownerDocument.fonts;
    if (!root || !fonts || !options.captionText) return;
    const style = getComputedStyle(root);
    const size = style.getPropertyValue('--text-sm').trim() || style.fontSize;
    // Avoid loading a new language subset while charts are tracking the gesture.
    void fonts.load(`600 ${size} ${style.fontFamily}`, options.captionText).catch(() => {
      // The caption uses the existing fallback font if the requested face is unavailable.
    });
  }, [options.root, options.captionText]);
  useLayoutEffect(() => {
    const end = () => {
      cancel();
      clearHeld.current?.();
      clearSettle.current?.();
    };
    const unsubscribe = subscribeMotion(() => { if (prefersReducedMotion()) end(); });
    return () => { unsubscribe(); end(); };
  }, [cancel]);

  const press: DockMovePress = (event, beforeMeasure) => {
    const initial = live.current;
    const root = initial.root.current;
    if (!initial.project || !root || event.button !== 0 || event.isPrimary === false) return false;
    const id = movableDockTab(event.target, root)?.dataset.tabPanelId;
    if (!id) return false;
    beforeMeasure?.(event);
    const setup = live.current;
    if (!setup.project || setup.root.current !== root) return false;
    if (setup.gridGeneration !== initial.gridGeneration) return false;
    // Activation or peek dismissal can replace the pressed node before the gesture starts.
    const tab = owned(root, TAB).find(candidate => candidate.dataset.tabPanelId === id && movableDockTab(candidate, root));
    const grid = owned(root, '.dv-grid-view')[0];
    const win = tab?.ownerDocument.defaultView;
    if (!tab || !grid || !win) return false;

    clearSettle.current?.();
    const groups = surfacesOf(root);
    const source = groups.find(group => group.tabs.some(tab => tab.id === id));
    if (!source || source.locked) return false;
    const geometry = { bounds: boxOf(grid), groups, floating: owned(root, '[data-dock-floating]').map(boxOf) };
    const origin = boxOf(root);
    const dockview = grid.closest<HTMLElement>('.dv-dockview');
    const dockviewBox = dockview && boxOf(dockview);
    const liftedPanel = source.tabs.length === 1;
    const pickupBox = liftedPanel ? source.box : boxOf(tab);
    const down = pointerPoint(event);
    const animated = !prefersReducedMotion() && typeof tab.animate === 'function';
    const viewport = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
    const labels = DOCK_MOVE_POSITIONS.map(side => {
      const label = root.ownerDocument.createElement('span');
      label.className = 'text-sm break-keep';
      label.textContent = setup.label(side, id);
      return { side, label };
    });
    const ruler = decoration(root, 'data-dock-landing');
    ruler.setAttribute('data-dock-caption-ruler', '');
    ruler.append(...labels.map(({ label }) => label));
    const captions = new Map(labels.map(({ side, label }) => [side, { label, size: boxOf(label) }]));
    ruler.remove();

    let over: Preview | null = null;
    let displayed: Preview | null = null;
    let cache: { key: string; preview: Preview | null } | undefined;
    let area: HTMLElement | undefined;
    let ghost: HTMLElement | undefined;
    let flight: Animation[] = [];
    let pickupStyle: Animation[] = [];
    let pickupClip = FULL;
    let raised = false;
    const neighbors = new Map<Surface, Effect>();
    let cursor = down;
    let speed = STILL;
    let sampledAt = performance.now();
    let frame: number | undefined;
    let committed = false;
    const available = () => tab.isConnected && root.isConnected && !tab.closest('.dv-locked-groupview')
      && live.current.generation === setup.generation;
    const absolute = (box: MoveBox): MoveBox => ({ ...box, ...add(box, geometry.bounds) });
    // Taking an active tab out of a group moves the tab. The surviving group follows the tabs that stay in it.
    const groupAnchor = (group: Surface) => group === source && !liftedPanel
      ? group.tabs.find(tab => tab.id !== id)?.id : group.active;

    const resolve = (at: Point, fresh: boolean): Preview | null => {
      const target = moveTarget(at, geometry, id, live.current.judge);
      if (!target) return null;
      const key = JSON.stringify(target.edit);
      if (!fresh && cache?.key === key) return cache.preview;
      const places = live.current.project?.(target.edit);
      const group = places?.find(({ group }) => group.panels.includes(id));
      const preview = places && group ? { ...target, key, places, landing: absolute(group.box) } : null;
      cache = { key, preview };
      return preview;
    };

    function clear() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      area?.remove();
      ghost?.remove();
      neighbors.forEach(({ animations, backing }) => {
        animations.forEach(animation => animation.cancel());
        backing?.remove();
      });
      neighbors.clear();
      flight.forEach(animation => animation.cancel());
      pickupStyle.forEach(animation => animation.cancel());
      flight = [];
      pickupStyle = [];
      root?.removeAttribute('data-dock-gesturing');
      if (clearHeld.current === clear) clearHeld.current = null;
    }

    function previewNeighbors(next: Preview | null) {
      for (const group of groups) {
        if (group === source && liftedPanel) continue;
        const anchor = groupAnchor(group);
        const projected = anchor === undefined ? undefined : next?.places.find(place => place.group.panels.includes(anchor));
        const box = projected ? absolute(projected.box) : group.box;
        const rest = { ...REST, box: group.box };
        const pose = { box, offset: offsetFrom(box, group.box), crop: cropTo(group.box, box) };
        const previous = neighbors.get(group);
        const prior = previous?.to.box ?? group.box;
        if (box.x === prior.x && box.y === prior.y && box.width === prior.width && box.height === prior.height) continue;
        const from = previous ? visualPose(previous) : rest;
        previous?.animations.forEach(animation => animation.cancel());
        const timing = { duration: NEIGHBOR_MS, easing: 'ease-out', fill: 'both' } as const;
        const animations = poseFrames(group, [from, pose], false).map(({ element, frames }) =>
          element.animate(frames, timing));
        let backing = previous?.backing;
        const extent = { ...group.box, width: Math.max(from.box.width, box.width), height: Math.max(from.box.height, box.height) };
        if (dockview && dockviewBox && (extent.width > group.box.width || extent.height > group.box.height)) {
          if (!backing) {
            backing = decoration(dockview, 'data-dock-neighbor');
            dockview.prepend(backing);
          }
          position(backing, extent, dockviewBox);
          animations.push(backing.animate([from, pose].map(item =>
            keyframe({ offset: item.offset, crop: cropTo(extent, item.box) })), timing));
        } else {
          backing?.remove();
          backing = undefined;
        }
        neighbors.set(group, { animations, from, to: pose, backing });
      }
    }

    const paint = () => {
      frame = undefined;
      const caption = over && captions.get(over.position);
      if (displayed !== over) {
        displayed = over;
        area?.remove();
        area = undefined;
        if (over) {
          area = decoration(root, 'data-dock-landing');
          position(area, over.landing, origin);
          if (caption) area.append(caption.label);
        }
        if (animated) previewNeighbors(over);
      }
      if (!animated) return;

      if (!raised) {
        root.setAttribute('data-dock-gesturing', 'held');
        raised = true;
      }
      const offset = offsetFrom(cursor, down);
      const crop = liftedPanel && over ? cropTo(pickupBox, over.landing) : FULL;
      if (over && caption) {
        const pickup = withCrop({ ...pickupBox, ...add(pickupBox, offset) }, crop);
        const { label, size } = caption;
        const point = landingCaption(over.landing, pickup, viewport, size);
        const center = { x: over.landing.x + (over.landing.width - size.width) / 2,
          y: over.landing.y + (over.landing.height - size.height) / 2 };
        const style = label.style;
        const transform = translate(offsetFrom(point, center));
        if (style.transform !== transform) style.transform = transform;
      }
      if (!liftedPanel && !ghost) {
        ghost = decoration(root, 'data-dock-lifted-tab', setup.title(id));
        ghost.className = 'text-sm break-keep';
        position(ghost, pickupBox, origin);
      }
      const { slot } = source;
      const surfaces = ghost ? [ghost] : [source.frame, source.body];
      if (!pickupStyle.length || pickupClip.right !== crop.right || pickupClip.bottom !== crop.bottom) {
        pickupStyle.forEach(animation => animation.cancel());
        pickupStyle = surfaces.flatMap(element => element
          ? [holdStyle(element, { opacity: LIFT_OPACITY, zIndex: LIFT_LAYER, clipPath: clipPath(crop) })] : []);
        pickupClip = crop;
      }
      for (const [index, element] of [...surfaces, slot].entries()) {
        if (!element || (ghost && element === slot)) continue;
        const movement = element === slot ? offsetFrom(STILL, offset) : offset;
        const key = { transform: translate(movement) };
        const existing = flight[index];
        const effect = existing?.effect;
        if (effect && 'setKeyframes' in effect && typeof effect.setKeyframes === 'function') effect.setKeyframes([key, key]);
        else {
          existing?.cancel();
          flight[index] = holdStyle(element, key);
        }
      }
    };

    function visualBoxes(pickup: Crop): Map<string, Visual> {
      return new Map<string, Visual>(groups.flatMap(group => {
        const anchor = groupAnchor(group);
        if (anchor === undefined) return [];
        const neighbor = neighbors.get(group);
        const { crop } = neighbor ? visualPose(neighbor) : REST;
        const clip = group === source && liftedPanel ? pickup : crop;
        return [[anchor, { frame: withCrop(boxOf(group.frame), clip),
          body: group.body ? withCrop(boxOf(group.body), clip) : undefined }]];
      }));
    }

    function transition(boxes: Map<string, Visual>, pickup: { box: MoveBox; ghost: HTMLElement } | undefined, velocity: Point, { afterDrop }: { afterDrop: boolean }) {
      if (!root?.isConnected) { pickup?.ghost.remove(); return; }
      const after = surfacesOf(root).flatMap(group => {
        const before = boxes.get(group.active) ?? group.tabs.map(tab => boxes.get(tab.id)).find(Boolean);
        return before ? [{ group, before }] : [];
      });
      let animations: Animation[] = [];
      let nextFrame: number | undefined;
      root.setAttribute('data-dock-gesturing', 'settling');
      const finish = () => {
        if (clearSettle.current !== finish) return;
        clearSettle.current = null;
        if (nextFrame !== undefined) cancelAnimationFrame(nextFrame);
        animations.forEach(animation => animation.cancel());
        pickup?.ghost.remove();
        root.removeAttribute('data-dock-gesturing');
        if (root.isConnected) live.current.onSettled?.();
      };
      clearSettle.current = finish;

      function play() {
        if (clearSettle.current !== finish) return;
        animations.forEach(animation => animation.cancel());
        animations = after.flatMap(({ group, before }) => {
          const lifted = liftedPanel && group.active === id;
          const speed = lifted ? velocity : STILL;
          const opacity: [number, number] | undefined = lifted ? [LIFT_OPACITY, 1] : undefined;
          const frame = settle(group.frame, before.frame, group.box, speed, { opacity, slot: group.slot });
          const body = group.body && before.body ? settle(group.body, before.body, boxOf(group.body), speed, { opacity }) : [];
          return [...frame, ...body];
        });
        if (pickup && root) {
          const target = owned(root, TAB).find(tab => tab.dataset.tabPanelId === id);
          if (target) {
            const to = boxOf(target);
            position(pickup.ghost, to, origin);
            animations.push(...settle(pickup.ghost, pickup.box, to, velocity, { opacity: [LIFT_OPACITY, 0] }));
          } else pickup.ghost.remove();
        }
        if (animations.length) void Promise.allSettled(animations.map(animation => animation.finished)).then(finish);
        else finish();
      }

      if (!afterDrop) {
        play();
        return;
      }

      // Dockview assigns retained overlay coordinates on the next frame. Pin the new frame and
      // the still-positioned body to their release coordinates until that write has run.
      animations = after.flatMap(({ group, before }) => {
        const lifted = liftedPanel && group.active === id;
        const frame = { offset: offsetFrom(before.frame, group.box), crop: cropTo(group.box, before.frame) };
        return poseFrames(group, [frame], lifted).flatMap(({ element, frames: [first] }) => {
          if (!first) return [];
          let held = first;
          if (element === group.body && before.body) {
            const box = boxOf(element);
            held = { ...held, ...keyframe({ offset: offsetFrom(before.body, box), crop: cropTo(box, before.body) }) };
          }
          return [holdStyle(element, held)];
        });
      });
      if (pickup) position(pickup.ghost, pickup.box, origin);
      nextFrame = requestAnimationFrame(play);
    }

    const began = start(event, {
      source: tab,
      isSourceAvailable: available,
      sourceAttributes: ['class'],
      previewMode: 'imperative',
      geometry() {
        const changed = () => cancel();
        const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
          const size = boxOf(root);
          if (size.width !== origin.width || size.height !== origin.height) cancel();
        });
        observer?.observe(root);
        win.addEventListener('resize', changed);
        win.addEventListener('scroll', changed, true);
        return { stop() { observer?.disconnect(); win.removeEventListener('resize', changed); win.removeEventListener('scroll', changed, true); } };
      },
      previewAt(point: DragPoint) {
        const next = pointerPoint(point);
        const now = performance.now();
        if (next.x !== cursor.x || next.y !== cursor.y) {
          const elapsed = Math.max(1, now - sampledAt);
          const delta = offsetFrom(next, cursor);
          const boundedSpeed = (px: number) => Math.min(1800, Math.max(-1800, px * 1000 / elapsed));
          speed = { x: boundedSpeed(delta.x), y: boundedSpeed(delta.y) };
          cursor = next;
          sampledAt = now;
        }
        over = resolve(cursor, false);
        frame ??= requestAnimationFrame(paint);
        return over;
      },
      samePreview,
      sameDrop(rendered) {
        const judged = resolve(cursor, true);
        if (!displayed && !rendered && !judged) return true;
        const bounds = boxOf(grid);
        const initial = geometry.bounds;
        const recipient = groupAt(cursor, groups);
        return bounds.x === initial.x && bounds.y === initial.y && bounds.width === initial.width && bounds.height === initial.height
          && (!recipient || sameTabGeometry(recipient))
          && samePreview(displayed, rendered) && samePreview(displayed, judged);
      },
      onDrop(preview) {
        committed = true;
        const pickupCrop = liftedPanel ? cropTo(pickupBox, preview.landing) : FULL;
        const boxes = animated ? visualBoxes(pickupCrop) : null;
        const tabPickup = ghost && { ghost, box: boxOf(ghost) };
        ghost = undefined;
        const velocity = performance.now() - sampledAt > 80 ? STILL : speed;
        clear();
        // Reconcile before animating: the live chart observes the committed size at release.
        flushSync(() => live.current.onDrop(preview.edit));
        if (boxes) transition(boxes, tabPickup, velocity, { afterDrop: true });
        return undefined;
      },
      onEnd() {
        if (committed) return;
        const canReturn = animated && available() && root.getAttribute('data-dock-gesturing') === 'held';
        const crop = liftedPanel && displayed ? cropTo(pickupBox, displayed.landing) : FULL;
        const boxes = canReturn ? visualBoxes(crop) : null;
        const tabPickup = canReturn && ghost ? { ghost, box: boxOf(ghost) } : undefined;
        if (tabPickup) ghost = undefined;
        clear();
        if (boxes) transition(boxes, tabPickup, STILL, { afterDrop: false });
        if (available()) tab.focus({ preventScroll: true });
      },
    });
    if (began) clearHeld.current = clear;
    return began;
  }

  return { press, status };
}
