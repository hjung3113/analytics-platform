import { act, renderHook, waitFor } from '@testing-library/react';
import type * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as attachmentsApi from '../../api/attachments';
import { GENERIC_ERROR_MESSAGE } from '../../api/errorMapper';
import { ApiError } from '../../api/types';
import { type HostSeam, HostSeamProvider } from '../../host/host-seam';
import { isDiscardedEditorUpload } from '../rich-editor-upload';
import { useAttachmentUploadQueue } from '../useAttachmentUploadQueue';

type UploadedAttachment = Awaited<ReturnType<typeof attachmentsApi.uploadAttachment>>;

const ATTACHMENT: UploadedAttachment = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'shot.png',
  size_bytes: 1024,
  mime_type: 'image/png',
  uploaded_by_actor_id: '00000000-0000-4000-8000-000000000099',
  created_at: '2026-05-22T10:00:00.000Z',
};

function makeFile(): File {
  return new File(['image'], 'shot.png', { type: 'image/png' });
}

describe('useAttachmentUploadQueue', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('handles drag-over and drop, then emits the uploaded attachment id', async () => {
    const uploadSpy = vi.spyOn(attachmentsApi, 'uploadAttachment').mockResolvedValue(ATTACHMENT);
    const onChange = vi.fn();
    const { result } = renderHook(() => useAttachmentUploadQueue({ onChange }));
    const file = makeFile();
    const preventDefault = vi.fn();
    const event = {
      preventDefault,
      dataTransfer: { files: [file] },
    } as unknown as React.DragEvent<HTMLLabelElement>;

    act(() => result.current.handleDragOver(event));
    expect(result.current.dragOver).toBe(true);

    act(() => result.current.handleDrop(event));

    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(result.current.dragOver).toBe(false);
    await waitFor(() => {
      expect(result.current.rows[0]?.state).toEqual({
        kind: 'uploaded',
        serverId: ATTACHMENT.id,
      });
    });
    expect(uploadSpy).toHaveBeenCalledWith(
      file,
      expect.objectContaining({
        idempotencyKey: expect.any(String),
        signal: expect.any(AbortSignal),
      }),
    );
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith([ATTACHMENT.id]));
  });

  it.each([
    { lang: 'ko', message: GENERIC_ERROR_MESSAGE },
    { lang: 'en', message: 'A temporary error occurred. Try again shortly.' },
  ] as const)('a file refused with 401 shows the retry wording on its row in the host language ($lang, #4342)', async ({ lang, message }) => {
    vi.spyOn(attachmentsApi, 'uploadAttachment').mockRejectedValue(new ApiError(401, { code: 'auth.session_invalid', message: 'x' }));
    const seam: HostSeam = { lang, canLink: () => false, Link: () => null, notifyError: vi.fn(), notifySuccess: vi.fn() };
    const wrapper = ({ children }: React.PropsWithChildren) => <HostSeamProvider value={seam}>{children}</HostSeamProvider>;
    const { result } = renderHook(() => useAttachmentUploadQueue(), { wrapper });
    act(() => result.current.addFiles([makeFile()]));
    await waitFor(() => expect(result.current.rows[0]?.state).toEqual({ kind: 'error', code: 'auth.session_invalid', message }));
  });

  it('clears the file input after adding the selected file', async () => {
    vi.spyOn(attachmentsApi, 'uploadAttachment').mockResolvedValue(ATTACHMENT);
    const { result } = renderHook(() => useAttachmentUploadQueue());
    const input = { files: [makeFile()], value: 'C:\\fakepath\\shot.png' };

    act(() =>
      result.current.handleInputChange({
        target: input,
      } as unknown as React.ChangeEvent<HTMLInputElement>),
    );

    expect(input.value).toBe('');
    await waitFor(() => expect(result.current.rows[0]?.state.kind).toBe('uploaded'));
  });

  it('aborts an in-flight upload when its row is removed', async () => {
    let resolveUpload!: (attachment: UploadedAttachment) => void;
    const uploadSpy = vi.spyOn(attachmentsApi, 'uploadAttachment').mockReturnValue(
      new Promise<UploadedAttachment>((resolve) => {
        resolveUpload = resolve;
      }),
    );
    const { result } = renderHook(() => useAttachmentUploadQueue());

    act(() => result.current.addFiles([makeFile()]));

    const row = result.current.rows[0];
    if (!row) throw new Error('expected the selected file to create an upload row');
    const signal = uploadSpy.mock.calls[0]?.[1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);

    act(() => result.current.removeRow(row.rowId));

    expect(signal?.aborted).toBe(true);
    await act(async () => {
      resolveUpload(ATTACHMENT);
      await Promise.resolve();
    });
    expect(result.current.rows).toHaveLength(0);
  });

  it('discardToken aborts running uploads, drops all rows, and ignores late answers while resetToken keeps uploading and error rows', async () => {
    let resolveUploading!: (attachment: UploadedAttachment) => void;
    let rejectLate!: (error: Error) => void;
    const uploadSpy = vi.spyOn(attachmentsApi, 'uploadAttachment')
      .mockResolvedValueOnce(ATTACHMENT)
      .mockReturnValueOnce(new Promise<UploadedAttachment>((resolve) => { resolveUploading = resolve; }))
      .mockReturnValueOnce(new Promise<UploadedAttachment>((_, reject) => { rejectLate = reject; }));
    const onChange = vi.fn();
    const onUploadingChange = vi.fn();
    const onErrorCountChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ resetToken, discardToken }: { resetToken: number; discardToken: number }) =>
        useAttachmentUploadQueue({ onChange, onUploadingChange, onErrorCountChange, resetToken, discardToken }),
      { initialProps: { resetToken: 0, discardToken: 0 } },
    );

    const oversized = new File(['big'], 'big.bin', { type: 'application/octet-stream' });
    Object.defineProperty(oversized, 'size', { value: 30 * 1024 * 1024 });

    act(() => result.current.addFiles([makeFile(), makeFile(), makeFile(), oversized]));
    await waitFor(() => expect(result.current.rows[0]?.state.kind).toBe('uploaded'));
    expect(result.current.rows).toHaveLength(4);

    // resetToken only drops already-uploaded rows; uploading and error rows remain.
    rerender({ resetToken: 1, discardToken: 0 });
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    expect(result.current.rows.map((r) => r.state.kind)).toEqual(['uploading', 'uploading', 'error']);

    const signal1 = uploadSpy.mock.calls[1]?.[1]?.signal;
    const signal2 = uploadSpy.mock.calls[2]?.[1]?.signal;
    expect(signal1?.aborted).toBe(false);
    expect(signal2?.aborted).toBe(false);

    // discardToken aborts all running uploads and drops every row.
    rerender({ resetToken: 1, discardToken: 1 });
    await waitFor(() => expect(result.current.rows).toHaveLength(0));
    expect(signal1?.aborted).toBe(true);
    expect(signal2?.aborted).toBe(true);
    expect(onUploadingChange).toHaveBeenLastCalledWith(false);
    expect(onErrorCountChange).toHaveBeenLastCalledWith(0);

    // Late resolve and reject from discarded uploads are ignored.
    await act(async () => {
      resolveUploading({ ...ATTACHMENT, id: '00000000-0000-4000-8000-000000000002' });
      rejectLate(new ApiError(503, { code: 'storage.unavailable', message: 'down' }));
      await Promise.resolve();
    });
    expect(result.current.rows).toHaveLength(0);
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('unmount ends the queue: running uploads abort, late answers call nobody back, and no new upload starts', async () => {
    let resolveLate!: (attachment: UploadedAttachment) => void;
    let rejectLate!: (error: Error) => void;
    const uploadSpy = vi.spyOn(attachmentsApi, 'uploadAttachment')
      .mockReturnValueOnce(new Promise<UploadedAttachment>((resolve) => { resolveLate = resolve; }))
      .mockReturnValueOnce(new Promise<UploadedAttachment>((_, reject) => { rejectLate = reject; }));
    const calls = { onChange: vi.fn(), onUploadingChange: vi.fn(), onErrorCountChange: vi.fn(), notifyError: vi.fn() };
    const { result, unmount } = renderHook(() => useAttachmentUploadQueue(calls));
    const { uploadFile } = result.current;
    let answered!: Promise<unknown>;
    let failed!: Promise<unknown>;
    act(() => {
      answered = uploadFile(makeFile()).catch((error: unknown) => error);
      failed = uploadFile(makeFile()).catch((error: unknown) => error);
    });
    await waitFor(() => expect(calls.onUploadingChange).toHaveBeenLastCalledWith(true));
    for (const call of Object.values(calls)) call.mockClear();

    unmount();
    expect(uploadSpy.mock.calls.map(([, opts]) => opts?.signal?.aborted)).toEqual([true, true]);
    resolveLate(ATTACHMENT);
    rejectLate(new ApiError(503, { code: 'storage.unavailable', message: 'down' }));
    // A caller that waits for its file (the VOC editor) learns that the upload ended with its owner, which is no failure to announce.
    expect(isDiscardedEditorUpload(await answered)).toBe(true);
    expect(isDiscardedEditorUpload(await failed)).toBe(true);
    for (const call of Object.values(calls)) expect(call).not.toHaveBeenCalled();
    expect(isDiscardedEditorUpload(await uploadFile(makeFile()).catch((error: unknown) => error))).toBe(true);
    expect(uploadSpy).toHaveBeenCalledTimes(2);
  });
});
