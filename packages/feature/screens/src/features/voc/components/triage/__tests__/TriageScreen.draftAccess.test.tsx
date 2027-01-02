// A post-confirm answer is published, kept or closed by one access answer: the one about its own VOC's Managed System (#5010).
import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ap/ui', async (importActual) => ({
  ...(await importActual<typeof import('@ap/ui')>()),
  RichEditor: (await import('./textarea-editor')).TextareaEditor,
}));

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

  it('keeps the draft when its write fails without a verdict', async () => {
    const editor = await write();
    await drafts.press();
    await drafts.publishes[0]?.answer('fail');
    expect(drafts.editor()).toBe(editor);
    expect(editor).toHaveValue(TEXT);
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
