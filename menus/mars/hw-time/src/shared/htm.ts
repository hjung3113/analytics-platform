import { formatText } from '@ap/kernel';
import type { HtmJudgement } from '../endpoints';
import { HW_TIME_MESSAGES, HW_TIME_NEW_PANEL_MESSAGES } from '../messages';

/**
 * How a server judgement is drawn (#1794). The shape matches the SDK `ChartStatus` of #2326 (`tone`, `label`, `reason?`), so a chart's
 * `pointStatus` / `HeatmapCell.status` take it as is (#2326). `over` is danger, `under` the weaker warning, a value that
 * cannot be judged is neutral, and a normal value carries no status (nothing to highlight).
 */
export type HtmStatusView = { tone: 'danger' | 'warning' | 'neutral'; label: string; reason?: string };

export function htmStatusView(judgement: Pick<HtmJudgement, 'status' | 'reason' | 'partial'> | null | undefined, lang: 'ko' | 'en'): HtmStatusView | undefined {
  if (!judgement || judgement.status === 'normal') return undefined;
  const t = (text: { ko: string; en: string }) => formatText(text, lang);
  if (judgement.status === 'over') return { tone: 'danger', label: t(HW_TIME_MESSAGES.htmStatusOver) };
  if (judgement.status === 'under') return { tone: 'warning', label: t(HW_TIME_MESSAGES.htmStatusUnder) };
  switch (judgement.reason) {
    case 'no-criteria':
      return { tone: 'neutral', label: t(HW_TIME_MESSAGES.htmStatusNoCriteria), reason: t(HW_TIME_MESSAGES.htmReasonNoCriteria) };
    case 'not-measured':
      return judgement.partial
        ? { tone: 'neutral', label: t(HW_TIME_MESSAGES.htmStatusPartlyNotMeasured), reason: t(HW_TIME_MESSAGES.htmReasonPartlyNotMeasured) }
        : { tone: 'neutral', label: t(HW_TIME_MESSAGES.htmStatusNotMeasured), reason: t(HW_TIME_MESSAGES.htmReasonNotMeasured) };
    case 'recipe-unsplit':
      return { tone: 'neutral', label: t(HW_TIME_MESSAGES.htmStatusRecipeUnsplit), reason: t(HW_TIME_MESSAGES.htmReasonRecipeUnsplit) };
    case undefined:
    default:
      return { tone: 'neutral', label: t(HW_TIME_NEW_PANEL_MESSAGES.unjudgeable) };
  }
}

const NOT_MEASURED_JUDGEMENT: HtmJudgement = { value: null, lower: null, upper: null, status: 'unjudgeable', reason: 'not-measured' };

/** Reads a checked Motion's own server judgement from a record: an absent entry or non-unjudgeable null value counts as not measured. */
export function checkedHtmJudgement(judgements: Readonly<Record<string, HtmJudgement>> | undefined, id: string): HtmJudgement {
  const judgement = judgements && Object.hasOwn(judgements, id) ? judgements[id] : undefined;
  return judgement && (judgement.status === 'unjudgeable' || judgement.value !== null) ? judgement : NOT_MEASURED_JUDGEMENT;
}

/** Status view for a group of judgements sharing one status: keeps a shared reason, or falls back to plain unjudgeable when reasons differ. */
export function htmGroupStatusView(items: readonly Pick<HtmJudgement, 'status' | 'reason' | 'partial'>[], lang: 'ko' | 'en'): HtmStatusView | undefined {
  const [item] = items;
  if (!item) return undefined;
  const first = htmStatusView(item, lang);
  if (!first || item.status !== 'unjudgeable') return first;
  const labels = new Set(items.map(item => htmStatusView(item, lang)?.label));
  return labels.size === 1 ? first : { tone: 'neutral', label: formatText(HW_TIME_NEW_PANEL_MESSAGES.unjudgeable, lang) };
}

/** A total is measured only when every part is measured and at least one part exists. */
export function completeSum(values: readonly (number | null)[]): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (const value of values) {
    if (value === null) return null;
    sum += value;
  }
  return sum;
}

/** Text label for a group of judgements sharing one status, preserving a common reason and falling back to plain unjudgeable otherwise. */
export function htmGroupStatusText(items: readonly Pick<HtmJudgement, 'status' | 'reason' | 'partial'>[], lang: 'ko' | 'en'): string {
  if (items.length === 0) return formatText(HW_TIME_MESSAGES.htmStatusNormal, lang);
  return htmGroupStatusView(items, lang)?.label ?? formatText(HW_TIME_MESSAGES.htmStatusNormal, lang);
}

/** The status text of a table cell or a Motion table row: the label, `정상` for a normal value. */
export function htmStatusText(judgement: Pick<HtmJudgement, 'status' | 'reason' | 'partial'>, lang: 'ko' | 'en'): string {
  return htmStatusView(judgement, lang)?.label ?? formatText(HW_TIME_MESSAGES.htmStatusNormal, lang);
}

/** Only out-of-bound judgements receive a chart mark; unjudgeable values keep their reading text. */
export function htmEmphasisStatus(status: HtmStatusView | undefined): HtmStatusView | undefined {
  return status?.tone === 'neutral' ? undefined : status;
}
