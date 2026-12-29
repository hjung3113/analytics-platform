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
  root.innerHTML = `<div class="ap-dock"><div data-panel-workspace-renderer>${['a', 'b'].map(id => `
    <div data-dock-group><div class="dv-tabs-and-actions-container"><div role="tab" tabindex="0"
      aria-selected="true" data-tab-panel-id="${id}">${id}</div></div><div class="dv-content-container"></div></div>`).join('')}
    </div></div>`;
  function bounds(element: Element, x: number, y: number, width: number, height: number) {
    element.getBoundingClientRect = () => DOMRect.fromRect({ x, y, width, height });
  }
  bounds(root, 0, 0, 600, 400);
  bounds(root.querySelector('[data-panel-workspace-renderer]')!, 0, 0, 600, 400);
  root.querySelectorAll('[data-dock-group]').forEach((frame, index) => {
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
  const { result, rerender, unmount } = renderHook(({ generation }) => useDockMove({ ...common, generation, gridGeneration: generation }),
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
  return { onDrop, project, source, move, rerender, unmount, result };
}

describe('fit workspace pointer move', () => {
  it('clips the Fit landing paint while keeping the full projected placement', () => {
    const { move } = setup();
    root.querySelector('[data-panel-workspace-renderer]')!.getBoundingClientRect = () => new DOMRect(0, 0, 640, 400);
    const target = root.querySelectorAll('[data-dock-group]')[1]!;
    const line = document.createElement('div');
    line.dataset.dockScrolls = '';
    line.getBoundingClientRect = () => new DOMRect(0, 0, 595, 388);
    Object.defineProperties(line, { clientWidth: { value: 595 }, clientHeight: { value: 388 } });
    target.before(line);
    line.append(target);
    move();
    const marker = root.querySelector<HTMLElement>(selector)!;
    expect(marker.style.width).toBe('296px');
    expect(marker.style.clipPath).toBe('inset(0px 5px 12px 0px)');
  });

  it('refuses the original press if the grid generation changes during peek dismissal', () => {
    const { result, source, rerender } = setup();
    const down = pointer('pointerdown', 60, 18);
    const began = vi.fn();
    source.addEventListener('pointerdown', () => {
      began(result.current.press(down, () => rerender({ generation: 1 })));
    }, { once: true });
    source.dispatchEvent(down);
    expect(began).toHaveBeenCalledWith(false);
  });

  it('retries when the target tab midpoint moves under the held pointer', () => {
    const { result, source, onDrop, project } = setup();
    const target = root.querySelector<HTMLElement>('[data-tab-panel-id="b"]')!;
    const down = pointer('pointerdown', 60, 18);
    act(() => {
      source.addEventListener('pointerdown', () => result.current.press(down), { once: true });
      source.dispatchEvent(down);
      window.dispatchEvent(pointer('pointermove', 370, 18));
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(callback => callback(0));
    });
    expect(root.querySelector(selector)).not.toBeNull();
    expect(project).toHaveBeenCalledWith(expect.objectContaining({ tabIndex: 1 }));
    target.getBoundingClientRect = () => DOMRect.fromRect({ x: 304, y: 0, width: 142, height: 36 });
    act(() => window.dispatchEvent(pointer('pointerup', 370, 18)));
    expect(onDrop).not.toHaveBeenCalled();
    expect(result.current.status).toEqual({ kind: 'retry' });
  });

  it('ends quietly when tab width changes with no landing in the source body', () => {
    const { result, source, onDrop } = setup();
    const down = pointer('pointerdown', 60, 18);
    act(() => {
      source.addEventListener('pointerdown', () => result.current.press(down), { once: true });
      source.dispatchEvent(down);
      window.dispatchEvent(pointer('pointermove', 148, 210));
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(callback => callback(0));
    });
    expect(root.querySelector(selector)).toBeNull();
    source.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 142, height: 36 });
    act(() => window.dispatchEvent(pointer('pointerup', 148, 210)));
    expect(onDrop).not.toHaveBeenCalled();
    expect(result.current.status).toBeNull();
  });

  it('clears the retry status when the move generation changes', () => {
    const { move, project, result, rerender } = setup();
    move();
    project.mockReturnValue([]);
    act(() => window.dispatchEvent(pointer('pointerup', 590, 210)));
    expect(result.current.status).toEqual({ kind: 'retry' });
    rerender({ generation: 1 });
    expect(result.current.status).toBeNull();
  });

  it.each(['blur', 'Escape'])('disposes the cancelled capture after %s once the button is up', cancellation => {
    const { move, source } = setup();
    const add = vi.spyOn(window, 'addEventListener');
    try {
      move();
      const options = add.mock.calls.find(([name]) => name === 'pointermove')?.[2] as AddEventListenerOptions;
      const signal = options.signal!;
      act(() => window.dispatchEvent(cancellation === 'blur'
        ? new Event('blur') : new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })));
      const heldMove = pointer('pointermove', 590, 210);
      Object.defineProperty(heldMove, 'buttons', { value: 1 });
      act(() => window.dispatchEvent(heldMove));
      expect(signal.aborted).toBe(false);

      if (cancellation === 'blur') {
        act(() => window.dispatchEvent(pointer('pointermove', 590, 210)));
        expect(signal.aborted).toBe(true);
      } else {
        act(() => window.dispatchEvent(pointer('pointerup', 590, 210)));
        const click = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
        source.dispatchEvent(click);
        expect(click.defaultPrevented).toBe(true);
      }
    } finally {
      add.mockRestore();
    }
  });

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

  it('hands off the held release pose before settle playback starts', () => {
    const { move, onDrop, result, source } = setup();
    const frame = source.closest<HTMLElement>('[data-dock-group]')!;
    const animate = vi.mocked(HTMLElement.prototype.animate);
    move();
    act(() => window.dispatchEvent(pointer('pointerup', 590, 210)));
    expect(onDrop).toHaveBeenCalledOnce();
    expect(root.dataset.dockGesturing).toBe('settling');
    const [playback] = frames.keys();
    expect(playback).toBeDefined();

    // jsdom has no layout or WAAPI playback. Model the pinned frame until its effects are cleared.
    frame.getBoundingClientRect = () => DOMRect.fromRect({
      ...box(root.dataset.dockGesturing === 'settling' ? 120 : 0, 296),
    });
    const down = pointer('pointerdown', 150, 18);
    act(() => {
      source.addEventListener('pointerdown', () => result.current.press(down), { once: true });
      source.dispatchEvent(down);
    });
    expect(frames.has(playback!)).toBe(true);
    expect(root.dataset.dockGesturing).toBe('settling');
    animate.mockClear();
    act(() => {
      window.dispatchEvent(pointer('pointermove', 156, 18));
      expect(frames.has(playback!)).toBe(false);
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(callback => callback(0));
    });
    expect(root.dataset.dockGesturing).toBe('held');
    expect(animate.mock.calls.filter((_, index) => animate.mock.contexts[index] === frame))
      .toContainEqual([
        [{ transform: 'translate(126px, 0px)' }, { transform: 'translate(126px, 0px)' }],
        { duration: 1, fill: 'both' },
      ]);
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

  it('ends the drag when a scrolling dock line scrolls inside the root, but ignores tab-strip scroll (#4753)', () => {
    const { move, onDrop, unmount } = setup();
    move();
    expect(root.querySelector(selector)).not.toBeNull();
    // Scrolling a tab strip inside the root keeps the drag alive.
    const strip = root.querySelector('.dv-tabs-and-actions-container')!;
    act(() => { strip.dispatchEvent(new Event('scroll')); });
    expect(root.querySelector(selector)).not.toBeNull();

    const nestedDock = document.createElement('section');
    nestedDock.setAttribute('data-dock-layout', '');
    const nestedLine = document.createElement('div');
    nestedLine.setAttribute('data-dock-scrolls', '');
    nestedDock.append(nestedLine);
    strip.parentElement!.append(nestedDock);
    act(() => { nestedLine.dispatchEvent(new Event('scroll')); });
    expect(root.querySelector(selector)).not.toBeNull();

    // Scrolling a [data-dock-scrolls] line inside the root ends the drag without committing.
    const line = document.createElement('div');
    line.setAttribute('data-dock-scrolls', '');
    root.querySelector('[data-panel-workspace-renderer]')!.append(line);
    act(() => { line.dispatchEvent(new Event('scroll')); });
    act(() => window.dispatchEvent(pointer('pointerup', 590, 210)));
    expect(onDrop).not.toHaveBeenCalled();
    expect(root.querySelector(selector)).toBeNull();
    unmount();
  });

  it('ignores a delayed scroll event whose line offset matches the position sampled at drag start, and cancels once it moves (#4753)', () => {
    const line = document.createElement('div');
    line.setAttribute('data-dock-scrolls', '');
    line.scrollLeft = 94;
    const { move, onDrop, unmount } = setup();
    root.querySelector('[data-panel-workspace-renderer]')!.append(line);
    move();
    expect(root.querySelector(selector)).not.toBeNull();

    // Delayed clamp scroll event arriving after drag start at the already-sampled offset keeps the drag alive.
    act(() => { line.dispatchEvent(new Event('scroll')); });
    expect(root.querySelector(selector)).not.toBeNull();

    // A real scroll movement during the drag still cancels it.
    line.scrollLeft = 60;
    act(() => { line.dispatchEvent(new Event('scroll')); });
    act(() => window.dispatchEvent(pointer('pointerup', 590, 210)));
    expect(onDrop).not.toHaveBeenCalled();
    expect(root.querySelector(selector)).toBeNull();
    unmount();
  });
});
