// A post-confirm answer is published, kept or closed by one access answer: the one about its own VOC's Managed System (#5010).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ap/ui', async (importActual) => ({
  ...(await importActual<typeof import('@ap/ui')>()),
  RichEditor: (await import('./textarea-editor')).TextareaEditor,
}));

import { REPORTER_STATUS_LABELS } from '../../../../../lib/copy/reporter-status-labels';
import { ACTOR_2, type Address, type Drafts, MS_A, MS_B, mountDrafts, VOCS_A } from './drafts-harness';

const TEXT = '작성 중인 답변';
let drafts: Drafts;

afterEach(async () => {
  await drafts.dispose();
  vi.unstubAllGlobals();
});

async function write(start: Address = 'A') {
  drafts = mountDrafts(start);
  const editor = await drafts.open();
  drafts.type(TEXT);
  await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
  return editor;
}

describe('the access of the draft is that of its own VOC', () => {
  it.each(['deny', 'refuse', 'fail', 'hold'] as const)('keeps and publishes a draft of A while the address checks B (%s)', async (answer) => {
    const editor = await write();
    drafts.server.access[MS_B] = answer;
    await drafts.go('B');
    expect(screen.queryByRole('tab', { name: /미분류/ })).toBeNull();
    expect(drafts.editor()).toBe(editor);
    expect(editor).toHaveValue(TEXT);
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
    await drafts.press();
    expect(drafts.publishes[0]).toMatchObject({ vocId: VOCS_A[0], text: TEXT });
  });

  it.each(['deny', 'refuse'] as const)('closes a draft of A when A is lost (%s) while B is allowed', async (answer) => {
    await write();
    await drafts.go('B');
    expect(drafts.editor()).toHaveValue(TEXT);
    drafts.server.access[MS_A] = answer;
    await drafts.rereadAccess();
    expect(screen.getByRole('tab', { name: /미분류/, hidden: true })).toBeInTheDocument();
    await waitFor(() => expect(drafts.editor()).toBeNull());
  });

  it('closes a draft of A when the scope narrows from A and B to B, with A still readable', async () => {
    await write('all');
    drafts.server.access[MS_A] = 'deny';
    await drafts.rereadAccess();
    expect(screen.getByRole('tab', { name: /미분류/, hidden: true })).toBeInTheDocument();
    await waitFor(() => expect(drafts.editor()).toBeNull());
  });

  it.each(['A', 'all'] as const)('keeps the draft and turns Publish off while the check has failed (address %s)', async (address) => {
    const editor = await write(address);
    drafts.server.access[MS_A] = 'fail';
    await drafts.rereadAccess();
    expect(drafts.editor()).toBe(editor);
    expect(editor).toHaveValue(TEXT);
    expect(drafts.publishButton()).toBeDisabled();
    drafts.server.access[MS_A] = 'allow';
    await drafts.rereadAccess();
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
  });

  it('closes the draft when its own write is refused, and asks for the access again', async () => {
    await write();
    await drafts.press();
    drafts.server.access[MS_A] = 'deny';
    await drafts.publishes[0]?.answer('refuse');
    expect(drafts.editor()).toBeNull();
    expect(drafts.notifyError).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('heading', { name: '분류', level: 2 })).toBeInTheDocument();
  });

  it('opens the next draft after a refused write once a confirmation of that System is accepted, without an old refusal in the way', async () => {
    await write();
    await drafts.press();
    drafts.server.access[MS_A] = 'hold';
    await drafts.publishes[0]?.answer('refuse');
    expect(drafts.editor()).toBeNull();
    drafts.server.access[MS_A] = 'allow';
    await drafts.rereadAccess();
    expect(await drafts.open()).toBeInTheDocument();
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
  });

  it('opens a draft for a confirmation accepted before a refusal, and arms it by the check that runs after the refusal', async () => {
    await write();
    await drafts.press();
    await drafts.discard();
    drafts.server.holdConfirms = true;
    await drafts.confirm();
    drafts.server.access[MS_A] = 'hold';
    await drafts.publishes[0]?.answer('refuse');
    await drafts.releaseConfirms();
    const editor = await screen.findByTestId('draft-editor');
    await waitFor(() => expect(drafts.publishButton()).toBeDisabled());
    expect(drafts.recheckButton()).toBeNull();
    await drafts.settle();
    expect(drafts.editor()).toBe(editor);
    expect(drafts.publishButton()).toBeDisabled();
    // The queue keeps the answer it has until the new one arrives.
    expect(screen.getByRole('tab', { name: /미분류/, hidden: true })).toBeInTheDocument();
    const asked = drafts.checksOf(MS_A);
    drafts.server.access[MS_A] = 'allow';
    await drafts.releaseReads();
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
    expect(drafts.editor()).toBe(editor);
    expect(screen.getByRole('tab', { name: /미분류/, hidden: true })).toBeInTheDocument();
    await drafts.settle();
    expect(drafts.checksOf(MS_A)).toBe(asked);
    await drafts.press();
    expect(drafts.publishes[1]?.vocId).toBe(VOCS_A[1]);
  });

  it('arms the detail by its own check after a refusal whose check never answered, also when a confirmation opened no draft', async () => {
    await write('all');
    await drafts.press();
    drafts.server.access[MS_A] = 'hold';
    drafts.server.status.set(VOCS_A[1] as string, 'reviewing');
    await drafts.rereadQueue();
    await drafts.publishes[0]?.answer('refuse');
    await waitFor(() => expect(drafts.editor()).toBeNull());
    drafts.server.access[MS_A] = 'allow';
    await drafts.confirm();
    expect(drafts.server.triaged.has(VOCS_A[1] as string)).toBe(true);
    expect(drafts.editor()).toBeNull();
    await drafts.openDetail(VOCS_A[1] as string);
    fireEvent.change((await screen.findAllByTestId('draft-editor'))[0] as HTMLElement, { target: { value: TEXT } });
    await waitFor(() => expect(screen.getByRole('button', { name: '답변 공개' })).toBeEnabled());
  });

  it('never arms Publish by an approval that was on its way when the publish was refused', async () => {
    await write();
    await drafts.press();
    await drafts.discard();
    drafts.server.holdConfirms = true;
    await drafts.confirm();
    drafts.server.access[MS_A] = 'hold';
    await drafts.rereadAccess();
    await drafts.publishes[0]?.answer('refuse');
    await drafts.releaseConfirms();
    await screen.findByTestId('draft-editor');
    await drafts.releaseOldest(MS_A, 'allow');
    expect(drafts.publishButton()).toBeDisabled();
    drafts.server.access[MS_A] = 'deny';
    await drafts.releaseReads();
    await waitFor(() => expect(drafts.editor()).toBeNull());
  });

  it.each([['A', 'fail'], ['A', 'allow'], ['all', 'fail'], ['all', 'allow']] as const)(
    'closes on its own refused publish when the next check answers at once (address %s, %s)', async (address, answer) => {
      await write(address);
      await drafts.press();
      drafts.server.access[MS_A] = answer;
      await drafts.publishes[0]?.answer('refuse');
      await waitFor(() => expect(drafts.editor()).toBeNull());
    },
  );

  it('keeps the draft on screen through the late refusals of earlier ones, with Publish off until the check approves', async () => {
    await write('all');
    await drafts.press();
    await drafts.discard();
    await drafts.open();
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
    await drafts.press();
    await drafts.discard();
    await drafts.publishes[0]?.answer('refuse');
    drafts.server.access[MS_A] = 'hold';
    const editor = await drafts.open();
    drafts.type(TEXT);
    expect(drafts.publishButton()).toBeDisabled();
    await drafts.publishes[1]?.answer('refuse');
    expect(drafts.editor()).toBe(editor);
    expect(drafts.publishButton()).toBeDisabled();
    expect(drafts.recheckButton()).toBeNull();
    drafts.server.access[MS_A] = 'allow';
    await drafts.releaseReads();
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
    expect(drafts.editor()).toBe(editor);
    expect(editor).toHaveValue(TEXT);
  });

  it.each(['A', 'all'] as const)('keeps an armed draft open through the refusal of an earlier one (address %s)', async (address) => {
    await write(address);
    await drafts.press();
    await drafts.discard();
    const editor = await drafts.open();
    drafts.type(TEXT);
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
    drafts.server.access[MS_A] = 'hold';
    await drafts.publishes[0]?.answer('refuse');
    expect(drafts.editor()).toBe(editor);
    expect(drafts.publishButton()).toBeDisabled();
    expect(drafts.recheckButton()).toBeNull();
    drafts.server.access[MS_A] = 'allow';
    await drafts.releaseReads();
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
    expect(editor).toHaveValue(TEXT);
  });

  it('lets a refusal from before a role change only ask again for the draft of the new session', async () => {
    await write();
    await drafts.press();
    await drafts.promote();
    const editor = await drafts.open();
    drafts.type(TEXT);
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
    const asked = drafts.checksOf(MS_A);
    drafts.server.access[MS_A] = 'hold';
    await drafts.publishes[0]?.answer('refuse');
    expect(drafts.checksOf(MS_A)).toBe(asked + 1);
    expect(drafts.editor()).toBe(editor);
    expect(drafts.publishButton()).toBeDisabled();
    drafts.server.access[MS_A] = 'allow';
    await drafts.releaseReads();
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
    expect(editor).toHaveValue(TEXT);
  });

  it('leaves the check to the next draft when nobody reads it at the refusal', async () => {
    await write('all');
    await drafts.press();
    await drafts.discard();
    const asked = drafts.checksOf(MS_A);
    drafts.server.access[MS_A] = 'hold';
    await drafts.publishes[0]?.answer('refuse');
    expect(drafts.checksOf(MS_A)).toBe(asked);
    await drafts.open();
    expect(drafts.checksOf(MS_A)).toBe(asked + 1);
    expect(drafts.publishButton()).toBeDisabled();
    drafts.server.access[MS_A] = 'allow';
    await drafts.releaseReads();
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
  });

  it('asks the check of its own System once when no System is selected', async () => {
    drafts = mountDrafts('all');
    await drafts.open();
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
    expect(drafts.checksOf(MS_A)).toBe(1);
    expect(drafts.checksOf(MS_B)).toBe(0);
  });

  it.each(['A', 'all'] as const)('says why Publish is off after a failed check and asks that read again (address %s)', async (address) => {
    const editor = await write(address);
    await drafts.pickStatus(REPORTER_STATUS_LABELS.progress);
    await drafts.attach();
    await drafts.uploads[0]?.answer('10000000-0000-4000-8000-000000000701');
    expect(drafts.recheckButton()).toBeNull();
    drafts.server.access[MS_A] = 'fail';
    await drafts.rereadAccess();
    const dialog = within(screen.getByTestId('triage-public-update-dialog'));
    expect(dialog.getByRole('alert')).toHaveTextContent('분류 권한을 확인하지 못했습니다');
    expect(drafts.publishButton()).toBeDisabled();

    const asked = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/me/permissions/'));
    const before = asked().length;
    drafts.server.access[MS_A] = 'hold';
    const button = drafts.recheckButton();
    act(() => button?.focus());
    fireEvent.click(button as HTMLButtonElement);
    await drafts.settle();
    fireEvent.click(button as HTMLButtonElement);
    await drafts.settle();
    expect(asked().slice(before)).toEqual([expect.stringContaining(`managed_system_id=${MS_A}`)]);
    expect(dialog.queryByRole('alert')).toBeNull();
    expect(button).toHaveFocus();
    expect(drafts.publishButton()).toBeDisabled();

    drafts.server.access[MS_A] = 'allow';
    await drafts.releaseReads();
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
    expect(drafts.recheckButton()).toBeNull();
    expect(screen.getByTestId('triage-public-update-dialog')).toHaveFocus();
    expect(drafts.editor()).toBe(editor);
    await drafts.press();
    expect(drafts.publishes[0]).toMatchObject({ text: TEXT, status: 'progress', attachmentIds: ['10000000-0000-4000-8000-000000000701'] });
  });

  it('keeps its own answer while the scope of the new address only waits', async () => {
    await write();
    drafts.server.access[MS_A] = 'hold';
    await drafts.go('all');
    expect(screen.getByText('불러오는 중…')).toBeInTheDocument();
    expect(drafts.publishButton()).toBeEnabled();
    expect(drafts.recheckButton()).toBeNull();
    drafts.server.access[MS_A] = 'deny';
    await drafts.releaseReads();
    await drafts.rereadAccess();
    await waitFor(() => expect(drafts.editor()).toBeNull());
  });

  it('says so when the session read behind the answer failed, and asks that read again', async () => {
    const editor = await write();
    drafts.server.session = 'fail';
    await act(async () => { await drafts.client.refetchQueries({ queryKey: ['me'], exact: true }); });
    await waitFor(() => expect(drafts.publishButton()).toBeDisabled());
    drafts.server.session = 'allow';
    fireEvent.click(drafts.recheckButton() as HTMLButtonElement);
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
    expect(drafts.editor()).toBe(editor);
  });

  it('keeps the draft when its write fails without a verdict', async () => {
    const editor = await write();
    await drafts.press();
    await drafts.publishes[0]?.answer('fail');
    expect(drafts.editor()).toBe(editor);
    expect(editor).toHaveValue(TEXT);
  });
});

