import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { HeaderOverflowItem } from '@ap/components';
import { useI18n } from '@ap/kernel';
import { createScreenModule, useMainTab, useScreenModule } from '@ap/kernel/host';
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
  const owner = useTabsOwner();
  const { tab } = useMainTab();
  const { applyConditions, previewConditions, conditionSources, conditionsCommit } = useMenuPick();
  useLayoutEffect(() => { conditionsModule.clearFailure(); }, []);
  const code = useScreenModule(conditionsModule);
  const judged = useSyncExternalStore(conditionSources?.subscribe ?? noSubscribe, conditionSources?.version ?? noVersion);
  const committed = useSyncExternalStore(conditionsCommit?.subscribe ?? noSubscribe, conditionsCommit?.version ?? noVersion);
  // Plan again only on the planner owner's commit signal and the source verdict signal, and before paint: the last answer stands in the row until the next
  // one replaces it, so a commit that changes nothing never turns the row off.
  const [result, setResult] = useState<{ owner: string; tab: string; pane: string; code: typeof code; preview: ConditionsPreview | undefined }>();
  useLayoutEffect(() => {
    setResult({ owner, tab, pane, code, preview: code.status === 'ready' ? previewConditions?.({ owner, tab, pane }, code.value) : undefined });
  }, [committed, judged, owner, tab, pane, code, previewConditions]);
  const current = result?.owner === owner && result.tab === tab && result.pane === pane && result.code === code;
  const preview = current ? result.preview : undefined;
  const reason = code.status === 'failed' ? text.loadFailed : preview ? preview.reason : text.checking;
  return <HeaderOverflowItem label={text.apply} allowed={reason === undefined} reason={reason} detail={preview?.period}
    onSelect={() => { if (code.status === 'ready') pick(() => { applyConditions?.({ owner, tab, pane }, code.value); }); }} />;
}
