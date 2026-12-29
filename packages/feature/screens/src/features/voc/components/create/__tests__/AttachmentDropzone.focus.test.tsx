import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

import { AttachmentDropzone } from '../AttachmentDropzone';
import { ComposerAttachmentDropzone } from '../../detail/ComposerAttachmentDropzone';
import * as attachmentsApi from '../../../../../lib/api/attachments';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeFile(name: string): File {
  const f = new File(['abc'], name, { type: 'image/png' });
  Object.defineProperty(f, 'size', { value: 128, configurable: true });
  return f;
}

function fireFilePick(container: HTMLElement, files: File[]): void {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, {
    target: { files: Object.assign(files, { item: (i: number) => files[i] ?? null }) },
  });
}

describe('AttachmentDropzone & ComposerAttachmentDropzone row focus (#5063)', () => {
  it.each(['create', 'composer'] as const)('%s dropzone moves focus to next, previous, and dropzone button', async surface => {
    let seq = 0;
    vi.spyOn(attachmentsApi, 'uploadAttachment').mockImplementation(async file => ({
      id: `00000000-0000-4000-8000-00000000000${++seq}`,
      name: file.name,
      size_bytes: file.size,
      mime_type: 'image/png',
      uploaded_by_actor_id: '00000000-0000-4000-8000-000000000099',
      created_at: '2026-05-22T10:00:00.000Z',
    }));
    const { container } = render(
      surface === 'create'
        ? <AttachmentDropzone testId="dz" />
        : <ComposerAttachmentDropzone testId="cdz" />,
    );
    await act(async () => {
      fireFilePick(container, [makeFile('a.png'), makeFile('b.png'), makeFile('c.png')]);
    });
    const removes = () => screen.getAllByRole('button', { name: '첨부 제거' });
    expect(removes()).toHaveLength(3);

    const [first, mid, third] = removes();
    if (!first || !mid || !third) throw new Error('expected three remove buttons');
    mid.focus();
    await act(async () => { fireEvent.click(mid); });
    expect(document.activeElement).toBe(third);

    third.focus();
    await act(async () => { fireEvent.click(third); });
    expect(document.activeElement).toBe(first);

    first.focus();
    await act(async () => { fireEvent.click(first); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /파일을 드래그하거나 클릭해서 추가/ }));
  });
});
