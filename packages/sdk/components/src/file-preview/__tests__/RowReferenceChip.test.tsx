import { I18nProvider } from '@ap/kernel';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FilePreview } from '../FilePreview';
import { RowReferenceChip } from '../RowReferenceChip';

afterEach(cleanup);

it.each([
  { fileName: 'rows-0412.csv', sheet: null, label: 'rows-0412.csv · 3–7행' },
  { fileName: 'rows.xlsx', sheet: '요약', label: 'rows.xlsx · 요약 · 3–7행' },
])('names the $fileName citation and opens its preview', ({ fileName, sheet, label }) => {
  const onOpen = vi.fn();
  render(<RowReferenceChip fileName={fileName} sheet={sheet} rowFrom={3} rowTo={7} deleted={false} onOpen={onOpen} />, { wrapper: I18nProvider });
  const chip = screen.getByRole('button', { name: label });
  expect(chip.parentElement).toHaveTextContent(label);
  fireEvent.click(chip);
  expect(onOpen).toHaveBeenCalledOnce();
});

it('shows a muted range for a deleted file without a button or a file name', () => {
  const onOpen = vi.fn();
  const props = { sheet: '요약', rowFrom: 3, rowTo: 7, deleted: true, onOpen };
  const { rerender } = render(<RowReferenceChip {...props} fileName={null} />, { wrapper: I18nProvider });
  expect(screen.getByText('삭제된 파일').parentElement).toHaveTextContent('삭제된 파일 · 3–7행');
  rerender(<RowReferenceChip {...props} fileName="private.xlsx" />);
  fireEvent.click(screen.getByText('삭제된 파일'));
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByText(/private\.xlsx|요약/)).toBeNull();
  expect(onOpen).not.toHaveBeenCalled();
});

it('keeps the locator outside the truncating text for a long file and sheet name', () => {
  const fileName = 'long-file-name-'.repeat(10) + '.xlsx';
  const sheet = 'long-sheet-name-'.repeat(8);
  render(<div className="w-56"><RowReferenceChip fileName={fileName} sheet={sheet}
    rowFrom={3} rowTo={7} deleted={false} onOpen={vi.fn()} /></div>, { wrapper: I18nProvider });
  expect(screen.getByRole('button', { name: `${fileName} · ${sheet} · 3–7행` })).toBeVisible();
  expect(screen.getByText(`${fileName} · ${sheet}`)).toHaveClass('truncate');
  expect(screen.getByText('3–7행').closest('.shrink-0')).not.toBeNull();
});

it('returns focus to the opening chip when Escape closes the preview', async () => {
  function Citation() {
    const [open, setOpen] = useState(false);
    const file = { id: 'file-1', name: 'rows.csv', sizeBytes: 1024 };
    const initialRange = { sheet: null, delimiter: 'comma', rowFrom: 3, rowTo: 7 };
    return <>
      <RowReferenceChip fileName={file.name} deleted={false} {...initialRange} onOpen={() => setOpen(true)} />
      <FilePreview file={file} open={open} onOpenChange={setOpen} initialRange={initialRange}
        fetchWindow={async () => 'preview.timeout'} />
    </>;
  }
  render(<Citation />, { wrapper: I18nProvider });
  const chip = screen.getByRole('button', { name: 'rows.csv · 3–7행' });
  chip.focus();
  fireEvent.click(chip);
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveFocus();
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  await waitFor(() => expect(chip).toHaveFocus());
});

it.each(['live', 'hidden'] as const)('returns from a modal preview after its layer uncovers a %s opener', async kind => {
  function Citation({ coveredOpener }: { coveredOpener: boolean }) {
    const [open, setOpen] = useState(false);
    return <div role="region" aria-label="Rows" tabIndex={-1}>
      <button type="button" onClick={() => setOpen(true)} style={{ display: coveredOpener ? 'none' : undefined }}>Preview</button>
      <FilePreview file={{ id: 'file-1', name: 'rows.csv', sizeBytes: 1024 }} open={open}
        onOpenChange={setOpen} fetchWindow={async () => 'preview.timeout'} />
    </div>;
  }
  const view = render(<Citation coveredOpener={false} />, { wrapper: I18nProvider });
  const surface = screen.getByRole('region', { name: 'Rows' });
  const opener = screen.getByRole('button', { name: 'Preview' });
  opener.focus();
  fireEvent.click(opener);
  const dialog = await screen.findByRole('dialog');
  expect(surface.closest('[aria-hidden="true"]')).not.toBeNull();
  view.rerender(<Citation coveredOpener={kind === 'hidden'} />);
  fireEvent.keyDown(dialog, { key: 'Escape' });
  await waitFor(() => {
    expect(surface.closest('[aria-hidden="true"]')).toBeNull();
    expect(kind === 'live' ? opener : surface).toHaveFocus();
  });
});
