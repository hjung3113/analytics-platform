import { useMessages, PlatformLink, usePlatform } from '@ap/kernel';
import { MY_ACTIVITY_MESSAGES } from '../messages';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Plus, TriangleAlert } from 'lucide-react';
import { PlatformPage, StateMessage, useVocCompose } from '@ap/components';
import { Button, isFocusUnclaimed, useFocusHome } from '@ap/ui';
import { PublicVocListScreen, VocReadingPane, type PublicVocInitialFocus, type PublicVocQuery } from '@ap/feature-screens/global-screens';
import { FeatureBridge } from '@ap/feature-bridge';
import { pagePatch, parseVocPage } from '../feature/voc-query';

const CLEARED_FOCUS: Record<string, PublicVocInitialFocus> = { q: 'q', status: 'list', sort: 'list', mine: 'mine', system: 'system', focus: 'list' };

/**
 * The actions of the reading pane. They stand inside the detail, so each of its states (loading, loaded, failed) mounts them anew;
 * the one that held focus hands it to its successor, or focus would fall to `<body>` when the detail arrives.
 * A state may have no successor (no full page for a VOC that did not load): then the pane takes the focus.
 */
function PaneActions({ focusedIndex, paneRef, children }: { focusedIndex: RefObject<number>; paneRef: RefObject<HTMLElement | null>; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const actions = ref.current;
    const held = focusedIndex.current;
    focusedIndex.current = -1;
    if (held !== -1 && isFocusUnclaimed()) {
      const successor = actions?.children[held];
      (successor instanceof HTMLElement ? successor : paneRef.current)?.focus({ preventScroll: true });
    }
    return () => { focusedIndex.current = Array.from(actions?.children ?? []).findIndex(action => action === document.activeElement); };
  }, [focusedIndex, paneRef]);
  return <div ref={ref} className="flex flex-wrap justify-end gap-2">{children}</div>;
}

/**
 * 소통 › VOC (ADR-0110, prototype ② B): every VOC in the actor's reach as a list, and the selected one (`focus`) in a reading pane beside it.
 * The server decides what is in reach; the pane asks it who owns the selected VOC before it mounts the reporter detail (`VocReadingPane`).
 * The URL owns the query; a page key outside its domain is rejected and preserved, and nothing is requested for it.
 */
