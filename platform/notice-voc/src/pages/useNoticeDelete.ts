import { useWriteAttempts, type WriteAttempt } from '@ap/components';
import { randomUuidV4, type Notice, type PlatformAdapter, type RestoreNoticeInput, type Result } from '@ap/contracts';
import { formatText, usePlatform } from '@ap/kernel';
import { NOTICE_VOC_MESSAGES } from '../messages';
import type { Failure } from './NoticeDialogs';

/**
 * `restoreNotice` → the toast's `Result`: only a refusal the server confirmed is `ok: false`; no answer throws. A confirmed refusal
 * carries its reason in the reader's language (`detail` is what the toast says), never the server's text.
 */
async function undoDelete(restore: NonNullable<PlatformAdapter['restoreNotice']>, input: RestoreNoticeInput, ko: boolean): Promise<Result<{ id: string }>> {
  const res = await restore(input).catch(() => null);
  if (!res || res.outcome === 'unknown' || res.outcome === 'error') throw new Error('notice restore not confirmed');
  if (res.outcome === 'ok') return { ok: true, value: { id: input.id } };
  const lang = ko ? 'ko' : 'en';
  switch (res.outcome) {
    case 'conflict': return { ok: false, reason: 'conflict', detail: formatText(NOTICE_VOC_MESSAGES.noticeDialogsRestoreChangedElsewhere, lang) };
    case 'forbidden': return { ok: false, reason: 'forbidden', detail: formatText(NOTICE_VOC_MESSAGES.noticeDialogsRestoreForbidden, lang) };
    case 'not_found': return { ok: false, reason: 'unavailable', detail: formatText(NOTICE_VOC_MESSAGES.noticeDialogsRestoreRecordGone, lang) };
    case 'invalid':
    default: return { ok: false, reason: 'invalid' };
  }
}

function fingerprint({ id, version }: Notice): string {
  return JSON.stringify([id, version]);
}

export function noticeDeleteFailure(attempt: WriteAttempt | undefined): Failure | null {
  const outcome = attempt?.phase === 'sending' ? attempt.prior
    : attempt?.phase === 'refused' ? attempt.outcome : attempt?.phase;
  if (!outcome) return null;
  return { kind: outcome === 'unknown' ? 'retry' : outcome };
}

export function useNoticeDelete(ko: boolean) {
  const { adapter } = usePlatform();
  const { of, run, dismiss, epoch, done } = useWriteAttempts('notice-delete');
  const canRestore = typeof adapter.restoreNotice === 'function';

  function remove(notice: Notice) {
    const restore = adapter.restoreNotice?.bind(adapter);
    if (!restore) return;
    const { id, version: expectedVersion } = notice;
    const lang = ko ? 'ko' : 'en';
    void run(id, {
      fingerprint: fingerprint(notice),
      send: idempotencyKey => adapter.deleteNotice({ id, expectedVersion, idempotencyKey }),
      success: formatText(NOTICE_VOC_MESSAGES.noticeDialogsNoticeDeleted, lang),
      undo: ({ version }) => version === null ? undefined : {
        done: formatText(NOTICE_VOC_MESSAGES.noticeDialogsNoticeRestored, lang),
        run: () => undoDelete(restore, { id, expectedVersion: version, idempotencyKey: randomUuidV4() }, ko),
      },
    });
  }

  return { of: (notice: Notice) => of(notice.id, fingerprint(notice)), dismiss, epoch, done, canRestore, remove };
}