describe('an Undo belongs to its confirmation', () => {
  it('leaves a newer draft of the same VOC to its own Undo', async () => {
    drafts = mountDrafts();
    await drafts.open();
    await drafts.discard();
    // The VOC comes back to the queue, and another visit of the queue has a panel of its own.
    await drafts.go('B');
    drafts.server.triaged.clear();
    await drafts.go('A');
    await drafts.rereadQueue();
    fireEvent.click((await screen.findAllByText('VOC 101'))[0] as HTMLElement);
    const editor = await drafts.open();
    drafts.type(TEXT);
    expect(drafts.undos).toHaveLength(2);
    act(() => drafts.undos[0]?.());
    await drafts.settle();
    expect(drafts.editor()).toBe(editor);
    expect(editor).toHaveValue(TEXT);
    await drafts.press();
    expect(drafts.publishes[0]?.vocId).toBe(VOCS_A[0]);
    act(() => drafts.undos[1]?.());
    await waitFor(() => expect(drafts.editor()).toBeNull());
  });
});

describe('the uploads of the draft', () => {
  it.each([
    ['a confirmed discard', () => drafts.discard()],
    ['lost access', async () => { drafts.server.access[MS_A] = 'deny'; await drafts.rereadAccess(); }],
    ['a new actor', () => drafts.changeActor(ACTOR_2)],
  ])('end with it after %s, and a late failure says nothing', async (_name, end) => {
    await write();
    await drafts.attach();
    expect(drafts.uploads[0]?.signal?.aborted).toBe(false);
    await end();
    await waitFor(() => expect(drafts.editor()).toBeNull());
    expect(drafts.uploads[0]?.signal?.aborted).toBe(true);
    await drafts.uploads[0]?.answer(null);
    expect(drafts.notifyError).not.toHaveBeenCalled();
  });

  it('go on under a notice, and the file is in the publish request', async () => {
    await write();
    await drafts.attach();
    drafts.server.access[MS_B] = 'hold';
    await drafts.go('B');
    expect(screen.getByText('불러오는 중…')).toBeInTheDocument();
    expect(drafts.uploads[0]?.signal?.aborted).toBe(false);
    expect(drafts.publishButton()).toBeDisabled();
    const file = '10000000-0000-4000-8000-000000000701';
    await drafts.uploads[0]?.answer(file);
    await waitFor(() => expect(drafts.publishButton()).toBeEnabled());
    await drafts.press();
    expect(drafts.publishes[0]).toMatchObject({ vocId: VOCS_A[0], text: TEXT, attachmentIds: [file] });
  });
});
