import { groupId, spaceId, type ActionResult, type PlatformAdapter, type UploadedFile } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useI18n, useScopeValidationId } from '@ap/kernel';
import { testAdapter, testMenu, testSpace } from '@ap/kernel/testing';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useLayoutEffect, useState } from 'react';
import { House } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RichCommentComposer } from '../../activity/RichCommentComposer';
import { DetailRegions } from '../../drawer/DetailRegions';
import { LoadingBlock } from '../../state/StateMessage';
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

it('keeps the disabled independent picker in the attachment header and describes it below the heading', () => {
  const uploadFile = vi.fn<NonNullable<Setup['uploadFile']>>().mockImplementation(() => new Promise(() => {}));
  const adapter = testAdapter({ uploadFile });
  const reason = '첨부 목록을 볼 수 없습니다.';
  const legacyReason = '첨부 권한이 없습니다.';
  const attachment = (disabledReason?: string, mode: 'independent' | 'legacy' = 'independent') =>
    <FileAttachmentRegion generation={mode} files={[]} canAttach canDelete={false}
      onPreview={vi.fn()} disabledReason={disabledReason}
      {...(mode === 'independent' && { picker: { disabledReason, canPickFile: () => !disabledReason } })}
      link={{ attach: vi.fn(), pending: false, failures: [] }} deleteFile={async () => ok} deletePending={false}
      deleteHint={hint} linkFailed={linkFailed} />;
  const view = (disabledReason?: string) => <I18nProvider><PlatformProvider registry={registry} adapter={adapter}>
    {attachment(disabledReason)}
    {attachment(legacyReason, 'legacy')}
  </PlatformProvider></I18nProvider>;
  const { rerender } = render(view());
  const [region, legacyRegion] = screen.getAllByRole('region', { name: '첨부' });
  const picker = within(region!);
  const legacyPicker = within(legacyRegion!);
  const heading = picker.getByRole('heading', { name: '첨부' });
  const header = heading.parentElement!;
  const button = picker.getByRole('button', { name: '파일 첨부' });
  expect(button.parentElement).toBe(header);
  expect(button).toBeEnabled();
  const input = region!.querySelector('input[type="file"]')!;
  fireEvent.change(input, { target: { files: [new File(['value\n1'], 'queued.csv')] } });
  const cancel = picker.getByRole('button', { name: '올리기 취소' });
  expect(cancel).toHaveAccessibleDescription('queued.csv');
  act(() => cancel.focus());

  rerender(view(reason));
  const helper = screen.getByText(reason);
  expect(picker.getByRole('button', { name: '파일 첨부' })).toBe(button);
  expect(button.parentElement).toBe(header);
  expect(button).toBeDisabled();
  expect(helper).toBeVisible();
  expect(button).toHaveAttribute('aria-describedby', helper.id);
  expect(button).toHaveAccessibleDescription(reason);
  expect(header.nextElementSibling).toBe(helper);
  expect(picker.getByRole('button', { name: '올리기 취소' })).toBe(cancel);
  expect(cancel).toHaveFocus();

  const legacyButton = legacyPicker.getByRole('button', { name: '파일 첨부' });
  const legacyHelper = legacyPicker.getByText(legacyReason);
  expect(legacyButton.parentElement).toContainElement(legacyHelper);
  expect(legacyButton).toHaveAccessibleDescription(legacyReason);
  expect(legacyHelper.id).not.toBe(helper.id);

  rerender(view());
  expect(button).toBeEnabled();
  expect(button).not.toHaveAttribute('aria-describedby');
  expect(picker.queryByText(reason)).toBeNull();
  expect(cancel).toHaveFocus();
});

const deleteDraft = 'Synthetic delete reason';
const deleteTrigger = 'existing.csv 삭제';
const deleteAdapter = testAdapter();

function deleteRegion(
  deleteFile: NonNullable<Setup['deleteFile']>,
  { files = [existing], generation = 'fixture', loading = false, pending = false, attachmentQueryPending }: {
    files?: readonly (typeof existing)[]; generation?: string; loading?: boolean; pending?: boolean; attachmentQueryPending?: boolean;
  } = {},
) {
  return <FileAttachmentRegion generation={generation} files={files} canAttach={false} canDelete onPreview={vi.fn()}
    link={{ attach: vi.fn(), pending: false, failures: [] }} deleteFile={deleteFile} deletePending={pending}
    deleteHint={hint} linkFailed={linkFailed} status={loading ? <LoadingBlock /> : undefined}
    {...(attachmentQueryPending === undefined ? {} : { attachmentQueryPending })} />;
}

async function openDelete(trigger = deleteTrigger) {
  fireEvent.click(screen.getByRole('button', { name: trigger }));
  return within(await screen.findByRole('dialog', { name: '파일 삭제' }));
}

it.each(['Close', 'Cancel', 'left Close'] as const)('R3 held delete gates writes and errors with focus on %s', async destination => {
  const result = deferred<ActionResult<unknown>>();
  const deleteFile = vi.fn<NonNullable<Setup['deleteFile']>>().mockReturnValue(result.promise);
  const view = (reading: boolean) => <StrictMode><I18nProvider><PlatformProvider registry={registry} adapter={deleteAdapter}>
    <DetailRegions reading={reading}>{deleteRegion(deleteFile)}</DetailRegions>
  </PlatformProvider></I18nProvider></StrictMode>;
  const { rerender } = render(view(false));
  const dialog = await openDelete();
  const reason = dialog.getByRole('textbox', { name: /사유/ });
  const submit = dialog.getByRole('button', { name: '삭제' });
  fireEvent.change(reason, { target: { value: deleteDraft } });
  try {
    rerender(view(true));
    expect(screen.getByRole('dialog', { name: '파일 삭제' })).toContainElement(submit);
    expect(submit).toBeDisabled();
    act(() => { reason.blur(); submit.focus(); });
    await userEvent.keyboard('{Enter}');
    fireEvent.submit(reason.closest('form')!);
    expect(deleteFile).not.toHaveBeenCalled();

    rerender(view(false));
    fireEvent.click(submit);
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith(existing.id, deleteDraft);
    rerender(view(true));
    const cancel = dialog.getByRole('button', { name: '취소' });
    const close = dialog.getByRole('button', { name: '닫기' });
    const parked = destination === 'Cancel' ? cancel : close;
    act(() => parked.focus());
    const focusReason = vi.spyOn(reason, 'focus');
    try {
      await act(async () => result.resolve({
        ...ok, outcome: 'invalid', fieldErrors: [{ path: ['reason'], code: 'contains_email' }],
      }));
      expect(reason).toHaveValue(deleteDraft);
      expect(reason).not.toHaveAccessibleDescription();
      expect(reason).not.toHaveAttribute('aria-invalid');
      expect(dialog.queryByText('사유에서 이메일 주소를 빼 주세요.')).toBeNull();
      expect(submit).toBeDisabled();
      fireEvent.click(submit);
      fireEvent.submit(reason.closest('form')!);
      expect(deleteFile).toHaveBeenCalledTimes(1);
      expect(focusReason).not.toHaveBeenCalled();
      expect(parked).toHaveFocus();
      if (destination === 'left Close') act(() => { cancel.focus(); close.focus(); });
      rerender(view(false));
      expect(reason).toHaveAccessibleDescription('사유에서 이메일 주소를 빼 주세요.');
      expect(submit).toBeEnabled();
      expect(destination === 'Close' ? reason : parked).toHaveFocus();
      expect(focusReason).toHaveBeenCalledTimes(destination === 'Close' ? 1 : 0);
      rerender(view(true));
      act(() => close.focus());
      rerender(view(false));
      expect(close).toHaveFocus();
      expect(focusReason).toHaveBeenCalledTimes(destination === 'Close' ? 1 : 0);
    } finally {
      focusReason.mockRestore();
    }
  } finally {
    result.resolve(ok);
  }
});

