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
import { House } from 'lucide-react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileAttachButton, type FileAttachButtonProps } from '../FileAttachButton';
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

function renderWithPorts(node: ReactNode, ports?: Ports) {
  const adapter = testAdapter(ports);
  function Providers({ children }: { children: ReactNode }) {
    return <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{children}</PlatformProvider></I18nProvider>;
  }
  return render(node, { wrapper: Providers });
}

function attachment(options: Partial<FileAttachButtonProps> = {}) {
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
