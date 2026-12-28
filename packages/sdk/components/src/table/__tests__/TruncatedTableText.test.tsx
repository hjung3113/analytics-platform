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
    expect(span).not.toHaveAttribute('tabindex');

    widths[CUT_TEXT] = { scrollWidth: 240, clientWidth: 100 };
    act(() => {
      for (const cb of callbacks) cb();
    });

    expect(screen.getByText(CUT_TEXT, { selector: 'span' })).toBe(span);
    expect(span).toHaveAttribute('tabindex', '0');
    expect(document.activeElement).toBe(span);
  });
});