const reasonRejection = {
  ...ok, outcome: 'invalid', fieldErrors: [{ path: ['reason'], code: 'contains_email' }],
} satisfies ActionResult<unknown>;
const requestRejection = { ...ok, outcome: 'error' } satisfies ActionResult<unknown>;

function pageDeleteView(deleteFile: NonNullable<Setup['deleteFile']>, reading: boolean, pending = false) {
  return <StrictMode><I18nProvider><PlatformProvider registry={registry} adapter={deleteAdapter}>
    <DetailRegions reading={reading}>{deleteRegion(deleteFile, { pending })}</DetailRegions>
  </PlatformProvider></I18nProvider></StrictMode>;
}

it('shows field and request errors immediately outside a reading context', async () => {
  const deleteFile = vi.fn<NonNullable<Setup['deleteFile']>>()
    .mockResolvedValueOnce(reasonRejection).mockResolvedValueOnce(requestRejection);
  render(<I18nProvider><PlatformProvider registry={registry} adapter={deleteAdapter}>
    {deleteRegion(deleteFile)}
  </PlatformProvider></I18nProvider>);
  const dialog = await openDelete();
  const reason = dialog.getByRole('textbox', { name: /사유/ });
  const submit = dialog.getByRole('button', { name: '삭제' });
  fireEvent.change(reason, { target: { value: deleteDraft } });
  await act(async () => { fireEvent.click(submit); });
  expect(reason).toHaveAccessibleDescription('사유에서 이메일 주소를 빼 주세요.');
  expect(reason).toHaveFocus();
  await act(async () => { fireEvent.click(submit); });
  expect(dialog.getByRole('alert')).toBeVisible();
  expect(reason).not.toHaveAccessibleDescription();
  expect(submit).toBeEnabled();
  expect(deleteFile).toHaveBeenCalledTimes(2);
});

it('masks a request failure until reveal without moving focus', async () => {
  const result = deferred<ActionResult<unknown>>();
  const deleteFile = vi.fn().mockReturnValue(result.promise);
  const { rerender } = render(pageDeleteView(deleteFile, false));
  const dialog = await openDelete();
  const reason = dialog.getByRole('textbox', { name: /사유/ });
  const close = dialog.getByRole('button', { name: '닫기' });
  fireEvent.change(reason, { target: { value: deleteDraft } });
  fireEvent.click(dialog.getByRole('button', { name: '삭제' }));
  rerender(pageDeleteView(deleteFile, true));
  act(() => close.focus());
  await act(async () => result.resolve(requestRejection));
  expect(dialog.queryByRole('alert')).toBeNull();
  expect(close).toHaveFocus();
  rerender(pageDeleteView(deleteFile, false));
  expect(dialog.getByRole('alert')).toBeVisible();
  expect(close).toHaveFocus();
});

it.each(['pending', 'settled'] as const)('can dismiss a retained dialog with a %s response', async settlement => {
  const result = deferred<ActionResult<unknown>>();
  const deleteFile = vi.fn().mockReturnValue(result.promise);
  const { rerender } = render(pageDeleteView(deleteFile, false));
  const dialog = await openDelete();
  fireEvent.change(dialog.getByRole('textbox', { name: /사유/ }), { target: { value: deleteDraft } });
  fireEvent.click(dialog.getByRole('button', { name: '삭제' }));
  rerender(pageDeleteView(deleteFile, false, settlement === 'pending'));
  rerender(pageDeleteView(deleteFile, true, settlement === 'pending'));
  const close = dialog.getByRole('button', { name: '닫기' });
  expect(close).toBeEnabled();
  if (settlement === 'settled') {
    act(() => close.focus());
    await act(async () => result.resolve(reasonRejection));
  }
  fireEvent.click(close);
  fireEvent.click(screen.getByRole('button', { name: '버리기' }));
  expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBeNull();
  rerender(pageDeleteView(deleteFile, false));
  const reopened = await openDelete();
  const reason = reopened.getByRole('textbox', { name: /사유/ });
  expect(reason).toHaveValue('');
  fireEvent.change(reason, { target: { value: 'Replacement draft' } });
  if (settlement === 'pending') await act(async () => result.resolve(reasonRejection));
  expect(reason).toHaveValue('Replacement draft');
  expect(reason).not.toHaveAccessibleDescription();
  expect(reopened.queryByRole('alert')).toBeNull();
  expect(deleteFile).toHaveBeenCalledTimes(1);
});

it.each(['before', 'after'] as const)('retires a held field error when its reason is edited %s settlement', async order => {
  const result = deferred<ActionResult<unknown>>();
  const deleteFile = vi.fn().mockReturnValue(result.promise);
  const { rerender } = render(pageDeleteView(deleteFile, false));
  const dialog = await openDelete();
  const reason = dialog.getByRole('textbox', { name: /사유/ });
  const close = dialog.getByRole('button', { name: '닫기' });
  fireEvent.change(reason, { target: { value: deleteDraft } });
  fireEvent.click(dialog.getByRole('button', { name: '삭제' }));
  rerender(pageDeleteView(deleteFile, true));
  act(() => close.focus());
  const editReason = () => fireEvent.change(reason, { target: { value: 'Revised reason' } });
  if (order === 'before') editReason();
  await act(async () => result.resolve(reasonRejection));
  if (order === 'after') editReason();
  rerender(pageDeleteView(deleteFile, false));
  expect(reason).toHaveValue('Revised reason');
  expect(reason).not.toHaveAccessibleDescription();
  expect(close).toHaveFocus();
});

