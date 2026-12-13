// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDockMove } from '../useDockMove';
import type { FreeGroup } from '../engine/tree';

const { motion } = vi.hoisted(() => ({ motion: { reduced: false } }));
vi.mock('@ap/ui', () => ({ prefersReducedMotion: () => motion.reduced, subscribeMotion: () => () => {} }));

const group = (id: string): FreeGroup => ({ type: 'group', panels: [id], active: id });
const box = (x: number, width: number) => ({ x, y: 0, width, height: 400 });
const placement = [{ group: group('b'), box: box(0, 296) }, { group: group('a'), box: box(304, 296) }];
const selector = '[data-dock-landing]';
let frames: Map<number, FrameRequestCallback>;
let root: HTMLElement;

beforeEach(() => {
  motion.reduced = false;
  frames = new Map();
  let frame = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++frame, callback); return frame; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  root = document.body.appendChild(document.createElement('div'));
  root.dataset.dockLayout = '';
  root.innerHTML = `<div class="ap-dock"><div class="dv-grid-view">${['a', 'b'].map(id => `
    <div class="dv-groupview"><div class="dv-tabs-and-actions-container"><div role="tab" tabindex="0"
      aria-selected="true" data-tab-panel-id="${id}">${id}</div></div><div class="dv-content-container"></div></div>`).join('')}
    </div></div>`;
  function bounds(element: Element, x: number, y: number, width: number, height: number) {
    element.getBoundingClientRect = () => DOMRect.fromRect({ x, y, width, height });
  }
  bounds(root, 0, 0, 600, 400);
  bounds(root.querySelector('.dv-grid-view')!, 0, 0, 600, 400);
  root.querySelectorAll('.dv-groupview').forEach((frame, index) => {
    const left = index * 304;
    bounds(frame, left, 0, 296, 400);
    bounds(frame.querySelector('.dv-tabs-and-actions-container')!, left, 0, 296, 36);
    bounds(frame.querySelector('[role=tab]')!, left, 0, 120, 36);
  });
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: vi.fn(() => ({
    cancel: vi.fn(), finished: new Promise(() => {}),
    pause: vi.fn(), effect: { setKeyframes: vi.fn(), getComputedTiming: () => ({ progress: 0.5 }) },
  })) });
});

afterEach(() => {
  root.remove();
  Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  vi.unstubAllGlobals();
});

