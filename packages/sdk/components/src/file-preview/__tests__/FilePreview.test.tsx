import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testMenu, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { StrictMode, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

function mount(fetchWindow: FetchWindow, props?: Partial<FilePreviewProps>, { strict = false } = {}) {
  // The real host renders in Strict Mode, which replays refs and effects (packages/host/app-host/src/start.tsx).
  const wrapper = strict
    ? ({ children }: { children: ReactNode }) => <StrictMode><I18nProvider>{children}</I18nProvider></StrictMode>
    : I18nProvider;
  return render(<FilePreview file={file} open onOpenChange={vi.fn()} fetchWindow={fetchWindow} {...props} />, { wrapper });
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

function scrollPreview(region: HTMLElement, offset: number, loaded: number) {
  Object.defineProperties(region, {
    scrollHeight: { configurable: true, value: loaded * 24 },
    clientHeight: { configurable: true, value: 240 },
    scrollTop: { configurable: true, writable: true, value: offset },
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

  it('passes each text window token unchanged with its next cursor and parser settings', async () => {
    const fetchWindow = vi.fn<FetchWindow>()
      .mockResolvedValueOnce({ ...textWindow([1, 2], 5), resume: 'first.opaque-token' })
      .mockResolvedValueOnce({ ...textWindow([5], 8), resume: 'second.opaque-token' })
      .mockResolvedValueOnce(textWindow([8]));
    mount(fetchWindow);
    await screen.findByText('Value 2');
    scrollToEnd();
    await screen.findByText('Value 5');
    scrollToEnd();
    expect(await screen.findByText('Value 8')).toBeVisible();
    expect(fetchWindow.mock.calls[1]?.[0]).toMatchObject({
      from: 5, encoding: 'utf-8', delimiter: 'comma', resume: 'first.opaque-token',
    });
    expect(fetchWindow.mock.calls[2]?.[0]).toMatchObject({
      from: 8, encoding: 'utf-8', delimiter: 'comma', resume: 'second.opaque-token',
    });
  });

  it.each([
    { title: 'omits resume', window: textWindow([5], 8) },
    { title: 'returns null', window: { ...textWindow([5], 8), resume: null } },
  ])('continues without a token when the server $title', async ({ window }) => {
    const fetchWindow = vi.fn<FetchWindow>()
      .mockResolvedValueOnce({ ...textWindow([1, 2], 5), resume: 'earlier.opaque-token' })
      .mockResolvedValueOnce(window)
      .mockResolvedValueOnce(textWindow([8]));
    mount(fetchWindow);
    await screen.findByText('Value 2');
    scrollToEnd();
    await screen.findByText('Value 5');
    scrollToEnd();
    expect(await screen.findByText('Value 8')).toBeVisible();
    const request = fetchWindow.mock.calls[2]?.[0];
    expect(request).toMatchObject({ from: 8 });
    expect(request).not.toHaveProperty('resume');
  });

  it('reloads an evicted window without sending the current continuation token', async () => {
    const windowSize = 100;
    const rowsBeforeRevisit = 700;
    const height = 240;
    const fetchWindow = vi.fn<FetchWindow>(async ({ from }) => ({
      ...textWindow(Array.from({ length: windowSize }, (_, index) => from + index), from + windowSize),
      resume: `opaque-${from}`,
    }));
    mount(fetchWindow);
    await screen.findByText('Value 2');
    const region = screen.getByRole('region', { name: '파일 행' });
    for (let loaded = windowSize; loaded < rowsBeforeRevisit; loaded += windowSize) {
      scrollPreview(region, loaded * 24 - height, loaded);
      await screen.findByText(`Value ${loaded + 1}`);
    }
    scrollPreview(region, 0, rowsBeforeRevisit);
    expect(await screen.findByText('Value 2')).toBeVisible();
    const request = fetchWindow.mock.lastCall?.[0];
    expect(request).toMatchObject({ from: 1 });
    expect(request).not.toHaveProperty('resume');
  });

  it('retries a failed continuation without sending its token again', async () => {
    const fetchWindow = vi.fn<FetchWindow>()
      .mockResolvedValueOnce({ ...textWindow([1, 2], 5), resume: 'failed.opaque-token' })
      .mockResolvedValueOnce('preview.timeout')
      .mockResolvedValueOnce(textWindow([5]));
    mount(fetchWindow);
    await screen.findByText('Value 2');
    scrollToEnd();
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('Value 5')).toBeVisible();
    expect(fetchWindow.mock.calls[1]?.[0]).toMatchObject({ from: 5, resume: 'failed.opaque-token' });
    const request = fetchWindow.mock.calls[2]?.[0];
    expect(request).toMatchObject({ from: 5 });
    expect(request).not.toHaveProperty('resume');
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
    expect(onCite).toHaveBeenCalledExactlyOnceWith({ sheet: null, rowFrom: 3, rowTo: 7, delimiter: 'comma' }, { attachmentId: file.id, sha256 });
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
    expect(onCite).toHaveBeenCalledExactlyOnceWith({ sheet: 'Summary', rowFrom: 2, rowTo: 3, delimiter: null }, { attachmentId: file.id, sha256 });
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

describe('FilePreview review regressions', () => {
  it('clears protected rows and citation after the next window reports that the file is unavailable', async () => {
    const onCite = vi.fn();
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(sheetWindow('Summary', [1, 2], 3))
      .mockResolvedValueOnce('preview.not_found');
    mount(fetchWindow, { rowPicking: { maxRows: 10, onCite } });
    await screen.findByText('Summary 2');
    fireEvent.click(rowButton(2));
    act(() => rowButton(2).focus());
    fireEvent.keyDown(rowButton(2), { key: 'ArrowDown', shiftKey: true });
    expect(await screen.findByRole('alert')).toHaveTextContent('파일을 열 수 없습니다.');
    expect(screen.queryByText(/Summary|Raw data|rows\.csv|2–2행/)).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByRole('dialog', { name: '파일 미리보기' })).toHaveFocus();
    expect(screen.getByRole('button', { name: '인용' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(onCite).not.toHaveBeenCalled();
  });

  it('clears the previous sheet names when a switched sheet reports a definitive refusal', async () => {
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(sheetWindow('Summary', [1]))
      .mockResolvedValueOnce('forbidden');
    mount(fetchWindow);
    await screen.findByText('Summary 1');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Raw data' }), { button: 0 });
    expect(await screen.findByRole('alert')).toHaveTextContent('파일을 열 수 없습니다.');
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByText(/Summary|Raw data|rows\.csv/)).toBeNull();
  });

  it.each([
    { control: '인코딩', option: 'CP949', override: { encoding: 'cp949' } },
    { control: '구분자', option: '탭', override: { delimiter: 'tab' } },
  ] as const)('drops a late page after changing $control', async ({ control, option, override }) => {
    const stale = deferredWindow();
    const fresh = { ...textWindow([1]), ...override, sha256: 'b'.repeat(64), rows: [{ row: 1, cells: ['Fresh'] }] };
    const onCite = vi.fn();
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(textWindow([1], 2))
      .mockReturnValueOnce(stale.promise).mockResolvedValueOnce(fresh);
    mount(fetchWindow, { rowPicking: { maxRows: 10, onCite } });
    await screen.findByText('Value 1');
    scrollToEnd();
    fireEvent.keyDown(screen.getByRole('combobox', { name: control }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name: option }));
    await screen.findByText('Fresh');
    expect(fetchWindow.mock.calls[1]?.[1].aborted).toBe(true);
    await act(() => stale.resolve(textWindow([2])));
    expect(screen.queryByText('Value 2')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(rowButton(1));
    fireEvent.click(screen.getByRole('button', { name: '인용' }));
    expect(onCite).toHaveBeenCalledExactlyOnceWith(
      { sheet: null, delimiter: fresh.delimiter, rowFrom: 1, rowTo: 1 },
      { attachmentId: file.id, sha256: fresh.sha256 },
    );
  });

  it.each([{ name: 'BROKEN.CSV' }, { name: 'data.download', formatHint: 'text' as const }])(
    'changes decoding after the first read of $name fails', async ({ name, formatHint }) => {
      const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce('preview.unsupported')
        .mockResolvedValueOnce({ ...textWindow([1]), delimiter: 'none' });
      mount(fetchWindow, { file: { ...file, name }, formatHint });
      await screen.findByRole('alert');
      fireEvent.keyDown(screen.getByRole('combobox', { name: '구분자' }), { key: 'Enter' });
      fireEvent.click(await screen.findByRole('option', { name: '없음' }));
      expect(await screen.findByText('Value 1')).toBeVisible();
      expect(fetchWindow.mock.calls[1]?.[0]).toMatchObject({ from: 1, delimiter: 'none' });
    },
  );

  it.each([
    { label: 'unknown sheet', sheet: 'Removed', delimiter: null, response: sheetWindow('Summary', [700]) },
    { label: 'unknown delimiter', sheet: null, delimiter: 'pipe', response: textWindow([1]) },
    { label: 'range past EOF', sheet: null, delimiter: 'tab', response: { ...textWindow([]), delimiter: 'tab' as const } },
  ])('opens from the start without the saved override for $label', async ({ sheet, delimiter, response }) => {
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(response).mockResolvedValueOnce(textWindow([1]));
    mount(fetchWindow, {
      initialRange: { sheet, delimiter, rowFrom: 700, rowTo: 701 },
      rowPicking: { maxRows: 10, onCite: vi.fn() },
    });
    const start = await screen.findByRole('button', { name: '처음부터 열기' });
    fireEvent.click(start);
    await screen.findByText('Value 1');
    expect(fetchWindow.mock.lastCall?.[0]).toEqual({ attachmentId: file.id, from: 1, limit: expect.any(Number) });
    expect(screen.queryByText(/700–701행/)).toBeNull();
    expect(screen.queryByRole('button', { name: '처음부터 열기' })).toBeNull();
    expect(screen.getByRole('button', { name: '인용' })).toBeDisabled();
  });

  it.each([
    { name: 'rows.csv', first: textWindow([3, 4], 5), last: textWindow([5, 6, 7]), settings: { encoding: 'utf-8', delimiter: 'comma' } },
    { name: 'rows.xlsx', first: sheetWindow('Summary', [3, 4], 5), last: sheetWindow('Summary', [5, 6, 7]), settings: { sheet: 'Summary' } },
  ])('reads saved rows of $name with the server-selected format in Strict Mode', async ({ name, first, last, settings }) => {
    const fetchWindow = vi.fn<FetchWindow>(async request => request.from === 5 ? last : first);
    mount(fetchWindow, {
      file: { ...file, name }, initialRange: { sheet: null, delimiter: null, rowFrom: 3, rowTo: 7 },
    }, { strict: true });
    expect(fetchWindow.mock.calls[0]?.[0]).toEqual({ attachmentId: file.id, from: 3, limit: expect.any(Number) });
    await waitFor(() => expect(screen.getByRole('rowheader', { name: '7' })).toBeVisible());
    expect(fetchWindow.mock.lastCall?.[0]).toEqual({ attachmentId: file.id, from: 5, limit: expect.any(Number), ...settings });
    expect(screen.getByText('3–7행 선택 (5행)')).toBeVisible();
    expect(screen.queryByRole('button', { name: '처음부터 열기' })).toBeNull();
  });

  it('follows an empty non-terminal window once and shows empty only at EOF', async () => {
    const next = deferredWindow();
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(textWindow([], 101)).mockReturnValueOnce(next.promise);
    mount(fetchWindow);
    await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(2));
    expect(fetchWindow.mock.calls[1]?.[0].from).toBe(101);
    expect(screen.queryByText('표시할 행이 없습니다.')).toBeNull();
    await act(() => next.resolve(textWindow([101])));
    expect(screen.getByText('Value 101')).toBeVisible();
    expect(fetchWindow).toHaveBeenCalledTimes(2);
  });

  it('keeps row one selectable in the scroll area and shows the row count at EOF', async () => {
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(textWindow([1, 4], 5)).mockResolvedValueOnce(textWindow([9]));
    mount(fetchWindow, { rowPicking: { maxRows: 10, onCite: vi.fn() } });
    await screen.findByText('Value 4');
    const first = rowButton(1);
    expect(first.closest('thead')).toHaveClass('sticky');
    expect(screen.queryByText('2행')).toBeNull();
    fireEvent.click(first);
    expect(first).toHaveAttribute('aria-pressed', 'true');
    scrollToEnd();
    await screen.findByText('Value 9');
    expect(screen.getByText('3행')).toBeVisible();
    expect(screen.getByRole('region', { name: '파일 행' })).not.toContainElement(screen.getByText('3행'));
  });

  it('allows citation at exactly the inclusive source row span limit', async () => {
    const onCite = vi.fn();
    mount(async () => textWindow([3, 7]), { rowPicking: { maxRows: 5, onCite } });
    await screen.findByText('Value 7');
    fireEvent.click(rowButton(3));
    fireEvent.click(rowButton(7), { shiftKey: true });
    const cite = screen.getByRole('button', { name: '인용' });
    expect(cite).toBeEnabled();
    fireEvent.click(cite);
    expect(onCite).toHaveBeenCalledOnce();
  });

  it('scrolls an oversized multiline first record and keeps its row number selectable', async () => {
    const height = 240;
    const firstHeight = 480;
    const multiline = Array.from({ length: 30 }, () => 'First field').join('\n');
    const rowHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.matches('tr[data-source-row="1"]')) return firstHeight;
      if (this.matches('[role="region"]')) return height;
      return 24;
    });
    const viewportHeight = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(height);
    try {
      const result = textWindow([1, 2, 3]);
      result.rows[0]!.cells = [multiline];
      mount(async () => result, { rowPicking: { maxRows: 10, onCite: vi.fn() } });
      await screen.findByText('Value 2');
      const first = rowButton(1);
      const region = screen.getByRole('region', { name: '파일 행' });
      Object.defineProperties(region, {
        scrollHeight: { configurable: true, value: firstHeight + 48 },
        scrollTo: { configurable: true, value: ({ top }: ScrollToOptions) => { region.scrollTop = top ?? 0; } },
      });
      expect(first.closest('tbody')).toBeInTheDocument();
      fireEvent.click(first);
      expect(first).toHaveAttribute('aria-pressed', 'true');
      act(() => first.focus());
      fireEvent.keyDown(first, { key: 'ArrowDown', shiftKey: true });
      await waitFor(() => expect(rowButton(2)).toHaveFocus());
      expect(region.scrollTop + height).toBeGreaterThanOrEqual(firstHeight + 24);
      expect(rowButton(2)).toHaveAttribute('aria-pressed', 'true');
    } finally {
      rowHeight.mockRestore();
      viewportHeight.mockRestore();
    }
  });

  it('keeps long values on one line and opens their full accessible text from the keyboard', async () => {
    const user = userEvent.setup();
    const long = '0123456789'.repeat(200);
    const multiline = 'First source line\nSecond source line';
    const result = textWindow([1, 2, 3]);
    result.rows[1]!.cells = [long];
    result.rows[2]!.cells = [multiline];
    const scrollWidth = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return this.textContent === long ? 2000 : 0;
    });
    const clientWidth = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
      return this.textContent === long ? 400 : 0;
    });
    try {
      mount(async () => result, { rowPicking: { maxRows: 10, onCite: vi.fn() } });
      // The visible text, not the value button's screen-reader copy.
      const value = await screen.findByText(long, { ignore: 'script, style, .sr-only' });
      expect(value).toHaveClass('whitespace-pre');
      expect(value).not.toHaveClass('whitespace-break-spaces');
      const sourceLines = screen.getByText('First source line Second source line');
      expect(sourceLines).toHaveClass('whitespace-pre');
      expect(sourceLines.textContent).toBe(multiline);
      expect(value.closest('td')).toHaveAccessibleName(long);
      const trigger = screen.getByRole('button', { name: long });
      act(() => rowButton(2).focus());
      await user.keyboard('{ArrowRight}');
      expect(trigger).toHaveFocus();
      await user.keyboard('{Enter}');
      const fullValue = await screen.findByRole('dialog', { name: '셀 전체 값' });
      expect(fullValue).toHaveTextContent(long);
      expect(fullValue).toHaveFocus();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(fullValue).not.toBeInTheDocument();
      expect(screen.getByRole('table', { name: '파일 행' })).toBeVisible();
    } finally {
      scrollWidth.mockRestore();
      clientWidth.mockRestore();
    }
  });

  it('uses the preview dialog as the collision boundary for the scrollable full value', async () => {
    const long = '0123456789'.repeat(200);
    const result = textWindow([1, 2]);
    result.rows[1]!.cells = [long];
    const scrollWidth = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return this.textContent === long ? 2000 : 0;
    });
    try {
      mount(async () => result);
      const trigger = await screen.findByRole('button', { name: long });
      const dialog = screen.getByRole('dialog', { name: file.name });
      const measureBoundary = vi.spyOn(dialog, 'getBoundingClientRect');
      fireEvent.click(trigger);
      const fullValue = await screen.findByRole('dialog', { name: '셀 전체 값' });
      await waitFor(() => expect(measureBoundary).toHaveBeenCalled());
      expect(fullValue).toHaveClass(
        'max-h-(--radix-popover-content-available-height)',
        'max-w-(--radix-popover-content-available-width)',
        'overflow-auto',
      );
    } finally {
      scrollWidth.mockRestore();
    }
  });

  it('sizes the value button to its own text, not to a taller neighbour in the row', async () => {
    const long = '0123456789'.repeat(200);
    const tall = Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n');
    const result = textWindow([1, 2]);
    result.rows = result.rows.map(row => ({ ...row, cells: [row.cells[0]!, row.cells[0]!] }));
    result.rows[1]!.cells = [long, tall];
    using scrollWidth = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return this.textContent === long ? 2000 : 0;
    });
    mount(async () => result);
    const trigger = await screen.findByRole('button', { name: long });
    // The button covers the box of its own text: its positioned container is that text's wrapper, not the row's cell.
    const box = trigger.parentElement!;
    expect(box.tagName).not.toBe('TD');
    expect(box).toHaveClass('relative');
    expect(box.querySelector('span')).toHaveTextContent(long);
    expect(trigger.closest('td')).not.toHaveClass('relative');
  });

  it.each([
    { cell: 'taller than the grid', selectable: false, top: -357, height: 1768, anchorHeight: 0 },
    { cell: 'taller than the grid', selectable: true, top: -357, height: 1768, anchorHeight: 0 },
    { cell: 'inside the grid', selectable: false, top: 300, height: 24, anchorHeight: 24 },
    { cell: 'inside the grid', selectable: false, top: 300, height: 24, anchorHeight: 24, strict: true },
    { cell: 'taller than the grid', selectable: true, top: -357, height: 1768, anchorHeight: 0, strict: true },
  ])('anchors the full value of a cell $cell to its visible part (selectable: $selectable, strict: $strict)', async ({ selectable, top, height, anchorHeight, strict }) => {
    const lines = Array.from({ length: 100 }, (_, index) => `line ${index}`).join('\n') + '\n' + 'x'.repeat(180);
    const result = textWindow([1, 2]);
    result.rows[1]!.cells = [lines];
    using scrollWidth = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return this.textContent === lines ? 2000 : 0;
    });
    mount(async () => result, selectable ? { rowPicking: { maxRows: 10, onCite: vi.fn() } } : undefined, { strict });
    const trigger = await screen.findByRole('button', { name: lines });
    const region = screen.getByRole('region', { name: '파일 행' });
    const dialog = screen.getByRole('dialog', { name: file.name });
    // Desktop geometry: dialog 90–810 and grid 193–790.
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue(new DOMRect(200, 90, 1040, 720));
    vi.spyOn(region, 'getBoundingClientRect').mockReturnValue(new DOMRect(220, 193, 1000, 597));
    Object.defineProperty(region, 'clientWidth', { configurable: true, value: 1000 });
    Object.defineProperty(region, 'clientHeight', { configurable: true, value: 597 });
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(268, top, 400, height));
    fireEvent.click(trigger);
    const fullValue = await screen.findByRole('dialog', { name: '셀 전체 값' });
    const popper = fullValue.parentElement!;
    await waitFor(() => expect(popper.style.getPropertyValue('--radix-popper-anchor-height')).not.toBe(''));
    // A tall cell anchors at the top edge of its visible part (JSDOM has no viewport, so placement itself is a desktop check).
    expect(parseFloat(popper.style.getPropertyValue('--radix-popper-anchor-height'))).toBe(anchorHeight);
    // The live cell's width: a detached first trigger left behind by a Strict Mode ref replay would measure 0.
    expect(parseFloat(popper.style.getPropertyValue('--radix-popper-anchor-width'))).toBe(400);
    await userEvent.keyboard('{Escape}');
    expect(trigger).toHaveFocus();
  });

  it('keeps an open full value following its cell when the cell resizes or moves', async () => {
    const observed: Element[] = [];
    vi.stubGlobal('ResizeObserver', class {
      observe(target: Element) { observed.push(target); }
      unobserve() {}
      disconnect() {}
    });
    const long = '0123456789'.repeat(200);
    const result = textWindow([1, 2]);
    result.rows[1]!.cells = [long];
    using scrollWidth = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return this.textContent === long ? 2000 : 0;
    });
    try {
      mount(async () => result);
      const trigger = await screen.findByRole('button', { name: long });
      fireEvent.click(trigger);
      await screen.findByRole('dialog', { name: '셀 전체 값' });
      // Floating UI watches the anchor's element for resizes (and its ancestors for scrolls and layout shifts).
      await waitFor(() => expect(observed).toContain(trigger));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps observing the live text when a clipped cell gains its value button and popover anchor', async () => {
    // Only live registrations: a target leaves on unobserve() or disconnect().
    const watching = new Set<{ targets: Set<Element> }>();
    vi.stubGlobal('ResizeObserver', class {
      targets = new Set<Element>();
      constructor() { watching.add(this); }
      observe(target: Element) { this.targets.add(target); }
      unobserve(target: Element) { this.targets.delete(target); }
      disconnect() { this.targets.clear(); }
    });
    const long = '0123456789'.repeat(200);
    const result = textWindow([1, 2]);
    result.rows[1]!.cells = [long];
    using scrollWidth = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return this.textContent === long ? 2000 : 0;
    });
    try {
      mount(async () => result);
      await screen.findByRole('button', { name: long });
      // Let the popover register its anchor (a passive effect that re-renders the trigger).
      await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
      // A desktop ResizeObserver reports a detached node as 0 × 0, which would unclip the cell and remount the
      // button in a loop: the clipped text the hook still watches must be the one on the page.
      const watchedText = [...watching].flatMap(observer => [...observer.targets])
        .filter(element => element.tagName === 'SPAN' && element.textContent === long);
      expect(watchedText.length).toBeGreaterThan(0);
      for (const element of watchedText) expect(element.isConnected).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: long }));
      expect(await screen.findByRole('dialog', { name: '셀 전체 값' })).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('tabs through the remembered row and reaches its clipped cells with arrow keys', async () => {
    const user = userEvent.setup();
    const long = (row: number, column: number) => `${row}:${column} ${'long value '.repeat(40).trimEnd()}`;
    const result = textWindow([1, 2, 3, 4]);
    for (const row of result.rows) row.cells = [long(row.row, 1), long(row.row, 2)];
    const scrollWidth = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return this.matches('span') && this.textContent?.includes('long value') ? 400 : 0;
    });
    try {
      mount(async () => result, { rowPicking: { maxRows: 10, onCite: vi.fn() } });
      const first = await screen.findByRole('button', { name: long(3, 1) });
      const second = screen.getByRole('button', { name: long(3, 2) });
      await user.click(rowButton(2));
      await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
      expect(rowButton(3)).toHaveFocus();
      const cite = screen.getByRole('button', { name: '인용' });
      await user.tab();
      expect(cite).toHaveFocus();
      await user.tab({ shift: true });
      expect(rowButton(3)).toHaveFocus();
      await user.tab({ shift: true });
      expect(screen.getByRole('combobox', { name: '구분자' })).toHaveFocus();
      await user.tab();
      expect(rowButton(3)).toHaveFocus();

      await user.keyboard('{ArrowRight}');
      expect(first).toHaveFocus();
      await user.keyboard('{ArrowRight}');
      expect(second).toHaveFocus();
      await user.keyboard(' ');
      const fullValue = await screen.findByRole('dialog', { name: '셀 전체 값' });
      expect(fullValue).toHaveTextContent(long(3, 2));
      await user.keyboard('{Escape}');
      await waitFor(() => expect(second).toHaveFocus());
      await user.keyboard('{ArrowLeft}{ArrowLeft}');
      expect(rowButton(3)).toHaveFocus();
      expect(rowButton(3)).toHaveAttribute('aria-pressed', 'true');
    } finally {
      scrollWidth.mockRestore();
    }
  });

  it.each(['initial range', 'changed range'])('describes clipped-value shortcuts on the focused row (%s)', async range => {
    const user = userEvent.setup();
    mount(async () => textWindow([1, 2, 3]), {
      initialRange: { sheet: null, delimiter: 'comma', rowFrom: 1, rowTo: 2 },
      rowPicking: { maxRows: 10, onCite: vi.fn() },
    });
    const first = await screen.findByRole('button', { name: '1행', pressed: true });
    if (range === 'changed range') {
      await user.click(rowButton(3));
      expect(first).toHaveAttribute('aria-pressed', 'false');
    } else {
      act(() => first.focus());
    }
    const focused = range === 'changed range' ? rowButton(3) : first;
    expect(focused).toHaveFocus();
    expect(focused).toHaveAccessibleDescription('잘린 셀: 행 번호에서 →, 돌아올 때 ←');
    expect(screen.getByText('잘린 셀: 행 번호에서 →, 돌아올 때 ←')).toBeVisible();
  });

  it('leaves Alt+Right available when the focused row has a clipped value', async () => {
    const long = '0123456789'.repeat(200);
    const result = textWindow([1, 2]);
    result.rows[1]!.cells = [long];
    using scrollWidth = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return this.textContent === long ? 2000 : 0;
    });
    mount(async () => result, { rowPicking: { maxRows: 10, onCite: vi.fn() } });
    await screen.findByRole('button', { name: long });
    const row = rowButton(2);
    act(() => row.focus());
    const arrow = new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true });
    const preventDefault = vi.spyOn(arrow, 'preventDefault');
    fireEvent(row, arrow);
    expect.soft(row).toHaveFocus();
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it.each([false, true])('holds the grid still while a full value is open (selectable: %s)', async selectable => {
    const user = userEvent.setup();
    const long = '0123456789'.repeat(200);
    const result = textWindow(Array.from({ length: 30 }, (_, index) => index + 1));
    result.rows[1]!.cells = [long];
    using scrollWidth = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return this.textContent === long ? 2000 : 0;
    });
    mount(async () => result, selectable ? { rowPicking: { maxRows: 10, onCite: vi.fn() } } : undefined);
    const trigger = await screen.findByRole('button', { name: long });
    const region = screen.getByRole('region', { name: '파일 행' });
    // JSDOM has no layout: make the grid scrollable so the dialog's own scroll lock lets a wheel over it through.
    region.style.overflowY = 'auto';
    Object.defineProperty(region, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(region, 'clientHeight', { configurable: true, value: 240 });
    expect(fireEvent.wheel(region, { deltaY: 156 })).toBe(true);
    await user.click(trigger);
    const fullValue = await screen.findByRole('dialog', { name: '셀 전체 값' });
    expect(fullValue).toHaveFocus();

    // The anchor cannot scroll away under the popover: a wheel over the grid is cancelled and the grid is inert.
    expect(fireEvent.wheel(region, { deltaY: 156 })).toBe(false);
    expect(fireEvent.wheel(fullValue, { deltaY: 40 })).toBe(true);
    expect(region.closest('[aria-hidden="true"]')).not.toBeNull();

    await user.keyboard('{Escape}');
    expect(fullValue).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(region.closest('[aria-hidden="true"]')).toBeNull();
    expect(fireEvent.wheel(region, { deltaY: 156 })).toBe(true);
  });

  it.each([false, true])('keeps each row number fixed at the left across windows (selectable: %s)', async selectable => {
    const largeRow = 1_000_000;
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(textWindow([1, 2], largeRow))
      .mockResolvedValueOnce(textWindow([largeRow]));
    mount(fetchWindow, selectable ? { rowPicking: { maxRows: 10, onCite: vi.fn() } } : undefined);
    const corner = await screen.findByRole('rowheader', { name: '1' });
    expect(corner.closest('thead')).toHaveClass('sticky', 'top-0');
    expect(corner).toHaveClass('sticky', 'left-0');
    expect(screen.getByRole('rowheader', { name: '2' })).toHaveClass('sticky', 'left-0');
    scrollToEnd();
    expect(await screen.findByRole('rowheader', { name: String(largeRow) })).toHaveClass('sticky', 'left-0');
  });

  it('reserves a filler column beside the gutter until data columns arrive', async () => {
    const first = sheetWindow('Summary', [1, 2], 3);
    for (const row of first.rows) row.cells = [];
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(first).mockResolvedValueOnce(sheetWindow('Summary', [3]));
    mount(fetchWindow);
    const table = await screen.findByRole('table', { name: '파일 행' });
    const columnWidths = () => Array.from(table.querySelectorAll('col'), column => column.style.width);
    const widths = columnWidths();
    expect(widths).toHaveLength(2);
    expect(widths[1]).toContain('100cqw');
    scrollToEnd();
    expect(await screen.findByText('Summary 3')).toBeVisible();
    expect(columnWidths()).toHaveLength(2);
    expect(columnWidths()[0]).toBe(widths[0]);
  });

  it('sizes the gutter for the largest accepted row number while keeping data columns stable', async () => {
    const largeRow = 1_000_000;
    const fetchWindow = vi.fn<FetchWindow>().mockResolvedValueOnce(textWindow([1, 2], largeRow))
      .mockResolvedValueOnce(textWindow([largeRow]));
    mount(fetchWindow, { rowPicking: { maxRows: 10, onCite: vi.fn() } });
    const table = await screen.findByRole('table', { name: '파일 행' });
    const columnWidths = () => Array.from(table.querySelectorAll('col'), column => column.style.width);
    const [gutter, ...data] = columnWidths();
    scrollToEnd();
    expect(await screen.findByRole('button', { name: `${largeRow}행` })).toBeVisible();
    const [expandedGutter, ...sameData] = columnWidths();
    expect(expandedGutter).toContain('7ch');
    expect(expandedGutter).not.toBe(gutter);
    expect(sameData).toEqual(data);
  });

  it('keeps column widths and horizontal scroll when wide rows unmount and their window is evicted', async () => {
    const wide = 'wide first window '.repeat(8);
    const wider = 'wider second window '.repeat(12);
    const fetchWindow = vi.fn<FetchWindow>(async ({ from, limit }) => {
      const result = textWindow(Array.from({ length: limit }, (_, index) => from + index), from < 601 ? from + limit : null);
      for (const entry of result.rows) {
        entry.cells.push(entry.row === 2 ? wide : 'short', entry.row === 101 ? wider : 'third column',
          'fourth column value', 'fifth column value', 'sixth column value', 'seventh column value');
        if (entry.row === 101) entry.cells.push('late column');
      }
      return result;
    });
    mount(fetchWindow);
    await screen.findByText(wide.trim());
    const region = screen.getByRole('region', { name: '파일 행' });
    const table = screen.getByRole('table', { name: '파일 행' });
    const columnWidths = () => Array.from(table.querySelectorAll('col'), column => column.style.width);
    const widths = columnWidths();
    expect(getComputedStyle(table).tableLayout).toBe('fixed');
    expect(widths).toHaveLength(8);
    expect(widths.every(Boolean)).toBe(true);
    region.scrollLeft = 150;
    scrollPreview(region, 100 * 24 - 240, 100);
    await screen.findByText(wider.trim());
    expect(screen.queryByText(wide.trim())).toBeNull();
    const extendedWidths = columnWidths();
    const extendedTableWidth = table.style.width;
    expect(extendedWidths.slice(0, widths.length)).toEqual(widths);
    expect(extendedWidths).toHaveLength(widths.length + 1);
    expect(extendedTableWidth).not.toBe('');
    for (let loaded = 200; loaded <= 600; loaded += 100) {
      scrollPreview(region, loaded * 24 - 240, loaded);
      await screen.findByText(`Value ${loaded + 1}`);
    }
    expect(columnWidths()).toEqual(extendedWidths);
    expect(table.style.width).toBe(extendedTableWidth);
    expect(region.scrollLeft).toBe(150);
    scrollPreview(region, 0, 700);
    expect(await screen.findByText(wide.trim())).toBeVisible();
    expect(fetchWindow.mock.calls.filter(([request]) => request.from === 1)).toHaveLength(2);
    expect(columnWidths()).toEqual(extendedWidths);
    expect(table.style.width).toBe(extendedTableWidth);
    expect(region.scrollLeft).toBe(150);
  }, 30_000);

  it('returns to the last focused row when tabbing back from citation', async () => {
    const user = userEvent.setup();
    mount(async () => textWindow([1, 2, 3, 4, 5]), { rowPicking: { maxRows: 10, onCite: vi.fn() } });
    await screen.findByText('Value 4');
    await user.click(rowButton(3));
    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(rowButton(4)).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: '인용' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(rowButton(4)).toHaveFocus();
  });

  it('bounds mounted rows, cites across evicted windows, and re-reads a window for keyboard navigation', async () => {
    const size = 100;
    const windows = 12;
    const onCite = vi.fn();
    const fetchWindow = vi.fn<FetchWindow>(async ({ from }) => textWindow(
      Array.from({ length: size }, (_, index) => from + index),
      from + size <= size * windows ? from + size : null,
    ));
    mount(fetchWindow, { file: { ...file, sizeBytes: 64 * 1024 * 1024 }, rowPicking: { maxRows: 2000, onCite } });
    await screen.findByText('Value 2');
    fireEvent.click(rowButton(2));
    const region = screen.getByRole('region', { name: '파일 행' });
    function scrollTo(offset: number, loaded: number) {
      Object.defineProperties(region, {
        scrollHeight: { configurable: true, value: loaded * 24 },
        clientHeight: { configurable: true, value: 240 },
        scrollTop: { configurable: true, writable: true, value: offset },
      });
      fireEvent.scroll(region);
    }
    for (let page = 1; page < windows; page++) {
      scrollTo(page * size * 24 - 240, page * size);
      await waitFor(() => expect(fetchWindow.mock.calls[page]?.[0].from).toBe(page * size + 1));
      await screen.findByText(`Value ${page * size + 1}`);
    }
    fireEvent.click(rowButton(1101), { shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: '인용' }));
    expect(onCite.mock.calls[0]?.[0]).toEqual({ sheet: null, delimiter: 'comma', rowFrom: 2, rowTo: 1101 });
    const mountedRows = region.querySelectorAll('tr[data-source-row]').length;
    expect(mountedRows).toBeLessThan(80);

    expect(screen.queryByText('Value 2')).toBeNull();
    expect(fetchWindow.mock.calls.filter(([request]) => request.from === 1)).toHaveLength(1);
    const first = rowButton(1);
    fireEvent.click(first);
    act(() => first.focus());
    fireEvent.keyDown(first, { key: 'ArrowDown', shiftKey: true });
    await waitFor(() => expect(rowButton(2)).toHaveFocus());
    expect(fetchWindow.mock.calls.filter(([request]) => request.from === 1)).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '인용' }));
    expect(onCite.mock.lastCall).toEqual([
      { sheet: null, delimiter: 'comma', rowFrom: 1, rowTo: 2 },
      { attachmentId: file.id, sha256 },
    ]);

    scrollTo(0, size * windows);
    expect(await screen.findByText('Value 2')).toBeVisible();
    expect(fetchWindow.mock.calls.filter(([request]) => request.from === 1)).toHaveLength(2);
    fireEvent.click(rowButton(2));
    scrollTo(1100 * 24, size * windows);
    await screen.findByText('Value 1101');
    fireEvent.click(rowButton(1101), { shiftKey: true });
    act(() => rowButton(1101).focus());
    fireEvent.keyDown(rowButton(1101), { key: 'ArrowDown', shiftKey: true });
    await waitFor(() => expect(rowButton(1102)).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: '인용' }));
    expect(onCite.mock.lastCall?.[0]).toMatchObject({ rowFrom: 2, rowTo: 1102 });
  }, 30_000);
});