it('ignores an older failure when a newer response owns the same draft', async () => {
  const older = deferred<ActionResult<unknown>>();
  const newer = deferred<ActionResult<unknown>>();
  const deleteFile = vi.fn().mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
  const { rerender } = render(pageDeleteView(deleteFile, false));
  const dialog = await openDelete();
  const reason = dialog.getByRole('textbox', { name: /사유/ });
  const submit = dialog.getByRole('button', { name: '삭제' });
  fireEvent.change(reason, { target: { value: deleteDraft } });
  fireEvent.click(submit);
  fireEvent.click(submit);
  expect(deleteFile).toHaveBeenCalledTimes(2);
  rerender(pageDeleteView(deleteFile, true));
  const close = dialog.getByRole('button', { name: '닫기' });
  act(() => close.focus());
  await act(async () => newer.resolve(requestRejection));
  await act(async () => older.resolve(reasonRejection));
  rerender(pageDeleteView(deleteFile, false));
  expect(dialog.getByRole('alert')).toBeVisible();
  expect(reason).not.toHaveAccessibleDescription();
  expect(close).toHaveFocus();
});

it.each(['cancel', 'success', 'terminal result', 'file replacement', 'file omission', 'generation replacement'] as const)(
  'R3 only reuses the draft for the retained file (%s)', async boundary => {
    const result = deferred<ActionResult<unknown>>();
    const deleteFile = vi.fn<NonNullable<Setup['deleteFile']>>().mockReturnValue(result.promise);
    const replacement = { ...existing, id: 'replacement' };
    const view = (mode: 'answer' | 'holding' | 'terminal' = 'answer', owner?: Parameters<typeof deleteRegion>[1]) =>
      <StrictMode><I18nProvider><PlatformProvider registry={registry} adapter={deleteAdapter}>
        <DetailRegions regions={{ reading: mode === 'holding', body: mode === 'answer' ? deleteRegion(deleteFile, owner) : null }} />
      </PlatformProvider></I18nProvider></StrictMode>;
    const { rerender } = render(view());
    const dialog = await openDelete();
    fireEvent.change(dialog.getByRole('textbox', { name: /사유/ }), { target: { value: deleteDraft } });
    rerender(view('holding'));
    expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBeNull();
    if (boundary === 'terminal result') rerender(view('terminal'));
    if (boundary === 'file omission') {
      rerender(view('answer', { files: [], loading: true }));
      rerender(view('answer', { files: [] }));
    }
    rerender(view('answer', {
      files: boundary === 'file replacement' ? [replacement] : [existing],
      generation: boundary === 'generation replacement' ? 'replacement' : 'fixture',
    }));
    if (boundary === 'cancel' || boundary === 'success') {
      const retained = await openDelete();
      expect(retained.getByRole('textbox', { name: /사유/ })).toHaveValue(deleteDraft);
      if (boundary === 'cancel') {
        fireEvent.click(retained.getByRole('button', { name: '취소' }));
        fireEvent.click(screen.getByRole('button', { name: '버리기' }));
      } else {
        fireEvent.click(retained.getByRole('button', { name: '삭제' }));
        expect(deleteFile).toHaveBeenCalledExactlyOnceWith(existing.id, deleteDraft);
        rerender(view('holding'));
        await act(async () => result.resolve(ok));
        rerender(view());
      }
    }
    expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBeNull();
    const reopened = await openDelete();
    expect(reopened.getByRole('textbox', { name: /사유/ })).toHaveValue('');
    expect(deleteFile).toHaveBeenCalledTimes(boundary === 'success' ? 1 : 0);
    if (boundary === 'file replacement') {
      fireEvent.click(reopened.getByRole('button', { name: '취소' }));
      rerender(view());
      expect((await openDelete()).getByRole('textbox', { name: /사유/ })).toHaveValue('');
    }
  },
);

it('R3 retires the delete reason when the attachment query settles without the file', async () => {
  const deleteFile = vi.fn().mockResolvedValue(ok);
  const view = (reading = false, options?: Parameters<typeof deleteRegion>[1]) =>
    <StrictMode><I18nProvider><PlatformProvider registry={registry} adapter={deleteAdapter}>
      <DetailRegions regions={{ reading, body: reading ? null : deleteRegion(deleteFile, options) }} />
    </PlatformProvider></I18nProvider></StrictMode>;
  const { rerender } = render(view());
  const dialog = await openDelete();
  fireEvent.change(dialog.getByRole('textbox', { name: /사유/ }), { target: { value: deleteDraft } });
  rerender(view(true));
  expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBeNull();
  // Keep the status slot identical across settlement to prove that the query state owns draft retirement.
  rerender(view(false, { files: [], loading: true, attachmentQueryPending: true }));
  rerender(view(false, { files: [], loading: true, attachmentQueryPending: false }));
  rerender(view());
  expect((await openDelete()).getByRole('textbox', { name: /사유/ })).toHaveValue('');
});

