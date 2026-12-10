import { groupId, spaceId, type ActionResult, type PlatformAdapter, type UploadedFile } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useI18n } from '@ap/kernel';
import { testAdapter, testMenu, testSpace } from '@ap/kernel/testing';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RichCommentComposer } from '../../activity/RichCommentComposer';
import { FileAttachmentRegion } from '../FileAttachmentRegion';
import { useFileAttachments, type FileCitationDraft, type FileAttachmentsOptions } from '../useFileAttachments';

const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '홈', en: 'Home' }, icon: House, space: spaceId('mars') }],
  menus: [testMenu()],
});
const ok = { outcome: 'ok', data: null, fieldErrors: [], replayed: false, version: null, correlationId: 'fixture' } satisfies ActionResult<unknown>;
const existing = { id: 'file-0', fileName: 'existing.csv', sizeBytes: 24 };
const file = (id: string) => ({ id, name: `${id}.csv`, size: 8, mimeType: 'text/csv' } satisfies UploadedFile);
const hint = { ko: '삭제 사유가 공개됩니다.', en: 'The deletion reason is visible.' };
const linkFailed = { ko: '첨부하지 못했습니다.', en: 'Could not attach the file.' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(deliver => { resolve = deliver; });
  return { promise, resolve };
}

type Setup = {
  uploadFile?: PlatformAdapter['uploadFile'];
  linkFile?: FileAttachmentsOptions['linkFile'];
  deleteFile?: (id: string, reason: string) => Promise<ActionResult<unknown>>;
};

function mount({ uploadFile, linkFile = async () => ok, deleteFile = async () => ok }: Setup) {
  function Harness() {
    const [draft, updateDraft] = useState<FileCitationDraft | null>(null);
    const attachments = useFileAttachments({
      files: [existing], canCite: false, draft, updateDraft, linkFile, linkPending: false,
      fetchPreview: async () => ({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' }),
    });
    return <FileAttachmentRegion generation="fixture" files={[existing]} canAttach canDelete onPreview={attachments.openFile}
      link={attachments.link} deleteFile={deleteFile} deletePending={false} deleteHint={hint} linkFailed={linkFailed} />;
  }
  return render(<StrictMode><I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ uploadFile })}>
    <Harness />
  </PlatformProvider></I18nProvider></StrictMode>);
}

afterEach(cleanup);

describe('FileAttachmentRegion in Strict Mode', () => {
  it('links each upload once, in completion order, waiting for the first link', async () => {
    const first = deferred<UploadedFile>();
    const second = deferred<UploadedFile>();
    const firstLink = deferred<ActionResult<unknown>>();
    const linkFile = vi.fn<FileAttachmentsOptions['linkFile']>().mockReturnValueOnce(firstLink.promise).mockResolvedValue(ok);
    const uploadFile: NonNullable<PlatformAdapter['uploadFile']> = async ({ name }) => ({
      ...ok, data: await (name === 'one.csv' ? first.promise : second.promise),
    });
    const { container } = mount({ uploadFile, linkFile });
    const input = container.querySelector('input[type="file"]')!;
    for (const name of ['one.csv', 'two.csv']) fireEvent.change(input, { target: { files: [new File(['col\nx\n'], name)] } });

    try {
      await act(async () => second.resolve(file('two')));
      expect(linkFile.mock.calls).toEqual([['two']]);
      await act(async () => first.resolve(file('one')));
      expect(linkFile.mock.calls).toEqual([['two']]);
    } finally {
      firstLink.resolve(ok);
    }
    await waitFor(() => expect(linkFile.mock.calls).toEqual([['two'], ['one']]));
  });

  it('requires a nonblank deletion reason and marks a server refusal on that field', async () => {
    const deleteFile = vi.fn<NonNullable<Setup['deleteFile']>>().mockResolvedValue({
      ...ok, outcome: 'invalid', fieldErrors: [{ path: ['reason'], code: 'contains_email' }],
    });
    mount({ deleteFile });
    fireEvent.click(screen.getByRole('button', { name: 'existing.csv 삭제' }));
    const dialog = within(await screen.findByRole('dialog', { name: '파일 삭제' }));
    const reason = dialog.getByRole('textbox', { name: /사유/ });
    fireEvent.change(reason, { target: { value: '   ' } });
    fireEvent.click(dialog.getByRole('button', { name: '삭제' }));
    expect(deleteFile).not.toHaveBeenCalled();
    expect(reason).toHaveAccessibleDescription('삭제 사유를 입력해 주세요.');
    expect(reason).toHaveFocus();

    const refused = 'synthetic@example.com';
    fireEvent.change(reason, { target: { value: refused } });
    fireEvent.click(dialog.getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(reason).toHaveAccessibleDescription('사유에서 이메일 주소를 빼 주세요.'));
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith(existing.id, refused);
    expect(reason).toHaveValue(refused);
  });
});

