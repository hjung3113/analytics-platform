import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { HeaderOverflowItem } from '@ap/components';
import { useI18n } from '@ap/kernel';
import { createScreenModule, useHostPlatformSelector, useMainTab, useScreenModule } from '@ap/kernel/host';
import { useTabsOwner } from './forPerson';
import { useMenuPick } from './menuPick';
import { tabsText } from './text';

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
  const visit = useHostPlatformSelector(value => value.visit);
  const owner = useTabsOwner();
  const { tab } = useMainTab();
  const { applyConditions, conditionsOff, conditionSources } = useMenuPick();
  useLayoutEffect(() => { conditionsModule.clearFailure(); }, []);
  const code = useScreenModule(conditionsModule);
  const judged = useSyncExternalStore(conditionSources?.subscribe ?? noSubscribe, conditionSources?.version ?? noVersion);
  const [off, setOff] = useState<string | null>(text.checking);
  useEffect(() => {
    const reason = code.status === 'ready' ? conditionsOff?.({ owner, tab, pane }, code.value) : code.status === 'failed' ? text.loadFailed : undefined;
    setOff(reason === undefined ? text.checking : reason);
    // `judged` and `visit` only trigger: a check of the Scope can end, or the conditions of the pane change, while the menu is open.
  }, [code, conditionsOff, owner, tab, pane, text, visit, judged]);
  return <HeaderOverflowItem label={text.apply} allowed={off === null} reason={off}
    onSelect={() => { if (code.status === 'ready') pick(() => { applyConditions?.({ owner, tab, pane }, code.value); }); }} />;
}