it.each([
  ['Scope even for the same file', 'Scope'],
  ['item identity', 'item'],
] as const)('R3 clears the delete reason across %s', async (_name, boundary) => {
  const address = (scope: string) => `/?v=1&scopeId=${scope}`;
  const initialAddress = window.location.href;
  const deleteFile = vi.fn().mockResolvedValue(ok);
  function Validation() {
    const validationId = useScopeValidationId();
    return <output aria-label="Scope validation">{validationId}</output>;
  }
  const view = (generation: string, reading = false) => <StrictMode><I18nProvider>
    <PlatformProvider registry={registry} adapter={deleteAdapter}>
      <Validation />
      <DetailRegions regions={{ reading, body: deleteRegion(deleteFile, { generation }) }} />
    </PlatformProvider>
  </I18nProvider></StrictMode>;
  window.history.replaceState(null, '', address('MEM'));
  const { rerender, unmount } = render(view('item-1'));
  try {
    const validation = screen.getByLabelText('Scope validation');
    await waitFor(() => expect(validation).toHaveTextContent(/^\d+$/));
    const originalValidation = validation.textContent;
    const region = screen.getByRole('region', { name: '첨부' });
    const trigger = screen.getByRole('button', { name: deleteTrigger });
    const dialog = await openDelete();
    fireEvent.change(dialog.getByRole('textbox', { name: /사유/ }), { target: { value: deleteDraft } });
    rerender(view('item-1', true));
    expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBeNull();
    rerender(view('item-1'));
    expect((await openDelete()).getByRole('textbox', { name: /사유/ })).toHaveValue(deleteDraft);
    rerender(view('item-1', true));
    rerender(view('item-1'));

    const navigateScope = async (scope: string) => {
      const before = validation.textContent;
      await act(async () => {
        window.history.replaceState(null, '', address(scope));
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await waitFor(() => {
        expect(validation).toHaveTextContent(/^\d+$/);
        expect(validation.textContent).not.toBe(before);
      });
    };
    if (boundary === 'Scope') {
      await navigateScope('XIA');
    } else {
      rerender(view('item-2'));
      expect(validation.textContent).toBe(originalValidation);
    }
    expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBeNull();
    expect(screen.getByRole('region', { name: '첨부' })).toBe(region);
    expect(screen.getByRole('button', { name: deleteTrigger })).toBe(trigger);
    const reason = (await openDelete()).getByRole('textbox', { name: /사유/ });
    expect(reason).toHaveValue('');
    fireEvent.change(reason, { target: { value: 'Typed in the new owner' } });
    if (boundary === 'Scope') await navigateScope('MEM');
    else rerender(view('item-1'));
    expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBeNull();
    expect((await openDelete()).getByRole('textbox', { name: /사유/ })).toHaveValue('');
    expect(deleteFile).not.toHaveBeenCalled();
  } finally {
    unmount();
    window.history.replaceState(null, '', initialAddress);
  }
});

it('R3 deleted file never restores a prior reason after late settlement and remount', async () => {
  const result = deferred<ActionResult<unknown>>();
  const deleteFile = vi.fn().mockReturnValue(result.promise);
  const view = (files: readonly (typeof existing)[] = [existing], reading = false) =>
    <StrictMode><I18nProvider><PlatformProvider registry={registry} adapter={deleteAdapter}>
      <DetailRegions regions={{ reading, body: deleteRegion(deleteFile, { files }) }} />
    </PlatformProvider></I18nProvider></StrictMode>;
  const { rerender } = render(view());
  const dialog = await openDelete();
  fireEvent.change(dialog.getByRole('textbox', { name: /사유/ }), { target: { value: deleteDraft } });
  fireEvent.click(dialog.getByRole('button', { name: '삭제' }));
  expect(deleteFile).toHaveBeenCalledExactlyOnceWith(existing.id, deleteDraft);
  rerender(view([], true));
  expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBeNull();
  rerender(view([]));
  expect(screen.queryByRole('button', { name: deleteTrigger })).toBeNull();
  rerender(view());
  const reopened = await openDelete();
  const reason = reopened.getByRole('textbox', { name: /사유/ });
  expect(reason).toHaveValue('');
  const newDraft = 'New reason after the settled list removed the file';
  fireEvent.change(reason, { target: { value: newDraft } });
  rerender(view([existing], true));
  await act(async () => result.resolve(ok));
  rerender(view());
  expect((await openDelete()).getByRole('textbox', { name: /사유/ })).toHaveValue(newDraft);
});

it.each(['wait', 'discard'] as const)('checks queued link and explicit replay against committed %s admission', async hold => {
  const first = deferred<ActionResult<unknown>>();
  const replay = vi.fn(async () => ok);
  const linkFile = vi.fn<FileAttachmentsOptions['linkFile']>().mockReturnValueOnce(first.promise).mockResolvedValue(ok);
  type Decision = 'send' | 'wait' | 'discard';
  let attach!: (file: UploadedFile) => void;
  let retry!: () => void;
  const gate: { current: Decision } = { current: 'send' };
  const admitLink = () => gate.current;
  function Harness() {
    const options = {
      files: [], canCite: false, draft: null, updateDraft: vi.fn(),
      fetchPreview: async () => ({ outcome: 'ok' as const, data: null, assessments: [], trust: null, correlationId: 'fixture' }),
      linkFile, linkPending: false, admitLink,
    };
    const { link } = useFileAttachments(options);
    return <button onClick={() => { attach = link.attach; retry = link.failures[0]?.kind === 'retryable' ? link.failures[0].retry : retry; }}>Capture</button>;
  }
  const view = (decision: Decision) => <I18nProvider><CommitAdmission decision={decision} onCommit={value => { gate.current = value; }} /><Harness /></I18nProvider>;
  const { rerender } = render(view('send'));
  fireEvent.click(screen.getByRole('button', { name: 'Capture' }));
  await act(async () => { attach(file('one')); attach(file('two')); });
  expect(linkFile.mock.calls).toEqual([['one']]);
  rerender(view(hold));
  await act(async () => first.resolve({ ...ok, outcome: 'unknown', retry: replay }));
  expect(linkFile.mock.calls).toEqual([['one']]);
  fireEvent.click(screen.getByRole('button', { name: 'Capture' }));
  await act(async () => retry?.());
  expect(replay).not.toHaveBeenCalled();
  rerender(view(hold === 'discard' ? 'discard' : 'send'));
  await act(async () => {});
  expect(linkFile.mock.calls).toEqual(hold === 'wait' ? [['one'], ['two']] : [['one']]);
  expect(replay).toHaveBeenCalledTimes(hold === 'wait' ? 1 : 0);
});

function CommitAdmission<T>({ decision, onCommit }: { decision: T; onCommit: (value: T) => void }) {
  useLayoutEffect(() => onCommit(decision), [decision, onCommit]);
  return null;
}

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
    await waitFor(() => expect(deleteFile).toHaveBeenCalledExactlyOnceWith(existing.id, refused));
    expect(reason).toHaveValue(refused);
  });

  it.each([
    ['forbidden', { ...ok, outcome: 'forbidden' }, '첨부할 권한이 없습니다.'],
    ['not_found', { ...ok, outcome: 'not_found' }, '첨부할 대상을 찾을 수 없습니다.'],
    ['invalid id: not_found', { ...ok, outcome: 'invalid', fieldErrors: [{ path: ['id'], code: 'not_found' }] }, '첨부할 대상을 찾을 수 없습니다.'],
    ['invalid id: archived', { ...ok, outcome: 'invalid', fieldErrors: [{ path: ['id'], code: 'archived' }] }, '보관된 항목에는 첨부할 수 없습니다.'],
    ['invalid attachmentIds entry', { ...ok, outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds', '0'], code: 'invalid' }] }, '이 파일은 첨부할 수 없습니다. 파일을 다시 올려 주세요.'],
    ['invalid attachmentIds list', { ...ok, outcome: 'invalid', fieldErrors: [{ path: ['attachmentIds'], code: 'too_many' }] }, '이 파일은 첨부할 수 없습니다. 파일을 다시 올려 주세요.'],
    ['invalid other field', { ...ok, outcome: 'invalid', fieldErrors: [{ path: ['issueId'], code: 'malformed' }] }, '서버가 첨부를 거절했습니다.'],
    ['conflict', { ...ok, outcome: 'conflict' }, '서버가 첨부를 거절했습니다.'],
  ] as [string, ActionResult<unknown>, string][])('shows the reason and no retry button when link fails with %s', async (_label, answer, reason) => {
    const uploadFile: NonNullable<PlatformAdapter['uploadFile']> = async () => ({ ...ok, data: file('one') });
    const linkFile = vi.fn<FileAttachmentsOptions['linkFile']>().mockResolvedValueOnce(answer);
    const { container } = mount({ uploadFile, linkFile });
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['col\nx\n'], 'one.csv')] } });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(`one.csv · 첨부하지 못했습니다. ${reason}`);
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it.each(['unknown', 'error'] as const)('offers retry and resends the same request when link answers %s with retry', async outcome => {
    const uploadFile: NonNullable<PlatformAdapter['uploadFile']> = async () => ({ ...ok, data: file('one') });
    const replay = vi.fn<() => Promise<ActionResult<unknown>>>().mockResolvedValueOnce(ok);
    const linkFile = vi.fn<FileAttachmentsOptions['linkFile']>().mockResolvedValueOnce({ ...ok, outcome, retry: replay });
    const { container } = mount({ uploadFile, linkFile });
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['col\nx\n'], 'one.csv')] } });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('one.csv · 첨부하지 못했습니다.');
    const retry = screen.getByRole('button', { name: '다시 시도' });
    fireEvent.click(retry);

    await waitFor(() => expect(replay).toHaveBeenCalledTimes(1));
    expect(linkFile).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('offers retry and calls linkFile again when link rejects or returns not_ready', async () => {
    const uploadFile: NonNullable<PlatformAdapter['uploadFile']> = async () => ({ ...ok, data: file('one') });
    const linkFile = vi.fn<FileAttachmentsOptions['linkFile']>()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ ...ok, outcome: 'error', message: 'not_ready: fixture.attach waits for a validated Scope' })
      .mockResolvedValueOnce(ok);
    const { container } = mount({ uploadFile, linkFile });
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['col\nx\n'], 'one.csv')] } });

    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(linkFile).toHaveBeenCalledTimes(2));
    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(linkFile).toHaveBeenCalledTimes(3));
    expect(linkFile.mock.calls).toEqual([['one'], ['one'], ['one']]);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('removes the retry button and shows the reason when a replay is definitely refused', async () => {
    const uploadFile: NonNullable<PlatformAdapter['uploadFile']> = async () => ({ ...ok, data: file('one') });
    const replay = vi.fn<() => Promise<ActionResult<unknown>>>().mockResolvedValueOnce({ ...ok, outcome: 'forbidden' });
    const linkFile = vi.fn<FileAttachmentsOptions['linkFile']>().mockResolvedValueOnce({ ...ok, outcome: 'unknown', retry: replay });
    const { container } = mount({ uploadFile, linkFile });
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['col\nx\n'], 'one.csv')] } });

    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(replay).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent('one.csv · 첨부하지 못했습니다. 첨부할 권한이 없습니다.');
  });

  it('keeps the attachment region visible with the refusal when canAttach turns false on empty files', async () => {
    const uploadFile: NonNullable<PlatformAdapter['uploadFile']> = async () => ({ ...ok, data: file('one') });
    function Harness() {
      const [canAttach, setCanAttach] = useState(true);
      const [draft, updateDraft] = useState<FileCitationDraft | null>(null);
      const attachments = useFileAttachments({
        files: [], canCite: false, draft, updateDraft, linkPending: false,
        linkFile: async () => {
          setCanAttach(false);
          return { ...ok, outcome: 'forbidden' };
        },
        fetchPreview: async () => ({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' }),
      });
      return <FileAttachmentRegion generation="fixture" files={[]} canAttach={canAttach} canDelete={false} onPreview={attachments.openFile}
        link={attachments.link} deleteFile={async () => ok} deletePending={false} deleteHint={hint} linkFailed={linkFailed} />;
    }
    const { container } = render(<StrictMode><I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ uploadFile })}>
      <Harness />
    </PlatformProvider></I18nProvider></StrictMode>);
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(['col\nx\n'], 'one.csv')] } });

    await waitFor(() => expect(screen.queryByRole('button', { name: '파일 첨부' })).toBeNull());
    const region = screen.getByRole('region', { name: '첨부' });
    expect(within(region).getByRole('alert')).toHaveTextContent('one.csv · 첨부하지 못했습니다. 첨부할 권한이 없습니다.');
    expect(within(region).queryByRole('button', { name: '다시 시도' })).toBeNull();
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