it('keeps a confirmed archived draft citation removable after the confirming page leaves', async () => {
  const reference = { attachmentId: existing.id, sha256: 'a'.repeat(64), delimiter: 'comma', sheet: null, rowFrom: 3, rowTo: 7 } as const;
  const onSubmit = vi.fn(async () => 'ok' as const);
  const fetchPreview = vi.fn<FileAttachmentsOptions['fetchPreview']>();
  function Draft(options: Pick<FileAttachmentsOptions, 'archivedAttachmentIds' | 'citationCheckPending'>) {
    const { setLang } = useI18n();
    const [draft, updateDraft] = useState<FileCitationDraft | null>({
      citations: [{ reference, file: { id: existing.id, name: existing.fileName, sizeBytes: existing.sizeBytes } }], overLimit: false,
    });
    const files = useFileAttachments({
      ...options, files: [], canCite: true, draft, updateDraft, linkFile: async () => ok, linkPending: false, fetchPreview,
    });
    return <>
      <button type="button" onClick={() => setLang('en')}>Switch to English</button>
      <RichCommentComposer surface="comment" label="Comment" submitLabel="Send" limit={100} onSubmit={onSubmit}
        initialDraft={{ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Saved body' }] }] }}
        references={files.composer(false)} submitBlockedReason={files.submitBlockedReason} />
      {files.dialog}
    </>;
  }
  const view = (archivedAttachmentIds = new Set<string>(), citationCheckPending = false) => <StrictMode><I18nProvider>
    <Draft archivedAttachmentIds={archivedAttachmentIds} citationCheckPending={citationCheckPending} />
  </I18nProvider></StrictMode>;
  const { rerender, container } = render(view(undefined, true));
  const send = screen.getByRole('button', { name: 'Send' });
  expect(container).not.toHaveTextContent(existing.fileName);
  expect(send).toBeDisabled();

  rerender(view());
  expect(screen.getByRole('button', { name: /existing\.csv.*3.*7/ })).toBeEnabled();
  expect(send).toBeEnabled();

  rerender(view(new Set([existing.id])));
  const tombstone = screen.getByText((_, node) => node?.textContent === '삭제된 파일 · 3–7행' && node.hasAttribute('aria-hidden'));
  expect(tombstone.closest('button, a, [tabindex]')).toBeNull();
  expect(container).not.toHaveTextContent(existing.fileName);
  fireEvent.click(tombstone);
  expect(fetchPreview).not.toHaveBeenCalled();
  expect(send).toHaveAccessibleDescription('삭제된 파일의 인용을 빼거나 다른 파일의 행을 인용해 주세요.');

  rerender(view());
  const editor = await screen.findByRole('textbox', { name: 'Comment' });
  expect(editor).toHaveTextContent('Saved body');
  expect(editor).toHaveAttribute('contenteditable', 'true');
  expect(container).not.toHaveTextContent(existing.fileName);
  expect(tombstone).toBeInTheDocument();
  expect(send).toBeDisabled();
  fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
  expect(onSubmit).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Switch to English' }));
  expect(send).toHaveAccessibleDescription('Remove the citation to the deleted file or cite rows from another file.');
  fireEvent.click(screen.getByRole('button', { name: 'Remove citation' }));
  expect(tombstone).not.toBeInTheDocument();
  expect(send).toBeEnabled();
  fireEvent.click(send);
  await waitFor(() => expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Saved body' }] }],
  }));
});
