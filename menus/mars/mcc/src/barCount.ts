import { formatNumber } from '@ap/contracts';
import type { useMessages } from '@ap/kernel';
import type { MCC_MESSAGES } from './messages';
import type { RangeBarsResult } from './rangeBars';
import { rangeBarTime } from './rangeBarTime';

type Words = { readonly m: ReturnType<typeof useMessages<keyof typeof MCC_MESSAGES>>; readonly lang: 'ko' | 'en' };

/** How many bars the range holds and what that number leaves out or takes in. The list shows the bars that began earlier; the scatter cannot. */
export function barCount(result: RangeBarsResult, panel: 'list' | 'scatter', hasRange: boolean, domain: readonly [number, number], { m, lang }: Words) {
  const count = formatNumber(result.total, lang);
  const text = hasRange
    ? m(result.partial ? 'barPanelRangePartialCount' : 'barPanelRangeCount', {
      from: rangeBarTime(result.range[0], domain, 'seconds'), to: rangeBarTime(result.range[1], domain, 'seconds'), count,
    })
    : m(result.partial ? 'barPanelWholePeriodPartial' : 'barPanelWholePeriod', { count });
  const notes: string[] = [];
  if (result.readingChunks > 0) notes.push(m('barPanelReadingShort'));
  if (result.failedChunks > 0) notes.push(m('barPanelFailedShort'));
  if (result.hasGap) notes.push(m('barPanelHasGap'));
  if (result.carriedIn > 0) {
    notes.push(m(panel === 'list' ? 'listStartedBefore' : 'scatterStartedBefore', { count: formatNumber(result.carriedIn, lang) }));
  }
  if (panel === 'scatter' && result.cutAtDomainEnd > 0) notes.push(m('scatterCutAtEnd', { count: formatNumber(result.cutAtDomainEnd, lang) }));
  return { text, notes };
}
