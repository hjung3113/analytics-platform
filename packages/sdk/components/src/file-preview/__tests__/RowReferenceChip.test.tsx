import { I18nProvider } from '@ap/kernel';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RowReferenceChip } from '../RowReferenceChip';

afterEach(cleanup);

it.each([
  { fileName: 'rows-0412.csv', sheet: null, label: 'rows-0412.csv · 3–7행' },
  { fileName: 'rows.xlsx', sheet: '요약', label: 'rows.xlsx · 요약 · 3–7행' },
])('names the $fileName citation and opens its preview', ({ fileName, sheet, label }) => {
  const onOpen = vi.fn();
  render(<RowReferenceChip fileName={fileName} sheet={sheet} rowFrom={3} rowTo={7} deleted={false} onOpen={onOpen} />, { wrapper: I18nProvider });
  const chip = screen.getByRole('button', { name: label });
  expect(screen.getByText(label)).toBeVisible();
  fireEvent.click(chip);
  expect(onOpen).toHaveBeenCalledOnce();
});

it('shows a muted range for a deleted file without a button or a file name', () => {
  const onOpen = vi.fn();
  const props = { sheet: '요약', rowFrom: 3, rowTo: 7, deleted: true, onOpen };
  const { rerender } = render(<RowReferenceChip {...props} fileName={null} />, { wrapper: I18nProvider });
  expect(screen.getByText('삭제된 파일 · 3–7행')).toBeVisible();
  rerender(<RowReferenceChip {...props} fileName="private.xlsx" />);
  fireEvent.click(screen.getByText('삭제된 파일 · 3–7행'));
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByText(/private\.xlsx|요약/)).toBeNull();
  expect(onOpen).not.toHaveBeenCalled();
});
