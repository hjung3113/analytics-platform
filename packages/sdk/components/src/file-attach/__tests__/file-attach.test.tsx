import {
  UPLOAD_FILE_MAX_BYTES_BY_PROFILE,
  groupId,
  spaceId,
  type ActionResponse,
  type UploadFileInput,
  type UploadedFile,
} from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { noContext, testAdapter, testSpace } from '@ap/kernel/testing';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { FileAttachButton, type FileAttachButtonProps, type FileAttachBatchDropZoneOptions, type FileAttachBatchReceipt } from '../FileAttachButton';
import { FileLink } from '../FileLink';

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), space: spaceId('mars'), icon: House, label: { ko: '개요', en: 'Overview' } }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, path: '/', icon: House, pageType: 'overview',
    label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, permission: 'platform:view',
    requiresScope: false, context: noContext, pageKeys: [],
    features: { export: false, savedView: false, annotate: false, compare: false },
  }],
});

const uploaded: UploadedFile = { id: 'stored-file', name: 'stored.csv', size: 4, mimeType: 'text/csv' };
const reply = { version: null, fieldErrors: [], replayed: false, correlationId: 'fixture' };
const success: ActionResponse<UploadedFile> = { ...reply, outcome: 'ok', data: uploaded };
const failure: ActionResponse<UploadedFile> = { ...reply, outcome: 'error', data: null, message: 'storage_error' };

function pendingUpload() {
  let resolve!: (response: ActionResponse<UploadedFile>) => void;
  const promise = new Promise<ActionResponse<UploadedFile>>(finish => { resolve = finish; });
  return { promise, resolve };
}

type Ports = NonNullable<Parameters<typeof testAdapter>[0]> & { fileDownloadHref?: (id: string) => string | null };

function renderWithPorts(node: ReactNode, ports?: Ports, options?: { reactStrictMode: boolean }) {
  const adapter = testAdapter(ports);
  function Providers({ children }: { children: ReactNode }) {
    return <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{children}</PlatformProvider></I18nProvider>;
  }
  return render(node, { wrapper: Providers, ...options });
}

function batchAttachment(dropZone: Extract<FileAttachButtonProps, { onUploaded?: never }>['dropZone'], generation?: string) {
  return <FileAttachButton profile="data-file" accept={['.csv', '.batch.json']} dropZone={dropZone}
    {...(generation === undefined ? {} : { generation })}>
    {({ button, rows }) => <section aria-label="첨부">
      <header data-testid="attachment-header">{button}</header>
      <div>{rows}</div>
    </section>}
  </FileAttachButton>;
}

function attachment(options: Partial<Extract<FileAttachButtonProps, { onUploaded: (file: UploadedFile) => void }>> = {}) {
  return <FileAttachButton profile="data-file" accept={['.csv', '.batch.json']} onUploaded={() => {}} {...options}>
    {({ button, rows }) => <section aria-label="첨부">
      <header data-testid="attachment-header">{button}</header>
      <div>{rows}</div>
    </section>}
  </FileAttachButton>;
}

const makeFile = (name = 'rows.csv') => new File(['a,b\n'], name, { type: 'text/csv' });

function picker() {
  return screen.getByTestId('attachment-header').querySelector<HTMLInputElement>('input[type="file"]')!;
}

function pick(...files: File[]) {
  fireEvent.change(picker(), { target: { files } });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('FileAttachButton', () => {
  it('provides one labelled native button in the caller header and opens its hidden picker', () => {
    renderWithPorts(attachment(), { uploadFile: vi.fn() });
    const header = within(screen.getByTestId('attachment-header'));
    const button = header.getByRole('button', { name: '파일 첨부' });
    expect(header.getAllByRole('button')).toEqual([button]);
    expect(button.tagName).toBe('BUTTON');
    const openPicker = vi.spyOn(picker(), 'click');
    fireEvent.click(button);
    expect(openPicker).toHaveBeenCalledOnce();
  });

  it('shows the disabled reason and keeps the picker closed', () => {
    renderWithPorts(attachment({ disabled: true, disabledReason: '첨부 권한이 없습니다.' }), { uploadFile: vi.fn() });
    const button = screen.getByRole('button', { name: '파일 첨부' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('첨부 권한이 없습니다.');
    const openPicker = vi.spyOn(picker(), 'click');
    fireEvent.click(button);
    expect(openPicker).not.toHaveBeenCalled();
  });

  it.each([['default', '32 MB', '32.1 MB'], ['data-file', '64 MB', '64.1 MB']] as const)(
    'refuses a file over the %s cap before sending it',
    (profile, maximum, shownSize) => {
      const uploadFile = vi.fn();
      renderWithPorts(attachment({ profile }), { uploadFile });
      const file = makeFile();
      Object.defineProperty(file, 'size', { value: UPLOAD_FILE_MAX_BYTES_BY_PROFILE[profile] + 1 });
      pick(file);
      expect(uploadFile).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent(`${maximum}를 넘는 파일은 올릴 수 없습니다.`);
      expect(screen.getByText(shownSize)).toBeVisible();
    },
  );

  it('refuses a file with the wrong extension before sending it', () => {
    const uploadFile = vi.fn();
    renderWithPorts(attachment(), { uploadFile });
    pick(makeFile('rows.csv.exe'));
    expect(uploadFile).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('올릴 수 있는 파일 형식은 .csv, .batch.json입니다.');
  });

  it('shows an indeterminate meter until real progress arrives, then updates it', () => {
    const pending = pendingUpload();
    const uploadFile = vi.fn((_input: UploadFileInput) => pending.promise);
    renderWithPorts(attachment(), { uploadFile });
    pick(makeFile());

    const meter = () => screen.getByRole('progressbar', { name: 'rows.csv 올리는 중' });
    expect(screen.getByText('4 B')).toBeVisible();
    expect(meter()).not.toHaveAttribute('value');
    expect(meter()).not.toHaveAttribute('aria-valuenow');
    const report = uploadFile.mock.calls[0]![0].onProgress!;
    act(() => report(1, 4));
    expect(meter()).toHaveAttribute('aria-valuenow', '25');
    expect(screen.getByText('25%')).toBeVisible();
    act(() => report(3, 4));
    expect(meter()).toHaveAttribute('aria-valuenow', '75');
  });

  it('aborts a cancelled request and ignores its late success', async () => {
    const pending = pendingUpload();
    const uploadFile = vi.fn((_input: UploadFileInput, _signal?: AbortSignal) => pending.promise);
    const onUploaded = vi.fn();
    renderWithPorts(attachment({ onUploaded }), { uploadFile });
    pick(makeFile());

    const cancel = screen.getByRole('button', { name: '올리기 취소' });
    cancel.focus();
    fireEvent.click(cancel);
    expect(uploadFile.mock.calls[0]![1]?.aborted).toBe(true);
    expect(screen.queryByText('rows.csv')).toBeNull();
    expect(screen.getByRole('button', { name: '파일 첨부' })).toHaveFocus();
    await act(async () => pending.resolve(success));
    expect(onUploaded).not.toHaveBeenCalled();
  });

  it('offers retry after a server error and sends the original key and file again', async () => {
    const uploadFile = vi.fn<(input: UploadFileInput) => Promise<ActionResponse<UploadedFile>>>()
      .mockResolvedValueOnce(failure).mockResolvedValueOnce(success);
    renderWithPorts(attachment(), { uploadFile });
    const file = makeFile();
    pick(file);

    const retry = await screen.findByRole('button', { name: '다시 시도' });
    expect(screen.getByRole('alert')).toHaveTextContent('파일을 올리지 못했습니다.');
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText(file.name)).toBeNull());

    const [first, second] = uploadFile.mock.calls.map(([input]) => input);
    expect(first?.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(second?.idempotencyKey).toBe(first?.idempotencyKey);
    expect(second?.file).toBe(file);
  });

  // The unsupported_type case uses the default profile, whose MIME policy refuses text/csv; the others are injected responses.
  it.each([
    ['type_mismatch', ['file'], 'data-file', 'CSV·텍스트는 UTF-8로, Excel 파일은 .xlsx 통합 문서로 새로 저장한 뒤 다시 골라 올리세요.'],
    ['invalid_filename', ['file', 'name'], 'data-file', '이 파일 이름은 쓸 수 없습니다. 이름을 바꾼 뒤 다시 골라 올리세요.'],
    ['too_large', ['file'], 'data-file', '를 넘는 파일은 올릴 수 없습니다.'],
    ['unsupported_type', ['file'], 'default', '이 형식의 파일은 올릴 수 없습니다. 다른 형식으로 저장한 파일을 골라 올리세요.'],
  ] as const)('shows how to replace a file the server refuses (%s at %j, %s profile), without a same-file retry', async (code, path, profile, guidance) => {
    const uploadFile = vi.fn<(input: UploadFileInput) => Promise<ActionResponse<UploadedFile>>>()
      .mockResolvedValueOnce({ ...reply, outcome: 'invalid', data: null, message: 'refused', fieldErrors: [{ path: [...path], code }] });
    renderWithPorts(attachment({ profile, accept: ['.csv', '.xlsx'] }), { uploadFile });
    const file = makeFile();
    pick(file);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(guidance);
    // The picker's suffix list would contradict a refusal of a file that already passed it.
    if (code !== 'too_large') expect(alert).not.toHaveTextContent('.csv, .xlsx');
    expect(screen.getByText(file.name)).toBeVisible();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(screen.getByRole('button', { name: '목록에서 지우기' })).toBeVisible();
  });

  it('keeps a same-file retry for a refusal of the request rather than the file', async () => {
    const uploadFile = vi.fn<(input: UploadFileInput) => Promise<ActionResponse<UploadedFile>>>()
      .mockResolvedValueOnce({ ...reply, outcome: 'invalid', data: null, message: 'Malformed request', fieldErrors: [{ path: ['file'], code: 'malformed' }] });
    renderWithPorts(attachment(), { uploadFile });
    pick(makeFile());

    expect(await screen.findByRole('alert')).toHaveTextContent('파일을 올리지 못했습니다.');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeVisible();
  });

  it('asks the user to sign in and pick the file again, without offering a same-file retry', async () => {
    const uploadFile = vi.fn<(input: UploadFileInput) => Promise<ActionResponse<UploadedFile>>>()
      .mockResolvedValueOnce({ ...failure, outcome: 'unknown', message: 'upload_relogin_required' });
    renderWithPorts(attachment(), { uploadFile });
    const file = makeFile();
    pick(file);

    expect(await screen.findByRole('alert')).toHaveTextContent('다시 로그인한 뒤 파일을 다시 골라 올리세요');
    expect(screen.getByText(file.name)).toBeVisible();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '목록에서 지우기' }));
    expect(screen.queryByText(file.name)).toBeNull();
    expect(uploadFile).toHaveBeenCalledOnce();
  });

  it('delivers the stored file for a matching extension, ignoring case and supporting suffixes', async () => {
    const onUploaded = vi.fn();
    const uploadFile = vi.fn().mockResolvedValue(success);
    renderWithPorts(attachment({ onUploaded, profile: 'default' }), { uploadFile });
    pick(makeFile('ROWS.BATCH.JSON'));

    await waitFor(() => expect(onUploaded).toHaveBeenCalledExactlyOnceWith(uploaded));
    expect(uploadFile).toHaveBeenCalledWith(expect.objectContaining({ profile: 'default' }), expect.any(AbortSignal));
  });

  it('allows multiple files, each with a distinct key, when opted in', async () => {
    const uploadFile = vi.fn<(input: UploadFileInput) => Promise<ActionResponse<UploadedFile>>>().mockResolvedValue(success);
    const onUploaded = vi.fn();
    renderWithPorts(attachment({ multiple: true, onUploaded }), { uploadFile });

    expect(picker()).toHaveAttribute('multiple');
    pick(makeFile('first.csv'), makeFile('second.csv'));
    await waitFor(() => expect(onUploaded).toHaveBeenCalledTimes(2));
    const keys = uploadFile.mock.calls.map(([input]) => input.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
  });

  it('clears the rows and aborts old uploads when the caller target changes', async () => {
    const pending = pendingUpload();
    const uploadFile = vi.fn((_input: UploadFileInput, _signal?: AbortSignal) => pending.promise);
    const onUploaded = vi.fn();
    const { rerender } = renderWithPorts(attachment({ generation: 'first', onUploaded }), { uploadFile });
    pick(makeFile());

    rerender(attachment({ generation: 'second', onUploaded }));
    expect(uploadFile.mock.calls[0]![1]?.aborted).toBe(true);
    expect(screen.queryByText('rows.csv')).toBeNull();
    await act(async () => pending.resolve(success));
    expect(onUploaded).not.toHaveBeenCalled();
  });

  it('shows a reason in place of the picker when the upload port is absent', () => {
    renderWithPorts(attachment());
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('이 환경에서는 파일을 올릴 수 없습니다.')).toBeVisible();
  });
});