function pointer(type: string, clientX: number, clientY: number) {
  const event = new MouseEvent(type, { button: 0, clientX, clientY, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  Object.defineProperty(event, 'isPrimary', { value: true });
  return event as PointerEvent;
}

function setup({ allowed = true } = {}) {
  const onDrop = vi.fn();
  const project = vi.fn(() => placement);
  const common = { root: { current: root }, project, onDrop, judge: () => allowed, title: (id: string) => id,
    label: (_side: string, id: string) => `${id} · Right` };
  const { result, rerender, unmount } = renderHook(({ generation }) => useDockMove({ ...common, generation }),
    { initialProps: { generation: 0 } });
  const source = root.querySelector<HTMLElement>('[role=tab]')!;
  function move() {
    act(() => {
      const down = pointer('pointerdown', 60, 18);
      source.addEventListener('pointerdown', () => result.current.press(down), { once: true });
      source.dispatchEvent(down);
      window.dispatchEvent(pointer('pointermove', 590, 210));
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(callback => callback(0));
    });
  }
  return { onDrop, project, source, move, rerender, unmount };
}

describe('fit workspace pointer move', () => {
  it('T4 previews without sending edits or persisting, then commits the displayed edit once', () => {
    const write = vi.spyOn(Storage.prototype, 'setItem');
    const { move, onDrop, project } = setup();
    move();
    expect(root.querySelector(selector)?.textContent).toBe('a · Right');
    expect(project).toHaveBeenCalledWith({ kind: 'drop', panels: ['a'], whole: false, target: { root: 'right' } });
    expect(onDrop).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    act(() => window.dispatchEvent(pointer('pointerup', 590, 210)));
    expect(onDrop).toHaveBeenCalledTimes(1);
    write.mockRestore();
  });

  it.each(['Escape', 'pointercancel', 'blur', 'removed', 'generation', 'refused', 'changed'])(
    'T5 ends a %s move without committing', async reason => {
      const { move, source, onDrop, rerender, project, unmount } = setup({ allowed: reason !== 'refused' });
      move();
      if (reason !== 'refused') expect(root.querySelector(selector)).not.toBeNull();
      else expect(root.querySelector(selector)).toBeNull();
      await act(async () => {
        switch (reason) {
          case 'Escape': {
            const key = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
            window.dispatchEvent(key);
            expect(key.defaultPrevented).toBe(true);
            expect(document.activeElement).toBe(source);
            break;
          }
          case 'pointercancel': window.dispatchEvent(pointer('pointercancel', 590, 210)); break;
          case 'blur': window.dispatchEvent(new Event('blur')); break;
          case 'removed': source.remove(); break;
          case 'generation': rerender({ generation: 1 }); break;
          case 'changed': project.mockReturnValue([]); break;
        }
      });
      act(() => window.dispatchEvent(pointer('pointerup', 590, 210)));
      expect(onDrop).not.toHaveBeenCalled();
      expect(root.querySelector(selector)).toBeNull();
      unmount();
    },
  );

  it('T9 holds the same named landing and commits without creating animations in reduced motion', () => {
    motion.reduced = true;
    const { move, onDrop } = setup();
    move();
    expect(root.querySelector<HTMLElement>(selector)?.style.left).toBe('304px');
    expect(root.querySelector(selector)?.textContent).toBe('a · Right');
    act(() => window.dispatchEvent(pointer('pointerup', 590, 210)));
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(HTMLElement.prototype.animate).not.toHaveBeenCalled();
  });

  it('T10 clears held surfaces and cancels active animations before unmount', () => {
    const { move, unmount } = setup();
    move();
    expect(root.hasAttribute('data-dock-gesturing')).toBe(true);
    const animations = vi.mocked(HTMLElement.prototype.animate).mock.results.map(item => item.value as Animation);
    unmount();
    expect(root.hasAttribute('data-dock-gesturing')).toBe(false);
    expect(root.querySelector('[data-dock-landing], [data-dock-lifted-tab]')).toBeNull();
    expect(animations.length).toBeGreaterThan(0);
    for (const animation of animations) expect(animation.cancel).toHaveBeenCalled();
  });

  it.each([
    { width: 296, expectedClip: undefined, name: 'zero crop' },
    { width: 280, expectedClip: 'inset(0 16px 0px 0 round var(--radius-xl))', name: 'a real crop' },
  ])('only clips the lifted frame and retained body for $name', ({ width, expectedClip }) => {
    const frame = root.querySelector('.dv-groupview')!;
    const body = root.querySelector('.ap-dock')!.appendChild(document.createElement('div'));
    body.className = 'dv-render-overlay';
    body.innerHTML = '<div data-dock-panel="a" data-dock-visible="true"></div>';
    const { move, project } = setup();
    project.mockReturnValue([placement[0]!, { group: group('a'), box: box(304, width) }]);
    move();
    const animate = vi.mocked(HTMLElement.prototype.animate);
    for (const surface of [frame, body]) {
      const pickup = animate.mock.calls.find(([keys], index) =>
        animate.mock.contexts[index] === surface && Array.isArray(keys) && keys[0]?.opacity === 0.8);
      expect(pickup).toBeDefined();
      expect(pickup?.[0]).toEqual([
        expect.objectContaining({ opacity: 0.8, zIndex: 22 }),
        expect.objectContaining({ opacity: 0.8, zIndex: 22 }),
      ]);
      expect((pickup?.[0] as Keyframe[])[0]?.clipPath).toBe(expectedClip);
      if (!expectedClip) {
        expect((pickup?.[0] as Keyframe[])[0]).toMatchObject(surface === body
          ? { borderStartStartRadius: 'var(--radius-xl)', borderStartEndRadius: 'var(--radius-xl)' }
          : { boxShadow: 'none' });
      }
    }
  });

  it('keeps a translating neighbour free of clip keyframes when its size is unchanged', () => {
    const neighbor = root.querySelectorAll('.dv-groupview')[1]!;
    const { move, project } = setup();
    project.mockReturnValue([{ group: group('b'), box: box(0, 296) }, placement[1]!]);
    move();
    const animate = vi.mocked(HTMLElement.prototype.animate);
    const movement = animate.mock.calls.find((_, index) => animate.mock.contexts[index] === neighbor);
    expect(movement?.[0]).toEqual([
      { transform: 'translate(0px, 0px)', boxShadow: 'none' },
      { transform: 'translate(-304px, 0px)', boxShadow: 'none' },
    ]);
  });

  it('does not rewrite flight keyframes at an already painted pointer position', () => {
    const { move } = setup();
    move();
    const animations = vi.mocked(HTMLElement.prototype.animate).mock.results.map(item => item.value as Animation);
    function moveAgain(x: number) {
      act(() => {
        window.dispatchEvent(pointer('pointermove', x, 210));
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach(callback => callback(0));
      });
    }
    moveAgain(590);
    for (const animation of animations) expect((animation.effect as KeyframeEffect).setKeyframes).not.toHaveBeenCalled();
    moveAgain(589);
    expect(animations.some(animation => vi.mocked((animation.effect as KeyframeEffect).setKeyframes).mock.calls.length > 0))
      .toBe(true);
  });
});
