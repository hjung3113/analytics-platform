import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { flushSync } from 'react-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { FocusTooltip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../tooltip';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mount(onEscapeKeyDown?: (event: KeyboardEvent) => void) {
  render(<FocusTooltip label="편집기 고정" onEscapeKeyDown={onEscapeKeyDown}><button type="button">pin</button></FocusTooltip>);
  return screen.getByRole('button', { name: 'pin' });
}

it('opens on keyboard focus only, not on pointer focus', () => {
  const button = mount();
  // jsdom answers `:focus-visible` for a click too; model the browser's pointer heuristic.
  const matches = vi.spyOn(button, 'matches').mockReturnValue(false);
  act(() => { button.focus(); });
  expect(screen.queryByRole('tooltip')).toBeNull();
  matches.mockReturnValue(true);
  act(() => { button.blur(); });
  act(() => { button.focus(); });
  expect(screen.getByRole('tooltip')).toHaveTextContent('편집기 고정');
});

it('opens the focus tooltip without an entrance animation on Tab', async () => {
  const user = userEvent.setup();
  mount();
  await user.tab();

  const content = screen.getByRole('tooltip').closest('[data-state]');
  expect(content).toHaveAttribute('data-state', 'instant-open');
  expect(content).not.toHaveClass('data-[state=instant-open]:animate-in');
});

it('fades in on delayed hover and skips the entrance within the provider skip delay', () => {
  vi.useFakeTimers();
  render(
    <TooltipProvider delayDuration={100} skipDelayDuration={300} disableHoverableContent>
      <Tooltip>
        <TooltipTrigger>First</TooltipTrigger>
        <TooltipContent data-testid="first-content">First tooltip</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger>Second</TooltipTrigger>
        <TooltipContent data-testid="second-content">Second tooltip</TooltipContent>
      </Tooltip>
    </TooltipProvider>,
  );

  const first = screen.getByRole('button', { name: 'First' });
  fireEvent.pointerMove(first);
  expect(screen.queryByTestId('first-content')).toBeNull();
  act(() => vi.advanceTimersByTime(100));
  const delayed = screen.getByTestId('first-content');
  expect(delayed).toHaveAttribute('data-state', 'delayed-open');
  expect(delayed).toHaveClass(
    'data-[state=delayed-open]:animate-in',
    'data-[state=delayed-open]:fade-in-0',
    'data-[state=delayed-open]:animation-duration-base',
    'data-[state=delayed-open]:ease-enter',
  );

  fireEvent.pointerLeave(first);
  expect(screen.queryByTestId('first-content')).toBeNull();
  fireEvent.pointerMove(screen.getByRole('button', { name: 'Second' }));
  const instant = screen.getByTestId('second-content');
  expect(instant).toHaveAttribute('data-state', 'instant-open');
  expect(instant).not.toHaveClass('data-[state=instant-open]:animate-in');
});

it('closes on blur', () => {
  const button = mount();
  act(() => { button.focus(); });
  // Radix links the tooltip to the trigger while open unless the trigger opts out.
  expect(button).not.toHaveAttribute('aria-describedby');
  expect(screen.getByRole('tooltip')).toBeInTheDocument();
  act(() => { button.blur(); });
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('Escape calls the handler, then closes', async () => {
  const user = userEvent.setup();
  const order: string[] = [];
  const seen: boolean[] = [];
  const button = mount(() => {
    order.push('handler');
    // Commit any update already queued in this keystroke: a close requested before the handler would show here.
    flushSync(() => {});
    seen.push(screen.queryByRole('tooltip') !== null && button.getAttribute('data-state') !== 'closed');
  });
  act(() => { button.focus(); });
  await user.keyboard('{Escape}');
  expect(order).toEqual(['handler']);
  expect(seen).toEqual([true]);
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('closes on Escape without a handler', async () => {
  const user = userEvent.setup();
  const button = mount();
  act(() => { button.focus(); });
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('keeps the native title on the trigger and gives it no aria-describedby', () => {
  const button = mount();
  expect(button).toHaveAttribute('title', '편집기 고정');
  expect(button).not.toHaveAttribute('aria-describedby');
});

it('shows the label as the tooltip but keeps a given `title` as the native title (a short label over a full value)', () => {
  render(<FocusTooltip label="a1b2c3d4…" title="a1b2c3d4-0000-4000-8000-000000000001"><button type="button">이름</button></FocusTooltip>);
  const button = screen.getByRole('button', { name: '이름' });
  expect(button).toHaveAttribute('title', 'a1b2c3d4-0000-4000-8000-000000000001');
  act(() => { button.focus(); });
  expect(screen.getByRole('tooltip')).toHaveTextContent('a1b2c3d4…');
  expect(screen.getByRole('tooltip')).not.toHaveTextContent('0000-4000');
});

it('keeps a description the trigger names while closed and open, once (#3763)', () => {
  render(<>
    <FocusTooltip label="0000-ID" describedBy="described"><button type="button">이름</button></FocusTooltip>
    <span id="described" hidden>0000-ID</span>
  </>);
  const button = screen.getByRole('button', { name: '이름' });
  expect(button).toHaveAttribute('aria-describedby', 'described');
  expect(button).toHaveAccessibleDescription('0000-ID');
  act(() => { button.focus(); });
  expect(screen.getByRole('tooltip')).toHaveTextContent('0000-ID');
  // The open tooltip adds no second reference: the description is the id once.
  expect(button).toHaveAttribute('aria-describedby', 'described');
  expect(button).toHaveAccessibleDescription('0000-ID');
});

it('does not open or close another open tooltip when hovered', () => {
  vi.useFakeTimers();
  render(
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger>Other</TooltipTrigger>
        <TooltipContent>Other tooltip</TooltipContent>
      </Tooltip>
      <FocusTooltip label="편집기 고정"><button type="button">pin</button></FocusTooltip>
    </TooltipProvider>,
  );

  const other = screen.getByRole('button', { name: 'Other' });
  const pin = screen.getByRole('button', { name: 'pin' });
  act(() => { other.focus(); });
  expect(screen.getByRole('tooltip')).toHaveTextContent('Other tooltip');

  fireEvent.pointerMove(pin, { pointerType: 'mouse' });
  act(() => { vi.advanceTimersByTime(1000); });
  expect(screen.getByRole('tooltip')).toHaveTextContent('Other tooltip');
});

