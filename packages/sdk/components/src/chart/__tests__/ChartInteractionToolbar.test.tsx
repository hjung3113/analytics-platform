import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChartInteractionToolbar } from '../ChartInteractionToolbar';

afterEach(cleanup);

it.each([
  ['ko', '이전 단계', '현재 단계', '이전 단계 더보기', '현재 단계 더보기', '현재 단계 더보기 메뉴', '더보기'],
  ['en', 'Previous step', 'Current step', 'More for Previous step', 'More for Current step', 'More actions for Current step', 'More'],
])('names each chart trigger and its dialog in %s', (lang, previous, current, previousName, currentName, dialogName, tooltip) => {
  const stored = localStorage.getItem('platform:lang');
  localStorage.setItem('platform:lang', lang);
  try {
    render(<I18nProvider>{[previous, current].map((title, index) => <section key={title} aria-label={title}>
      <ChartInteractionToolbar chartTitleId={`chart-title-${index}`} heading={<h2 id={`chart-title-${index}`}><span>{title}</span></h2>}
        secondary={<button>Action</button>} />
    </section>)}</I18nProvider>);
    const previousTrigger = within(screen.getByRole('region', { name: previous })).getByRole('button');
    const currentTrigger = within(screen.getByRole('region', { name: current })).getByRole('button');
    fireEvent.click(currentTrigger);
    expect.soft(previousTrigger).toHaveAccessibleName(previousName);
    expect.soft(currentTrigger).toHaveAccessibleName(currentName);
    expect.soft(screen.getByRole('dialog')).toHaveAccessibleName(dialogName);
    expect(currentTrigger).toHaveAttribute('title', tooltip);
  } finally {
    if (stored === null) localStorage.removeItem('platform:lang');
    else localStorage.setItem('platform:lang', stored);
  }
});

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
