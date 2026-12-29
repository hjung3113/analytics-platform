import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@ap/ui';
import { TruncatedTableText } from '../columnPresentation';

const CUT_TEXT = 'A long cell value that overflows its table column';
const FIT_TEXT = 'Short';

function stubWidths(widths: Record<string, { scrollWidth: number; clientWidth: number }>) {
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return widths[this.textContent ?? '']?.scrollWidth ?? 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return widths[this.textContent ?? '']?.clientWidth ?? 0;
    },
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollWidth;
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
});

describe('TruncatedTableText', () => {
  it('keeps an open tooltip on a cut cell when the pointer rests on a fitting cell past the open delay', () => {
    vi.useFakeTimers();
    stubWidths({
      [CUT_TEXT]: { scrollWidth: 240, clientWidth: 100 },
      [FIT_TEXT]: { scrollWidth: 60, clientWidth: 100 },
    });

    render(
      <div>
        <TruncatedTableText text={CUT_TEXT} />
        <TruncatedTableText text={FIT_TEXT} />
      </div>,
    );

    const cut = screen.getByText(CUT_TEXT);
    const fit = screen.getByText(FIT_TEXT);
    expect(cut).toHaveAttribute('tabindex', '0');
    expect(fit).not.toHaveAttribute('tabindex');

    fireEvent.focus(cut);
    expect(screen.getByRole('tooltip')).toHaveTextContent(CUT_TEXT);

    fireEvent.pointerMove(fit, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(screen.getByRole('tooltip')).toHaveTextContent(CUT_TEXT);
  });

  it('opens a cut cell tooltip on pointer hover after the open delay', () => {
    vi.useFakeTimers();
    stubWidths({
      [CUT_TEXT]: { scrollWidth: 240, clientWidth: 100 },
    });

    render(<TruncatedTableText text={CUT_TEXT} />);

    const cut = screen.getByText(CUT_TEXT);
    fireEvent.pointerMove(cut, { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(screen.getByRole('tooltip')).toHaveTextContent(CUT_TEXT);
  });

  it('C1: retires a pending open when a hovered cut cell starts fitting', () => {
    vi.useFakeTimers();
    const callbacks: (() => void)[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: (entries: unknown[]) => void) { callbacks.push(() => cb([{ target: document.body }])); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const widths: Record<string, { scrollWidth: number; clientWidth: number }> = {
      [CUT_TEXT]: { scrollWidth: 240, clientWidth: 100 },
      [FIT_TEXT]: { scrollWidth: 240, clientWidth: 100 },
    };
    stubWidths(widths);

    render(
      <div>
        <TruncatedTableText text={CUT_TEXT} />
        <TruncatedTableText text={FIT_TEXT} />
      </div>,
    );

    const a = screen.getByText(CUT_TEXT);
    const b = screen.getByText(FIT_TEXT);

    // Pending open retired when A starts fitting before delay elapses.
    fireEvent.focus(b);
    expect(screen.getByRole('tooltip')).toHaveTextContent(FIT_TEXT);

    fireEvent.pointerMove(a, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(300); });
    widths[CUT_TEXT] = { scrollWidth: 60, clientWidth: 100 };
    act(() => { for (const cb of callbacks) cb(); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByRole('tooltip')).toHaveTextContent(FIT_TEXT);
  });

  it('C2: reveals full text at once when a fitting cell becomes clipped under a stationary pointer', () => {
    vi.useFakeTimers();
    const callbacks: (() => void)[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: (entries: unknown[]) => void) { callbacks.push(() => cb([{ target: document.body }])); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const widths: Record<string, { scrollWidth: number; clientWidth: number }> = {
      [CUT_TEXT]: { scrollWidth: 60, clientWidth: 100 },
    };
    stubWidths(widths);

    render(<TruncatedTableText text={CUT_TEXT} />);
    const span = screen.getByText(CUT_TEXT);

    fireEvent.pointerOver(span, { pointerType: 'mouse' });
    fireEvent.pointerMove(span, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByRole('tooltip')).toBeNull();

    widths[CUT_TEXT] = { scrollWidth: 240, clientWidth: 100 };
    act(() => { for (const cb of callbacks) cb(); });
    expect(screen.getByRole('tooltip')).toHaveTextContent(CUT_TEXT);
    expect(screen.getByText(CUT_TEXT, { selector: 'span' })).toBe(span);
  });

  it('R3: keeps the tooltip in use when a cell passed over earlier becomes clipped', () => {
    vi.useFakeTimers();
    const callbacks: (() => void)[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: (entries: unknown[]) => void) { callbacks.push(() => cb([{ target: document.body }])); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const widths: Record<string, { scrollWidth: number; clientWidth: number }> = {
      [CUT_TEXT]: { scrollWidth: 60, clientWidth: 100 },
    };
    stubWidths(widths);

    render(
      <div>
        <TruncatedTableText text={CUT_TEXT} />
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger>Other</TooltipTrigger>
            <TooltipContent>Other tooltip</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>,
    );

    const cell = screen.getByText(CUT_TEXT);
    const other = screen.getByRole('button', { name: 'Other' });

    fireEvent.pointerOver(cell, { pointerType: 'mouse' });
    fireEvent.pointerMove(cell, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(1000); });
    fireEvent.pointerLeave(cell, { pointerType: 'mouse' });
    fireEvent.pointerOut(cell, { pointerType: 'mouse' });

    fireEvent.pointerOver(other, { pointerType: 'mouse' });
    fireEvent.pointerMove(other, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Other tooltip');

    widths[CUT_TEXT] = { scrollWidth: 240, clientWidth: 100 };
    act(() => { for (const cb of callbacks) cb(); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect([...document.querySelectorAll('[role=tooltip]')].map(n => n.textContent)).toContain('Other tooltip');
  });
});