describe('a refused file list', () => {
  const reference = { attachmentId: existing.id, sha256: 'a'.repeat(64), delimiter: null, sheet: '요약', rowFrom: 3, rowTo: 7 } as const;
  const chip = /existing\.csv.*요약.*3.*7/;
  type ListState = Pick<FileAttachmentsOptions, 'archivedAttachmentIds' | 'citationCheckPending' | 'fileListRefused'>;

  function mountDraft(initial: ListState = {}) {
    const signals: AbortSignal[] = [];
    const answers: ((response: Awaited<ReturnType<FileAttachmentsOptions['fetchPreview']>>) => void)[] = [];
    const fetchPreview: FileAttachmentsOptions['fetchPreview'] = (_, signal) => {
      signals.push(signal);
      return new Promise(resolve => { answers.push(resolve); });
    };
    const frames: string[] = [];
    const seen: { references: unknown } = { references: null };
    function Draft(options: ListState) {
      const [draft, updateDraft] = useState<FileCitationDraft | null>({
        citations: [{ reference, file: { id: existing.id, name: existing.fileName, sizeBytes: existing.sizeBytes } }], overLimit: false,
      });
      const files = useFileAttachments({
        ...options, files: options.fileListRefused ? [] : [existing], canCite: true, draft, updateDraft,
        linkFile: async () => ok, linkPending: false, fetchPreview,
      });
      useLayoutEffect(() => {
        seen.references = files.references;
        frames.push(document.querySelector('[role="dialog"]') ? 'open' : 'closed');
      });
      return <>
        <button type="button" onClick={() => files.openFile({ id: existing.id, name: existing.fileName, sizeBytes: existing.sizeBytes })}>Open file</button>
        <div data-testid="posted">{files.readChip({ ...reference, fileName: existing.fileName, deleted: false }, 0)}</div>
        <div data-testid="draft">{files.composer(false)}</div>
        <output aria-label="Blocked">{files.submitBlockedReason}</output>
        {files.dialog}
      </>;
    }
    const view = (options: ListState) => <StrictMode><I18nProvider><Draft {...options} /></I18nProvider></StrictMode>;
    const { rerender } = render(view(initial));
    return { signals, answers, frames, seen, show: (options: ListState) => rerender(view(options)) };
  }
  const draft = () => within(screen.getByTestId('draft'));
  const blocked = () => screen.getByLabelText('Blocked');
  function expectNamelessChip() {
    const name = draft().getByText('이름 없는 파일');
    expect(name.parentElement).toHaveTextContent(/^이름 없는 파일 · 3–7행$/);
    expect(name.closest('[aria-hidden="true"]')).toBeNull();
    // The only control left is the one that removes the citation.
    expect(draft().getAllByRole('button')).toEqual([draft().getByRole('button', { name: '인용 제거' })]);
    expect(screen.getByTestId('draft')).not.toHaveTextContent(/existing\.csv|요약/);
  }
  const openers = {
    file: () => screen.getByRole('button', { name: 'Open file' }),
    'posted citation': () => within(screen.getByTestId('posted')).getByRole('button', { name: chip }),
    'draft citation': () => draft().getByRole('button', { name: chip }),
  };

  it.each(['file', 'posted citation', 'draft citation'] as const)('closes a preview opened from a %s and drops its request for good', async opener => {
    const { signals, answers, frames, show } = mountDraft();
    fireEvent.click(openers[opener]());
    await screen.findByRole('dialog', { name: existing.fileName });
    await waitFor(() => expect(signals.some(signal => !signal.aborted)).toBe(true));
    const reads = signals.length;

    frames.length = 0;
    show({ fileListRefused: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(frames).not.toContain('open');
    expect(signals.every(signal => signal.aborted)).toBe(true);
    await act(async () => {
      for (const answer of answers) answer({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture' });
    });
    expect(screen.queryByRole('dialog')).toBeNull();

    show({ citationCheckPending: true });
    show({});
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(signals).toHaveLength(reads);
    fireEvent.click(openers[opener]());
    expect(await screen.findByRole('dialog', { name: existing.fileName })).toBeVisible();
  });

  it('does not open a preview while the list is refused, nor show one later', () => {
    const { signals, show } = mountDraft({ fileListRefused: true });
    fireEvent.click(openers.file());
    fireEvent.click(openers['posted citation']());
    expect(screen.queryByRole('dialog')).toBeNull();
    show({});
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(signals).toHaveLength(0);
  });

  // Refusal is the later fact, so a check still marked pending cannot soften it.
  it.each([false, true])('hides draft file names, keeps the references and blocks the send (check pending: %s)', citationCheckPending => {
    const { seen, show } = mountDraft();
    expect(blocked()).toBeEmptyDOMElement();

    show({ fileListRefused: true, citationCheckPending });
    expectNamelessChip();
    expect(blocked()).toHaveTextContent('인용한 파일을 열 수 없습니다.');
    expect(seen.references).toEqual([reference]);

    show({});
    expect(draft().getByRole('button', { name: chip })).toBeEnabled();
    expect(blocked()).toBeEmptyDOMElement();
    expect(seen.references).toEqual([reference]);
  });

  it('unblocks the send once the last nameless citation is removed', () => {
    const { seen, show } = mountDraft();
    show({ fileListRefused: true });
    expectNamelessChip();
    fireEvent.click(draft().getByRole('button', { name: '인용 제거' }));
    expect(screen.getByTestId('draft')).toBeEmptyDOMElement();
    expect(blocked()).toBeEmptyDOMElement();
    expect(seen.references).toEqual([]);
  });

  it('keeps a confirmed archived citation removable while the list is refused', () => {
    const { show } = mountDraft({ archivedAttachmentIds: new Set([existing.id]) });
    show({ fileListRefused: true });
    expect(draft().getByText('삭제된 파일')).toBeInTheDocument();
    expect(blocked()).toHaveTextContent('삭제된 파일의 인용을 빼거나 다른 파일의 행을 인용해 주세요.');
    fireEvent.click(draft().getByRole('button', { name: '인용 제거' }));
    expect(blocked()).toBeEmptyDOMElement();
  });

  it.each([['re-reading', { citationCheckPending: true }], ['omitted', {}]] as const)('keeps an open preview while the list state is %s', async (_, options) => {
    const { show } = mountDraft();
    fireEvent.click(openers.file());
    const dialog = await screen.findByRole('dialog', { name: existing.fileName });
    show(options);
    expect(screen.getByRole('dialog', { name: existing.fileName })).toBe(dialog);
    if ('citationCheckPending' in options) expect(blocked()).toHaveTextContent('인용한 파일을 확인하고 있습니다.');
    else expect(blocked()).toBeEmptyDOMElement();
  });
});

describe('focus when the preview closes', () => {
  const reference = { attachmentId: existing.id, sha256: 'a'.repeat(64), delimiter: null, sheet: null, rowFrom: 3, rowTo: 7 } as const;
  type ListState = Pick<FileAttachmentsOptions, 'archivedAttachmentIds' | 'fileListRefused'> & { openers?: boolean; body?: boolean };

  function mountSurface() {
    function Surface({ openers = true, body = true, ...options }: ListState) {
      const [draft, updateDraft] = useState<FileCitationDraft | null>({
        citations: [{ reference, file: { id: existing.id, name: existing.fileName, sizeBytes: existing.sizeBytes } }], overLimit: false,
      });
      const files = useFileAttachments({
        ...options, files: openers ? [existing] : [], canCite: true, draft, updateDraft,
        linkFile: async () => ok, linkPending: false, fetchPreview: () => new Promise(() => {}),
      });
      return <main tabIndex={-1} aria-label="Page">
        <button type="button">Elsewhere</button>
        <div role="dialog" aria-label="Detail" tabIndex={-1}>
          {body && <div role="region" aria-label="Detail body" tabIndex={0}>
            <FileAttachmentRegion generation="fixture" files={openers ? [existing] : []} canAttach={false} canDelete={false}
              onPreview={files.openFile} link={files.link} deleteFile={async () => ok} deletePending={false} deleteHint={hint} linkFailed={linkFailed} />
            <div data-testid="posted">{openers && files.readChip({ ...reference, fileName: existing.fileName, deleted: false }, 0)}</div>
            <div data-testid="draft">{files.composer(false)}</div>
          </div>}
        </div>
        {files.dialog}
      </main>;
    }
    const view = (options: ListState) => <StrictMode><I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({})}>
      <Surface {...options} />
    </PlatformProvider></I18nProvider></StrictMode>;
    const { rerender } = render(view({}));
    return (options: ListState) => rerender(view(options));
  }
  const chip = /existing\.csv.*3.*7/;
  const openers = {
    'attachment row': () => screen.getByRole('button', { name: 'existing.csv 미리보기' }),
    'posted citation': () => within(screen.getByTestId('posted')).getByRole('button', { name: chip }),
    'draft citation': () => within(screen.getByTestId('draft')).getByRole('button', { name: chip }),
  };
  const names = ['attachment row', 'posted citation', 'draft citation'] as const;
  async function openFrom(name: typeof names[number]) {
    const opener = openers[name]();
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole('dialog', { name: existing.fileName });
    await waitFor(() => expect(dialog).toHaveFocus());
    return { opener, dialog };
  }
  // Radix returns focus in a zero-delay timer after the content unmounts.
  const settleFocus = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
  const detailBody = () => screen.getByRole('region', { name: 'Detail body' });

  it.each(names)('moves to the surface that held the %s when a refusal removes it', async name => {
    const show = mountSurface();
    const { opener } = await openFrom(name);
    show({ fileListRefused: true, openers: false });
    await settleFocus();
    expect(opener).not.toBeInTheDocument();
    expect(detailBody()).toHaveFocus();
  });

  it.each(names)('moves to the surface that held the %s when the open file is archived', async name => {
    const show = mountSurface();
    const { opener } = await openFrom(name);
    show({ archivedAttachmentIds: new Set([existing.id]), openers: false });
    await settleFocus();
    expect(opener).not.toBeInTheDocument();
    expect(detailBody()).toHaveFocus();
  });

  it('moves to the next surface out when the nearest one is gone too', async () => {
    const show = mountSurface();
    await openFrom('attachment row');
    show({ fileListRefused: true, body: false });
    await settleFocus();
    expect(screen.getByRole('dialog', { name: 'Detail' })).toHaveFocus();
  });

  it.each(names)('returns to the %s while it is still there', async name => {
    mountSurface();
    const { opener, dialog } = await openFrom(name);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await settleFocus();
    expect(opener).toHaveFocus();
  });

  it('leaves focus on a control that took it as the preview closed', async () => {
    const show = mountSurface();
    await openFrom('attachment row');
    show({ fileListRefused: true, openers: false });
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    act(() => elsewhere.focus());
    await settleFocus();
    expect(elsewhere).toHaveFocus();
  });
});

describe('an unsent delete reason (#4801)', () => {
  const asking = () => screen.queryByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' });
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const field = () => screen.getByRole('textbox', { name: /사유/ });
  async function open(text = deleteDraft, deleteFile = vi.fn().mockResolvedValue(ok)) {
    render(pageDeleteView(deleteFile, false));
    const dialog = await openDelete();
    if (text) fireEvent.change(field(), { target: { value: text } });
    return { dialog, deleteFile };
  }

  it.each(['취소', '닫기'])('asks before «%s» closes the dialog', async way => {
    const { dialog } = await open();
    fireEvent.click(dialog.getByRole('button', { name: way }));
    expect(asking()).toBeVisible();
    fireEvent.click(within(asking()!).getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(asking()).toBeNull());
    expect(field()).toHaveValue(deleteDraft);
    fireEvent.click(dialog.getByRole('button', { name: way }));
    fireEvent.click(within(asking()!).getByRole('button', { name: '버리기' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBeNull());
    expect(reloadAsks()).toBe(false);
    expect((await openDelete()).getByRole('textbox', { name: /사유/ })).toHaveValue('');
  });

  it('asks before the page goes away', async () => {
    await open();
    expect(reloadAsks()).toBe(true);
  });

  it.each(['취소', '닫기'])('asks nothing before «%s» when nothing was typed', async way => {
    const { dialog } = await open('');
    expect(reloadAsks()).toBe(false);
    fireEvent.click(dialog.getByRole('button', { name: way }));
    expect(asking()).toBeNull();
    expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBeNull();
  });

  it('asks nothing once the file is deleted', async () => {
    const { dialog, deleteFile } = await open();
    fireEvent.click(dialog.getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBeNull());
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith(existing.id, deleteDraft);
    expect(asking()).toBeNull();
    expect(reloadAsks()).toBe(false);
  });
});

it.each([
  ['the middle file', 'b.csv', 'c.csv 삭제', 'dialog'],
  ['the last file', 'c.csv', 'b.csv 삭제', 'dialog'],
  ['the middle file', 'b.csv', 'c.csv 삭제', 'row'],
] as const)('after %s is deleted through its dialog, focus is on the next file, else the previous one (#5063): %s, %s, %s first', async (_, name, target, first) => {
  const all = ['a.csv', 'b.csv', 'c.csv'].map(fileName => ({ ...existing, id: fileName, fileName }));
  const view = (files: typeof all) => <StrictMode><I18nProvider><PlatformProvider registry={registry} adapter={deleteAdapter}>
    {deleteRegion(remove, { files })}
  </PlatformProvider></I18nProvider></StrictMode>;
  // The list can be read anew before the action answers its caller.
  const left = () => { rerender(view(all.filter(file => file.id !== name))); };
  const remove = async () => { if (first === 'row') left(); return ok; };
  const { rerender } = render(view(all));
  act(() => screen.getByRole('button', { name: `${name} 삭제` }).focus());
  const dialog = await openDelete(`${name} 삭제`);
  fireEvent.change(dialog.getByRole('textbox', { name: /사유/ }), { target: { value: deleteDraft } });
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: '삭제' })); });
  await act(async () => { await new Promise(done => { setTimeout(done, 0); }); });
  if (first === 'dialog') await act(async () => { left(); });
  expect(screen.getByRole('button', { name: target })).toHaveFocus();
});

