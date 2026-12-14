import { useI18n, useMessages } from '@ap/kernel';
import { HTM_STATUSES, rollUpHtm, type HtmJudgement, type HwTimeBlock } from '../endpoints';
import { HW_TIME_MESSAGES } from '../messages';
import { htmGroupStatusText, htmStatusText, htmStatusView } from './htm';
/** Presentation order only: status and bounds are the server's; the UI never judges a value. */
export function worstJudgement(judgements: Readonly<Record<string, HtmJudgement>> | readonly HtmJudgement[] | undefined): HtmJudgement | undefined {
  const items = Array.isArray(judgements) ? judgements : Object.values(judgements ?? {});
  if (items.length === 0) return undefined;
  const total = items.some(item => item.value === null) ? null : items.reduce((sum, item) => sum + item.value!, 0);
  return rollUpHtm(total, items);
}
export function JudgementSummary({ block }: { block: HwTimeBlock }) {
  const m = useMessages(HW_TIME_MESSAGES);
  const { lang } = useI18n();
  const cells = block.rows.filter(row => !row.auxiliary).flatMap(row => Object.values(row.judgements ?? {}));
  if (cells.length === 0) return null;
  const allUnjudgeable = cells.every(cell => cell.status === 'unjudgeable');
  const reasons = [...new Set(cells.map(cell => {
    const status = htmStatusView(cell, lang);
    return status?.reason ? `${status.label} — ${status.reason}` : htmStatusText(cell, lang);
  }))];
  const summary = allUnjudgeable ? reasons.join(' · ') : HTM_STATUSES.flatMap(status => {
    const matching = cells.filter(cell => cell.status === status);
    return matching.length === 0 ? [] : [m('judgementCount', { label: htmGroupStatusText(matching, lang), count: String(matching.length) })];
  }).join(' · ');
  return <p className="shrink-0 text-xs text-text-secondary" role="status">{m('judgementSummary', { summary })}</p>;
}