describe('FilePreview row copy', () => {
  const execCommand = vi.fn();
  const setData = vi.fn();
  const originalExec = Object.getOwnPropertyDescriptor(document, 'execCommand');

  beforeEach(() => {
    execCommand.mockReset().mockImplementation(() => {
      const event = new Event('copy', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: { setData } });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    });
    setData.mockClear();
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
  });

  afterEach(() => {
    if (originalExec) Object.defineProperty(document, 'execCommand', originalExec);
    else Reflect.deleteProperty(document, 'execCommand');
  });

  function mountDownloadable(fetchWindow: FetchWindow, props: Partial<FilePreviewProps> = {}) {
    const registry = createRegistry({
      spaces: [testSpace()],
      groups: [{ id: groupId('overview'), space: spaceId('mars'), icon: House, label: { ko: '개요', en: 'Overview' } }],
      menus: [testMenu()],
    });
    const adapter = testAdapter({ fileDownloadHref: () => '/api/features/attachments/file-1/download' });
    return render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
      <FilePreview file={file} open onOpenChange={vi.fn()} fetchWindow={fetchWindow} {...props} />
    </PlatformProvider></I18nProvider>);
  }

  it.each(['preview.not_found', 'forbidden'] as const)('clears a cited preview when the copy header read returns %s', async refusal => {
    const fetchWindow = vi.fn<FetchWindow>(async ({ from }) => from === 1 ? refusal : textWindow([70, 71]));
    mountDownloadable(fetchWindow, {
      initialRange: { sheet: null, delimiter: 'comma', rowFrom: 70, rowTo: 71 },
      rowPicking: { maxRows: 2, onCite: vi.fn() },
    });
    expect(await screen.findByText('Value 71')).toBeVisible();
    expect(rowButton(70)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: file.name })).toBeVisible();
    expect(screen.getByRole('link', { name: '원본 내려받기' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '행 복사' }));

    expect(await screen.findByText('파일을 열 수 없습니다.')).toBeVisible();
    expect(screen.queryByText('Value 71')).not.toBeInTheDocument();
    expect(screen.queryByText(file.name)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '원본 내려받기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '행 복사' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '인용' })).toBeDisabled();
    expect(screen.queryByText(/70–71행 선택/)).not.toBeInTheDocument();
    expect(setData).not.toHaveBeenCalled();
    expect(execCommand).not.toHaveBeenCalled();
  });

  it('retries a copy header transport failure while retaining the cited preview', async () => {
    const fetchWindow = vi.fn<FetchWindow>()
      .mockResolvedValueOnce(textWindow([70]))
      .mockRejectedValueOnce(new Error('transport failed'))
      .mockResolvedValueOnce(textWindow([1]));
    mountDownloadable(fetchWindow, { initialRange: { sheet: null, delimiter: 'comma', rowFrom: 70, rowTo: 70 } });
    expect(await screen.findByText('Value 70')).toBeVisible();
    const copy = screen.getByRole('button', { name: '행 복사' });
    fireEvent.click(copy);
    expect(await screen.findByText('첫 행을 읽을 수 없어 복사하지 못했습니다.')).toBeVisible();
    expect(screen.getByRole('link', { name: '원본 내려받기' })).toBeVisible();
    expect(copy).toBeEnabled();
    fireEvent.click(copy);
    await waitFor(() => expect(setData).toHaveBeenCalledWith('text/plain', 'Value 1\nValue 70\n'));
  });

  it.each([
    [{ columns: true, cells: false }, false, '일부 열을 생략했습니다.'],
    [{ columns: false, cells: true }, false, '일부 셀의 내용을 줄였습니다.'],
    [{ columns: false, cells: false }, true, '읽을 수 없는 문자를 바꿨습니다.'],
  ] as const)('reports content loss from the separately read copy header (%j / %s)', async (truncated, encodingReplaced, warning) => {
    const fetchWindow = vi.fn<FetchWindow>(async ({ from }) =>
      from === 1 ? { ...textWindow([1]), truncated, encodingReplaced } : textWindow([70]));
    mount(fetchWindow, { initialRange: { sheet: null, delimiter: 'comma', rowFrom: 70, rowTo: 70 } });
    await screen.findByText('Value 70');
    expect(screen.queryByText(warning)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '행 복사' }));

    expect(await screen.findByText('1행을 복사했습니다. ' + warning)).toBeVisible();
    expect(setData).toHaveBeenCalledWith('text/plain', 'Value 1\nValue 70\n');
  });

  it.each(['metaKey', 'ctrlKey', 'contextmenu'] as const)('extends and toggles with %s when copy and citation share a selection', async gesture => {
    const onCite = vi.fn();
    mount(async () => textWindow([1, 2, 3]), { rowPicking: { maxRows: 2, onCite } });
    await screen.findByText('Value 3');
    function modifierPress(row: number) {
      const button = rowButton(row);
      if (gesture === 'contextmenu') {
        fireEvent.mouseDown(button, { ctrlKey: true, button: 0, buttons: 1 });
        expect(fireEvent.contextMenu(button, { ctrlKey: true, button: 0, buttons: 1 })).toBe(false);
        fireEvent.click(button, { detail: 1 });
      } else {
        fireEvent.click(button, { [gesture]: true });
      }
    }
    fireEvent.click(rowButton(2));
    modifierPress(2);
    expect(rowButton(2)).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(rowButton(2));
    modifierPress(3);
    fireEvent.click(screen.getByRole('button', { name: '행 복사' }));
    expect(setData).toHaveBeenCalledWith('text/plain', 'Value 1\nValue 2\nValue 3\n');
    fireEvent.click(screen.getByRole('button', { name: '인용' }));
    expect(onCite).toHaveBeenCalledExactlyOnceWith(
      { sheet: null, delimiter: 'comma', rowFrom: 2, rowTo: 3 }, { attachmentId: file.id, sha256 },
    );
  });

  it.each(['{Enter}', ' '] as const)('selects the focused row with %j after a context-menu-only press', async key => {
    mount(async () => textWindow([1, 2, 3]));
    await screen.findByText('Value 3');
    fireEvent.click(rowButton(2));
    const button = rowButton(3);
    expect(fireEvent.contextMenu(button, { ctrlKey: true, button: 0, buttons: 1 })).toBe(false);
    expect(button).toHaveFocus();
    expect(rowButton(2)).toHaveAttribute('aria-pressed', 'true');
    expect(button).toHaveAttribute('aria-pressed', 'true');

    await userEvent.keyboard(key);

    expect(rowButton(2)).toHaveAttribute('aria-pressed', 'false');
    expect(button).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps modifier clicks as citation row replacements when copy is off', async () => {
    const onCite = vi.fn();
    mount(async () => textWindow([1, 2, 3]), { copyRows: false, rowPicking: { maxRows: 2, onCite } });
    await screen.findByText('Value 3');
    fireEvent.click(rowButton(2));
    expect(fireEvent.contextMenu(rowButton(3), { ctrlKey: true, button: 0, buttons: 1 })).toBe(true);
    fireEvent.click(rowButton(3), { ctrlKey: true });
    fireEvent.click(screen.getByRole('button', { name: '인용' }));
    expect(onCite).toHaveBeenCalledExactlyOnceWith(
      { sheet: null, delimiter: 'comma', rowFrom: 3, rowTo: 3 }, { attachmentId: file.id, sha256 },
    );
    expect(screen.queryByRole('button', { name: '행 복사' })).not.toBeInTheDocument();
  });

  it('gives the copy limit and download hint across an evicted window', async () => {
    const size = 100;
    const windows = 7;
    const fetchWindow = vi.fn<FetchWindow>(async ({ from }) => textWindow(
      Array.from({ length: size }, (_, index) => from + index),
      from + size <= size * windows ? from + size : null,
    ));
    mountDownloadable(fetchWindow);
    await screen.findByText('Value 2');
    fireEvent.click(rowButton(2));
    const region = screen.getByRole('region', { name: '파일 행' });
    for (let page = 1; page < windows; page++) {
      scrollPreview(region, page * size * 24 - 240, page * size);
      await screen.findByText('Value ' + (page * size + 1));
    }
    expect(screen.queryByText('Value 2')).not.toBeInTheDocument();
    fireEvent.click(rowButton(601), { shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: '행 복사' }));
    expect(await screen.findByText(/한 번에 최대 100행까지 복사할 수 있습니다.*원본 내려받기/)).toBeVisible();
    expect(execCommand).not.toHaveBeenCalled();
    expect(fetchWindow.mock.calls.filter(([request]) => request.from === 1)).toHaveLength(1);
  }, 30_000);

  it('gives the copy limit and download hint when an evicted boundary contains sparse rows', async () => {
    const size = 100;
    const windows = 7;
    const secondFrom = 1099;
    const fetchWindow = vi.fn<FetchWindow>(async ({ from }) => {
      if (from === 1) {
        const rows = [1, ...Array.from({ length: size - 1 }, (_, index) => 1000 + index)];
        return sheetWindow('Raw data', rows, secondFrom);
      }
      return sheetWindow('Raw data', Array.from({ length: size }, (_, index) => from + index),
        from < secondFrom + (windows - 2) * size ? from + size : null);
    });
    mountDownloadable(fetchWindow);
    await screen.findByText('Raw data 1000');
    fireEvent.click(rowButton(1000));
    const region = screen.getByRole('region', { name: '파일 행' });
    for (let page = 1; page < windows; page++) {
      scrollPreview(region, page * size * 24 - 240, page * size);
      await screen.findByText('Raw data ' + (secondFrom + (page - 1) * size));
    }
    expect(screen.queryByText('Raw data 1000')).not.toBeInTheDocument();
    scrollPreview(region, (size + 20) * 24, windows * size);
    fireEvent.click(rowButton(secondFrom + 20), { shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: '행 복사' }));

    expect(screen.getByText(/선택한 행 전체를 읽을 수 없습니다|한 번에 최대 100행/))
      .toHaveTextContent(/한 번에 최대 100행까지 복사할 수 있습니다.*원본 내려받기/);
    expect(execCommand).not.toHaveBeenCalled();
    expect(fetchWindow.mock.calls.filter(([request]) => request.from === 1)).toHaveLength(1);
  }, 30_000);

  it('copies selected rows by default using the button, with row 1 and guarded spreadsheet cells', async () => {
    const result = textWindow([1, 2, 3, 4]);
    result.rows[1]!.cells = ['=1+1', '+2', '-3', '@SUM(1)', 'embedded\ttab', 'line\nbreak'];
    mount(async () => result, undefined, { strict: true });
    await screen.findByText('Value 4');
    fireEvent.click(rowButton(2));
    fireEvent.click(rowButton(3), { shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: '행 복사' }));

    expect(setData).toHaveBeenCalledWith('text/plain', `Value 1\n'=1+1\t'+2\t'-3\t'@SUM(1)\t"embedded\ttab"\t"line\nbreak"\nValue 3\n`);
    expect(setData).toHaveBeenCalledWith('text/html', expect.stringMatching(/<table>.*<th[^>]*>Value 1<\/th>.*<td[^>]*>'=1\+1<\/td>/));
    expect(await screen.findByText('2행을 복사했습니다.')).toBeVisible();
  });

  it.each(['metaKey', 'ctrlKey'] as const)('copies from focused grid with %s+C and includes selected row 1 only once', async modifier => {
    mount(async () => textWindow([1, 2, 3]), undefined, { strict: true });
    await screen.findByText('Value 2');
    fireEvent.click(rowButton(1));
    fireEvent.click(rowButton(2), { [modifier]: true });
    act(() => rowButton(2).focus());
    fireEvent.keyDown(rowButton(2), { key: 'c', [modifier]: true });

    expect(setData).toHaveBeenCalledWith('text/plain', 'Value 1\nValue 2\n');
    expect(await screen.findByText('2행을 복사했습니다.')).toBeVisible();
  });

  it('toggles off a single selected row with a modifier click', async () => {
    mount(async () => textWindow([1, 2]));
    await screen.findByText('Value 2');
    fireEvent.click(rowButton(2));
    fireEvent.click(rowButton(2), { ctrlKey: true });
    expect(rowButton(2)).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: '행 복사' })).toBeDisabled();
  });

  it('copies a cited sheet range with the first row from the same sheet', async () => {
    const fetchWindow = vi.fn<FetchWindow>(async ({ from }) => sheetWindow('Raw data', from === 1 ? [1] : [70, 71]));
    mount(fetchWindow, { initialRange: { sheet: 'Raw data', delimiter: null, rowFrom: 70, rowTo: 71 } }, { strict: true });
    await screen.findByText('Raw data 71');
    fireEvent.click(screen.getByRole('button', { name: '행 복사' }));
    expect(fetchWindow).toHaveBeenCalledWith({ attachmentId: file.id, sheet: 'Raw data', from: 1, limit: 1 }, expect.any(AbortSignal));
    await waitFor(() => expect(setData).toHaveBeenCalledWith('text/plain', 'Raw data 1\nRaw data 70\nRaw data 71\n'));
  });

  it('refuses the whole selection when it exceeds 100 loaded rows', async () => {
    const fetchWindow = vi.fn<FetchWindow>()
      .mockResolvedValueOnce(textWindow(Array.from({ length: 100 }, (_, i) => i + 1), 101))
      .mockResolvedValueOnce(textWindow([101]));
    mount(fetchWindow, { initialRange: { sheet: null, delimiter: 'comma', rowFrom: 1, rowTo: 101 } });
    await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(2));
    await screen.findByText('101행'); // The second window is on screen, not only requested: copying earlier answers that the rows are unreadable.
    fireEvent.click(screen.getByRole('button', { name: '행 복사' }));

    expect(execCommand).not.toHaveBeenCalled();
    expect(await screen.findByText('한 번에 최대 100행까지 복사할 수 있습니다.')).toBeVisible();
  });

  it('writes both clipboard flavors through the secure API within the click', async () => {
    class FakeClipboardItem {
      constructor(readonly entries: Record<string, Blob>) {}
    }
    const write = vi.fn(async (_items: FakeClipboardItem[]) => {});
    vi.stubGlobal('ClipboardItem', FakeClipboardItem);
    vi.stubGlobal('isSecureContext', true);
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } });
    try {
      mount(async () => textWindow([1, 2]));
      await screen.findByText('Value 2');
      fireEvent.click(rowButton(2));
      fireEvent.click(screen.getByRole('button', { name: '행 복사' }));
      expect(write).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({
        entries: { 'text/plain': expect.any(Blob), 'text/html': expect.any(Blob) },
      })]);
      expect(execCommand).not.toHaveBeenCalled();
      expect(await screen.findByText('1행을 복사했습니다.')).toBeVisible();
    } finally {
      vi.unstubAllGlobals();
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('exposes the adapter download link after a successful preview and names it in the limit message', async () => {
    const href = '/api/features/attachments/file-1/download';
    const registry = createRegistry({
      spaces: [testSpace()],
      groups: [{ id: groupId('overview'), space: spaceId('mars'), icon: House, label: { ko: '개요', en: 'Overview' } }],
      menus: [testMenu()],
    });
    const adapter = testAdapter({ fileDownloadHref: () => href });
    const fetchWindow = vi.fn<FetchWindow>()
      .mockResolvedValueOnce(textWindow(Array.from({ length: 100 }, (_, i) => i + 1), 101))
      .mockResolvedValueOnce(textWindow([101]));
    render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
      <FilePreview file={file} open onOpenChange={vi.fn()} fetchWindow={fetchWindow}
        initialRange={{ sheet: null, delimiter: 'comma', rowFrom: 1, rowTo: 101 }} />
    </PlatformProvider></I18nProvider>);
    expect(screen.queryByRole('link', { name: '원본 내려받기' })).not.toBeInTheDocument();
    const link = await screen.findByRole('link', { name: '원본 내려받기' });
    expect(link).toHaveAttribute('href', href);
    expect(link).toHaveAttribute('download', file.name);
    await waitFor(() => expect(fetchWindow).toHaveBeenCalledTimes(2));
    await screen.findByText('101행'); // The second window is on screen, not only requested: copying earlier answers that the rows are unreadable.
    fireEvent.click(screen.getByRole('button', { name: '행 복사' }));
    expect(await screen.findByText(/위의 ‘원본 내려받기’를 이용하세요/)).toBeVisible();
  });

  it('lets a consumer opt out of selection and clipboard handling', async () => {
    mount(async () => textWindow([1, 2]), { copyRows: false });
    await screen.findByText('Value 2');
    const grid = screen.getByRole('region', { name: '파일 행' });
    act(() => grid.focus());
    expect(fireEvent.keyDown(grid, { key: 'c', ctrlKey: true })).toBe(true);
    expect(screen.queryByRole('button', { name: '2행' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '행 복사' })).not.toBeInTheDocument();
    expect(execCommand).not.toHaveBeenCalled();
  });

  it('keeps the same citation and source alongside the copy action', async () => {
    const onCite = vi.fn();
    mount(async () => textWindow([1, 2, 3]), { rowPicking: { maxRows: 2, onCite } }, { strict: true });
    await screen.findByText('Value 2');
    fireEvent.click(rowButton(2));
    fireEvent.click(rowButton(3), { shiftKey: true });
    expect(screen.getByRole('button', { name: '행 복사' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '인용' }));
    expect(onCite).toHaveBeenCalledExactlyOnceWith(
      { sheet: null, delimiter: 'comma', rowFrom: 2, rowTo: 3 }, { attachmentId: file.id, sha256 },
    );
  });
});
