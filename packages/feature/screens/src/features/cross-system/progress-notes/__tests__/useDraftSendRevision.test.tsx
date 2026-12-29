// #4988: a failure settles only the send it belongs to, and an unknown send ends only with its own success or a discard.
import { act, renderHook } from '@testing-library/react';
import type { TipTapDoc } from '@ap/ui';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../../lib/api/types';
import { useDraftSendRevision } from '../useDraftSendRevision';

const doc = (text: string): TipTapDoc =>
  ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }) as TipTapDoc;
const LOST = new TypeError('Failed to fetch');
const REFUSED = new ApiError(409, { code: 'conflict.parent_archived', message: 'x' });

function setup() {
  const view = renderHook(({ text }) => useDraftSendRevision('voc-1', { body: doc(text) }), {
    initialProps: { text: '첫 글' },
  });
  return {
    state: () => view.result.current,
    /** Writes `text`, starts its send and returns the key of that send. */
    send(text: string): string {
      view.rerender({ text });
      let key = '';
      act(() => {
        view.result.current.markSending({ body: doc(text) });
        key = view.result.current.getIdempotencyKey({ body: doc(text) });
      });
      return key;
    },
    fail: (error: unknown, key: string) => act(() => view.result.current.markFailed(error, key)),
    succeed: (key: string) => act(() => view.result.current.markSucceeded(key)),
    discard: () => act(() => view.result.current.markDiscarded()),
  };
}

describe('useDraftSendRevision send outcomes', () => {
  it('holds nothing when the first try is refused', () => {
    const draft = setup();
    draft.fail(REFUSED, draft.send('첫 글'));
    expect(draft.state().hasUnresolvedSend).toBe(false);
    expect(draft.state().hasUnknownOutcome).toBe(false);
  });

  it('keeps an unknown send unresolved through a refused retry until that content succeeds', () => {
    const draft = setup();
    const key = draft.send('첫 글');
    draft.fail(LOST, key);
    expect(draft.state().hasUnknownOutcome).toBe(true);

    expect(draft.send('첫 글')).toBe(key);
    draft.fail(REFUSED, key);
    // Public Update applies its transition check again, while the first send is still not accounted for.
    expect(draft.state().hasUnknownOutcome).toBe(false);
    expect(draft.state().hasUnresolvedSend).toBe(true);

    draft.succeed(draft.send('다른 글'));
    expect(draft.state().hasUnresolvedSend).toBe(true);
    draft.succeed(draft.send('첫 글'));
    expect(draft.state().hasUnresolvedSend).toBe(false);
  });

  it.each([
    ['an older send', false],
    ['a discarded send', true],
  ])('leaves a newer unknown send as it is when %s is refused late', (_label, discarded) => {
    const draft = setup();
    const older = draft.send('첫 글');
    if (discarded) draft.discard();
    const newer = draft.send('새 글');
    draft.fail(LOST, newer);
    draft.fail(REFUSED, older);
    expect(draft.state().hasUnknownOutcome).toBe(true);
    expect(draft.state().hasUnresolvedSend).toBe(true);
  });

  it('does not blame a newer send when a discarded send of the same content loses its answer', () => {
    const draft = setup();
    const discarded = draft.send('첫 글');
    draft.discard();
    draft.send('첫 글');
    draft.fail(LOST, discarded);
    expect(draft.state().hasUnknownOutcome).toBe(false);
    expect(draft.state().hasUnresolvedSend).toBe(false);
  });
});