const dropZone = () => screen.getByRole('group', { name: '파일이나 폴더를 끌어 놓으세요.' });
const fileItem = (entry: unknown) => ({ kind: 'file', webkitGetAsEntry: () => entry, getAsFile: () => null });
const fileEntry = (file: File) => ({
  isFile: true, isDirectory: false, name: file.name, file: (read: (file: File) => void) => read(file),
});

function folder(name: string, ...batches: unknown[][]) {
  return {
    isDirectory: true, name,
    createReader: () => ({ readEntries: (read: (entries: unknown[]) => void) => read(batches.shift() ?? []) }),
  };
}

describe('FileAttachButton drop zone', () => {
  describe.each([{ waitStatus: undefined }, { waitStatus: {} }])('with waitStatus=$waitStatus', ({ waitStatus }) => {
    it.each([
      { sortPending: undefined, rows: ['file10', 'file4', 'file2', 'file02', 'file3', 'file1'],
        sends: ['file10', 'file4', 'file2', 'file02', 'file3', 'file1'] },
      { sortPending: 'name', rows: ['file1', 'file2', 'file02', 'file3', 'file4', 'file10'],
        sends: ['file2', 'file02', 'file1', 'file3', 'file4', 'file10'] },
    ] as const)('orders pending rows and sends across selections with sortPending=$sortPending', async ({ sortPending, rows, sends }) => {
      const active = pendingUpload();
      const uploadFile = vi.fn<NonNullable<Ports['uploadFile']>>()
        .mockReturnValueOnce(active.promise).mockReturnValueOnce(active.promise).mockResolvedValue(success);
      const onFiles = vi.fn();
      const first = ['file10', 'file4', 'file2', 'file02'].map(name => makeFile(`${name}.csv`));
      const second = ['file3', 'file1'].map(name => makeFile(`${name}.csv`));
      renderWithPorts(attachment({ dropZone: { ...(sortPending && { sortPending }), ...(waitStatus && { waitStatus }), onFiles } }), { uploadFile });
      pick(...first);
      pick(...second);
      expect(onFiles.mock.calls).toEqual([[first, []], [second, []]]);
      expect.soft(screen.getAllByRole('listitem').map(row => row.querySelector('[title]')?.textContent))
        .toEqual(rows.map(name => `${name}.csv`));
      await act(async () => active.resolve(success));
      expect(uploadFile.mock.calls.map(([{ name }]) => name)).toEqual(sends.map(name => `${name}.csv`));
    });
  });

  it('rejoins the pending rows and send queue by name on Retry', async () => {
    const active = pendingUpload();
    const uploadFile = vi.fn<NonNullable<Ports['uploadFile']>>()
      .mockResolvedValueOnce(failure).mockReturnValueOnce(active.promise).mockReturnValueOnce(active.promise)
      .mockResolvedValue(success);
    renderWithPorts(attachment({ dropZone: { sortPending: 'name' } }), { uploadFile });
    pick(makeFile('file2.csv'));
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    pick(makeFile('file1.csv'), makeFile('file3.csv'), makeFile('file10.csv'));
    fireEvent.click(retry);
    expect.soft(screen.getAllByRole('listitem').map(row => row.querySelector('[title]')?.textContent))
      .toEqual(['file1.csv', 'file2.csv', 'file3.csv', 'file10.csv']);
    await act(async () => active.resolve(success));
    expect(uploadFile.mock.calls.map(([{ name }]) => name))
      .toEqual(['file2.csv', 'file1.csv', 'file3.csv', 'file2.csv', 'file10.csv']);
    expect(uploadFile.mock.calls[3]![0].idempotencyKey).toBe(uploadFile.mock.calls[0]![0].idempotencyKey);
  });

  it('requeues equal numeric filenames in the same order as the rows and delivers in picker order', async () => {
    vi.useFakeTimers();
    try {
      const capacity = { ...failure, capacity: { reason: 'busy' as const, retryAfterSeconds: 1 } };
      const files = ['file10.csv', 'file02.csv', 'file2.csv', 'file002.csv'];
      const onBatchUploaded = vi.fn();
      const uploadFile = vi.fn<NonNullable<Ports['uploadFile']>>()
        .mockResolvedValueOnce(capacity).mockResolvedValueOnce(capacity)
        .mockImplementation(async ({ name }) => ({ ...success, data: { ...uploaded, name } }));
      renderWithPorts(batchAttachment({ sortPending: 'name', maxFiles: 4, onBatchUploaded }), { uploadFile });
      pick(...files.map(makeFile), makeFile('file1.csv'));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(screen.getByText('file1.csv').closest('li')).toHaveTextContent('한 번에 파일 4개까지');
      const names = () => uploadFile.mock.calls.map(([{ name }]) => name);
      expect(names()).toEqual(files.slice(1, 3));
      const ordered = ['file02.csv', 'file2.csv', 'file002.csv', 'file10.csv'];
      expect(screen.getAllByRole('listitem').map(row => row.querySelector('[title]')?.textContent)
        .filter(name => name !== 'file1.csv')).toEqual(ordered);
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(names()).toEqual([...files.slice(1, 3), ...ordered]);
      expect(onBatchUploaded).not.toHaveBeenCalled();
      fireEvent.click(within(screen.getByText('file1.csv').closest('li')!).getByRole('button', { name: '목록에서 지우기' }));
      expect(onBatchUploaded).toHaveBeenCalledExactlyOnceWith(files.map(name => ({ ...uploaded, name })));
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts a new upload session if the sorting option changes', () => {
    const uploadFile = vi.fn<NonNullable<Ports['uploadFile']>>().mockReturnValue(pendingUpload().promise);
    const { rerender } = renderWithPorts(attachment({ dropZone: {} }), { uploadFile });
    pick(makeFile('a.csv'));
    rerender(attachment({ dropZone: { sortPending: 'name' } }));
    expect(uploadFile.mock.calls[0]![1]?.aborted).toBe(true);
    expect(screen.queryByText('a.csv')).toBeNull();
  });

  it('uses the browser file list when directory entries are unavailable and keeps adapter progress', async () => {
    const pending = pendingUpload();
    const uploadFile = vi.fn((_input: UploadFileInput) => pending.promise);
    const onUploaded = vi.fn();
    renderWithPorts(attachment({ dropZone: {}, onUploaded }), { uploadFile });
    const file = makeFile('ROWS.BATCH.JSON');

    expect(fireEvent.dragOver(dropZone(), { dataTransfer: { types: ['Files'] } })).toBe(false);
    fireEvent.drop(dropZone(), { dataTransfer: { items: [{ kind: 'file', getAsFile: () => file }], files: [file] } });
    await waitFor(() => expect(uploadFile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ file, profile: 'data-file' }), expect.any(AbortSignal),
    ));
    const meter = () => screen.getByRole('progressbar', { name: 'ROWS.BATCH.JSON 올리는 중' });
    expect(meter()).not.toHaveAttribute('aria-valuenow');
    act(() => uploadFile.mock.calls[0]![0].onProgress?.(1, file.size));
    expect(meter()).toHaveAttribute('aria-valuenow', '25');
    await act(async () => pending.resolve(success));
    expect(onUploaded).toHaveBeenCalledExactlyOnceWith(uploaded);
  });

  it('reads nested folders and all reader batches alongside dropped files', async () => {
    const uploadFile = vi.fn<(input: UploadFileInput) => Promise<ActionResponse<UploadedFile>>>().mockResolvedValue(success);
    renderWithPorts(attachment({ dropZone: {} }), { uploadFile });
    const loose = makeFile('loose.csv');
    const nested = makeFile('nested.csv');
    const later = makeFile('later.csv');
    const directory = folder('outer', [folder('inner', [fileEntry(nested)])], [fileEntry(later)]);
    fireEvent.drop(dropZone(), { dataTransfer: { items: [fileItem(fileEntry(loose)), fileItem(directory)], files: [loose] } });

    await waitFor(() => expect(uploadFile.mock.calls.map(([input]) => input.file)).toEqual([loose, nested, later]));
  });

  it('reports each refusal and counts only otherwise valid files against the batch limit', async () => {
    const uploadFile = vi.fn().mockResolvedValue(success);
    const onFiles = vi.fn();
    renderWithPorts(attachment({ dropZone: { maxFiles: 1, maxFileBytes: 4, onFiles } }), { uploadFile });
    const wrongType = makeFile('rows.exe');
    const oversize = new File(['12345'], 'large.csv');
    const accepted = makeFile('at-limit.csv');
    const excess = makeFile('excess.csv');
    fireEvent.drop(dropZone(), { dataTransfer: { files: [wrongType, oversize, accepted, excess] } });

    await waitFor(() => expect(onFiles).toHaveBeenCalledExactlyOnceWith([accepted], [
      { file: wrongType, reason: 'type' }, { file: oversize, reason: 'size' }, { file: excess, reason: 'count' },
    ]));
    expect(uploadFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ file: accepted }), expect.any(AbortSignal));
    expect(screen.getAllByRole('alert')).toHaveLength(3);
    expect(screen.getByRole('status')).toHaveTextContent('파일 1개 선택, 3개 거절');
  });

  it.each(['higher', 'NaN'] as const)('keeps the profile cap when a drop zone limit is %s', async (limit) => {
    const cap = UPLOAD_FILE_MAX_BYTES_BY_PROFILE['data-file'];
    const uploadFile = vi.fn();
    const onFiles = vi.fn();
    const maxFileBytes = limit === 'higher' ? cap + 1 : NaN;
    renderWithPorts(attachment({ dropZone: { maxFileBytes, onFiles } }), { uploadFile });
    const file = makeFile();
    Object.defineProperty(file, 'size', { value: cap + 1 });
    fireEvent.drop(dropZone(), { dataTransfer: { files: [file] } });

    await waitFor(() => expect(onFiles).toHaveBeenCalledExactlyOnceWith([], [{ file, reason: 'size' }]));
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('uses one native keyboard control for picking multiple files with the same validation', async () => {
    const user = userEvent.setup();
    const onFiles = vi.fn();
    const uploadFile = vi.fn().mockResolvedValue(success);
    renderWithPorts(attachment({ dropZone: { maxFiles: 2, onFiles } }), { uploadFile });
    const button = within(dropZone()).getByRole('button', { name: '파일 선택' });
    const openPicker = vi.spyOn(picker(), 'click');
    expect(picker()).toHaveAttribute('multiple');
    await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard('{Enter} ');
    expect(openPicker).toHaveBeenCalledTimes(2);
    const first = makeFile('first.csv');
    const second = makeFile('second.csv');
    const third = makeFile('third.csv');
    pick(first, second, third);
    await waitFor(() => expect(onFiles).toHaveBeenCalledExactlyOnceWith([first, second], [{ file: third, reason: 'count' }]));
    expect(uploadFile).toHaveBeenCalledTimes(2);
  });

  it('reports an unreadable folder while still sending readable siblings', async () => {
    const uploadFile = vi.fn().mockResolvedValue(success);
    const onFiles = vi.fn();
    renderWithPorts(attachment({ dropZone: { onFiles } }), { uploadFile });
    const file = makeFile();
    const unreadable = {
      isDirectory: true, name: 'locked',
      createReader: () => ({ readEntries: (_read: unknown, fail: (error: Error) => void) => fail(new Error()) }),
    };
    fireEvent.drop(dropZone(), { dataTransfer: { items: [fileItem(unreadable), fileItem(fileEntry(file))], files: [file] } });
    await waitFor(() => expect(onFiles).toHaveBeenCalledExactlyOnceWith([file], [{ name: 'locked', reason: 'read' }]));
    expect(uploadFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ file }), expect.any(AbortSignal));
    expect(screen.getByRole('alert')).toHaveTextContent('파일이나 폴더를 읽지 못했습니다.');
    expect(screen.getByText('locked')).toBeVisible();
  });

  it.each(['generation', 'disabled'] as const)('discards a pending folder scan when %s changes', async (change) => {
    const uploadFile = vi.fn();
    const onFiles = vi.fn();
    const options = { generation: 'first', dropZone: { onFiles } };
    const { rerender } = renderWithPorts(attachment(options), { uploadFile });
    let finish!: (entries: unknown[]) => void;
    const readEntries = vi.fn((read: typeof finish) => read([])).mockImplementationOnce(read => { finish = read; });
    const directory = {
      isDirectory: true, name: 'pending',
      createReader: () => ({ readEntries }),
    };
    fireEvent.drop(dropZone(), { dataTransfer: { items: [fileItem(directory)], files: [] } });
    expect(screen.getByRole('status')).toHaveTextContent('파일과 폴더를 읽는 중');

    rerender(attachment({ ...options, [change]: change === 'generation' ? 'second' : true }));
    await act(async () => finish([fileEntry(makeFile())]));
    expect(readEntries).toHaveBeenCalledOnce();
    expect(uploadFile).not.toHaveBeenCalled();
    expect(onFiles).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('drains 24 files with two upload slots, pausing for admission and rate-limit delays', async () => {
    vi.useFakeTimers();
    try {
      const initialTime = Date.now();
      let active = 0;
      let peak = 0;
      let attemptsInWindow = 0;
      const rateWindowMs = 60_000;
      const admissionDelayMs = 5_000;
      const sendMs = 100;
      const onUploaded = vi.fn();
      const uploadFile = vi.fn(async (_input: UploadFileInput) => {
        const elapsed = Date.now() - initialTime;
        attemptsInWindow += 1;
        if (elapsed < rateWindowMs && attemptsInWindow > 20) {
          return { ...failure, capacity: { reason: 'rate_limit' as const, retryAfterSeconds: Math.ceil((rateWindowMs - elapsed) / 1000) } };
        }
        if (elapsed < admissionDelayMs) {
          return { ...failure, capacity: { reason: 'busy' as const, retryAfterSeconds: admissionDelayMs / 1000 } };
        }
        active += 1;
        peak = Math.max(peak, active);
        await new Promise<void>(finish => setTimeout(finish, sendMs));
        active -= 1;
        return success;
      });
      renderWithPorts(attachment({ dropZone: {}, onUploaded }), { uploadFile });
      const files = Array.from({ length: 24 }, (_, index) => makeFile(`file-${index}.csv`));
      pick(...files);

      expect(uploadFile).toHaveBeenCalledTimes(2);
      expect(screen.getByText(files[23]!.name)).toBeVisible();
      await act(async () => vi.advanceTimersByTimeAsync(admissionDelayMs - 1));
      expect(uploadFile).toHaveBeenCalledTimes(2);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(uploadFile).toHaveBeenCalledTimes(4);
      await act(async () => vi.advanceTimersByTimeAsync(rateWindowMs - admissionDelayMs - 1));
      expect(onUploaded).toHaveBeenCalledTimes(18);
      const attemptsAtLimit = uploadFile.mock.calls.length;
      expect(attemptsAtLimit).toBeLessThanOrEqual(22);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(uploadFile).toHaveBeenCalledTimes(attemptsAtLimit);
      await act(async () => vi.advanceTimersByTimeAsync(admissionDelayMs));
      expect(onUploaded).toHaveBeenCalledTimes(24);
      expect(peak).toBe(2);
      for (const file of files) {
        const keys = uploadFile.mock.calls.filter(([input]) => input.file === file).map(([input]) => input.idempotencyKey);
        expect(new Set(keys).size).toBe(1);
      }
      expect(screen.queryByRole('list')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels a waiting file and discards the remaining queue on target change', async () => {
    const pending = pendingUpload();
    const uploadFile = vi.fn((_input: UploadFileInput, _signal?: AbortSignal) => pending.promise);
    const onUploaded = vi.fn();
    const { rerender } = renderWithPorts(attachment({ generation: 'first', dropZone: {}, onUploaded }), { uploadFile });
    const files = ['a.csv', 'b.csv', 'cancel.csv', 'discard.csv'].map(makeFile);
    pick(...files);

    expect(uploadFile).toHaveBeenCalledTimes(2);
    const waiting = screen.getByText('cancel.csv').closest('li')!;
    expect(within(waiting).getByText('업로드 대기 중')).toBeVisible();
    fireEvent.click(within(waiting).getByRole('button', { name: '올리기 취소' }));
    expect(screen.queryByText('cancel.csv')).toBeNull();
    await act(async () => pending.resolve(success));
    expect(uploadFile.mock.calls.map(([input]) => input.name)).toEqual(['a.csv', 'b.csv', 'discard.csv']);

    const unresolved = pendingUpload();
    uploadFile.mockReturnValue(unresolved.promise);
    pick(...files);
    rerender(attachment({ generation: 'second', dropZone: {}, onUploaded }));
    expect(uploadFile.mock.calls.slice(3).map(([, signal]) => signal?.aborted)).toEqual([true, true]);
    expect(screen.queryByRole('list')).toBeNull();
    await act(async () => unresolved.resolve(success));
    expect(uploadFile).toHaveBeenCalledTimes(5);
    expect(onUploaded).toHaveBeenCalledTimes(3);
  });

  it.each(['failed', 'pending'] as const)('discards a %s picker upload when the allowed suffixes change', async state => {
    const pending = pendingUpload();
    const uploadFile = vi.fn((_input: UploadFileInput, _signal?: AbortSignal) => pending.promise);
    const onUploaded = vi.fn();
    const { rerender } = renderWithPorts(attachment({ onUploaded }), { uploadFile });
    const file = makeFile();
    pick(file);
    expect(screen.getByText(file.name)).toBeVisible();
    if (state === 'failed') {
      await act(async () => pending.resolve(failure));
      expect(screen.getByRole('button', { name: '다시 시도' })).toBeVisible();
    }

    rerender(attachment({ accept: ['.batch.json'], onUploaded }));
    if (state === 'pending') {
      expect(uploadFile.mock.calls[0]![1]?.aborted).toBe(true);
      await act(async () => pending.resolve(success));
    }
    expect(screen.queryByText(file.name)).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(uploadFile).toHaveBeenCalledOnce();
    expect(onUploaded).not.toHaveBeenCalled();
  });

  it('aborts picker uploads before starting a two-slot drop-zone session', () => {
    const pending = pendingUpload();
    const uploadFile = vi.fn((_input: UploadFileInput, _signal?: AbortSignal) => pending.promise);
    const { rerender } = renderWithPorts(attachment({ multiple: true }), { uploadFile });
    pick(makeFile('picker-a.csv'), makeFile('picker-b.csv'));
    expect(uploadFile.mock.calls.map(([, signal]) => signal?.aborted)).toEqual([false, false]);

    rerender(attachment({ multiple: true, dropZone: {} }));
    expect(uploadFile.mock.calls.map(([, signal]) => signal?.aborted)).toEqual([true, true]);
    expect(screen.queryByRole('list')).toBeNull();

    pick(makeFile('zone-a.csv'), makeFile('zone-b.csv'), makeFile('waiting.csv'));
    expect(uploadFile.mock.calls.slice(2).map(([input]) => input.name)).toEqual(['zone-a.csv', 'zone-b.csv']);
    expect(uploadFile.mock.calls.filter(([, signal]) => signal?.aborted === false)).toHaveLength(2);
    const waiting = screen.getByText('waiting.csv').closest('li')!;
    expect(within(waiting).getByText('업로드 대기 중')).toBeVisible();
  });

  it('applies changed intake limits to new picks while an accepted upload finishes', async () => {
    const pending = pendingUpload();
    const uploadFile = vi.fn((_input: UploadFileInput, _signal?: AbortSignal) => pending.promise);
    const onUploaded = vi.fn();
    const onFiles = vi.fn();
    const { rerender } = renderWithPorts(attachment({ dropZone: {}, onUploaded }), { uploadFile });
    pick(makeFile('active.csv'));
    const active = screen.getByText('active.csv');

    rerender(attachment({ dropZone: { maxFiles: 0, maxFileBytes: 4, onFiles }, onUploaded }));
    expect(uploadFile.mock.calls[0]![1]?.aborted).toBe(false);
    expect(screen.getByText('active.csv')).toBe(active);
    expect(screen.getByText('active.csv')).toBeVisible();
    const refused = makeFile('refused.csv');
    pick(refused);
    expect(onFiles).toHaveBeenCalledExactlyOnceWith([], [{ file: refused, reason: 'count' }]);
    await act(async () => pending.resolve(success));
    expect(onUploaded).toHaveBeenCalledExactlyOnceWith(uploaded);
  });

  it('retains picker focus and guards activation during folder scans', async () => {
    const user = userEvent.setup();
    const uploadFile = vi.fn().mockResolvedValue(failure);
    renderWithPorts(attachment({ dropZone: {} }), { uploadFile });
    const button = within(dropZone()).getByRole('button', { name: '파일 선택' });
    pick(makeFile());
    const dismiss = await screen.findByRole('button', { name: '목록에서 지우기' });
    button.focus();
    const openPicker = vi.spyOn(picker(), 'click');
    let finish!: (entries: unknown[]) => void;
    const directory = {
      isDirectory: true, name: 'pending',
      createReader: () => ({ readEntries: (read: typeof finish) => { finish = read; } }),
    };
    fireEvent.drop(dropZone(), { dataTransfer: { items: [fileItem(directory)], files: [] } });
    expect(button).toHaveFocus();
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAttribute('aria-busy', 'true');
    await user.keyboard('{Enter} ');
    expect(openPicker).not.toHaveBeenCalled();
    dismiss.focus();
    await user.keyboard('{Enter}');
    expect(button).toHaveFocus();

    await act(async () => finish([]));
    await user.keyboard('{Enter}');
    expect(openPicker).toHaveBeenCalledOnce();
  });

  it.each([[], ['.DS_Store']].map(names => ({ names })))('unlocks the picker after dropping a folder with $names', async ({ names }) => {
    const uploadFile = vi.fn();
    renderWithPorts(attachment({ dropZone: {} }), { uploadFile });
    const directory = folder('empty', names.map(name => fileEntry(makeFile(name))));
    await act(async () => fireEvent.drop(dropZone(), { dataTransfer: { items: [fileItem(directory)], files: [] } }));
    const openPicker = vi.spyOn(picker(), 'click');
    const button = screen.getByRole('button', { name: '파일 선택' });
    expect(button).not.toHaveAttribute('aria-busy');
    expect(picker()).toBeEnabled();
    fireEvent.click(button);
    expect(openPicker).toHaveBeenCalledOnce();
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('updates the mounted live region on two batches with identical counts', async () => {
    const uploadFile = vi.fn().mockResolvedValue(success);
    renderWithPorts(attachment({ dropZone: {} }), { uploadFile });
    const status = screen.getByRole('status');
    await act(async () => pick(makeFile('first.csv')));
    const counts = status.textContent;
    const changed = vi.fn();
    const observer = new MutationObserver(changed);
    observer.observe(status, { childList: true, subtree: true, characterData: true });
    try {
      await act(async () => pick(makeFile('second.csv')));
      expect(screen.getByRole('status')).toBe(status);
      expect(status).toHaveTextContent('파일 1개 선택, 0개 거절');
      expect(status.textContent).toBe(counts);
      expect(changed).toHaveBeenCalled();
    } finally {
      observer.disconnect();
    }
  });

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('refuses all files when maxFiles is zero or invalid (%s)', (maxFiles) => {
    const uploadFile = vi.fn().mockResolvedValue(success);
    const onFiles = vi.fn();
    renderWithPorts(attachment({ dropZone: { maxFiles, onFiles } }), { uploadFile });
    const first = makeFile('first.csv');
    const second = makeFile('second.csv');
    pick(first, second);
    expect(onFiles).toHaveBeenCalledExactlyOnceWith([], [{ file: first, reason: 'count' }, { file: second, reason: 'count' }]);
    for (const refusal of screen.getAllByRole('alert')) expect(refusal).toHaveTextContent('파일 0개까지');
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('leaves the default attachment control single-select without a drop target', async () => {
    const uploadFile = vi.fn().mockResolvedValue(success);
    renderWithPorts(attachment(), { uploadFile });
    expect(screen.queryByRole('group')).toBeNull();
    expect(picker()).not.toHaveAttribute('multiple');
    fireEvent.drop(screen.getByTestId('attachment-header'), { dataTransfer: { files: [makeFile()] } });
    expect(uploadFile).not.toHaveBeenCalled();
    const first = makeFile('first.csv');
    pick(first, makeFile('second.csv'));
    await waitFor(() => expect(uploadFile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ file: first }), expect.any(AbortSignal),
    ));
  });
});

describe('FileLink', () => {
  const download = '/download/stored-file';

  it('links the file name to the adapter download URL', () => {
    const fileDownloadHref = vi.fn(() => download);
    renderWithPorts(<FileLink {...uploaded} />, { fileDownloadHref });
    const link = screen.getByRole('link', { name: uploaded.name });
    expect(link).toHaveAttribute('href', download);
    expect(link).toHaveAttribute('download', uploaded.name);
    expect(fileDownloadHref).toHaveBeenCalledExactlyOnceWith(uploaded.id);
  });

  it.each([undefined, () => null])('shows plain text when a download URL is unavailable (%s)', (fileDownloadHref) => {
    renderWithPorts(<FileLink {...uploaded} />, { fileDownloadHref });
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText(uploaded.name)).toBeVisible();
  });

  it('renders the tombstone without exposing the old name or resolving its URL', () => {
    const fileDownloadHref = vi.fn(() => download);
    renderWithPorts(<FileLink {...uploaded} deleted />, { fileDownloadHref });
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('삭제된 파일')).toBeVisible();
    expect(screen.queryByText(uploaded.name)).toBeNull();
    expect(fileDownloadHref).not.toHaveBeenCalled();
  });

  it('shows a decorative file icon', () => {
    const { container } = renderWithPorts(<FileLink {...uploaded} />);
    expect(container.querySelector('svg.lucide-file')).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('batch attachment selection', () => {
  it.each(['client_timeout', 'upload_relogin_required'])('warns when removing an unconfirmed upload (%s)', async message => {
    const onBatchUploaded = vi.fn();
    renderWithPorts(batchAttachment({ onBatchUploaded }), {
      uploadFile: vi.fn().mockResolvedValue({ ...failure, outcome: 'unknown', message }),
    });
    pick(makeFile());
    fireEvent.click(await screen.findByRole('button', { name: '목록에서 지우기' }));
    expect(screen.getByRole('status')).toHaveTextContent('저장되었을 수 있습니다');
    expect(onBatchUploaded).not.toHaveBeenCalled();
  });

  it('moves focus into the retained list until all refused rows are removed', () => {
    renderWithPorts(batchAttachment({ onBatchUploaded: vi.fn() }), { uploadFile: vi.fn() });
    pick(makeFile('first.txt'), makeFile('second.txt'));
    const [first, second] = screen.getAllByRole('button', { name: '목록에서 지우기' });
    first!.focus();
    fireEvent.click(first!);
    expect(second!.closest('ul')).toHaveFocus();
    second!.focus();
    fireEvent.click(second!);
    expect(screen.getByRole('button', { name: '파일 선택' })).toHaveFocus();
  });

  it('recovers after cancellation and ignores the cancelled receipt', async () => {
    const abandoned = pendingUpload();
    const onBatchUploaded = vi.fn();
    const uploadFile = vi.fn().mockReturnValueOnce(abandoned.promise).mockResolvedValueOnce(success);
    renderWithPorts(batchAttachment({ onBatchUploaded }), { uploadFile });
    pick(makeFile('cancel.csv'));
    fireEvent.click(screen.getByRole('button', { name: '올리기 취소' }));
    expect(screen.getByRole('status')).toHaveTextContent('저장되었을 수 있습니다');
    pick(makeFile('replacement.csv'));
    await waitFor(() => expect(onBatchUploaded).toHaveBeenCalledExactlyOnceWith([uploaded]));
    await act(async () => abandoned.resolve(success));
    expect(onBatchUploaded).toHaveBeenCalledTimes(1);
  });

  it('admits files up to the limit and delivers them after removing the excess row', async () => {
    const onBatchUploaded = vi.fn();
    const uploadFile = vi.fn().mockResolvedValue(success);
    renderWithPorts(batchAttachment({ maxFiles: 1, onBatchUploaded }), { uploadFile });
    pick(makeFile(), makeFile('over-limit.csv'));
    expect(screen.getByRole('alert')).toBeVisible();
    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(onBatchUploaded).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByText('over-limit.csv').closest('li')!).getByRole('button', { name: '목록에서 지우기' }));
    await waitFor(() => expect(onBatchUploaded).toHaveBeenCalledExactlyOnceWith([uploaded]));
  });

  it('sends the locally valid file and reports the selection to onFiles', () => {
    const uploadFile = vi.fn().mockReturnValue(pendingUpload().promise);
    const onFiles = vi.fn();
    renderWithPorts(batchAttachment({ onBatchUploaded: vi.fn(), onFiles }), { uploadFile });
    const valid = makeFile();
    const invalid = makeFile('wrong.pdf');
    pick(valid, invalid);
    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(onFiles).toHaveBeenCalledExactlyOnceWith([valid], [{ file: invalid, reason: 'type' }]);
    expect(screen.getByRole('status')).toHaveTextContent('거절 또는 실패한 파일 1개를 처리하세요.');
    expect(screen.getByText(invalid.name)).toBeVisible();
  });

  it('keeps an unreadable entry and uploads its readable sibling', async () => {
    const uploadFile = vi.fn().mockResolvedValue(success);
    const onBatchUploaded = vi.fn();
    renderWithPorts(batchAttachment({ onBatchUploaded }), { uploadFile });
    const unreadable = {
      ...fileEntry(makeFile('locked.csv')),
      file: (_read: unknown, fail: (error: Error) => void) => fail(new Error()),
    };
    const directory = folder('logs', [unreadable, fileEntry(makeFile())]);
    fireEvent.drop(dropZone(), { dataTransfer: { items: [fileItem(directory)], files: [] } });

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('올린 파일 1개를 유지합니다.'));
    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(screen.getByText('locked.csv')).toBeVisible();
    expect(onBatchUploaded).not.toHaveBeenCalled();
  });

  it('announces cancellation and aborts the other transfers', async () => {
    const onBatchUploaded = vi.fn();
    const inFlight = pendingUpload();
    const uploadFile = vi.fn().mockReturnValue(inFlight.promise);
    renderWithPorts(batchAttachment({ onBatchUploaded }), { uploadFile });
    pick(makeFile('cancel.csv'), makeFile('sibling.csv'), makeFile('queued.csv'));
    const row = screen.getByText('cancel.csv').closest('li')!;

    fireEvent.click(within(row).getByRole('button', { name: '올리기 취소' }));

    expect(screen.getByRole('status')).toHaveTextContent('파일 3개 올리기를 취소했습니다.');
    expect(screen.getAllByText('파일 3개 올리기를 취소했습니다.')).toHaveLength(2);
    expect(uploadFile).toHaveBeenCalledTimes(2);
    for (const [, signal] of uploadFile.mock.calls) expect(signal.aborted).toBe(true);
    await act(async () => inFlight.resolve(success));
    expect(onBatchUploaded).not.toHaveBeenCalled();
  });

  it.each([undefined, 'before-rows', 'after-rows'] as const)('places the batch refusal notice at %s and announces it', async noticePlacement => {
    const uploadFile = vi.fn().mockResolvedValue({ ...success, outcome: 'invalid', data: null,
      fieldErrors: [{ path: ['file'], code: 'invalid_archive' }] });
    renderWithPorts(<FileAttachButton profile="log-archive" accept={['.zip']}
      dropZone={{ onBatchUploaded: vi.fn(), noticePlacement }}>
      {({ button, rows }) => <><header data-testid="attachment-header">{button}</header>{rows}</>}
    </FileAttachButton>, { uploadFile });
    pick(new File(['damaged'], 'first.zip'), new File(['damaged'], 'second.zip'));

    const [refusal] = await screen.findAllByRole('alert');
    const status = screen.getByRole('status');
    const message = '올린 파일 0개를 유지합니다. 계속하려면 거절 또는 실패한 파일 2개를 처리하세요.';
    const visibleNotice = screen.getAllByText(message).find(element => !status.contains(element))!;
    expect(status).toHaveTextContent(message);
    expect(visibleNotice).toBeVisible();
    const first = noticePlacement === 'after-rows' ? refusal! : visibleNotice;
    const second = noticePlacement === 'after-rows' ? visibleNotice : refusal!;
    expect(first.compareDocumentPosition(second)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('keeps the in-flight sibling and leaves the picker locked after an invalid archive', async () => {
    const onBatchUploaded = vi.fn();
    const refusal = pendingUpload();
    const sibling = pendingUpload();
    const uploadFile = vi.fn().mockReturnValueOnce(refusal.promise).mockReturnValueOnce(sibling.promise);
    renderWithPorts(
      <FileAttachButton profile="log-archive" accept={['.zip']} dropZone={{ onBatchUploaded }}>
        {({ button, rows }) => <section aria-label="첨부">
          <header data-testid="attachment-header">{button}</header>
          {rows}
        </section>}
      </FileAttachButton>,
      { uploadFile },
    );
    pick(new File(['damaged'], 'damaged.zip'), new File(['pending'], 'sibling.zip'));
    await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(2));
    const signal = uploadFile.mock.calls[1]![1] as AbortSignal;
    expect(signal.aborted).toBe(false);
    const selectFiles = screen.getByRole('button', { name: '파일 선택' });
    const openPicker = vi.spyOn(picker(), 'click');
    expect(selectFiles).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(selectFiles);
    expect(openPicker).not.toHaveBeenCalled();

    await act(async () => refusal.resolve({ ...success, outcome: 'invalid', data: null,
      fieldErrors: [{ path: ['file'], code: 'invalid_archive' }] }));

    expect(signal.aborted).toBe(false);
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(selectFiles).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(selectFiles);
    expect(openPicker).not.toHaveBeenCalled();
    await act(async () => sibling.resolve(success));
    expect(onBatchUploaded).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByText('damaged.zip').closest('li')!).getByRole('button', { name: '목록에서 지우기' }));
    expect(onBatchUploaded).toHaveBeenCalledExactlyOnceWith([uploaded]);
  });

  it('skips system metadata files inside dropped folders and checks loose files normally', async () => {
    const onBatchUploaded = vi.fn();
    const uploadFile = vi.fn().mockResolvedValue(success);
    renderWithPorts(batchAttachment({ onBatchUploaded }), { uploadFile });
    const metadata = ['.DS_Store', 'Thumbs.db', 'desktop.ini'].map(makeFile);
    const directory = folder('logs', [...metadata, makeFile('first.csv'), makeFile('second.csv')].map(fileEntry));
    fireEvent.drop(dropZone(), { dataTransfer: { items: [fileItem(directory)], files: [] } });
    await waitFor(() => expect(onBatchUploaded).toHaveBeenCalledExactlyOnceWith([uploaded, uploaded]));

    fireEvent.drop(dropZone(), { dataTransfer: { items: [fileItem(fileEntry(metadata[0]!))], files: [] } });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('파일 1개를 올리지 않았습니다.'));
    expect(screen.getByText('.DS_Store')).toBeVisible();
    expect(uploadFile).toHaveBeenCalledTimes(2);
  });

  it('locks intake while an accepted selection is in flight and returns receipts in selection order', async () => {
    const first = pendingUpload();
    const second = { ...uploaded, id: 'second' };
    const onBatchUploaded = vi.fn();
    const uploadFile = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ ...success, data: second });
    renderWithPorts(batchAttachment({ maxFiles: 2, onBatchUploaded }), { uploadFile });
    pick(makeFile('first.csv'), makeFile('second.csv'));
    expect(screen.getByRole('button', { name: '파일 선택' })).toHaveAttribute('aria-busy', 'true');
    pick(makeFile('extra.csv'));
    await act(async () => first.resolve(success));
    expect(uploadFile).toHaveBeenCalledTimes(2);
    expect(onBatchUploaded).toHaveBeenCalledExactlyOnceWith([uploaded, second]);
  });
});

