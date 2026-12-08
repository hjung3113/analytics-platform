import { I18nProvider } from '@ap/kernel';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilePreview, type FilePreviewProps } from '../FilePreview';

type FetchWindow = FilePreviewProps['fetchWindow'];
type Result = Awaited<ReturnType<FetchWindow>>;
const file = { id: 'file-1', name: 'rows.csv', sizeBytes: 1024 };
const sha256 = 'a'.repeat(64);

function textWindow(rows: number[], nextFrom: number | null = null) {
  return {
    attachmentId: file.id, sha256, format: 'text' as const, encoding: 'utf-8' as const,
    delimiter: 'comma' as const, sheet: null, sheets: [], encodingReplaced: false,
    rows: rows.map(row => ({ row, cells: [`Value ${row}`] })),
    nextFrom, truncated: { columns: false, cells: false },
  };
}

function sheetWindow(sheet: string, rows: number[], nextFrom: number | null = null) {
  return {
    ...textWindow(rows, nextFrom), format: 'sheet' as const, encoding: null, delimiter: null, sheet,
    sheets: [{ name: 'Summary' }, { name: 'Raw data' }],
    rows: rows.map(row => ({ row, cells: [`${sheet} ${row}`] })),
  };
}

function deferredWindow() {
  let resolve!: (value: Result) => void;
  const promise = new Promise<Result>(deliver => { resolve = deliver; });
  return { promise, resolve };
}

function mount(fetchWindow: FetchWindow, props?: Partial<FilePreviewProps>) {
  return render(<FilePreview file={file} open onOpenChange={vi.fn()} fetchWindow={fetchWindow} {...props} />, { wrapper: I18nProvider });
}

function rowButton(row: number) {
  return screen.getByRole('button', { name: `${row}행` });
}

function scrollToEnd() {
  const region = screen.getByRole('region', { name: '파일 행' });
  Object.defineProperties(region, {
    scrollHeight: { configurable: true, value: 500 },
    clientHeight: { configurable: true, value: 200 },
    scrollTop: { configurable: true, value: 300 },
  });
  fireEvent.scroll(region);
}

