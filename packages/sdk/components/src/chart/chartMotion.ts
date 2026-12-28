import { prefersReducedMotion } from '@ap/ui';
import type { ECharts } from 'echarts/core';

type ZRender = ReturnType<ECharts['getZr']>;
type SceneElement = ReturnType<ZRender['storage']['getRoots']>[number];
type SceneNode = SceneElement & {
  childrenRef?(): SceneElement[];
  getDecalElement?(): SceneElement;
};

type Animation = ZRender['animation'];
type Clip = Parameters<Animation['addClip']>[0];

const MAX_COMPLETION_PASSES = 4;

function finishClip(animation: Animation, clip: Clip) {
  // Match zrender Animation.update so done callbacks also remove leaving marks.
  clip.onframe(1);
  try {
    clip.ondestroy();
  } finally {
    animation.removeClip(clip);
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

export function gatePaint(instance: ECharts, canPaint: () => boolean, afterPaint?: () => void) {
  const zr = instance.getZr?.();
  const painter = zr?.painter;
  const refresh = painter?.refresh;
  let sizing = false;
  let settling = false;
  let deferred = false;
  let supported = true;
  if (typeof refresh === 'function') {
    try {
      painter.refresh = function (...args) {
        // CanvasPainter.resize refreshes the old scene unconditionally after a size change.
        // ECharts will paint the current scene after it lays out the new model and size.
        if (sizing) return;
        if (!canPaint()) { deferred = true; return; }
        deferred = false;
        if (supported && (settling || prefersReducedMotion())) {
          try {
            completeAnimations(zr);
          } catch {
            // If a zrender release changes this private path, fall back to its ordinary paint.
            supported = false;
          }
        }
        refresh.apply(this, args);
        afterPaint?.();
      };
    } catch {
      // A painter that cannot be wrapped still draws with the engine's own animation policy.
    }
  }
  return {
    size(box: { width: number; height: number }) {
      sizing = true;
      try {
        zr?.resize?.(box);
      } finally {
        sizing = false;
      }
    },
    /** Runs `draw`, whose paints show the marks where they end and not on the way there. */
    settled(draw: () => void) {
      settling = true;
      try {
        draw();
        zr?.flush?.();
      } finally {
        settling = false;
      }
    },
    resume() {
      if (deferred) zr?.refresh?.();
    },
  };
}

export function refreshReducedPaint(instance: ECharts) {
  if (!instance.isDisposed?.() && prefersReducedMotion()) instance.getZr?.()?.refresh?.();
}

/**
 * Asks for the drawn text to be painted again where it stands, for a font that arrived after it was drawn. No option, layout, Brush or
 * zoom changes. The caller flushes: an export or a hover refresh before the next frame would drop the request and leave the old glyphs.
 */
export function redrawText(instance: ECharts) {
  for (const mark of instance.getZr?.()?.storage?.getDisplayList() ?? []) if (mark.type === 'tspan') mark.markRedraw();
}

/** Paints that text now, without render events. A paint that was already waiting keeps its own frame, where the engine applies its state first. */
export function repaintText(instance: ECharts) {
  const zr = instance.getZr?.();
  // zrender 6.1 has no public way to ask what is waiting, and painting now clears both requests.
  const { _needsRefresh: paint, _needsRefreshHover: hover } = (zr ?? {}) as unknown as { _needsRefresh?: boolean; _needsRefreshHover?: boolean };
  redrawText(instance);
  zr?.refreshImmediately?.(true);
  if (paint) zr?.refresh?.();
  if (hover) zr?.refreshHover?.();
}
