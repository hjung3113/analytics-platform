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

it('counts no active element as nobody', () => {
  const from = document.body.appendChild(document.createElement('button')), to = document.body.appendChild(document.createElement('button'));
  from.focus();
  // jsdom answers `null` when the next control leaves during the move; a browser answers with the body.
  from.addEventListener('blur', () => { to.remove(); });
  to.focus();
  expect(document.activeElement).toBeNull();
  expect(isFocusUnclaimed()).toBe(true);
});
