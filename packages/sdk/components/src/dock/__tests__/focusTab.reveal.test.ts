import { afterEach, describe, expect, it, vi } from 'vitest';
import { focusGroupAfterLeave, focusTabSoon } from '../focusTab';

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); vi.useRealTimers(); });

function mount(mode: 'stack' | 'fit') {
  document.body.innerHTML = `<main style="overflow-y:auto"><div data-platform-page><div data-page-sticky-header></div><div id="root" data-panel-workspace data-workspace-mode="${mode}"><div data-dock-layout><div role="tab" data-tab-panel-id="p" tabindex="0"></div></div></div></div></main>`;
  const main = document.querySelector('main')!;
  Object.defineProperty(main, 'clientHeight', { configurable: true, value: 800 });
  const box = (element: Element, top: number, bottom: number) => vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({ top, bottom, height: bottom - top } as DOMRect);
  box(main, 0, 800);
  box(document.querySelector('[data-page-sticky-header]')!, 0, 100);
  box(document.querySelector('[role="tab"]')!, 1200, 1240);
  main.scrollTop = 0;
  return { main, root: document.getElementById('root')! };
}

describe('focusTabSoon reveals the tab in the page scroll container in stack mode only (ADR-0130 D8)', () => {
  it('stack: focus does not scroll by itself, then the tab is revealed below the sticky chrome', () => {
    vi.useFakeTimers();
    const { main, root } = mount('stack');
    focusTabSoon(() => root, 'p');
    vi.advanceTimersByTime(5);
    expect(document.activeElement).toBe(document.querySelector('[role="tab"]'));
    expect(main.scrollTop).toBe(1240 - 800);
  });

  it('stack: the tab is revealed above the chips stuck to the bottom (#4934)', () => {
    vi.useFakeTimers();
    const { main, root } = mount('stack');
    root.insertAdjacentHTML('beforeend', '<div data-workspace-sticky-row></div>');
    vi.spyOn(root.lastElementChild!, 'getBoundingClientRect').mockReturnValue({ top: 764, bottom: 800, height: 36 } as DOMRect);
    focusTabSoon(() => root, 'p');
    vi.advanceTimersByTime(5);
    expect(main.scrollTop).toBe(1240 - 764);
  });

  it('fit: the tab is focused and the container is left alone', () => {
    vi.useFakeTimers();
    const { main, root } = mount('fit');
    focusTabSoon(() => root, 'p');
    vi.advanceTimersByTime(5);
    expect(document.activeElement).toBe(document.querySelector('[role="tab"]'));
    expect(main.scrollTop).toBe(0);
  });
});

it('focusGroupAfterLeave waits until the panel is gone from the drawn dock, then takes the tab in front', () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div id="root"><div data-dock-layout><div role="tablist">'
    + ['a', 'b', 'c'].map(id => `<div role="tab" data-tab-panel-id="${id}" tabindex="0" aria-selected="${id === 'b'}"></div>`).join('') + '</div></div></div>';
  const root = document.getElementById('root')!;
  const tab = (id: string) => root.querySelector<HTMLElement>(`[data-tab-panel-id="${id}"]`)!;
  focusGroupAfterLeave(() => root, 'b', () => 'a')();
  vi.advanceTimersByTime(65);
  expect(document.activeElement).toBe(document.body);
  tab('b').remove();
  tab('c').setAttribute('aria-selected', 'true');
  vi.advanceTimersByTime(30);
  expect(document.activeElement).toBe(tab('c'));
});