export default function MyVoc() {
  const m = useMessages(MY_ACTIVITY_MESSAGES);
  const compose = useVocCompose();
  const { pageParam, setPage, linkTo, canOpen } = usePlatform();
  const parsed = parseVocPage(pageParam);
  const onQueryChange = useCallback((patch: Partial<PublicVocQuery>) => setPage(pagePatch(patch)), [setPage]);
  // Where focus goes once a rejected value is cleared and the list takes the warning's place (never `<body>`).
  const [clearedFocus, setClearedFocus] = useState<PublicVocInitialFocus | undefined>(undefined);
  const listPaneRef = useRef<HTMLDivElement>(null);
  // The detail stays on screen while what is in it is replaced (other VOC, not found, refused), so it is the home of a focus a control inside it loses.
  const detailHome = useFocusHome<HTMLElement>();
  const focusedAction = useRef(-1);
  const onSelect = useCallback((id: string) => setPage({ focus: id }), [setPage]);
  // The list claims its cleared-value focus once on mount. In a narrow container a retained selection has hidden the list by then,
  // and focus on a `display: none` control falls to <body>: hand it to the pane instead.
  const onInitialFocusClaimed = useCallback(() => {
    setClearedFocus(undefined);
    const list = listPaneRef.current;
    if (list && getComputedStyle(list).display === 'none') detailHome.ref.current?.focus();
  }, [detailHome.ref]);
  const selection = parsed.ok ? parsed.focus : undefined;
  // Narrow container: the URL selection chooses the pane, so the other one is `display: none` and a focus inside it would fall to <body>.
  // The pane that came on screen takes it. In a wide container both stay displayed and focus is left where it is.
  const selectionBefore = useRef(selection);
  useEffect(() => {
    const before = selectionBefore.current;
    selectionBefore.current = selection;
    const toDetail = before === null && typeof selection === 'string';
    const toList = typeof before === 'string' && selection === null;
    if (!toDetail && !toList) return;
    const gone = toDetail ? listPaneRef.current : detailHome.ref.current;
    const shown = toDetail ? detailHome.ref.current : listPaneRef.current;
    if (!gone || getComputedStyle(gone).display !== 'none') return;
    if (!gone.contains(document.activeElement) && !isFocusUnclaimed()) return;
    shown?.focus();
  }, [selection, detailHome.ref]);

  // Back or forward between a rejected address and a valid one swaps the whole view, and every focus home in it: the new view takes the focus.
  // «값 지우기» goes the same way, and the list then takes the focus to the cleared control.
  const viewRef = useRef<HTMLDivElement>(null);
  const okBefore = useRef(parsed.ok);
  useEffect(() => {
    if (okBefore.current === parsed.ok) return;
    okBefore.current = parsed.ok;
    if (isFocusUnclaimed()) viewRef.current?.focus({ preventScroll: true });
  }, [parsed.ok]);

  if (!parsed.ok) {
    return <PlatformPage>
      <div ref={viewRef} tabIndex={-1} className="outline-hidden">
        <StateMessage tone="warning" icon={<TriangleAlert className="size-4" aria-hidden />}
          title={parsed.unsupported
            ? m('myVocTheVOCListDoesNotSupportThe', { key: parsed.key })
            : m('myVocTheValueInTheAddressIsNot', { key: parsed.key })}
          body={parsed.unsupported
            ? m('myVocTheConditionWasNeitherAppliedNorChanged')
            : m('myVocNothingWasSubstituted')}
          action={<Button size="sm" variant="secondary" onClick={() => { setClearedFocus(CLEARED_FOCUS[parsed.key]); setPage({ [parsed.key]: null }); }}>{m('myVocClearValue')}</Button>} />
      </div>
    </PlatformPage>;
  }
  const { query, focus } = parsed;
  const paneActions = (vocId: string, fullPage: boolean) => <PaneActions focusedIndex={focusedAction} paneRef={detailHome.ref}>
    <Button size="sm" variant="secondary" className="@3xl/voc:hidden" onClick={() => setPage({ focus: null })}>{m('myVocShowList')}</Button>
    {canOpen('inbox') && <Button asChild size="sm" variant="secondary"><PlatformLink href={linkTo('inbox', { page: { focus: vocId }, returnTo: true })}>{m('myVocHandleInWorkflow')}</PlatformLink></Button>}
    {fullPage && <Button asChild size="sm" variant="secondary"><PlatformLink href={linkTo('voc-detail', { params: { vocId }, returnTo: true })}>{m('myVocFullPage')}</PlatformLink></Button>}
  </PaneActions>;
  return <PlatformPage layout="fill" bodyInset="none" primaryAction={compose ? <Button type="button" size="sm"
    aria-controls={compose.panelId} aria-expanded={compose.visible} onClick={event => compose.openFrom(event.currentTarget)}>
    <Plus className="size-3.5" aria-hidden />{m('myVocCompose')}
  </Button> : undefined}>
    <div ref={viewRef} tabIndex={-1} className="h-full outline-hidden">
      <FeatureBridge>
        {/* The absolute layer keeps the list's height out of the fill box's intrinsic size, so the list and reading pane
            scroll independently inside the fill box instead of expanding #platform-main. */}
        <div className="@container/voc relative h-full">
          {/* At 48rem the list's 320px minimum still leaves a usable reading pane. Below it, the URL selection chooses the pane. */}
          <div className="absolute inset-0 grid grid-cols-1 @3xl/voc:grid-cols-[minmax(320px,2fr)_3fr]">
            <div ref={listPaneRef} tabIndex={-1} data-voc-list className={`bg-surface-list min-h-0 min-w-0 border-r border-border-subtle @3xl/voc:block ${focus === null ? '' : 'hidden'}`}>
              <PublicVocListScreen query={query} initialFocus={clearedFocus} onInitialFocusClaimed={onInitialFocusClaimed} onQueryChange={onQueryChange} selectedId={focus} onSelect={onSelect} />
            </div>
            {/* The pane scrolls by itself below the page head, so a sticky line inside it starts at the pane's own top. */}
            <section aria-label={m('myVocVOCDetails')} className={`bg-surface-detail min-h-0 min-w-0 overflow-y-auto [--page-sticky-offset:0px] @3xl/voc:block ${focus === null ? 'hidden' : ''}`} {...detailHome}>
              {focus === null
                ? <p className="p-6 text-sm text-text-muted">{m('myVocPickAVOCInTheListTo')}</p>
                : <VocReadingPane key={focus} vocId={focus} variant="embedded" actions={paneActions(focus, true)} unavailableActions={paneActions(focus, false)} />}
            </section>
          </div>
        </div>
      </FeatureBridge>
    </div>
  </PlatformPage>;
}
