import { useEffect, useId, type ReactNode } from 'react';
import { formatNumber, formatPeriod } from '@ap/contracts';
import { useI18n, useMessages, useQueryContext } from '@ap/kernel';
import { Button } from '@ap/ui';
import { HW_TIME_RANGE_MESSAGES, HW_TIME_RUN_SOURCE_MESSAGES as R } from '../../messages';
import { isConclusivePopulation } from './equipmentNotice';
import type { MotionDateRange } from './motionRangeData';
import { useMotionPopulation, type MotionDaysQuery } from './MotionRangePanels';
import { useMotionRangeSelection, type MotionRangeLink } from './motionRangeSelection';

export function useRunPeriod(range: MotionDateRange | null, date?: string) {
  const { lang } = useI18n();
  const { from, to } = useQueryContext();
  if (!range) return date ?? formatPeriod(from, to, lang);
  const selection = range.from === range.to ? range.from : `${range.from} → ${range.to}`;
  return date && date !== selection ? `${selection} · ${date}` : selection;
}

export type NoticeReason = 'hierarchy' | 'trend' | 'summary' | 'sourceRange' | 'held' | 'scatter' | 'detached' | 'conditions' | 'history';

export function SelectionNotice({ reason, link, equipment, requestedRange }: {
  reason: NoticeReason;
  link?: MotionRangeLink;
  equipment: boolean;
  requestedRange: boolean;
}) {
  const m = useMessages(R);
  const { settled } = useMotionRangeSelection(link);
  if (!settled && !requestedRange && !(equipment && reason !== 'sourceRange')) return null;
  return <p className="shrink-0 px-2 py-1 t-caption text-text-secondary break-keep">{m('ignored', { reason: m(reason) })}</p>;
}

/** Gives the body the height the notice leaves. As plain siblings, a full-height body runs out of the panel by the notice. */
export function NoticedBody({ notice, children }: { notice: ReactNode; children: ReactNode }) {
  return <div className="flex h-full min-h-0 flex-col">{notice}<div className="min-h-0 flex-1">{children}</div></div>;
}

export function SelectionSummary({ equipment, link, query, date, changedTarget = false, missingEquipment, clearedEquipment = false, requestedRange = false, targetExcluded = false, onOpen, onStatusChange }: {
  equipment: readonly string[];
  link?: MotionRangeLink;
  query?: MotionDaysQuery;
  date?: string;
  changedTarget?: boolean;
  missingEquipment: boolean;
  clearedEquipment?: boolean;
  requestedRange?: boolean;
  targetExcluded?: boolean;
  onOpen?: () => void;
  onStatusChange?: (text: string) => void;
}) {
  const m = useMessages(R);
  const { lang, t } = useI18n();
  const rangeMessages = useMessages(HW_TIME_RANGE_MESSAGES);
  const reasonId = useId();
  const { range, settled, runs, equipment: count, loading, failure, settledResult, response } = useMotionPopulation(query, link);
  const period = useRunPeriod(range, date);
  const selected = equipment.join(', ');
  const equipmentCount = count === undefined ? undefined : m('equipment', { count: formatNumber(count, lang) });
  const equipmentText = selected && equipmentCount ? `${equipmentCount} (${selected})` : equipmentCount ?? selected;
  const countText = !link ? undefined : runs === undefined ? (loading ? t('loading') : m('unavailable'))
    : m('runCount', { count: formatNumber(runs, lang) });
  const summary = [equipmentText, period, countText].filter(Boolean).join(' · ');
  // The lines below tell of the settled selection. A range gesture previews its counts in the summary and changes no line, so the plot stays still under the pointer (#4764).
  const showMissing = missingEquipment || (count !== undefined && isConclusivePopulation(response) && equipment.some(id => !settledResult?.rows.some(row => row.equipmentId === id)));
  const showChangedTarget = changedTarget && !settled && !requestedRange;
  const showDroppedRange = requestedRange && !settled && !loading && !failure;
  const showClearedEquipment = clearedEquipment && equipment.length === 0;
  const equipmentAnnouncement = showClearedEquipment ? m('clearedEquipment') : showMissing ? m('droppedEquipment') : '';
  useEffect(() => {
    onStatusChange?.(equipmentAnnouncement);
  }, [onStatusChange, equipmentAnnouncement]);
  if (!query && !showMissing && !showClearedEquipment) return null;
  return <section aria-label={m('selection')} className="shrink-0 px-2">
    {query && <div className="flex flex-wrap items-center gap-2 py-1 t-caption text-text-secondary">
      <span aria-live="polite" className="min-w-0 truncate" title={summary}>{summary}</span>
      <Button variant="secondary" size="toolbar" disabled={!link} aria-describedby={link ? undefined : reasonId} onClick={onOpen}>{m('open')}</Button>
      {failure && link && <Button variant="secondary" size="toolbar" onClick={event => link.clearBrush(event.currentTarget)}>{rangeMessages('rangeClear')}</Button>}
      {!link && <span id={reasonId}>{m(targetExcluded ? 'targetExcluded' : 'needTarget')}</span>}
    </div>}
    {showChangedTarget && <p role="status" className="t-caption text-text-secondary">{m('changedTarget')}</p>}
    {showDroppedRange && <p role="status" className="t-caption text-text-secondary">{m('droppedRange')}</p>}
    {showMissing && <p className="t-caption text-text-secondary">{m('droppedEquipment')}</p>}
    {showClearedEquipment && <p className="t-caption text-text-secondary">{m('clearedEquipment')}</p>}
  </section>;
}