it('hands focus to the next file when the confirmed row leaves before the delete answers', async () => {
  const next = { ...existing, id: 'file-1', fileName: 'next.csv' };
  const result = deferred<ActionResult<unknown>>();
  const remove = vi.fn(() => result.promise);
  const view = (files: typeof existing[]) => <I18nProvider><PlatformProvider registry={registry} adapter={deleteAdapter}>
    {deleteRegion(remove, { files })}
  </PlatformProvider></I18nProvider>;
  const { rerender } = render(view([existing, next]));
  const nextButton = screen.getByRole('button', { name: 'next.csv 삭제' });
  const dialog = await openDelete();
  const reason = dialog.getByRole('textbox', { name: /사유/ });
  fireEvent.change(reason, { target: { value: deleteDraft } });
  // An outside press ends the trigger's act. Submitting makes the confirmation the latest act.
  fireEvent.mouseDown(document.body);
  fireEvent.submit(reason.closest('form')!);
  expect(remove).toHaveBeenCalledExactlyOnceWith(existing.id, deleteDraft);
  expect(screen.getByRole('dialog', { name: '파일 삭제' })).toBeInTheDocument();

  rerender(view([next]));
  await waitFor(() => expect(nextButton).toHaveFocus());
  await act(async () => { result.resolve(ok); });
  expect(nextButton).toHaveFocus();
});

