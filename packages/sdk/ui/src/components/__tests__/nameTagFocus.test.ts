import { fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { shouldOpenNameTagOnFocus, trackNameTagFocus } from '../nameTagFocus';

it.each(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'])(
  'allows the focus move of %s, even after keyup',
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
    } finally {
      button.remove();
    }
  },
);

it('requires focus-visible and clears navigation intent on the next key', () => {
  trackNameTagFocus(document);
  const button = document.createElement('button');
  document.body.append(button);
  try {
    const matches = vi.spyOn(button, 'matches').mockReturnValue(false);
    const opensOnFocus = vi.fn(() => shouldOpenNameTagOnFocus(button));
    button.addEventListener('focusin', opensOnFocus);
    fireEvent.keyDown(document.body, { key: 'Tab' });
    button.focus();
    expect(opensOnFocus).toHaveLastReturnedWith(false);
    expect(matches).toHaveBeenCalledWith(':focus-visible');

    matches.mockReturnValue(true);
    button.blur();
    fireEvent.keyDown(document.body, { key: 'Tab' });
    fireEvent.keyDown(document.body, { key: 'Enter' });
    button.focus();
    expect(opensOnFocus).toHaveLastReturnedWith(false);
  } finally {
    button.remove();
  }
});

it('follows a move the key handler defers to a timer, and forgets a key that moved nothing', () => {
  vi.useFakeTimers();
  trackNameTagFocus(document);
  const button = document.createElement('button');
  document.body.append(button);
  const move = () => { setTimeout(() => button.focus()); };
  try {
    const opensOnFocus = vi.fn(() => shouldOpenNameTagOnFocus(button));
    button.addEventListener('focusin', opensOnFocus);
    // Radix's roving focus moves in a timer its keydown handler starts.
    document.body.addEventListener('keydown', move);
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    vi.runAllTimers();
    expect(opensOnFocus).toHaveLastReturnedWith(true);

    document.body.removeEventListener('keydown', move);
    button.blur();
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    vi.runAllTimers();
    button.focus();
    expect(opensOnFocus).toHaveLastReturnedWith(false);
  } finally {
    document.body.removeEventListener('keydown', move);
    button.remove();
    vi.useRealTimers();
  }
});

it('follows the focus a group hands on to its control', () => {
  trackNameTagFocus(document);
  const group = document.createElement('div');
  group.tabIndex = 0;
  const button = document.createElement('button');
  group.append(button);
  document.body.append(group);
  try {
    // Radix's roving group takes the Tab itself and passes the focus on from its focus handler.
    group.addEventListener('focusin', event => { if (event.target === group) button.focus(); });
    const opensOnFocus = vi.fn(() => shouldOpenNameTagOnFocus(button));
    button.addEventListener('focusin', opensOnFocus);
    fireEvent.keyDown(document.body, { key: 'Tab' });
    group.focus();
    expect(document.activeElement).toBe(button);
    expect(opensOnFocus).toHaveLastReturnedWith(true);
  } finally {
    group.remove();
  }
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