// Typechecked with the test suite, never used to render invalid props.
it('requires exactly one receipt handler in its declared delivery mode', () => {
  const common = { profile: 'data-file', accept: ['.csv'], children: () => null } as const;
  const receipt = () => {};
  expectTypeOf({ ...common, onUploaded: receipt }).toExtend<FileAttachButtonProps>();
  expectTypeOf({ ...common, dropZone: { onBatchUploaded: receipt } }).toExtend<FileAttachButtonProps>();
  // @ts-expect-error FileAttachButton requires a receipt handler.
  expectTypeOf(common).toExtend<FileAttachButtonProps>();
  // @ts-expect-error A selection cannot have both handlers.
  expectTypeOf({ ...common, onUploaded: receipt, dropZone: { onBatchUploaded: receipt } }).toExtend<FileAttachButtonProps>();
  // @ts-expect-error Batch delivery must be declared through dropZone.
  expectTypeOf({ ...common, onBatchUploaded: receipt }).toExtend<FileAttachButtonProps>();
});

it.each(['remove', 'replace', 'cancel'] as const)('keeps 23 of 24 receipts until the refused row is resolved by %s', async action => {
  const onBatchUploaded = vi.fn();
  const onBatchCancelled = vi.fn();
  const uploadFile = vi.fn(async ({ name }: UploadFileInput) => name === 'bad.csv'
    ? { ...failure, outcome: 'invalid' as const, fieldErrors: [{ path: ['file'], code: 'unsupported_type' }] }
    : { ...success, data: { ...uploaded, name } });
  renderWithPorts(batchAttachment({ onBatchUploaded, onBatchCancelled }), { uploadFile });
  const names = Array.from({ length: 23 }, (_, index) => `good-${index}.csv`);
  pick(makeFile('bad.csv'), ...names.map(makeFile));
  await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(24));
  await waitFor(() => expect(screen.queryByText(names[22]!)).toBeNull());
  expect(onBatchUploaded).not.toHaveBeenCalled();
  const row = screen.getByText('bad.csv').closest('li')!;
  if (action === 'replace') {
    fireEvent.click(within(row).getByRole('button', { name: '다른 파일 선택' }));
    await act(async () => pick(makeFile('bad.csv')));
    expect(screen.getByText('bad.csv')).toBeVisible();
    expect(onBatchUploaded).not.toHaveBeenCalled();
    fireEvent.click(within(row).getByRole('button', { name: '다른 파일 선택' }));
    await act(async () => pick(makeFile('replacement.csv')));
    expect(uploadFile.mock.calls.slice(24).map(([file]) => file.name)).toEqual(['bad.csv', 'replacement.csv']);
  } else {
    const name = action === 'cancel' ? '올리기 취소' : '목록에서 지우기';
    fireEvent.click((action === 'cancel' ? screen : within(row)).getByRole('button', { name }));
  }
  if (action === 'cancel') {
    expect(onBatchCancelled).toHaveBeenCalledOnce();
    expect(onBatchUploaded).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('이미 올라간 파일 23개');
  } else {
    const remaining = action === 'replace' ? ['replacement.csv', ...names] : names;
    await waitFor(() => expect(onBatchUploaded).toHaveBeenCalledExactlyOnceWith(
      remaining.map(name => ({ ...uploaded, name })),
    ));
  }
});

