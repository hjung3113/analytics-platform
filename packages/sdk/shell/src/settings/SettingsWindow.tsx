import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useTimelineView } from '@ap/components';
import { escapeTimeline } from '@ap/components/host';
import { useI18n, usePlatform, usePreferenceController, type PreferenceController } from '@ap/kernel';
import { Button } from '@ap/ui';
import { screenPart } from '../frame/screenPart';
import { ChartKeysItem } from './ChartKeysItem';
import { LanguageItem, MotionItem } from './GeneralItems';
import { Preview } from './Preview';
import { Setting } from './Setting';
import type { EscapeFirst } from './SettingsWindowHost';
import { T } from './text';
import { ThemeItem } from './ThemeItem';
import { useChartKeys } from './useChartKeys';

const LEFT = 'w-[26rem] shrink-0 overflow-y-auto border-r border-border-subtle bg-surface-card p-6';
const ChartKeyList = screenPart(() => import('./ChartKeyList'));
const ChartKeyTryOut = screenPart(() => import('./ChartKeyTryOut'));

/** The body of the window: the items on the left, real parts in the theme in use on the right. */
export default function SettingsWindow({ escapeFirst }: { escapeFirst: EscapeFirst }) {
  // Only an account holds the chart keys, and only when the person can open a menu that declares them.
  const { registry, canOpen } = usePlatform();
  const account = usePreferenceController();
  const shown = registry.menus.some(menu => menu.chartKeys && canOpen(menu.id));
  return shown && account ? <WithChartKeys account={account} escapeFirst={escapeFirst} /> : <Columns escapeFirst={escapeFirst} />;
}

/** `instead` takes the place of both columns. The items stay mounted under it: one of them can still be telling a failed save. */
function Columns({ escapeFirst, more, instead }: { escapeFirst: EscapeFirst; more?: ReactNode; instead?: ReactNode }) {
  const { tx } = useI18n();
  return <div className="flex min-h-0 flex-1">
    <div className={LEFT} hidden={instead !== undefined}>
      <h2 className="t-section-title mb-4">{tx(T.general)}</h2>
      <div><LanguageItem /><MotionItem />{more}</div>
      <h2 className="t-section-title mb-4 mt-6 border-t border-border-subtle pt-6">{tx(T.display)}</h2>
      <div><ThemeItem escapeFirst={escapeFirst} /></div>
    </div>
    {instead ?? <section aria-label={tx(T.preview)} className="min-w-0 flex-1 overflow-y-auto p-8"><p className="t-card-title mb-3">{tx(T.preview)}</p><Preview /></section>}
  </div>;
}

/** The window with the item «차트 조작», whose list takes the left column and a timeline to try it on the right one. */
function WithChartKeys({ account, escapeFirst }: { account: PreferenceController; escapeFirst: EscapeFirst }) {
  const { tx } = useI18n();
  const state = useChartKeys(account);
  const view = useTimelineView();
  const [open, setOpen] = useState(false);
  const themeEscape = useRef<(() => boolean) | null>(null);
  const opener = useRef<HTMLButtonElement>(null), back = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (open) back.current?.focus();
    else if (wasOpen.current) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);
  const close = () => { state.end(); setOpen(false); };
  // One thing at a time: the press or the question, what is under way in the timeline, the list, and then the window.
  useEffect(() => {
    escapeFirst.current = () => {
      if (!open) return themeEscape.current?.() ?? false;
      if (!state.cancel() && !escapeTimeline(view)) close();
      return true;
    };
    return () => { escapeFirst.current = null; };
  });
  const { problem } = state;
  return <Columns escapeFirst={themeEscape} more={!open && <ChartKeysItem state={state} opener={opener} onOpen={() => setOpen(true)} />} instead={open ? <>
    <div className={LEFT}>
      <Button ref={back} type="button" variant="ghost" size="sm" className="-ml-3" onClick={close}><ArrowLeft className="size-4" aria-hidden />{tx(T.allSettings)}</Button>
      <Setting item="chartKeys" name={tx(T.chartKeys)} hint={tx(T.chartKeysHint)} changed={false} onReset={() => {}} problem={problem && tx(problem)} onAgain={state.saveAgain}>
        <ChartKeyList state={state} back={back} />
      </Setting>
    </div>
    <div className="min-w-0 flex-1 overflow-y-auto p-8"><ChartKeyTryOut view={view} /></div>
  </> : undefined} />;
}
