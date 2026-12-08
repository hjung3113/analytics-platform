// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { equipmentIdProblem } from '../../../model/onboarding';
import { createServer, mountAt } from '../test-support';

const MESSAGE = '영문·숫자 10자 이내';
const slow = { timeout: 5000 };

const CASES: readonly [string, boolean][] = [
  ['PM01', true],
  ['pm01Ab', true],
  ['A', true],
  ['ABCDEFGHIJ', true],
  ['ABCDEFGHIJK', false],
  ['', false],
  ['PHOTO.0103', false],
  ['MEM-PHOTO', false],
  ['EQ_1', false],
  [' PM01', false],
  ['설비1', false],
];

afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

describe('Top View onboarding equipment ID rule (#3448)', () => {
  it.each(CASES)('equipmentIdProblem(%j) -> accepted=%s', (value, accepted) => {
    if (value === '') {
      // Empty input stays quiet until required-field submission; dialog submit remains disabled.
      expect(equipmentIdProblem(value)).toBeNull();
    } else {
      expect(equipmentIdProblem(value)).toBe(accepted ? null : MESSAGE);
    }
  });

  it.each(CASES)('register dialog for %j -> accepted=%s', async (value, accepted) => {
    const server = createServer();
    mountAt(server, 'engineer');
    fireEvent.click(await screen.findByRole('button', { name: '설비 등록' }, slow));
    const dialog = await screen.findByRole('dialog', { name: '설비 등록' }, slow);
    const id = within(dialog).getByLabelText(/설비 ID/);
    fireEvent.change(id, { target: { value } });
    fireEvent.blur(id);
    if (accepted) {
      expect(within(dialog).queryByText(MESSAGE)).toBeNull();
      expect(id.getAttribute('aria-invalid')).toBeNull();
    } else if (value === '') {
      expect(within(dialog).queryByText(MESSAGE)).toBeNull();
      expect(within(dialog).getByRole('button', { name: '등록' }).hasAttribute('disabled')).toBe(true);
    } else {
      expect(within(dialog).getByText(MESSAGE)).toBeTruthy();
      expect(id.getAttribute('aria-invalid')).toBe('true');
      expect(within(dialog).getByRole('button', { name: '등록' }).hasAttribute('disabled')).toBe(true);
    }
  });

  it('exposes the three required fields as required to assistive technology, not only by the visual mark', async () => {
    const server = createServer();
    mountAt(server, 'engineer');
    fireEvent.click(await screen.findByRole('button', { name: '설비 등록' }, slow));
    const dialog = await screen.findByRole('dialog', { name: '설비 등록' }, slow);
    for (const name of [/설비 ID/, /이름/, /Model/]) expect(within(dialog).getByLabelText(name).getAttribute('aria-required'), String(name)).toBe('true');
  });
});