const scrollIntoView = vi.fn();
const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
beforeEach(() => {
  scrollIntoView.mockClear();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
});
afterEach(() => {
  cleanup();
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

describe('FilePreview', () => {
  it('requests the first source window with an AbortSignal and shows the source row numbers', async () => {
    const fetchWindow = vi.fn<FetchWindow>(async () => textWindow([1, 4]));
    mount(fetchWindow);
    expect(screen.getByRole('status')).toHaveTextContent('파일 미리보기를 불러오는 중');
    expect(await screen.findByText('Value 4')).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: '1' })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: '4' })).toBeInTheDocument();
    expect(fetchWindow).toHaveBeenCalledExactlyOnceWith(
      { attachmentId: file.id, from: 1, limit: expect.any(Number) }, expect.any(AbortSignal),
    );
  });

  it('requests the next window once when scrolling reaches the end', async () => {
    const next = deferredWindow();
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(textWindow([1, 2], 3)).mockReturnValueOnce(next.promise);
    mount(fetchWindow);
    await screen.findByText('Value 2');
    scrollToEnd();
    scrollToEnd();
    expect(fetchWindow).toHaveBeenCalledTimes(2);
    expect(fetchWindow.mock.calls[1]?.[0].from).toBe(3);
    await act(() => next.resolve(textWindow([3, 4])));
    expect(screen.getByText('Value 2')).toBeInTheDocument();
    expect(screen.getByText('Value 4')).toBeInTheDocument();
    scrollToEnd();
    expect(fetchWindow).toHaveBeenCalledTimes(2);
  });

  it('drops a late next window after a sheet switch', async () => {
    const stale = deferredWindow();
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(sheetWindow('Summary', [1], 2))
      .mockReturnValueOnce(stale.promise).mockResolvedValueOnce(sheetWindow('Raw data', [1]));
    mount(fetchWindow);
    await screen.findByText('Summary 1');
    scrollToEnd();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Raw data' }), { button: 0 });
    expect(await screen.findByText('Raw data 1')).toBeInTheDocument();
    expect(screen.getByRole('tabpanel', { name: 'Raw data' })).toBeVisible();
    expect(fetchWindow.mock.calls[1]?.[1].aborted).toBe(true);
    expect(fetchWindow.mock.calls[2]?.[0]).toMatchObject({ sheet: 'Raw data', from: 1 });
    await act(() => stale.resolve(sheetWindow('Summary', [2])));
    expect(screen.getByText('Raw data 1')).toBeInTheDocument();
    expect(screen.queryByText('Summary 2')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    { control: '인코딩', option: 'CP949', override: { encoding: 'cp949' } },
    { control: '구분자', option: '탭', override: { delimiter: 'tab' } },
  ] as const)('starts from row one when the $control override changes', async ({ control, option, override }) => {
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(textWindow([1])).mockResolvedValueOnce({ ...textWindow([1]), ...override });
    mount(fetchWindow);
    await screen.findByText('Value 1');
    fireEvent.keyDown(screen.getByRole('combobox', { name: control }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name: option }));
    await waitFor(() => expect(fetchWindow.mock.calls[1]?.[0]).toMatchObject({ ...override, from: 1 }));
  });

  it.each([
    { code: 'preview.too_large', message: '미리보기 용량 한도를 넘었습니다.' },
    { code: 'preview.timeout', message: '미리보기 시간이 초과되었습니다.' },
  ] as const)('describes $code', async ({ code, message }) => {
    mount(async () => code);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
  });

  it('reports column and cell truncation even when both flags arrive in a later window', async () => {
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(textWindow([1], 2)).mockResolvedValueOnce({
      ...textWindow([2]), truncated: { columns: true, cells: true },
    });
    mount(fetchWindow);
    await screen.findByText('Value 1');
    scrollToEnd();
    expect(await screen.findByText('일부 열을 생략했습니다.')).toBeVisible();
    expect(screen.getByText('일부 셀의 내용을 줄였습니다.')).toBeVisible();
  });

  it('retries the failed window without discarding the rows already shown', async () => {
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(textWindow([1], 2))
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(textWindow([2]));
    mount(fetchWindow);
    await screen.findByText('Value 1');
    scrollToEnd();
    expect(await screen.findByRole('alert')).toHaveTextContent('파일 미리보기를 불러오지 못했습니다.');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('Value 2')).toBeVisible();
    expect(screen.getByText('Value 1')).toBeVisible();
    expect(fetchWindow.mock.calls[2]?.[0]).toMatchObject({ from: 2 });
  });

  it('cites a contiguous range between a click and Shift+click across windows', async () => {
    const onCite = vi.fn();
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(textWindow([2, 3], 4))
      .mockResolvedValueOnce(textWindow([4, 7]));
    mount(fetchWindow, { rowPicking: { maxRows: 1000, onCite } });
    await screen.findByText('Value 3');
    fireEvent.click(rowButton(3));
    scrollToEnd();
    await screen.findByText('Value 7');
    fireEvent.click(rowButton(7), { shiftKey: true });
    expect(rowButton(4)).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '인용' }));
    expect(onCite).toHaveBeenCalledExactlyOnceWith({ sheet: null, rowFrom: 3, rowTo: 7, delimiter: 'comma' });
  });

  it('starts Shift+Arrow from the focused row and extends the range across the next window', async () => {
    const onCite = vi.fn();
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(sheetWindow('Summary', [1, 2], 3))
      .mockResolvedValueOnce(sheetWindow('Summary', [3, 4]));
    mount(fetchWindow, { rowPicking: { maxRows: 1000, onCite } });
    await screen.findByText('Summary 2');
    act(() => rowButton(2).focus());
    fireEvent.keyDown(rowButton(2), { key: 'ArrowDown', shiftKey: true });
    await waitFor(() => expect(rowButton(3)).toHaveFocus());
    expect(rowButton(4)).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: '인용' }));
    expect(onCite).toHaveBeenCalledExactlyOnceWith({ sheet: 'Summary', rowFrom: 2, rowTo: 3, delimiter: null });
    fireEvent.keyDown(rowButton(3), { key: 'ArrowUp', shiftKey: true });
    expect(rowButton(2)).toHaveFocus();
    expect(rowButton(3)).toHaveAttribute('aria-pressed', 'false');
  });

  it('disables citation over the inclusive source row span limit', async () => {
    mount(async () => textWindow([3, 7]), { rowPicking: { maxRows: 4, onCite: vi.fn() } });
    await screen.findByText('Value 7');
    fireEvent.click(rowButton(3));
    fireEvent.click(rowButton(7), { shiftKey: true });
    expect(screen.getByRole('button', { name: '인용' })).toBeDisabled();
    expect(screen.getByText(/한 번에 4행까지 인용할 수 있습니다\./)).toBeVisible();
  });

  it('opens a stored range on its sheet, highlights it across windows, and reveals the start without moving focus', async () => {
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(sheetWindow('Raw data', [700, 701], 702))
      .mockResolvedValueOnce(sheetWindow('Raw data', [702, 703]));
    mount(fetchWindow, { initialRange: { sheet: 'Raw data', delimiter: null, rowFrom: 700, rowTo: 702 } });
    expect(await screen.findByText('Raw data 703')).toBeInTheDocument();
    expect(fetchWindow.mock.calls[0]?.[0]).toMatchObject({ sheet: 'Raw data', from: 700 });
    expect(screen.getByRole('tab', { name: 'Raw data', selected: true })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: '702 Raw data 702' })).toHaveAttribute('data-selected', 'true');
    expect(screen.getByRole('row', { name: '703 Raw data 703' })).not.toHaveAttribute('data-selected');
    expect(scrollIntoView.mock.contexts).toContain(screen.getByRole('row', { name: '700 Raw data 700' }));
    expect(screen.getByRole('dialog')).toHaveFocus();
  });

  it('names the dialog and grid, and focuses the dialog rather than an encoding control', async () => {
    mount(async () => textWindow([1]));
    await screen.findByText('Value 1');
    expect(screen.getByRole('dialog', { name: 'rows.csv' })).toHaveFocus();
    expect(screen.getByRole('table', { name: '파일 행' })).toBeVisible();
    expect(screen.getByRole('combobox', { name: '인코딩' })).toBeVisible();
  });
});
