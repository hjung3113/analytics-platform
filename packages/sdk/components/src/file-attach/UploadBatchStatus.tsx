import { formatNumber, type Text } from '@ap/contracts';
import { useI18n, useMessages } from '@ap/kernel';
import { Button } from '@ap/ui';
import { useEffect, useId, useRef, useState } from 'react';
import { COMPONENTS_MESSAGES } from '../messages';
import type { UploadPause } from './uploadQueue';

type Props = {
  successful: number;
  waiting: number;
  failed: number;
  archive: boolean;
  hint: Text | undefined;
  reason: string | undefined;
  subscribe: ((reason: string | undefined) => void) | undefined;
  pause: UploadPause | null;
  capacitySummary: string;
  onCancel: (() => void) | undefined;
  onRetryAll: (() => void) | undefined;
};

const ANNOUNCEMENT_INTERVAL_MS = 3000;

export function UploadBatchStatus({ successful, waiting, failed, archive, hint, reason, subscribe, pause, capacitySummary, onCancel, onRetryAll }: Props) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const { lang, tx } = useI18n();
  const scope = useId();
  const total = successful + waiting + failed;
  const totals = m(onCancel ? 'fileAttachPendingBatchTotals' : archive ? 'fileAttachArchiveTotals' : 'fileAttachTotals', {
    success: formatNumber(successful, lang), waiting: formatNumber(waiting, lang), failed: formatNumber(failed, lang),
    total: formatNumber(total, lang), hint: hint ? ` — ${tx(hint)}` : '',
  });
  const published = useRef<string | undefined>(undefined);
  useEffect(() => () => {
    if (published.current !== undefined) subscribe?.(undefined);
    published.current = undefined;
  }, [subscribe]);
  useEffect(() => {
    if (!subscribe || published.current === reason) return;
    published.current = reason;
    subscribe(reason);
  }, [reason, subscribe]);

  const pauseReason = pause ? m(pause.reason === 'rate_limit' ? 'fileAttachRateLimited' : 'fileAttachBusy') : '';
  const wasPaused = useRef(false);
  const [resumed, setResumed] = useState(false);
  useEffect(() => {
    setResumed(wasPaused.current && !pauseReason);
    wasPaused.current = !!pauseReason;
  }, [pauseReason]);

  const [interim, setInterim] = useState<{ text: string; at: number } | null>(null);
  const candidate = waiting && (successful || failed) ? totals : undefined;
  useEffect(() => {
    if (!candidate) { setInterim(null); return; }
    if (interim?.text === candidate) return;
    const remaining = interim ? interim.at + ANNOUNCEMENT_INTERVAL_MS - performance.now() : 0;
    const publish = () => setInterim({ text: candidate, at: performance.now() });
    if (remaining <= 0) return publish();
    const timer = setTimeout(publish, remaining);
    return () => clearTimeout(timer);
  }, [candidate, interim]);
  return <div className="flex flex-wrap items-center gap-x-2">
    <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
      {total > 0 && (waiting && candidate ? interim?.text ?? totals : totals)} {capacitySummary}
      {pauseReason && ` ${pauseReason} ${m('fileAttachResumes')}`}
      {resumed && waiting > 0 && !capacitySummary && ` ${m('fileAttachResumed')}`}
    </p>
    {total > 0 && <p className="t-caption break-keep text-text-secondary">{totals}</p>}
    {onCancel && <>
      <Button type="button" variant="secondary" size="toolbar" aria-describedby={scope} onClick={onCancel}>{m('fileAttachCancel')}</Button>
      <span id={scope} className="sr-only">{m('fileAttachCancelBatchScope')}</span>
    </>}
    {onRetryAll && <Button type="button" variant="outline" size="toolbar" onClick={onRetryAll}>{m('fileAttachRetryAll')}</Button>}
    {pause && pause.seconds > 0 && <p className="basis-full t-caption break-keep text-text-secondary">
      {`${pauseReason} ${m('fileAttachResumesIn', { seconds: formatNumber(pause.seconds, lang) })}`}
    </p>}
  </div>;
}
