import { I18nProvider } from '@ap/kernel';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RichCommentComposer, useCommentSends, type CommentSendResult } from '../../index';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

type Deferred = { resolve(result: CommentSendResult): void; reject(): void };
const answer = (outcome: string, retry?: () => Promise<CommentSendResult>): CommentSendResult => ({ outcome, fieldErrors: [], ...(retry ? { retry } : {}) });

/** One composer per target id; `sent` records each send or replay and the target it belongs to. */
function Harness({ targets, run, onPosted }: { targets: string[]; run: (target: string) => Promise<CommentSendResult>; onPosted: (key: string) => void }) {
  const sends = useCommentSends({ errorText: result => `refused ${result.outcome}`, onPosted });
  return <>{targets.map(target => {
    const { key, props } = sends.composer(target, () => run(target));
    return <section key={target} aria-label={target}><RichCommentComposer key={key} {...props} surface="comment" label={`Comment ${target}`} limit={50} submitLabel={`Send ${target}`} /></section>;
  })}</>;
}

function setup(targets = ['a']) {
  const pending: Deferred[] = [];
  const sent: string[] = [];
  const onPosted = vi.fn();
  const run = (target: string) => new Promise<CommentSendResult>((resolve, reject) => { sent.push(target); pending.push({ resolve, reject: () => reject(new Error('released')) }); });
  render(<Harness targets={targets} run={run} onPosted={onPosted} />, { wrapper: I18nProvider });
  return { pending, sent, onPosted };
}

async function type(target: string, text: string) {
  const editor = await screen.findByRole('textbox', { name: `Comment ${target}` });
  fireEvent.paste(editor, { clipboardData: { files: [], items: [], getData: (kind: string) => kind === 'text/plain' ? text : '' } });
  await waitFor(() => expect(editor.textContent).toBe(text));
  return editor;
}
const send = (target: string) => fireEvent.click(screen.getByRole('button', { name: `Send ${target}` }));
const retryButton = () => screen.queryByRole('button', { name: '같은 요청 다시 보내기' });

function Remountable({ shown, run, beforeSend }: { shown: boolean; run: () => Promise<CommentSendResult>; beforeSend: () => void }) {
  const sends = useCommentSends({ errorText: () => 'refused' });
  const { key, props } = sends.composer('a', run, { beforeSend });
  return shown ? <RichCommentComposer key={key} {...props} surface="comment" label="Comment a" limit={50} submitLabel="Send a" /> : null;
}

describe('useCommentSends with RichCommentComposer', () => {
  it('keeps the draft and the unconfirmed send when the composer unmounts and mounts again, and runs beforeSend first', async () => {
    const order: string[] = [];
    const run = vi.fn(() => { order.push('run'); return Promise.resolve(answer('unknown', () => Promise.resolve(answer('ok')))); });
    const beforeSend = vi.fn(() => { order.push('before'); });
    const view = render(<Remountable shown run={run} beforeSend={beforeSend} />, { wrapper: I18nProvider });
    await type('a', 'kept');
    send('a');
    await waitFor(() => expect(retryButton()).toBeTruthy());
    expect(order).toEqual(['before', 'run']);
    view.rerender(<Remountable shown={false} run={run} beforeSend={beforeSend} />);
    view.rerender(<Remountable shown run={run} beforeSend={beforeSend} />);
    expect((await screen.findByRole('textbox', { name: 'Comment a' })).textContent).toBe('kept');
    expect(retryButton()).toBeTruthy();
  });

  it('locks an unconfirmed send and replays only the same request until a definite answer', async () => {
    const t = setup();
    const editor = await type('a', 'first');
    send('a');
    const replay = vi.fn<() => Promise<CommentSendResult>>();
    await act(async () => { t.pending[0]!.resolve(answer('unknown', replay)); });
    expect(editor.getAttribute('contenteditable')).toBe('false');
    expect(screen.getByRole('button', { name: 'Send a' })).toBeDisabled();
    // One place says why: the alert above the replay button, not again beside the character count.
    expect(screen.getAllByText('저장 여부를 확인할 수 없습니다. 같은 요청을 다시 보내 확인해 주세요.')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('저장 여부를 확인할 수 없습니다.');
    expect(screen.getByRole('button', { name: 'Send a' })).toHaveAccessibleDescription('저장 여부를 확인할 수 없습니다. 같은 요청을 다시 보내 확인해 주세요.');
    replay.mockResolvedValueOnce(answer('error'));
    fireEvent.click(retryButton()!);
    await waitFor(() => expect(replay).toHaveBeenCalledTimes(1));
    // A replay that fails again is still no answer: the draft stays locked and only the replay is offered, and the
    // failed replay says so.
    await waitFor(() => expect(retryButton()).toBeEnabled());
    expect(screen.getByRole('status')).toHaveTextContent('refused error');
    expect(editor.getAttribute('contenteditable')).toBe('false');
    replay.mockResolvedValueOnce(answer('ok'));
    fireEvent.click(retryButton()!);
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Comment a' }).textContent).toBe(''));
    expect(retryButton()).toBeNull();
    expect(t.sent).toEqual(['a']);
    expect(t.onPosted).toHaveBeenCalledTimes(1);
  });

  it('unlocks with the menu wording when a replay is refused for certain', async () => {
    const t = setup();
    await type('a', 'first');
    send('a');
    await act(async () => { t.pending[0]!.resolve(answer('unknown', () => Promise.resolve(answer('forbidden')))); });
    fireEvent.click(retryButton()!);
    expect(await screen.findByRole('status')).toHaveTextContent('refused forbidden');
    expect(retryButton()).toBeNull();
    // The answer is known now: the unconfirmed alert of the first send does not stay beside it.
    expect(screen.queryByRole('alert')).toBeNull();
    // The editor applies `editable` in a passive effect, after the commit that painted the status line.
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Comment a' }).getAttribute('contenteditable')).toBe('true'));
  });

  it('keeps it unconfirmed when the replay promise is rejected', async () => {
    const t = setup();
    await type('a', 'first');
    send('a');
    await act(async () => { t.pending[0]!.resolve(answer('unknown', () => Promise.reject(new Error('session replaced')))); });
    fireEvent.click(retryButton()!);
    await waitFor(() => expect(retryButton()).toBeEnabled());
    expect(screen.getByRole('textbox', { name: 'Comment a' }).getAttribute('contenteditable')).toBe('false');
  });

  it('sends one target at a time: another target waits and its replay is disabled meanwhile', async () => {
    const t = setup(['a', 'b']);
    await type('a', 'from a');
    send('a');
    const replay = vi.fn(() => Promise.resolve(answer('ok')));
    await act(async () => { t.pending[0]!.resolve(answer('unknown', replay)); });
    await type('b', 'from b');
    send('b');
    await waitFor(() => expect(t.sent).toEqual(['a', 'b']));
    expect(retryButton()).toBeDisabled();
    await act(async () => { t.pending[1]!.resolve(answer('ok')); });
    await waitFor(() => expect(retryButton()).toBeEnabled());
    fireEvent.click(retryButton()!);
    await waitFor(() => expect(replay).toHaveBeenCalledTimes(1));
    expect(t.sent).toEqual(['a', 'b']);
  });
});
