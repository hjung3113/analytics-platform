import { act, fireEvent, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { advance, DelayedWorkspacePage, mountHwTime, openEditor, pointerDown } from './test-support';

const chunk = vi.hoisted(() => {
  let resolve = () => {};
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
});
vi.mock(import('../TargetPickerDialog'), async importOriginal => {
  await chunk.promise;
  return importOriginal();
});

it('dismisses the query popover during a pending dialog import and keeps it for loaded dialog interactions', async () => {
  vi.useFakeTimers();
  mountHwTime(<><button type="button">Outside editor</button><DelayedWorkspacePage delayMs={0} /></>);
  await advance(0);
  await openEditor();

  const popover = () => screen.getByRole('dialog', { name: '조회 조건' });
  const targetButton = () => within(popover()).getByRole('button', { name: '대상 고정 2대' });
  fireEvent.click(targetButton());
  expect(targetButton()).toHaveAttribute('aria-expanded', 'true');
  expect(popover()).toBeVisible();
  expect(screen.queryByRole('dialog', { name: '대상' })).toBeNull();

  const outside = screen.getByRole('button', { name: 'Outside editor' });
  pointerDown(outside);
  fireEvent.click(outside);
  expect(screen.queryByRole('dialog', { name: '조회 조건' })).toBeNull();
  expect(screen.getByRole('button', { name: '조회 조건 펼치기' })).toHaveAttribute('aria-expanded', 'false');

  await act(async () => { chunk.resolve(); await vi.dynamicImportSettled(); });
  expect(screen.queryByRole('dialog', { name: '대상' })).toBeNull();

  await openEditor();
  const editor = popover();
  await act(async () => { fireEvent.click(targetButton()); await vi.dynamicImportSettled(); });
  const dialog = screen.getByRole('dialog', { name: '대상' });
  const checkbox = within(dialog).getByRole('checkbox', { name: 'PHOTO0103 선택' });
  pointerDown(checkbox);
  act(() => { checkbox.focus(); });
  fireEvent.click(checkbox);

  expect(dialog).toBeVisible();
  expect(checkbox).toHaveFocus();
  expect(screen.getByRole('dialog', { name: '조회 조건', hidden: true })).toBe(editor);
});
