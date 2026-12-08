import type { ActionResult } from '@ap/contracts';
import { useMessages } from '@ap/kernel';
import type { TipTapDoc } from '@ap/ui';
import { useRef, useState } from 'react';
import { COMPONENTS_MESSAGES } from '../messages';
import type { RichCommentComposerProps } from './RichCommentComposer';

/**
 * A write answer in the Kernel action envelope (`ActionResult`), or a host action of the same shape: `unknown` means no
 * answer arrived, and `retry` resends the identical request.
 */
export type CommentSendResult = {
  outcome: ActionResult<unknown>['outcome'] | (string & {});
  fieldErrors: ActionResult<unknown>['fieldErrors'];
  retry?: (() => Promise<CommentSendResult>) | undefined;
};

/**
 * Where one target's comment send stands. `unconfirmed`: no answer arrived, so the comment may or may not be saved; only
 * the same request (`replay`) may go out again. `answered`: the last answer was definite (`via` says which button sent it).
 */
export type CommentSend<R extends CommentSendResult> =
  | { status: 'sending'; previous?: Unconfirmed<R> | undefined }
  | Unconfirmed<R>
  | { status: 'answered'; result: R; via: 'submit' | 'retry' };
type Unconfirmed<R> = { status: 'unconfirmed'; result: R; replay: () => Promise<R>; via: 'submit' | 'retry' };
type Slot<R extends CommentSendResult> = { draft: TipTapDoc | null; send?: CommentSend<R> | undefined; reset: number };

export type CommentSendsOptions<R extends CommentSendResult> = {
  /** Wording for a definite refusal (anything but `ok` and `unknown`). The menu owns it: field codes, archived targets… */
  errorText(result: R): string;
  /** Runs once per saved comment, after a send or a replay answered `ok`. */
  onPosted?(key: string): void;
};

/** Props `RichCommentComposer` takes from `useCommentSends().composer`; spread them and add `label`, `limit` and the rest. */
export type CommentSendComposerProps = Pick<
  RichCommentComposerProps,
  'initialDraft' | 'onDraftChange' | 'onSubmit' | 'disabled' | 'disabledReason' | 'sendStatus' | 'unconfirmed'
>;

const STILL_UNCONFIRMED: readonly string[] = ['unknown', 'error'];

/**
 * Comment sends of one or more targets (an issue, an Item…), keyed by target id. Own it where it outlives the composer
 * (the screen or session host) so closing a drawer keeps the draft and an unconfirmed send.
 *
 * - A send whose answer never arrived (`unknown`) locks the draft; the composer offers the same request again and never
 *   sends the draft under a new key, so a comment is not posted twice. A replay that again ends in `unknown`, `error` or a
 *   rejected promise (released screen, replaced session) keeps it unconfirmed; `ok` clears the draft; any other answer
 *   unlocks it with that answer's wording.
 * - One send at a time across all targets: the Kernel action joins concurrent calls, so a second target waits instead of
 *   joining the first one's request.
 * - A definite answer to a direct send is announced by the composer's own alert; `sendStatus` carries only replay answers,
 *   so no answer is read twice.
 */
export function useCommentSends<R extends CommentSendResult>({ errorText, onPosted }: CommentSendsOptions<R>) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const [slots, setSlots] = useState<Record<string, Slot<R>>>({});
  const owner = useRef<string | null>(null);
  const empty: Slot<R> = { draft: null, reset: 0 };
  const slot = (key: string) => slots[key] ?? empty;
  const patch = (key: string, update: (slot: Slot<R>) => Slot<R>) =>
    setSlots(all => ({ ...all, [key]: update(all[key] ?? { draft: null, reset: 0 }) }));

  async function send(key: string, run: () => Promise<R>, retry?: Unconfirmed<R>): Promise<'ok' | { error: string }> {
    if (owner.current !== null) return { error: m('commentSending') };
    owner.current = key;
    patch(key, current => ({ ...current, send: { status: 'sending', previous: retry } }));
    const via = retry ? 'retry' : 'submit';
    try {
      const result = await run();
      if (result.outcome === 'ok') {
        patch(key, current => ({ draft: null, reset: current.reset + Number(!!retry), send: { status: 'answered', result, via } }));
        onPosted?.(key);
        return 'ok';
      }
      const replay = retry?.replay ?? (result.retry as (() => Promise<R>) | undefined);
      const unconfirmed = result.outcome === 'unknown' || (retry && STILL_UNCONFIRMED.includes(result.outcome));
      patch(key, current => ({ ...current, send: unconfirmed && replay ? { status: 'unconfirmed', result, replay, via } : { status: 'answered', result, via } }));
      return { error: result.outcome === 'unknown' ? m('commentUnconfirmed') : errorText(result) };
    } catch {
      // The Kernel rejects delivery when the originating session or host is replaced: no answer, so nothing changes.
      patch(key, current => ({ ...current, send: retry }));
      return { error: m('commentSubmitError') };
    } finally {
      owner.current = null;
    }
  }

  const busy = Object.values(slots).some(entry => entry.send?.status === 'sending');
  return {
    /** A send of any target is in flight. */
    busy,
    /** The target's send state, for menus that act on an answer (focus restore, re-reads). */
    state: (key: string): CommentSend<R> | undefined => slot(key).send,
    /**
     * The target's `RichCommentComposer` binding: `key` (changes when a replay saved the comment, so the editor starts
     * empty) and `props` to spread. `run` sends one document; `beforeSend` runs just before a send or a replay leaves (for
     * example to remember focus the write is about to move).
     */
    composer(key: string, run: (doc: TipTapDoc) => Promise<R>, { beforeSend }: { beforeSend?: () => void } = {}): { key: string; props: CommentSendComposerProps } {
      const current = slot(key);
      const sendState = current.send;
      const previous = sendState?.status === 'sending' ? sendState.previous : undefined;
      const unconfirmed = sendState?.status === 'unconfirmed' ? sendState : previous;
      // A replay's own answer is announced here (the composer's alert belongs to the direct send): a refusal, or a replay
      // that again got no answer.
      const replayAnswer = (sendState?.status === 'answered' || sendState?.status === 'unconfirmed') && sendState.via === 'retry'
        && sendState.result.outcome !== 'ok' ? sendState.result : undefined;
      // While unconfirmed the composer itself says why (`unconfirmed`); otherwise another send in flight locks it.
      const disabledReason = !unconfirmed && busy ? m('commentSending') : undefined;
      return {
        key: `${key}:${current.reset}`,
        props: {
          initialDraft: current.draft,
          onDraftChange: doc => patch(key, entry => ({
            ...entry, draft: doc, send: doc && entry.send?.status === 'answered' ? undefined : entry.send,
          })),
          onSubmit: doc => {
            beforeSend?.();
            return send(key, () => run(doc));
          },
          disabled: busy || !!unconfirmed,
          disabledReason,
          sendStatus: replayAnswer ? errorText(replayAnswer) : undefined,
          unconfirmed: unconfirmed ? {
            retrying: !!previous,
            waiting: busy && !previous,
            onRetry: () => {
              if (owner.current !== null) return;
              beforeSend?.();
              void send(key, unconfirmed.replay, unconfirmed);
            },
          } : undefined,
        },
      };
    },
  };
}

export type CommentSends<R extends CommentSendResult> = ReturnType<typeof useCommentSends<R>>;
