import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@ap/ui';
import { ClippedLabel } from '../hierarchyLayout';

let cut: Record<string, boolean>;
let callbacks: (() => void)[];

beforeEach(() => {
  vi.useFakeTimers();
  cut = {};
  callbacks = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: (entries: unknown[]) => void) { callbacks.push(() => cb([{ target: document.body }])); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return cut[this.textContent ?? ''] ? 240 : 60;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const resize = (next: Record<string, boolean>) => {
  cut = next;
  act(() => { for (const cb of [...callbacks]) cb(); });
};

function pointer(kind: 'pointerMove' | 'pointerLeave' | 'pointerOut', target: Element) {
  const event = createEvent[kind](target);
  Object.defineProperties(event, { pointerType: { value: 'mouse' }, clientX: { value: 5 }, clientY: { value: 5 } });
  fireEvent(target, event);
}

describe('ClippedLabel tooltip gate', () => {
  it('keeps another open tooltip when hovering a fitting ClippedLabel', () => {
    render(
      <TooltipProvider>
        <button type="button"><ClippedLabel label="Fit label" /></button>
        <Tooltip>
          <TooltipTrigger>Other</TooltipTrigger>
          <TooltipContent>Other tooltip</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );

    const other = screen.getByRole('button', { name: 'Other' });
    act(() => { other.focus(); });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Other tooltip');

    pointer('pointerMove', screen.getByText('Fit label'));
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Other tooltip');
  });

  it('does not reopen an ended hover after the label fits, the pointer leaves, and it clips again', () => {
    cut = { 'Long label': true };
    render(
      <TooltipProvider>
        <button type="button"><ClippedLabel label="Long label" /></button>
      </TooltipProvider>,
    );

    const span = screen.getByText('Long label');
    pointer('pointerMove', span);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Long label');

    resize({});
    expect(screen.queryByRole('tooltip')).toBeNull();

    pointer('pointerLeave', span);
    pointer('pointerOut', span);
    resize({ 'Long label': true });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('restores the tooltip when owner keyboard focus is kept across fit and re-clip', () => {
    cut = { 'Focus label': true };
    render(
      <TooltipProvider>
        <button type="button"><ClippedLabel label="Focus label" /></button>
      </TooltipProvider>,
    );

    const button = screen.getByRole('button', { name: 'Focus label' });
    act(() => { button.focus(); });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Focus label');

    resize({});
    expect(screen.queryByRole('tooltip')).toBeNull();

    resize({ 'Focus label': true });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Focus label');
  });

  it('C3: keeps a dismissed tooltip closed across fit and re-clip while owner keeps focus', () => {
    cut = { 'Escape label': true };
    render(
      <TooltipProvider>
        <button type="button"><ClippedLabel label="Escape label" /></button>
      </TooltipProvider>,
    );

    const button = screen.getByRole('button', { name: 'Escape label' });
    act(() => { button.focus(); });
    expect(screen.getByRole('tooltip')).toHaveTextContent('Escape label');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(document.activeElement).toBe(button);

    resize({});
    resize({ 'Escape label': true });
    expect(document.activeElement).toBe(button);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});
