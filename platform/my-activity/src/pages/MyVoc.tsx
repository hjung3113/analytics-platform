import { useMessages, PlatformLink, usePlatform } from '@ap/kernel';
import { MY_ACTIVITY_MESSAGES } from '../messages';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { TriangleAlert } from 'lucide-react';
import { PlatformPage, StateMessage } from '@ap/components';
import { Button } from '@ap/ui';
import { PublicVocListScreen, VocReadingPane, useReaderDetailFocusFallback, type PublicVocInitialFocus, type PublicVocQuery } from '@ap/feature-screens/global-screens';
import { FeatureBridge } from '@ap/feature-bridge';
import { pagePatch, parseVocPage } from '../feature/voc-query';

const CLEARED_FOCUS: Record<string, PublicVocInitialFocus> = { q: 'q', status: 'list', sort: 'list', mine: 'mine', system: 'system', focus: 'list' };

/**
 * The actions of the reading pane. They stand inside the detail, so each of its states (loading, loaded, failed) mounts them anew;
 * the one that held focus hands it to its successor, or focus would fall to `<body>` when the detail arrives.
 * When a state has no successor (no full page for a VOC that did not load), `useReaderDetailFocusFallback` carries focus to the pane.
 */
function PaneActions({ focusedIndex, children }: { focusedIndex: RefObject<number>; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const actions = ref.current;
    const held = focusedIndex.current;
    focusedIndex.current = -1;
    if (held !== -1 && document.activeElement === document.body) {
      const successor = actions?.children[held];
      if (successor instanceof HTMLElement) successor.focus({ preventScroll: true });
    }
    return () => { focusedIndex.current = Array.from(actions?.children ?? []).findIndex(action => action === document.activeElement); };
  }, [focusedIndex]);
  return <div ref={ref} className="flex flex-wrap justify-end gap-2">{children}</div>;
}

/**
 * 소통 › VOC (ADR-0110, prototype ② B): every VOC in the actor's reach as a list, and the selected one (`focus`) in a reading pane beside it.
 * The server decides what is in reach; the pane asks it who owns the selected VOC before it mounts the reporter detail (`VocReadingPane`).
 * The URL owns the query; a page key outside its domain is rejected and preserved, and nothing is requested for it.
 */
