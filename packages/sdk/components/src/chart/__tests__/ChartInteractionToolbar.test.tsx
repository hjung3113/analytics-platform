import { I18nProvider } from '@ap/kernel';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChartInteractionToolbar } from '../ChartInteractionToolbar';

afterEach(cleanup);

function mount() {
  render(<I18nProvider>
    <ChartInteractionToolbar compact heading={null} dockMaximize={<button>Maximize</button>}
      start={<button>Panel option</button>} zoom={<button>Zoom</button>} />
  </I18nProvider>);
}

it.each(['Panel option', 'Zoom'])('keeps the docked row for %s within the header height', name => {
  mount();
  expect(screen.getByRole('button', { name }).closest('[data-reveal-x]'))
    .toHaveClass('h-full', 'self-stretch', 'overflow-x-auto', 'overflow-y-hidden', 'scrollbar-none');
});

it.each(['Panel option', 'Zoom'])('scrolls the docked row to reveal %s on focus', name => {
  mount();
  const button = screen.getByRole('button', { name });
  const row = button.closest<HTMLElement>('[data-reveal-x]')!;
  Object.defineProperties(row, { clientWidth: { value: 100 }, scrollWidth: { value: 200 } });
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({ left: 0 } as DOMRect);
  vi.spyOn(button, 'getBoundingClientRect').mockImplementation(() => {
    const left = 110 - row.scrollLeft;
    return { left, right: left + 28 } as DOMRect;
  });

  act(() => button.focus({ preventScroll: true }));

  expect(button).toHaveFocus();
  expect(row.scrollLeft).toBe(38);
});

it('uses clipped focus only while the docked chart tools overflow', () => {
  let notifyResize: (() => void) | undefined;
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notifyResize = callback; }
    observe() {}
    disconnect() {}
  });

  try {
    mount();
    const row = screen.getByRole('button', { name: 'Zoom' }).closest<HTMLElement>('[data-dock-chart-tools]')!;
    let width = 100;
    Object.defineProperties(row, { clientWidth: { get: () => width }, scrollWidth: { value: 100 } });
    const clippedFocus = '[&_button:focus-visible]:ring-inset';

    act(() => notifyResize?.());
    expect(row).not.toHaveClass(clippedFocus);

    width = 60;
    act(() => notifyResize?.());
    expect(row).toHaveClass(clippedFocus);

    width = 120;
    act(() => notifyResize?.());
    expect(row).not.toHaveClass(clippedFocus);
  } finally {
    vi.unstubAllGlobals();
  }
});
