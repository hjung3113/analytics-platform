import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { applyMotionPreference } from '../../utils/motionPreference.js';
import { ListTabs } from '../ListTabs.js';

const tabs = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta' },
  { value: 'c', label: 'Gamma' },
];
const viewportWidth = 160;
const contentWidth = 250;
const preferences = [
  { choice: 'on', osReduce: true, behavior: 'smooth' },
  { choice: 'reduce', osReduce: false, behavior: 'auto' },
  { choice: 'follow', osReduce: false, behavior: 'smooth' },
  { choice: 'follow', osReduce: true, behavior: 'auto' },
];

function renderOverflowingTabs() {
  render(<ListTabs tabs={tabs} messages={{ previous: 'Previous tabs', next: 'Next tabs' }} />);
  const [alpha, beta, gamma] = screen.getAllByRole('tab') as [HTMLElement, HTMLElement, HTMLElement];
  const viewport = alpha.closest<HTMLElement>('[data-list-toolbar-tabs]')!;
  // jsdom has no layout. Beta fits at the viewport edge but overlaps the 16 px fade.
  Object.defineProperties(viewport, {
    clientWidth: { value: viewportWidth },
    scrollWidth: { value: contentWidth },
  });
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, viewportWidth, 28));
  for (const [tab, left, width] of [[alpha, 0, 88], [beta, 90, 70], [gamma, 162, 88]] as const) {
    vi.spyOn(tab, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(left - viewport.scrollLeft, 0, width, 28),
    );
  }
  const scrollBy = vi.fn(({ left = 0, behavior }: ScrollToOptions) => {
    if (behavior !== 'smooth') {
      viewport.scrollLeft = Math.max(0, Math.min(contentWidth - viewportWidth, viewport.scrollLeft + left));
    }
  });
  Object.defineProperty(viewport, 'scrollBy', { value: scrollBy });

  fireEvent.resize(window);
  expect(viewport).toHaveAttribute('data-fade-right', 'true');
  expect(screen.getByRole('button', { name: 'Next tabs' })).toBeEnabled();

  return { alpha, beta, gamma, viewport, scrollBy };
}

afterEach(() => {
  document.documentElement.removeAttribute('data-motion');
  vi.unstubAllGlobals();
});

it.each(preferences)('reveals the arrow-activated tab immediately with $choice and OS reduce=$osReduce', async ({
  choice,
  osReduce,
}) => {
  document.documentElement.dataset.motion = choice;
  vi.stubGlobal('matchMedia', () => ({ matches: osReduce }));
  const { alpha, beta, gamma, viewport, scrollBy } = renderOverflowingTabs();
  act(() => alpha.focus());

  try {
    fireEvent.keyDown(alpha, { key: 'ArrowRight' });
    await waitFor(() => expect(beta).toHaveFocus());
    expect(beta).toHaveAttribute('aria-selected', 'true');
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 16, behavior: 'instant' });
    expect(viewport.scrollLeft).toBe(16);
    expect(beta.getBoundingClientRect().right).toBe(144);

    fireEvent.keyDown(beta, { key: 'ArrowRight' });
    await waitFor(() => expect(gamma).toHaveFocus());
    expect(gamma).toHaveAttribute('aria-selected', 'true');
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 74, behavior: 'instant' });
    expect(viewport.scrollLeft).toBe(90);

    fireEvent.keyDown(gamma, { key: 'ArrowRight' });
    await waitFor(() => expect(alpha).toHaveFocus());
    expect(alpha).toHaveAttribute('aria-selected', 'true');
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -90, behavior: 'instant' });
    expect(viewport.scrollLeft).toBe(0);
  } finally {
    fireEvent(viewport, new Event('scrollend'));
  }
});

it.each(preferences)('uses $behavior for the chevrons with $choice and OS reduce=$osReduce', ({
  choice,
  osReduce,
  behavior,
}) => {
  document.documentElement.dataset.motion = choice;
  vi.stubGlobal('matchMedia', () => ({ matches: osReduce }));
  const { alpha, viewport, scrollBy } = renderOverflowingTabs();

  try {
    fireEvent.click(screen.getByRole('button', { name: 'Next tabs' }));
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 120, behavior });
    expect(viewport.scrollLeft).toBe(behavior === 'smooth' ? 0 : 90);

    // Give the left control the same position after either native scroll mode settles.
    viewport.scrollLeft = 90;
    fireEvent.scroll(viewport);
    fireEvent.click(screen.getByRole('button', { name: 'Previous tabs' }));
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -120, behavior });
    expect(viewport.scrollLeft).toBe(behavior === 'smooth' ? 90 : 0);
    expect(alpha).toHaveAttribute('aria-selected', 'true');
  } finally {
    fireEvent(viewport, new Event('scrollend'));
  }
});

it('keeps the focused tab revealed when Reduce follows an interrupted chevron scroll', async () => {
  applyMotionPreference('on');
  const { alpha, beta, viewport, scrollBy } = renderOverflowingTabs();
  const scrollTo = vi.fn(({ left }: ScrollToOptions) => {
    if (left !== undefined) viewport.scrollLeft = Math.min(contentWidth - viewportWidth, left);
  });
  Object.defineProperty(viewport, 'scrollTo', { value: scrollTo });

  try {
    fireEvent.click(screen.getByRole('button', { name: 'Next tabs' }));
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 120, behavior: 'smooth' });
    act(() => alpha.focus());
    fireEvent.keyDown(alpha, { key: 'ArrowRight' });
    await waitFor(() => expect(beta).toHaveFocus());
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 16, behavior: 'instant' });
    expect(viewport.scrollLeft).toBe(16);

    act(() => applyMotionPreference('reduce'));
    expect(viewport.scrollLeft).toBe(16);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(beta).toHaveFocus();
  } finally {
    fireEvent(viewport, new Event('scrollend'));
  }
});