export default function MyVoc() {
  const m = useMessages(MY_ACTIVITY_MESSAGES);
  const { pageParam, setPage, linkTo, canOpen } = usePlatform();
  const parsed = parseVocPage(pageParam);
  const onQueryChange = useCallback((patch: Partial<PublicVocQuery>) => setPage(pagePatch(patch)), [setPage]);
  // Where focus goes once a rejected value is cleared and the list takes the warning's place (never `<body>`).
  const [clearedFocus, setClearedFocus] = useState<PublicVocInitialFocus | undefined>(undefined);
  const listPaneRef = useRef<HTMLDivElement>(null);
  const detailPaneRef = useRef<HTMLElement>(null);
  // In a narrow container the list replaces the pane when the selection ends, also by browser back.
  const watchDetail = useReaderDetailFocusFallback(listPaneRef);
  const listFocusRequested = useRef(false);
  const focusedAction = useRef(-1);
  // Set when a row is chosen: the list may be about to disappear under the user's focus.
  const detailFocusRequested = useRef(false);
  const onSelect = useCallback((id: string) => { detailFocusRequested.current = true; setPage({ focus: id }); }, [setPage]);
  // The list claims its cleared-value focus once on mount. In a narrow container a retained selection has hidden the list by then,
  // and focus on a `display: none` control falls to <body>: hand it to the pane instead.
  const onInitialFocusClaimed = useCallback(() => {
    setClearedFocus(undefined);
    const list = listPaneRef.current;
    if (list && getComputedStyle(list).display === 'none') detailPaneRef.current?.focus();
  }, []);
  const selection = parsed.ok ? parsed.focus : undefined;
  const listShown = parsed.ok;
  useEffect(() => {
    if (!detailFocusRequested.current || !listShown || selection === null || selection === undefined) return;
    detailFocusRequested.current = false;
    // Narrow container: the list is `display: none` once a VOC is selected, so its focus would fall to <body>. Hand it to the pane.
    const list = listPaneRef.current;
    if (list && getComputedStyle(list).display === 'none') detailPaneRef.current?.focus();
  }, [selection, listShown]);
  useEffect(() => {
    if (selection === null && listFocusRequested.current) {
      listFocusRequested.current = false;
      listPaneRef.current?.focus();
    }
  }, [selection]);

  if (!parsed.ok) {
    return <PlatformPage>
      <StateMessage tone="warning" icon={<TriangleAlert className="size-4" aria-hidden />}
        title={parsed.unsupported
          ? m('myVocTheVOCListDoesNotSupportThe', { key: parsed.key })
          : m('myVocTheValueInTheAddressIsNot', { key: parsed.key })}
        body={parsed.unsupported
          ? m('myVocTheConditionWasNeitherAppliedNorChanged')
          : m('myVocNothingWasSubstituted')}
        action={<Button size="sm" variant="secondary" onClick={() => { setClearedFocus(CLEARED_FOCUS[parsed.key]); setPage({ [parsed.key]: null }); }}>{m('myVocClearValue')}</Button>} />
    </PlatformPage>;
  }
  const { query, focus } = parsed;
  const paneActions = (vocId: string, fullPage: boolean) => <PaneActions focusedIndex={focusedAction}>
    <Button size="sm" variant="secondary" className="@3xl/voc:hidden" onClick={() => { listFocusRequested.current = true; setPage({ focus: null }); }}>{m('myVocShowList')}</Button>
    {canOpen('inbox') && <Button asChild size="sm" variant="secondary"><PlatformLink href={linkTo('inbox', { page: { focus: vocId }, returnTo: true })}>{m('myVocHandleInWorkflow')}</PlatformLink></Button>}
    {fullPage && <Button asChild size="sm" variant="secondary"><PlatformLink href={linkTo('voc-detail', { params: { vocId }, returnTo: true })}>{m('myVocFullPage')}</PlatformLink></Button>}
  </PaneActions>;
  return <PlatformPage layout="fill" bodyInset="none">
    <FeatureBridge>
      {/* The absolute layer keeps the list's height out of the fill box's intrinsic size, so the list scrolls inside it
          and a `focus` push (which resets #platform-main) never moves the selected row. */}
      <div className="@container/voc relative h-full">
        {/* At 48rem the list's 320px minimum still leaves a usable reading pane. Below it, the URL selection chooses the pane. */}
        <div className="absolute inset-0 grid grid-cols-1 @3xl/voc:grid-cols-[minmax(320px,2fr)_3fr]">
          <div ref={listPaneRef} tabIndex={-1} data-voc-list className={`bg-surface-list min-h-0 min-w-0 border-r border-border-subtle @3xl/voc:block ${focus === null ? '' : 'hidden'}`}>
            <PublicVocListScreen query={query} initialFocus={clearedFocus} onInitialFocusClaimed={onInitialFocusClaimed} onQueryChange={onQueryChange} selectedId={focus} onSelect={onSelect} />
          </div>
          {/* The pane scrolls by itself below the page head, so a sticky line inside it starts at the pane's own top. */}
          <section ref={detailPaneRef} tabIndex={-1} aria-label={m('myVocVOCDetails')} className={`bg-surface-detail min-h-0 min-w-0 overflow-y-auto [--page-sticky-offset:0px] @3xl/voc:block ${focus === null ? 'hidden' : ''}`}>
            {focus === null
              ? <p className="p-6 text-sm text-text-muted">{m('myVocPickAVOCInTheListTo')}</p>
              : <div key={focus} ref={watchDetail}>
                  <VocReadingPane vocId={focus} variant="embedded" actions={paneActions(focus, true)} unavailableActions={paneActions(focus, false)} />
                </div>}
          </section>
        </div>
      </div>
    </FeatureBridge>
  </PlatformPage>;
}
