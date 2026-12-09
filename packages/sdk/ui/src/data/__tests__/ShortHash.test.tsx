import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ShortHash } from '../../index';

const value = 'a1b2c3d4e5f60789';

afterEach(() => vi.unstubAllGlobals());

it.each(['focus', 'hover'] as const)('shows the original value on %s without a native title', async interaction => {
  const user = userEvent.setup();
  const { container } = render(<ShortHash value={value} />);
  const button = screen.getByRole('button', { name: '복사 a1b2c3d4' });
  expect(container.querySelector('[title]')).toBeNull();
  expect(screen.getByText('a1b2c3d4')).toHaveClass('font-mono');
  expect(button).toHaveClass('whitespace-nowrap');
  expect(button).toHaveAccessibleDescription(value);

  if (interaction === 'focus') {
    await user.tab();
    expect(button).toHaveFocus();
  } else {
    await user.hover(button);
  }
  expect(await screen.findByRole('tooltip')).toHaveTextContent(value);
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
