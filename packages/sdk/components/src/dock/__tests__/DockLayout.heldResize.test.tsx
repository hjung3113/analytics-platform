import { act, cleanup, screen } from '@testing-library/react';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { drawnBounds } from './drawnBounds';
import { column, group, installResizeObserver, mountDock, row } from './harness';

const observer = installResizeObserver();
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
afterAll(observer.restore);

function pointer(type: string, target: EventTarget, clientX: number) {
  act(() => {
    target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, buttons: 1 }), {
      pointerId: 1, pointerType: 'mouse', isPrimary: true,
    }));
  });
}

const nextFrame = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });

function customProperties(element: HTMLElement) {
  return Array.from(element.style).filter(name => name.startsWith('--'))
    .map(name => [name, element.style.getPropertyValue(name)]);
}

it('moves the affected frames without changing inherited CSS or reading layout after a style write', async () => {
  const { container } = mountDock({
    layout: row([33.3333, 33.3333, 33.3334], column([50, 50], group(['a']), group(['b'])), group(['c']), group(['d'])),
    ids: ['a', 'b', 'c', 'd'],
    inner: id => <input aria-label={id} />,
  });
  const sash = await screen.findByRole('separator', { name: 'row:a,b|c' });
  const frames = ['a', 'b', 'c', 'd'].map(id =>
    screen.getByRole('textbox', { name: id }).closest<HTMLElement>('[data-dock-group]')!);
  const widths = () => frames.map(frame => drawnBounds(frame, 900, 600).width);
  const separatorX = () => drawnBounds(sash, 900, 600).x;
  const start = widths();
  const startX = separatorX();

  pointer('pointerdown', sash, 300);
  await nextFrame();
  const ancestors = [...container.querySelectorAll<HTMLElement>('*')].filter(element =>
    element.querySelector('[data-dock-panel-content]'));
  const inheritedBefore = ancestors.map(customProperties);
  const untouchedStyle = frames[3]!.style.cssText;
  const readsAfterWrite: string[] = [];
  let wrote = false;
  const styleMutations = new MutationObserver(records => { wrote ||= records.length > 0; });
  styleMutations.observe(container, { subtree: true, attributes: true, attributeFilter: ['style'] });
  const read = (property: string) => {
    wrote ||= styleMutations.takeRecords().length > 0;
    if (wrote) readsAfterWrite.push(property);
  };
  const bounds = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    read('getBoundingClientRect');
    return bounds.call(this);
  });
  const rects = Element.prototype.getClientRects;
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    read('getClientRects');
    return rects.call(this);
  });
  const computed = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    read('getComputedStyle');
    return computed.call(window, element, pseudo);
  });
  for (const property of ['clientWidth', 'clientHeight', 'scrollWidth', 'scrollHeight'] as const) {
    const getter = Object.getOwnPropertyDescriptor(Element.prototype, property)!.get!;
    vi.spyOn(Element.prototype, property, 'get').mockImplementation(function (this: Element) {
      read(property);
      return getter.call(this);
    });
  }
  for (const property of ['offsetWidth', 'offsetHeight', 'offsetLeft', 'offsetTop'] as const) {
    const getter = Object.getOwnPropertyDescriptor(HTMLElement.prototype, property)!.get!;
    vi.spyOn(HTMLElement.prototype, property, 'get').mockImplementation(function (this: HTMLElement) {
      read(property);
      return getter.call(this);
    });
  }

  try {
    pointer('pointermove', window, 360);
    await nextFrame();
    expect(wrote || styleMutations.takeRecords().length > 0).toBe(true);
    expect(readsAfterWrite).toEqual([]);
    expect(widths()).toEqual(start.map((width, index) => expect.closeTo(width + [60, 60, -60, 0][index]!)));
    expect(separatorX()).toBeCloseTo(startX + 60);
    expect(frames[3]!.style.cssText).toBe(untouchedStyle);
    expect(ancestors.map(customProperties)).toEqual(inheritedBefore);
  } finally {
    styleMutations.disconnect();
  }
});

it('keeps drawing a held frame whose declared minimum is smaller than its share of the gap', async () => {
  mountDock({
    layout: row([50, 50], group(['a']), group(['b'])),
    ids: ['a', 'b'],
    inner: id => <input aria-label={id} />,
    props: { minPanelSize: { width: 1, height: 20 } },
  });
  const sash = await screen.findByRole('separator', { name: 'row:a|b' });
  const frame = (id: string) => drawnBounds(screen.getByRole('textbox', { name: id }).closest<HTMLElement>('[data-dock-group]')!, 900, 600);

  pointer('pointerdown', sash, 450);
  await nextFrame();
  pointer('pointermove', window, 1);
  await nextFrame();
  // CSS rejects a negative length, which would leave the frame at the width it had before the drag, over its neighbour.
  expect(frame('a').width).toBe(0);
  expect(frame('b').x).toBeLessThan(10);
  pointer('pointerup', window, 1);
});
