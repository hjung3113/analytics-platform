import { fireEvent } from '@testing-library/react';
import { expect, it } from 'vitest';
import { createHeldKeys } from '../heldKeys';

it.each(['blur', 'meta', 'keyup', 'hidden'])('releases a held letter on %s', end => {
  const keys = createHeldKeys(), stop = keys.listen();
  const original = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  try {
    fireEvent.keyDown(window, { code: 'KeyX', key: 'ㅌ', shiftKey: true });
    expect(keys.get()).toMatchObject({ held: 'KeyX', shiftKey: true });
    if (end === 'blur') fireEvent.blur(window);
    else if (end === 'meta') fireEvent.keyDown(window, { code: 'MetaLeft', metaKey: true });
    else if (end === 'keyup') fireEvent.keyUp(window, { code: 'KeyX' });
    else {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      fireEvent(document, new Event('visibilitychange'));
    }
    expect(keys.get().held).toBeNull();
  } finally {
    stop();
    if (original) Object.defineProperty(document, 'visibilityState', original);
    else Reflect.deleteProperty(document, 'visibilityState');
  }
});

it('ignores a letter pressed with Ctrl or inside an editable field', () => {
  const keys = createHeldKeys(), stop = keys.listen(), input = document.createElement('input');
  document.body.append(input);
  try {
    fireEvent.keyDown(window, { code: 'KeyX', ctrlKey: true });
    expect(keys.get().held).toBeNull();
    fireEvent.keyDown(input, { code: 'KeyX' });
    expect(keys.get().held).toBeNull();
  } finally {
    stop();
    input.remove();
  }
});
