import { useCallback, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useI18n, useMessages } from '@ap/kernel';
import { useCarriedPeriod, useHostPlatformSelector } from '@ap/kernel/host';
import { formatExactPeriod } from '@ap/contracts';
import { cn } from '@ap/ui';
import type { PageFilterAppliedChip, QuerySummaryItem } from '@ap/components';
import { CONDITION_CHIP } from './contextChip';
import { CONDITION_MESSAGES } from './text';

/**
 * On a screen opened beside with a selected range, its period chip says so, with its hours, and can be cleared («옆에 열기», #4523). Every
 * other chip, and every chip of any other screen, is returned as given.
 */
export function useCarriedPeriodChip(): (item: QuerySummaryItem) => QuerySummaryItem & PageFilterAppliedChip {
  const carried = useCarriedPeriod();
  const { from, to } = useHostPlatformSelector(({ global }) => ({ from: global.from, to: global.to }), 'shallow');
  const { tx, lang } = useI18n();
  const m = useMessages(CONDITION_MESSAGES);
  return useCallback(item => {
    if (item.key !== 'time' || !carried || from === null || to === null) return item;
    const full = formatExactPeriod(from, to, lang);
    return { ...item, label: m('carriedPeriod'), value: formatExactPeriod(from, to, lang, { short: true }), onClear: carried.clear, clearLabel: m('carriedPeriodClear'),
      title: carried.source ? m('carriedPeriodFrom', { menu: tx(carried.source.label), range: full }) : `${m('carriedPeriod')} ${full}` };
  }, [carried, from, to, lang, m, tx]);
}

/** The same label on a conditions bar that writes its conditions as one text. `onCleared` runs when a press took the label away with its focus. */
export function CarriedPeriodMark({ item, onCleared }: { item: PageFilterAppliedChip; onCleared: () => void }) {
  const pressed = useRef(false);
  const cleared = useRef(onCleared);
  useEffect(() => { cleared.current = onCleared; });
  useEffect(() => () => { if (pressed.current && document.activeElement === document.body) cleared.current(); }, []);
  return <span title={item.title} className={cn(CONDITION_CHIP.page, 'shrink-0 gap-1 pr-1')}>
    <span><span className="text-text-secondary">{item.label}</span>{' '}<span className="font-medium">{item.value}</span></span>
    <button type="button" aria-label={item.clearLabel} title={item.clearLabel} onClick={() => { pressed.current = true; item.onClear?.(); }}
      className="grid size-6 shrink-0 place-items-center rounded-xs hover:bg-surface-row-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"><X className="size-3" aria-hidden /></button>
  </span>;
}
