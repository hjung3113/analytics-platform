import { afterEach, expect, it } from 'vitest';
import { isFocusUnclaimed } from '../focusHome';

afterEach(() => { document.body.replaceChildren(); });

it('says nobody holds the focus only while no element does', () => {
  const button = document.body.appendChild(document.createElement('button'));
  expect(isFocusUnclaimed()).toBe(true);
  button.focus();
  expect(isFocusUnclaimed()).toBe(false);
  button.remove();
  expect(isFocusUnclaimed()).toBe(true);
});

it('answers for the document it is asked about', () => {
  const other = document.body.appendChild(document.createElement('iframe')).contentDocument!;
  const button = other.body.appendChild(other.createElement('button'));
  button.focus();
  expect(isFocusUnclaimed(other)).toBe(false);
  button.blur();
  expect(isFocusUnclaimed(other)).toBe(true);
});

it('counts focus as vacant when the next control is removed during the move', () => {
  const from = document.body.appendChild(document.createElement('button')), to = document.body.appendChild(document.createElement('button'));
  from.focus();
  from.addEventListener('blur', () => { to.remove(); });
  to.focus();
  expect(document.activeElement).toBe(document.body);
  expect(isFocusUnclaimed()).toBe(true);

  const noBody = document.implementation.createDocument(null, 'root');
  expect(noBody.activeElement).toBeNull();
  expect(isFocusUnclaimed(noBody)).toBe(true);
});