it.each(['local', 'relogin'] as const)('requires resolving both %s failures and delivers no empty batch', async cause => {
  const onBatchUploaded = vi.fn(), onBatchCancelled = vi.fn();
  const uploadFile = vi.fn().mockResolvedValue({ ...failure, outcome: 'unknown', message: 'upload_relogin_required' });
  renderWithPorts(batchAttachment({ onBatchUploaded, onBatchCancelled }), { uploadFile });
  const extension = cause === 'local' ? 'txt' : 'csv';
  pick(makeFile(`a.${extension}`), makeFile(`b.${extension}`));
  const [first, second] = await screen.findAllByRole('button', { name: '목록에서 지우기' });
  fireEvent.click(first!);
  expect(onBatchCancelled).not.toHaveBeenCalled();
  fireEvent.click(second!);
  expect(onBatchCancelled).toHaveBeenCalledOnce();
  expect(onBatchUploaded).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '파일 선택' })).not.toHaveAttribute('aria-disabled');
});

it('keeps both slots occupied until cancelled adapters settle', async () => {
  const sends = Array.from({ length: 4 }, pendingUpload);
  const uploadFile = vi.fn((_input: UploadFileInput, _signal?: AbortSignal) => sends[uploadFile.mock.calls.length - 1]!.promise);
  const onBatchUploaded = vi.fn();
  renderWithPorts(batchAttachment({ onBatchUploaded }), { uploadFile });
  pick(makeFile('one.csv'), makeFile('two.csv'));
  fireEvent.click(within(screen.getByText('one.csv').closest('li')!).getByRole('button', { name: '올리기 취소' }));
  pick(makeFile('new-one.csv'), makeFile('new-two.csv'));
  expect(uploadFile).toHaveBeenCalledTimes(2);
  expect(uploadFile.mock.calls.every(([, signal]) => signal?.aborted)).toBe(true);
  await act(async () => sends[0]!.resolve(success));
  expect(uploadFile).toHaveBeenCalledTimes(3);
  await act(async () => sends[1]!.resolve(success));
  expect(uploadFile).toHaveBeenCalledTimes(4);
  expect(onBatchUploaded).not.toHaveBeenCalled();
  await act(async () => sends.slice(2).forEach(send => send.resolve(success)));
  expect(onBatchUploaded).toHaveBeenCalledExactlyOnceWith([uploaded, uploaded]);
});

