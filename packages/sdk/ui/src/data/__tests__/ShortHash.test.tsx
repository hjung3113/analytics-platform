import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ShortHash } from '../../index';

const value = 'a1b2c3d4e5f60789';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const click = () => act(async () => { fireEvent.click(screen.getByRole('button')); });
const icon = (container: HTMLElement, name: 'copy' | 'check' | 'circle-alert') => container.querySelector(`svg.lucide-${name}`);

it.each(['focus', 'hover'] as const)('shows the original value on %s without a native title', async interaction => {
  const user = userEvent.setup();
  const { container } = render(<ShortHash value={value} />);
  const button = screen.getByRole('button', { name: '복사 a1b2c3d4' });
  expect(container.querySelector('[title]')).toBeNull();
  expect(screen.getByText('a1b2c3d4')).toHaveClass('t-mono', 'font-mono');
  expect(button).toHaveClass('whitespace-nowrap');
  expect(button).toHaveAccessibleDescription(value);

  if (interaction === 'focus') {
    await user.tab();
    expect(button).toHaveFocus();
  } else {
    await user.hover(button);
  }
  const tooltip = await screen.findByRole('tooltip');
  expect(tooltip).toHaveTextContent(value);
  expect(tooltip.closest('.t-mono')).not.toBeNull();
});

it('uses the declared prefix length and leaves values that fit without a tooltip', async () => {
  const user = userEvent.setup();
  const view = render(<ShortHash value={value} prefixLength={4} />);
  expect(screen.getByText('a1b2')).toBeVisible();

  view.rerender(<ShortHash value="abcd" prefixLength={4} />);
  await user.tab();
  const button = screen.getByRole('button', { name: '복사 abcd' });
  expect(button).toHaveFocus();
  expect(button).not.toHaveAccessibleDescription();
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it.each([
  { allowed: true, message: '복사했습니다' },
  { allowed: false, message: '복사하지 못했습니다' },
])('announces the clipboard outcome: $message', async ({ allowed, message }) => {
  const user = userEvent.setup();
  vi.stubGlobal('isSecureContext', true);
  const writeText = vi.spyOn(navigator.clipboard, 'writeText');
  if (allowed) writeText.mockResolvedValue(undefined);
  else writeText.mockRejectedValue(new Error('Clipboard write refused'));

  const onRowClick = vi.fn();
  render(<table><tbody><tr onClick={onRowClick}><td><ShortHash value={value} /></td></tr></tbody></table>);
  const status = screen.getByRole('status');
  expect(status).toBeEmptyDOMElement();
  if (allowed) {
    await user.tab();
    await user.keyboard('{Enter}');
  } else {
    await user.click(screen.getByRole('button'));
  }
  expect(writeText).toHaveBeenCalledExactlyOnceWith(value);
  expect(onRowClick).not.toHaveBeenCalled();
  await waitFor(() => expect(status).toHaveTextContent(message));
});

it('shows the check and the status for about two seconds, then returns to idle', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('isSecureContext', true);
  vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  const { container } = render(<ShortHash value={value} />);
  await click();
  expect(screen.getByRole('status')).toHaveTextContent('복사했습니다');
  expect(icon(container, 'check')).not.toBeNull();

  await act(() => vi.advanceTimersByTimeAsync(1900));
  expect(screen.getByRole('status')).toHaveTextContent('복사했습니다');
  await act(() => vi.advanceTimersByTimeAsync(200));
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  expect(icon(container, 'check')).toBeNull();
  expect(icon(container, 'copy')).not.toBeNull();
});

it('clears the reset timer on a new click and on unmount', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('isSecureContext', true);
  vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  const view = render(<ShortHash value={value} />);
  await click();
  expect(vi.getTimerCount()).toBe(1);
  await act(() => vi.advanceTimersByTimeAsync(1500));
  await click();
  // The second copy restarts the full window instead of ending at the first timer.
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByRole('status')).toHaveTextContent('복사했습니다');
  await act(() => vi.advanceTimersByTimeAsync(1100));
  expect(screen.getByRole('status')).toBeEmptyDOMElement();

  await click();
  expect(vi.getTimerCount()).toBe(1);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('shows the failed icon until the feedback window ends', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('isSecureContext', true);
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('refused'));
  const { container } = render(<ShortHash value={value} />);
  await click();
  const failed = icon(container, 'circle-alert');
  expect(failed).toHaveClass('text-text-danger-label');
  expect(icon(container, 'check')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(2100));
  expect(icon(container, 'circle-alert')).toBeNull();
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
});

it('ignores repeated clicks while a copy is pending and marks the button aria-disabled', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('isSecureContext', true);
  let finish: () => void = () => undefined;
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  render(<ShortHash value={value} />);
  const button = screen.getByRole('button');
  await user.click(button);
  await user.click(button);
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(button).toHaveAttribute('aria-disabled', 'true');
  finish();
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('복사했습니다'));
  expect(button).not.toHaveAttribute('aria-disabled');
});

it('drops the copy feedback when the value changes', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('isSecureContext', true);
  vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
  const { container, rerender } = render(<ShortHash value={value} />);
  await user.click(screen.getByRole('button'));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('복사했습니다'));

  rerender(<ShortHash value="ffffeeeedddd9999" />);
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  expect(icon(container, 'check')).toBeNull();
  expect(screen.getByRole('button', { name: '복사 ffffeeee' })).toBeVisible();
});

it('closes the tooltip on Escape', async () => {
  const user = userEvent.setup();
  render(<ShortHash value={value} />);
  await user.tab();
  expect(await screen.findByRole('tooltip')).toHaveTextContent(value);
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
});

it('keeps the copy icon at the standard inline size', () => {
  const { container } = render(<ShortHash value={value} />);
  expect(icon(container, 'copy')).toHaveClass('size-4');
});
