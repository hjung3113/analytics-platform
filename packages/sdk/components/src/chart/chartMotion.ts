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
        if (supported && prefersReducedMotion()) {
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
    resume() {
      if (deferred) zr?.refresh?.();
    },
  };
}

export function refreshReducedPaint(instance: ECharts) {
  if (!instance.isDisposed?.() && prefersReducedMotion()) instance.getZr?.()?.refresh?.();
}

/**
 * Paints the drawn text again where it stands, for a font that arrived after it was drawn. No option, layout, Brush or zoom changes.
 * It paints now: an export or a hover refresh before the next frame would drop the request and leave the old glyphs on screen.
 */
export function repaintText(instance: ECharts) {
  const zr = instance.getZr?.();
  for (const mark of zr?.storage?.getDisplayList() ?? []) if (mark.type === 'tspan') mark.markRedraw();
  zr?.flush?.();
}