it('warns about the old attempt when replacing a timed-out upload', async () => {
  const onBatchUploaded = vi.fn();
  const uploadFile = vi.fn().mockResolvedValueOnce({ ...failure, outcome: 'unknown', message: 'client_timeout' }).mockResolvedValueOnce(success);
  renderWithPorts(batchAttachment({ onBatchUploaded }), { uploadFile });
  pick(makeFile());
  fireEvent.click(await screen.findByRole('button', { name: '다른 파일 선택' }));
  await act(async () => pick(makeFile('replacement.csv')));
  expect(uploadFile.mock.calls[0]?.[0].idempotencyKey).not.toBe(uploadFile.mock.calls[1]?.[0].idempotencyKey);
  expect(onBatchUploaded).toHaveBeenCalledExactlyOnceWith([uploaded]);
  expect(screen.getByRole('status')).toHaveTextContent('저장되었을 수 있습니다');
});

describe('batch handoff decisions', () => {
  it('validates refusals against the delivered IDs and keeps private receipts for redelivery', async () => {
    const archiveEntries = [{ name: 'log.txt', order: 1, sha256: 'hash', lineCount: 2, inflatedBytes: 3 }];
    const first = { ...uploaded, archiveEntries };
    const refused = { ...uploaded, id: 'refused', name: 'refused.csv' };
    const uploadFile = vi.fn().mockResolvedValueOnce({ ...success, data: first }).mockResolvedValueOnce({ ...success, data: refused });
    const onBatchHandoff = vi.fn().mockImplementationOnce((files: FileAttachBatchReceipt[]) => {
      files[0]!.id = 'changed';
      files[0]!.archiveEntries![0]!.name = 'changed.txt';
      const [removed] = files.splice(1, 1);
      removed!.name = 'changed.csv';
      return { status: 'refused', items: [{ attachmentId: removed!.id, reason: { ko: '검사 거절', en: 'Inspection refused' } }] };
    });
    renderWithPorts(batchAttachment({ onBatchHandoff }), { uploadFile });
    pick(makeFile(), makeFile(refused.name));
    expect((await screen.findByText('검사 거절')).closest('li')).toHaveTextContent('refused.csv');
    fireEvent.click(screen.getByRole('button', { name: '목록에서 지우기' }));
    expect(onBatchHandoff.mock.calls[1]?.[0]).toEqual([{ ...uploaded, archiveEntries: [{ name: 'log.txt', order: 1, sha256: 'hash', lineCount: 2, inflatedBytes: 3 }] }]);
    expect(uploadFile).toHaveBeenCalledTimes(2);
  });

  it.each(['remove', 'replace'] as const)('redelivers only the clean receipts after %s', async operation => {
    const first = { ...uploaded, id: 'first', name: 'first.csv' };
    const refused = { ...uploaded, id: 'refused', name: 'refused.csv' };
    const replacement = { ...uploaded, id: 'replacement', name: 'replacement.csv' };
    const uploadFile = vi.fn().mockResolvedValueOnce({ ...success, data: first })
      .mockResolvedValueOnce({ ...success, data: refused }).mockResolvedValueOnce({ ...success, data: replacement });
    const onBatchHandoff = vi.fn().mockResolvedValueOnce({
      status: 'refused', items: [{ attachmentId: refused.id, reason: { ko: '검사 한도 초과', en: 'Inspection limit exceeded' } }],
    }).mockResolvedValueOnce({ status: 'accepted' });
    renderWithPorts(batchAttachment({ onBatchHandoff }), { uploadFile });
    pick(makeFile(first.name), makeFile(refused.name));
    expect(await screen.findByText('검사 한도 초과')).toBeVisible();
    expect(onBatchHandoff.mock.calls.map(([files]) => files)).toEqual([[first, refused]]);
    if (operation === 'remove') fireEvent.click(screen.getByRole('button', { name: '목록에서 지우기' }));
    else {
      fireEvent.click(screen.getByRole('button', { name: '다른 파일 선택' }));
      await act(async () => pick(makeFile(replacement.name)));
      expect(uploadFile.mock.calls[2]?.[0].idempotencyKey).not.toBe(uploadFile.mock.calls[1]?.[0].idempotencyKey);
    }
    await waitFor(() => expect(onBatchHandoff.mock.calls.map(([files]) => files)).toEqual(
      [[first, refused], operation === 'remove' ? [first] : [first, replacement]],
    ));
    expect(uploadFile).toHaveBeenCalledTimes(operation === 'remove' ? 2 : 3);
    expect(screen.getByRole('status')).toHaveTextContent('선택에서 제외');
  });

  it.each(['continue', 'discard'] as const)('keeps held receipts until the user chooses to %s', async action => {
    const onBatchCancelled = vi.fn();
    const onBatchHandoff = vi.fn().mockResolvedValueOnce({ status: 'held', reason: { ko: '다시 확인하세요', en: 'Check again' } });
    const uploadFile = vi.fn().mockResolvedValue(success);
    renderWithPorts(batchAttachment({ onBatchHandoff, onBatchCancelled }), { uploadFile });
    pick(makeFile());
    expect(await screen.findByText('다시 확인하세요', { selector: 'p' })).toBeVisible();
    expect(screen.getByRole('button', { name: '파일 선택' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: action === 'continue' ? '계속' : '선택한 파일 모두 지우기' }));
    await waitFor(() => expect(onBatchHandoff).toHaveBeenCalledTimes(action === 'continue' ? 2 : 1));
    expect(uploadFile).toHaveBeenCalledTimes(1);
    if (action === 'continue') expect(onBatchHandoff.mock.calls[1]?.[0]).toEqual([uploaded]);
    else {
      expect(onBatchCancelled).toHaveBeenCalledOnce();
      expect(screen.getByRole('status')).toHaveTextContent('이 선택에는 이미 올라간 파일 1개가 있었습니다.');
    }
  });

  it('moves focus from the last refused row to the hold, then back to the chooser on acceptance', async () => {
    const onBatchHandoff = vi.fn().mockResolvedValueOnce({ status: 'held', reason: { ko: '다시 확인하세요', en: 'Check again' } });
    renderWithPorts(batchAttachment({ onBatchHandoff }), { uploadFile: vi.fn().mockResolvedValue(success) });
    pick(makeFile(), new File(['text'], 'refused.exe'));
    const remove = await screen.findByRole('button', { name: '목록에서 지우기' });
    remove.focus();
    fireEvent.click(remove);
    const proceed = await screen.findByRole('button', { name: '계속' });
    expect(proceed.parentElement).toHaveFocus();
    fireEvent.click(proceed);
    await waitFor(() => expect(screen.getByRole('button', { name: '파일 선택' })).toHaveFocus());
  });

  it.each([
    { status: 'refused' },
    { status: 'refused', items: [{ attachmentId: 'another-upload', reason: { ko: '거절', en: 'Refused' } }] },
  ])('keeps receipts when a refusal answer does not identify a delivered row (%j)', async decision => {
    const onBatchHandoff = vi.fn().mockResolvedValueOnce(decision);
    const uploadFile = vi.fn().mockResolvedValue(success);
    renderWithPorts(batchAttachment({ onBatchHandoff }), { uploadFile });
    pick(makeFile());
    fireEvent.click(await screen.findByRole('button', { name: '계속' }));
    expect(onBatchHandoff.mock.calls.map(([files]) => files)).toEqual([[uploaded], [uploaded]]);
    expect(uploadFile).toHaveBeenCalledOnce();
  });

  it.each([
    ['throw', (): unknown => { throw new Error('handoff failed'); }],
    ['reject', (): unknown => Promise.reject(new Error('handoff failed'))],
    ['false', (): unknown => false],
    ['null', (): unknown => null],
    ['unknown status', (): unknown => ({ status: 'unknown', items: [{ attachmentId: uploaded.id, reason: { ko: '거절', en: 'Refused' } }] })],
    ['missing translation', (): unknown => ({ status: 'held', reason: { en: 'Wait' } })],
    ['blank translation', (): unknown => ({ status: 'held', reason: { ko: ' ', en: 'Wait' } })],
  ] as const)('keeps the ordered receipts and explains a failed handoff (%s)', async (_case, decide) => {
    const second = { ...uploaded, id: 'second', name: 'second.csv' };
    const uploadFile = vi.fn().mockResolvedValueOnce(success).mockResolvedValueOnce({ ...success, data: second });
    const accept = vi.fn(() => ({ status: 'accepted' }));
    const onBatchHandoff = vi.fn().mockImplementationOnce(decide).mockImplementation(accept);
    renderWithPorts(batchAttachment({ onBatchHandoff }), { uploadFile });
    pick(makeFile(), makeFile(second.name));
    const proceed = await screen.findByRole('button', { name: '계속' });
    expect(proceed.parentElement).toHaveTextContent('다시 확인');
    expect(uploadFile.mock.calls.map(([file]) => file.name)).toEqual([expect.any(String), second.name]);
    fireEvent.click(proceed);
    await waitFor(() => expect(screen.queryByRole('button', { name: '계속' })).toBeNull());
    expect(onBatchHandoff.mock.calls.map(([files]) => files)).toEqual([[uploaded, second], [uploaded, second]]);
    expect(accept).toHaveBeenCalledOnce();
    expect(uploadFile).toHaveBeenCalledTimes(2);
  });

  it('keeps the required delivery callback in the published legacy options', () => {
    function deliver(options: FileAttachBatchDropZoneOptions, files: UploadedFile[]) {
      options.onBatchUploaded(files);
    }
    const onBatchUploaded = vi.fn();
    deliver({ onBatchUploaded }, [uploaded]);
    expect(onBatchUploaded).toHaveBeenCalledExactlyOnceWith([uploaded]);
  });

  it.each(['remove', 'replace'] as const)('inspects restored receipt IDs and reuses their row slots after %s', async repair => {
    const first = { id: 'restored-good', name: 'File 1' };
    const refused = { id: 'restored-bad', name: 'File 2' };
    const replacement = { ...uploaded, name: 'replacement.csv' };
    const uploadFile = vi.fn().mockResolvedValue({ ...success, data: replacement });
    const onBatchHandoff = vi.fn().mockResolvedValueOnce({
      status: 'refused', items: [{ attachmentId: refused.id, reason: { ko: '만료', en: 'Expired' } }],
    });
    renderWithPorts(batchAttachment({ stagedBatch: { requestId: {}, receipts: [refused, first] }, onBatchHandoff }), { uploadFile });
    const row = (await screen.findByText('File 2')).closest('li')!;
    expect(row).toHaveTextContent('만료');
    expect(screen.queryByText('File 1')).toBeNull();
    expect(uploadFile).not.toHaveBeenCalled();
    if (repair === 'replace') {
      fireEvent.click(within(row).getByRole('button', { name: '다른 파일 선택' }));
      await act(async () => pick(makeFile(replacement.name)));
    } else {
      fireEvent.click(within(row).getByRole('button', { name: '목록에서 지우기' }));
    }
    await waitFor(() => expect(onBatchHandoff.mock.calls.map(([files]) => files)).toEqual(
      [[refused, first], repair === 'replace' ? [replacement, first] : [first]],
    ));
    expect(uploadFile).toHaveBeenCalledTimes(repair === 'replace' ? 1 : 0);
  });

  it.each([false, true])('delivers a mounted staged request once across acceptance (Strict Mode %s)', async strict => {
    let accept!: () => void;
    const pending = new Promise<void>(resolve => { accept = resolve; });
    const onBatchHandoff = vi.fn((_files: FileAttachBatchReceipt[], _signal: AbortSignal, _requestId?: object) => new Promise<void>(() => {}))
      .mockReturnValueOnce(pending);
    const requestId = {};
    const tree = (revision: number) => {
      const upload = batchAttachment({ stagedBatch: { requestId, receipts: [{ id: 'stored', name: 'Stored.csv' }] }, onBatchHandoff });
      return <section data-revision={revision}>{upload}</section>;
    };
    const { rerender } = renderWithPorts(tree(0), { uploadFile: vi.fn() }, { reactStrictMode: strict });
    await waitFor(() => expect(onBatchHandoff).toHaveBeenCalledOnce());
    expect(onBatchHandoff.mock.calls[0]?.[2]).toBe(requestId);
    rerender(tree(1));
    expect(onBatchHandoff.mock.calls[0]?.[1].aborted).toBe(false);
    await act(async () => accept());
    rerender(tree(2));
    expect(screen.getByRole('button', { name: '파일 선택' })).not.toHaveAttribute('aria-busy');
    expect(onBatchHandoff).toHaveBeenCalledOnce();
  });

  it('reports a staged request as unavailable once when the host has no upload port', async () => {
    const onUnavailable = vi.fn();
    const onBatchHandoff = vi.fn();
    const stagedBatch = { requestId: {}, receipts: [{ id: 'stored', name: 'Stored.csv' }], onUnavailable };
    const { rerender } = renderWithPorts(batchAttachment({ stagedBatch, onBatchHandoff }), undefined, { reactStrictMode: true });
    await act(async () => {});
    rerender(batchAttachment({ stagedBatch, onBatchHandoff }));
    await act(async () => {});

    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith('busy');
    expect(onBatchHandoff).not.toHaveBeenCalled();
  });

  it('keeps a private copy of staged receipts through inspection and Continue', async () => {
    const receipt = { ...uploaded, archiveEntries: [{ name: 'log.txt', order: 1, sha256: 'hash', lineCount: 2, inflatedBytes: 3 }] };
    let hold!: () => void;
    const pending = new Promise<void>(resolve => { hold = resolve; });
    const onBatchHandoff = vi.fn().mockImplementationOnce(async () => {
      await pending;
      return { status: 'held', reason: { ko: '잠시 기다리세요', en: 'Please wait' } };
    });
    const uploadFile = vi.fn();
    renderWithPorts(batchAttachment({ stagedBatch: { requestId: {}, receipts: [receipt] }, onBatchHandoff }), { uploadFile });
    await waitFor(() => expect(onBatchHandoff).toHaveBeenCalledOnce());
    receipt.id = 'edited';
    receipt.name = 'Edited.csv';
    receipt.archiveEntries[0]!.name = 'edited.txt';
    await act(async () => hold());
    fireEvent.click(screen.getByRole('button', { name: '계속' }));
    expect(onBatchHandoff.mock.calls[1]?.[0]).toEqual([{ ...uploaded, archiveEntries: [{ name: 'log.txt', order: 1, sha256: 'hash', lineCount: 2, inflatedBytes: 3 }] }]);
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('aborts staged inspection at a target change and does not admit the old request again', async () => {
    let resolve!: () => void;
    const pending = new Promise<void>(finish => { resolve = finish; });
    const onBatchHandoff = vi.fn((_files: FileAttachBatchReceipt[], _signal: AbortSignal) => pending);
    const stagedBatch = { requestId: {}, receipts: [{ id: 'old', name: 'Old file' }] };
    const options = { stagedBatch, onBatchHandoff };
    const { rerender } = renderWithPorts(batchAttachment(options, 'first'), { uploadFile: vi.fn() });
    await waitFor(() => expect(onBatchHandoff).toHaveBeenCalledOnce());
    rerender(batchAttachment(options, 'second'));
    expect(onBatchHandoff.mock.calls[0]?.[1].aborted).toBe(true);
    await act(async () => resolve());
    expect(screen.getByRole('button', { name: '파일 선택' })).not.toHaveAttribute('aria-busy');
    expect(onBatchHandoff).toHaveBeenCalledOnce();
  });

  it('aborts the handoff and ignores its answer when the target changes', async () => {
    let resolve!: (value: void) => void;
    const onBatchHandoff = vi.fn((_files: FileAttachBatchReceipt[], _signal: AbortSignal) => new Promise<void>(finish => { resolve = finish; }));
    const { rerender } = renderWithPorts(batchAttachment({ onBatchHandoff }), { uploadFile: vi.fn().mockResolvedValue(success) });
    pick(makeFile());
    await waitFor(() => expect(onBatchHandoff).toHaveBeenCalledOnce());
    const signal = onBatchHandoff.mock.calls[0]?.[1];
    rerender(batchAttachment({ onBatchHandoff }, 'other target'));
    expect(signal?.aborted).toBe(true);
    await act(async () => resolve());
    expect(screen.getByRole('button', { name: '파일 선택' })).not.toHaveAttribute('aria-busy');
  });

  it('keeps focus on the file picker button when a batch handoff with waitStatus refuses a file (#4819)', async () => {
    const user = userEvent.setup();
    const refused = { ...uploaded, id: 'refused', name: 'refused.csv' };
    const uploadFile = vi.fn().mockResolvedValueOnce({ ...success, data: refused });
    type RefusedDecision = { status: 'refused'; items: { attachmentId: string; reason: { ko: string; en: string } }[] };
    let finishHandoff!: (decision: RefusedDecision) => void;
    const onBatchHandoff = vi.fn(() => new Promise<RefusedDecision>(resolve => { finishHandoff = resolve; }));
    renderWithPorts(batchAttachment({ onBatchHandoff, waitStatus: {} }), { uploadFile });
    const chooser = screen.getByRole('button', { name: '파일 선택' });
    chooser.focus();
    expect(chooser).toHaveFocus();
    await user.keyboard('{Enter}');
    pick(makeFile(refused.name));
    await waitFor(() => expect(onBatchHandoff).toHaveBeenCalledOnce());
    finishHandoff({ status: 'refused', items: [{ attachmentId: refused.id, reason: { ko: '검사 거절', en: 'Inspection refused' } }] });
    await screen.findByText('검사 거절');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(screen.getByRole('button', { name: '파일 선택' })).toHaveFocus();
  });

  it('does not steal focus moved elsewhere when a batch handoff with waitStatus refuses a file (#4819)', async () => {
    const user = userEvent.setup();
    const refused = { ...uploaded, id: 'refused', name: 'refused.csv' };
    const uploadFile = vi.fn().mockResolvedValueOnce({ ...success, data: refused });
    type RefusedDecision = { status: 'refused'; items: { attachmentId: string; reason: { ko: string; en: string } }[] };
    let finishHandoff!: (decision: RefusedDecision) => void;
    const onBatchHandoff = vi.fn(() => new Promise<RefusedDecision>(resolve => { finishHandoff = resolve; }));
    renderWithPorts(<><button type="button">outside</button>{batchAttachment({ onBatchHandoff, waitStatus: {} })}</>, { uploadFile });
    const chooser = screen.getByRole('button', { name: '파일 선택' });
    chooser.focus();
    await user.keyboard('{Enter}');
    pick(makeFile(refused.name));
    await waitFor(() => expect(onBatchHandoff).toHaveBeenCalledOnce());
    const outside = screen.getByRole('button', { name: 'outside' });
    outside.focus();
    finishHandoff({ status: 'refused', items: [{ attachmentId: refused.id, reason: { ko: '검사 거절', en: 'Inspection refused' } }] });
    await screen.findByText('검사 거절');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(outside).toHaveFocus();
  });

  it('returns a cloneable host element for the drop-zone slot when neither onBatchHandoff nor waitStatus is configured (#4819)', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderWithPorts(
        <FileAttachButton profile="data-file" accept={['.csv']} dropZone={{ onBatchUploaded: vi.fn() }}>
          {({ button, rows }) => (
            <div>
              {isValidElement(button) ? cloneElement(button as ReactElement<Record<string, unknown>>, { 'data-slot-probe': 'yes' }) : button}
              {rows}
            </div>
          )}
        </FileAttachButton>,
        { uploadFile: vi.fn().mockResolvedValue(success) },
      );
      expect(document.querySelector('[data-slot-probe="yes"]')).toBeInTheDocument();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});
