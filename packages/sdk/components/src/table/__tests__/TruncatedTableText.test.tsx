import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('keeps the same span element and its focus when a resize crosses the truncation boundary', () => {
    const callbacks: (() => void)[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { callbacks.push(cb); }
      observe() {}
      disconnect() {}
    });
    const widths: Record<string, { scrollWidth: number; clientWidth: number }> = {
      [CUT_TEXT]: { scrollWidth: 240, clientWidth: 100 },
    };
    stubWidths(widths);

    render(<TruncatedTableText text={CUT_TEXT} />);

    const span = screen.getByText(CUT_TEXT);
    span.focus();
    expect(document.activeElement).toBe(span);
    expect(span).toHaveAttribute('tabindex', '0');

    widths[CUT_TEXT] = { scrollWidth: 100, clientWidth: 240 };
    act(() => {
      for (const cb of callbacks) cb();
    });

    expect(screen.getByText(CUT_TEXT)).toBe(span);
    expect(span).toHaveAttribute('tabindex', '-1');

    widths[CUT_TEXT] = { scrollWidth: 240, clientWidth: 100 };
    act(() => {
      for (const cb of callbacks) cb();
    });

    expect(screen.getByText(CUT_TEXT, { selector: 'span' })).toBe(span);
    expect(span).toHaveAttribute('tabindex', '0');
    expect(document.activeElement).toBe(span);
  });

  it('C1: retires a pending open when a hovered cut cell starts fitting and does not reopen an ended hover', () => {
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

    // Ended hover does not reappear when A clips again, and aria-describedby is cleared.
    fireEvent.blur(b);
    fireEvent.pointerLeave(a, { pointerType: 'mouse' });
    widths[CUT_TEXT] = { scrollWidth: 240, clientWidth: 100 };
    act(() => { for (const cb of callbacks) cb(); });

    fireEvent.pointerMove(a, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByRole('tooltip')).toHaveTextContent(CUT_TEXT);

    widths[CUT_TEXT] = { scrollWidth: 60, clientWidth: 100 };
    act(() => { for (const cb of callbacks) cb(); });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(a).not.toHaveAttribute('aria-describedby');

    fireEvent.pointerLeave(a, { pointerType: 'mouse' });
    fireEvent.pointerOut(a, { pointerType: 'mouse' });
    widths[CUT_TEXT] = { scrollWidth: 240, clientWidth: 100 };
    act(() => { for (const cb of callbacks) cb(); });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('C2: reveals full text after the delay when a fitting cell becomes clipped under a stationary pointer', () => {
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
    expect(screen.queryByRole('tooltip')).toBeNull();

    act(() => { vi.advanceTimersByTime(699); });
    expect(screen.queryByRole('tooltip')).toBeNull();

    act(() => { vi.advanceTimersByTime(2); });
    expect(screen.getByRole('tooltip')).toHaveTextContent(CUT_TEXT);
    expect(screen.getByText(CUT_TEXT, { selector: 'span' })).toBe(span);
  });

  it('keeps a focused cell focusable while it fits on resize and removes tabindex after blur', () => {
    const callbacks: (() => void)[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: (entries: unknown[]) => void) { callbacks.push(() => cb([{ target: document.body }])); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const widths: Record<string, { scrollWidth: number; clientWidth: number }> = {
      [CUT_TEXT]: { scrollWidth: 240, clientWidth: 100 },
    };
    stubWidths(widths);

    render(<TruncatedTableText text={CUT_TEXT} />);
    const span = screen.getByText(CUT_TEXT);
    act(() => { span.focus(); });
    expect(document.activeElement).toBe(span);
    expect(span).toHaveAttribute('tabindex', '0');

    widths[CUT_TEXT] = { scrollWidth: 100, clientWidth: 240 };
    act(() => { for (const cb of callbacks) cb(); });

    expect(span).toHaveAttribute('tabindex', '-1');

    fireEvent.blur(span);
    expect(span).not.toHaveAttribute('tabindex');
  });
});
