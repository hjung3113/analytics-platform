import { useI18n } from '@ap/kernel';
import { Button } from '@ap/ui';
import type { RefObject } from 'react';
import { setLabel } from './chartKeyWords';
import { Setting } from './Setting';
import { T } from './text';
import type { ChartKeysState } from './useChartKeys';

/** One row among the items: the set in use, how many keys differ from it, and the way to the list. */
export function ChartKeysItem({ state, onOpen, opener }: { state: ChartKeysState; onOpen: () => void; opener: RefObject<HTMLButtonElement | null> }) {
  const { lang, tx } = useI18n();
  const { changed, keys, unread, problem } = state;
  const count = changed.length ? tx(T.chartKeysCount).replace('{count}', String(changed.length)) : tx(T.chartKeysNone);
  // «다시 저장» and «다시 불러오기» go away when they are used.
  const then = (run: () => void) => () => { opener.current?.focus(); run(); };
  return <Setting item="chartKeys" name={tx(T.chartKeys)} hint={tx(T.chartKeysHint)} changed={false} onReset={() => {}} problem={problem && tx(problem)} onAgain={then(state.saveAgain)}>
    <div className="flex min-h-8 items-center justify-between gap-3">
      {unread ? <ChartKeysUnread unread={unread} onAgain={then(state.readAgain)} /> : <span className="text-sm">{`${setLabel(keys.set, lang)} · ${count}`}</span>}
      <Button ref={opener} type="button" variant="secondary" size="sm" className="shrink-0" aria-label={tx(T.chartKeysOpen)} onClick={onOpen}>{tx(T.change)}</Button>
    </div>
  </Setting>;
}

export function ChartKeysUnread({ unread, onAgain }: { unread: NonNullable<ChartKeysState['unread']>; onAgain: () => void }) {
  const { tx } = useI18n();
  return <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-text-secondary break-keep">{tx(T[unread])}
    {unread === 'chartKeysUnread' && <Button type="button" variant="secondary" size="sm" onClick={onAgain}>{tx(T.readAgain)}</Button>}</p>;
}
