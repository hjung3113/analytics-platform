import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { HeaderOverflowItem } from '@ap/components';
import { useI18n } from '@ap/kernel';
import { createScreenModule, useHostPlatformSelector, useMainTab, useScreenModule } from '@ap/kernel/host';
import { useTabsOwner } from './forPerson';
import { useMenuPick } from './menuPick';
import { tabsText } from './text';
import type { ConditionsPreview } from './tabConditions';

const conditionsModule = createScreenModule(() => import('./tabConditions'));
const noSubscribe = () => () => {};
const noVersion = () => 0;

/** The title of the group that has what a pane adds to the menu of its page. */
export function PaneGroupTitle() {
  return tabsText(useI18n().lang).paneGroup;
}

/**
 * Gives the conditions of one screen among several of a tab to the others. It is mounted while the menu of its page is open, and has its code by the time it
 * can be picked: until then, and where the code did not come, it is off and says so. The next opening asks for the code again. So a pick has nothing to wait
 * for, and applies what the pane shows at that moment. It is for the person and the tab it was drawn for.
 */
export function ApplyConditionsItem({ pane, pick }: { pane: string; pick: (action: () => void) => void }) {
  const text = tabsText(useI18n().lang).conditions;
  const { registry, canOpen, isCurrentGeneration, visit } = useHostPlatformSelector(
    ({ registry, canOpen, isCurrentGeneration, visit }) => ({ registry, canOpen, isCurrentGeneration, visit }),
    'shallow',
  );
  const owner = useTabsOwner();
  const main = useMainTab();
  const { tab, mainUrl, sides } = main;
  const { applyConditions, previewConditions, conditionSources } = useMenuPick();
  useLayoutEffect(() => { conditionsModule.clearFailure(); }, []);
  const code = useScreenModule(conditionsModule);
  const judged = useSyncExternalStore(conditionSources?.subscribe ?? noSubscribe, conditionSources?.version ?? noVersion);
  const chartKeys = useSyncExternalStore(main.subscribeChartKeys, main.chartKeysVersion);
  // Only while mounted: re-plan on every committed host input (primary URL, sides, verdicts, chart keys, visit).
  const request = useMemo(() => ({ code, previewConditions, owner, tab, pane, text, visit, judged, chartKeys, mainUrl, sides, registry, canOpen, isCurrentGeneration }),
    [code, previewConditions, owner, tab, pane, text, visit, judged, chartKeys, mainUrl, sides, registry, canOpen, isCurrentGeneration]);
  const [result, setResult] = useState<{ request: typeof request; preview: ConditionsPreview | undefined }>();
  useEffect(() => {
    const { code, previewConditions, owner, tab, pane } = request;
    setResult({ request, preview: code.status === 'ready' ? previewConditions?.({ owner, tab, pane }, code.value) : undefined });
  }, [request]);
  const preview = result?.request === request ? result.preview : undefined;
  const reason = code.status === 'failed' ? text.loadFailed : preview ? preview.reason : text.checking;
  return <HeaderOverflowItem label={text.apply} allowed={reason === undefined} reason={reason} detail={preview?.period}
    onSelect={() => { if (code.status === 'ready') pick(() => { applyConditions?.({ owner, tab, pane }, code.value); }); }} />;
}
