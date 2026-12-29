import { fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { shouldOpenNameTagOnFocus, trackNameTagFocus } from '../nameTagFocus';

it.each(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'])(
  'allows one focus move after %s, even after keyup',
  key => {
    trackNameTagFocus(document);
    const button = document.createElement('button');
    document.body.append(button);
    try {
      const opensOnFocus = vi.fn(() => shouldOpenNameTagOnFocus(button));
      button.addEventListener('focusin', opensOnFocus);
      fireEvent.keyDown(document.body, { key });
      fireEvent.keyUp(document.body, { key });
      button.focus();
      expect(opensOnFocus).toHaveReturnedWith(true);
      expect(shouldOpenNameTagOnFocus(button)).toBe(false);
    } finally {
      button.remove();
    }
  },
);

it('requires focus-visible and clears navigation intent on the next key', () => {
  trackNameTagFocus(document);
  const button = document.createElement('button');
  const matches = vi.spyOn(button, 'matches').mockReturnValue(false);
  fireEvent.keyDown(document.body, { key: 'Tab' });
  expect(shouldOpenNameTagOnFocus(button)).toBe(false);
  expect(matches).toHaveBeenCalledWith(':focus-visible');

  matches.mockReturnValue(true);
  fireEvent.keyDown(document.body, { key: 'Enter' });
  expect(shouldOpenNameTagOnFocus(button)).toBe(false);
});

it('keeps the navigation intent in the document that received the key', () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  try {
    const other = frame.contentDocument!;
    trackNameTagFocus(document);
    trackNameTagFocus(other);
    const button = other.createElement('button');
    other.body.append(button);

    const opensOnFocus = vi.fn(() => shouldOpenNameTagOnFocus(button));
    button.addEventListener('focusin', opensOnFocus);
    fireEvent.keyDown(document.body, { key: 'Tab' });
    button.focus();
    expect(opensOnFocus).toHaveReturnedWith(false);
    button.blur();
    fireEvent.keyDown(other.body, { key: 'Tab' });
    button.focus();
    expect(opensOnFocus).toHaveLastReturnedWith(true);
  } finally {
    frame.remove();
    fireEvent.keyDown(document.body, { key: 'Escape' });
  }
});