it.each(['failure', 'success'] as const)('a held Ctrl+Enter sends one file deletion through %s', async outcome => {
  const next = { ...existing, id: 'file-1', fileName: 'next.csv' };
  const result = deferred<ActionResult<unknown>>();
  const deleteFile = vi.fn().mockReturnValueOnce(result.promise).mockResolvedValue(requestRejection);
  const view = (files: typeof existing[], pending = false) => <I18nProvider><PlatformProvider registry={registry} adapter={deleteAdapter}>
    {deleteRegion(deleteFile, { files, pending })}
  </PlatformProvider></I18nProvider>;
  const { rerender } = render(view([existing, next]));
  const dialog = await openDelete();
  const reason = dialog.getByRole('textbox', { name: /사유/ });
  fireEvent.change(reason, { target: { value: deleteDraft } });
  expect(reason).toHaveFocus();
  const shortcut = (repeat = false) => {
    const target = document.activeElement!;
    if (fireEvent.keyDown(target, { key: 'Enter', ctrlKey: true, repeat }) && target instanceof HTMLButtonElement) {
      fireEvent.click(target);
    }
  };
  shortcut();
  rerender(view([existing, next], true));
  expect(dialog.getByRole('button', { name: '삭제' })).toBeDisabled();
  shortcut(true);
  expect(deleteFile).toHaveBeenCalledExactlyOnceWith(existing.id, deleteDraft);
  await act(async () => {
    result.resolve(outcome === 'success' ? ok : reasonRejection);
    rerender(view(outcome === 'success' ? [next] : [existing, next]));
  });

  if (outcome === 'success') {
    await waitFor(() => expect(screen.getByRole('button', { name: 'next.csv 삭제' })).toHaveFocus());
  } else {
    expect(reason).toHaveFocus();
    expect(dialog.getByRole('button', { name: '삭제' })).toBeEnabled();
  }
  shortcut(true);
  shortcut(true);
  expect(deleteFile).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog', { name: '파일 삭제' })).toBe(outcome === 'success' ? null : reason.closest('[role="dialog"]'));
  fireEvent.keyUp(document.activeElement!, { key: 'Enter', ctrlKey: true });
  if (outcome === 'failure') {
    await act(async () => { shortcut(); });
    expect(deleteFile).toHaveBeenCalledTimes(2);
  }
});

