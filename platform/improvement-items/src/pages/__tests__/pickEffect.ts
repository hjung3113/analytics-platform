import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';

/** Picks the effect result as a person does. The list gives focus back to its box one task after it closed; a save pressed before that reads it as a move of the person. */
export async function pickEffect(dialog: HTMLElement, name: string) {
  const box = within(dialog).getByRole('combobox', { name: '효과 확인 결과 · 필수' });
  fireEvent.click(box);
  fireEvent.click(await screen.findByRole('option', { name }));
  await waitFor(() => expect(document.activeElement === box).toBe(true));
}
