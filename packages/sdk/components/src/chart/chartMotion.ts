import { prefersReducedMotion } from '@ap/ui';
import { registerUpdateLifecycle } from 'echarts/core';
import type { ECharts, EChartsCoreOption, SetOptionOpts } from 'echarts/core';
import { isOptionObject } from './chartDrawing';

type ZRender = ReturnType<ECharts['getZr']>;
type SceneElement = ReturnType<ZRender['storage']['getRoots']>[number];
type SceneNode = SceneElement & {
  childrenRef?(): SceneElement[];
  getDecalElement?(): SceneElement;
};

type Animation = ZRender['animation'];
type Clip = Parameters<Animation['addClip']>[0];
type Engine = { __pendingUpdate?: object | null };
type Drawing = { kind: 'sync' } | { kind: 'lazy'; pending: object };
type DrawingState = { engine: Engine; drawing?: Drawing; previousClips?: Set<Clip> };

const MAX_COMPLETION_PASSES = 4;
const drawings = new WeakMap<ZRender, DrawingState>();
let lifecycleRegistered = false;

function finishClip(animation: Animation, clip: Clip) {
  // Match zrender Animation.update so done callbacks also remove leaving marks.
  clip.onframe(1);
  try {
    clip.ondestroy();
  } finally {
    animation.removeClip(clip);
  }
}

function listedClips(animation: Animation): Set<Clip> | undefined {
  const clips = new Set<Clip>();
  let clip = (animation as unknown as { _head?: Clip })._head;
  // A changed queue layout falls back to the engine's regular motion.
  if (!clip && !animation.isFinished()) return;
  while (clip && !clips.has(clip)) {
    clips.add(clip);
    clip = clip.next;
  }
  return clips;
}

function registerDrawingLifecycle() {
  if (lifecycleRegistered) return;
  lifecycleRegistered = true;
  registerUpdateLifecycle('coordsys:aftercreate', (model, api) => {
    const zr = api.getZr();
    const state = drawings.get(zr);
    if (!state) return;
    const { drawing } = state;
    state.drawing = undefined;
    state.previousClips = undefined;
    // ECharts applies deferred emphasis before this hook. Actions and resize supply their own payload.
    if (!drawing || model.getUpdatePayload() != null || prefersReducedMotion()) return;
    if (drawing.kind === 'lazy' && drawing.pending !== state.engine.__pendingUpdate) return;
    try {
      state.previousClips = listedClips(zr.animation);
    } catch {
      // A changed zrender queue can still be rendered by the engine.
    }
  });
  registerUpdateLifecycle('afterupdate', (model, api) => {
    const zr = api.getZr();
    const state = drawings.get(zr);
    const previous = state?.previousClips;
    if (!state || !previous) return;
    state.previousClips = undefined;
    if (model.getUpdatePayload() != null) return;
    try {
      for (let pass = 0; pass < MAX_COMPLETION_PASSES; pass++) {
        const clips = listedClips(zr.animation);
        if (!clips) break;
        const added = [...clips].filter(clip => !previous.has(clip));
        if (added.length === 0) break;
        for (const clip of added) {
          if (clip.animation === zr.animation) finishClip(zr.animation, clip);
        }
      }
    } catch {
      // Leave the normal engine draw available if its private clip path changes.
    }
  });
}

function enablesDrawingMotion(value: Record<string, unknown>) {
  const usesDuration = (duration: unknown) => typeof duration === 'function' || (typeof duration === 'number' && duration > 0);
  const transition = value.universalTransition;
  return value.animation === true || usesDuration(value.animationDuration) || usesDuration(value.animationDurationUpdate)
    || transition === true || (isOptionObject(transition) && transition.enabled === true);
}

function declaresDrawingMotion(value: unknown): boolean {
  if (!isOptionObject(value)) return false;
  const series = Array.isArray(value.series) ? value.series : [value.series];
  return enablesDrawingMotion(value)
    || series.some(entry => isOptionObject(entry) && enablesDrawingMotion(entry))
    || declaresDrawingMotion(value.baseOption)
    || (Array.isArray(value.media) && value.media.some(entry => isOptionObject(entry) && declaresDrawingMotion(entry.option)))
    || (Array.isArray(value.options) && value.options.some(declaresDrawingMotion));
}

export function setDrawingOption(instance: ECharts, option: EChartsCoreOption, mode: SetOptionOpts) {
  const state = drawings.get(instance.getZr?.());
  if (!state) return instance.setOption(option, mode);
  state.drawing = undefined;
  state.previousClips = undefined;
  if (declaresDrawingMotion(option)) return instance.setOption(option, mode);

  if (mode.lazyUpdate) {
    instance.setOption(option, mode);
    const pending = state.engine.__pendingUpdate;
    if (pending) state.drawing = { kind: 'lazy', pending };
    return;
  }

  state.drawing = { kind: 'sync' };
  try {
    instance.setOption(option, mode);
  } finally {
    state.drawing = undefined;
    state.previousClips = undefined;
  }
}

function completeAnimations({ storage, animation }: ZRender) {
  for (let pass = 0; pass < MAX_COMPLETION_PASSES && !animation.isFinished(); pass++) {
    const visited = new Set<SceneElement>();
    function visit(element: SceneNode | null | undefined) {
      if (!element || visited.has(element)) return;
      visited.add(element);
      const children = element.childrenRef?.();
      if (children) for (const child of children) visit(child);
      visit(element.getDecalElement?.());
      visit(element.getTextContent());
      visit(element.getTextGuideLine());
      visit(element.getClipPath());
    }
    for (const root of storage.getRoots()) visit(root);

    for (const element of visited) {
      for (const animator of element.animators.slice()) {
        const clip = animator.getClip();
        if (!clip) continue;
        finishClip(animation, clip);
      }
    }
  }
}

export function gatePaint(instance: ECharts) {
  const zr = instance.getZr?.();
  const painter = zr?.painter;
  const refresh = painter?.refresh;
  if (typeof refresh !== 'function') return;

  if (typeof zr.animation?.addClip === 'function') {
    registerDrawingLifecycle();
    drawings.set(zr, { engine: instance as unknown as Engine });
  }

  let supported = true;
  try {
    painter.refresh = function (...args) {
      if (supported && prefersReducedMotion()) {
        try {
          completeAnimations(zr);
        } catch {
          // If a zrender release changes this private path, fall back to its ordinary paint.
          supported = false;
        }
      }
      return refresh.apply(this, args);
    };
  } catch {
    // A painter that cannot be wrapped still draws with the engine's own animation policy.
  }
}

export function refreshReducedPaint(instance: ECharts) {
  if (!instance.isDisposed?.() && prefersReducedMotion()) instance.getZr?.()?.refresh?.();
}