it('a fresh Ctrl+Enter held through a refused file deletion sends one request', async () => {
  const result = deferred<ActionResult<unknown>>();
  const deleteFile = vi.fn().mockReturnValueOnce(result.promise).mockResolvedValue(requestRejection);
  const view = (pending = false) => <I18nProvider><PlatformProvider registry={registry} adapter={deleteAdapter}>
    {deleteRegion(deleteFile, { pending })}
  </PlatformProvider></I18nProvider>;
  const { rerender } = render(view());
  const dialog = await openDelete();
  const reason = dialog.getByRole('textbox', { name: /사유/ });
  fireEvent.change(reason, { target: { value: deleteDraft } });
  fireEvent.keyDown(reason, { key: 'Enter', ctrlKey: true });
  fireEvent.keyUp(reason, { key: 'Enter', ctrlKey: true });
  rerender(view(true));
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', ctrlKey: true });
  await act(async () => {
    result.resolve(reasonRejection);
    rerender(view());
  });
  expect(reason).toHaveFocus();
  fireEvent.keyDown(reason, { key: 'Enter', ctrlKey: true, repeat: true });
  expect(deleteFile).toHaveBeenCalledExactlyOnceWith(existing.id, deleteDraft);
});

it.each(['dialog open', 'focus vacant'])('a new draft generation moves no focus to another file (%s)', async how => {
  const last = { ...existing, id: 'file-1', fileName: 'last.csv' };
  const deleteFile = vi.fn().mockReturnValue(deferred<ActionResult<unknown>>().promise);
  const view = (generation: string) => <I18nProvider><PlatformProvider registry={registry} adapter={deleteAdapter}>
    {deleteRegion(deleteFile, { files: [existing, last], generation })}
  </PlatformProvider></I18nProvider>;
  const { rerender } = render(view('before'));
  const trigger = screen.getByRole('button', { name: 'last.csv 삭제' });
  trigger.focus();
  await act(async () => { fireEvent.click(trigger); });
  if (how === 'dialog open') await screen.findByRole('dialog');
  else {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '취소' })); });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    (document.activeElement as HTMLElement).blur();
  }
  await act(async () => { rerender(view('after')); });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 20); }); });
  expect(document.activeElement?.getAttribute('aria-label') ?? 'body').toBe('body');
});

it('a pending deletion from the previous draft owner cannot hand focus over on answer', async () => {
  const next = { ...existing, id: 'file-1', fileName: 'next.csv' };
  const result = deferred<ActionResult<unknown>>();
  const deleteFile = vi.fn().mockReturnValue(result.promise);
  const view = (generation: string, files = [existing, next]) =>
    <I18nProvider><PlatformProvider registry={registry} adapter={deleteAdapter}>
      {deleteRegion(deleteFile, { files, generation })}
    </PlatformProvider></I18nProvider>;
  const { rerender } = render(view('before'));
  const dialog = await openDelete();
  const reason = dialog.getByRole('textbox', { name: /사유/ });
  fireEvent.change(reason, { target: { value: deleteDraft } });
  fireEvent.keyDown(reason, { key: 'Enter', ctrlKey: true });
  expect(deleteFile).toHaveBeenCalledExactlyOnceWith(existing.id, deleteDraft);

  rerender(view('after'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  (document.activeElement as HTMLElement).blur();
  expect(document.body).toHaveFocus();
  await act(async () => {
    result.resolve(ok);
    rerender(view('after', [next]));
  });
  expect(document.body).toHaveFocus();
});
