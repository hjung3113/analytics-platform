import { createContext, useCallback, useContext, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { clientCorrelationId, type ActionResponse, type ApiResponse, type MenuView, type SavedView, type SavedViewSupport } from '@ap/contracts';
import { createPageNavigation } from '../context/pageNavigation';
import { AppContext, MainTabContext, type ScreenSource } from '../platform/contexts';
import { PlatformSubscriptionSource, useMainBound, usePanePresent } from '../platform/subscriptions';
import { createNavigationGuard } from '../platform/navigationGuard';
import { createSessionDraftStore } from '../platform/sessionDraft';
import type { HostPlatform } from '../platform/types';
import { useControlledScreen } from '../platform/useScreenState';
import { useControlledEntry, type AddressEntry } from '../platform/visit';
import { PreferenceContext } from '../platform/preferenceContext';
import { createOpenRecords } from './open-view';
import { restoreSavedView, type RestoreFailure } from './restore';
import { mainSelectionKey } from './selection-storage';
import { createViewSlotStore, slotScreenKey } from './table-slots';
import { createSupportRegistry } from './useSavedViewSupport';
import { PANELS_SLOT } from './useSavedViewPanels';
import { savedPanelsSlot } from './useSavedViews';

export function prepareSavedViewPreview(view: Extract<SavedView, { kind: 'menu-view' }>, support: SavedViewSupport, host: HostPlatform): { href: string } | { reason: RestoreFailure | 'unavailable' } {
  const anchor = host.adapter.defaultRangeTo();
  if (host.contractError || (host.route?.menu.requiresScope && host.scope.status !== 'valid') || (view.context.relativePeriod && anchor === null)) return { reason: 'unavailable' };
  const result = restoreSavedView({ view, support, current: host, extras: host.extras, pathname: host.pathname, anchor, source: 'selected', menu: host.route?.menu ?? null });
  if (!result.ok) return result;
  return result.applied ? { href: result.href } : { reason: 'unavailable' };
}

const refuse = () => false;
const ignore = () => {};
const refuseAction = async (): Promise<ActionResponse<never>> => ({
  outcome: 'forbidden', data: null, version: null, fieldErrors: [], replayed: false, correlationId: clientCorrelationId(),
});
const refuseWrite = async (): Promise<ApiResponse<never>> => ({
  outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: clientCorrelationId(),
});
const stop = (event: SyntheticEvent) => event.stopPropagation();
const block = (event: SyntheticEvent) => { event.preventDefault(); stop(event); };

type PreviewGestureHandler = (target: Element, key?: string) => boolean;
type PreviewDisclosureDismissal = (target: Node) => void;
const PreviewInteractions = createContext<{
  gestures: WeakMap<Element, PreviewGestureHandler>;
  disclosureDismissals: Set<PreviewDisclosureDismissal>;
} | null>(null);

/** SDK-only display controls register local gestures without receiving the blocked preview event. */
export function useReadOnlyPreviewGestures() { return useContext(PreviewInteractions)?.gestures ?? null; }
export const useReadOnlyPreviewTabs = useReadOnlyPreviewGestures;

/** An open SDK disclosure can dismiss itself on a pointer-down intercepted by the read-only fieldset. */
export function useReadOnlyPreviewDisclosureDismissal(dismiss: PreviewDisclosureDismissal | null) {
  const dismissals = useContext(PreviewInteractions)?.disclosureDismissals;
  useLayoutEffect(() => {
    if (!dismissals || !dismiss) return;
    dismissals.add(dismiss);
    return () => { dismissals.delete(dismiss); };
  }, [dismissals, dismiss]);
}

function dispatchPreviewGesture(gestures: WeakMap<Element, PreviewGestureHandler>, event: SyntheticEvent, key?: string): boolean {
  const target = event.target;
  if (!(target instanceof Element) || !event.currentTarget.contains(target)) return false;
  for (let node: Element | null = target; node && node !== event.currentTarget; node = node.parentElement) {
    const handler = gestures.get(node);
    if (handler) return handler(target, key);
  }
  return false;
}

type SavedViewPreviewProps = {
  view: MenuView;
  href: string;
  /** Keep content readable and allow local dock tabs and condition disclosure while blocking edits, navigation and platform writes. */
  readOnly?: boolean;
  children: ReactNode;
};

/** Virtual address for the actual menu. Drafts and restored slots belong to this copy alone. */
export function SavedViewPreview(props: SavedViewPreviewProps) {
  const { view, href } = props;
  return <PreviewScreen key={JSON.stringify([view.id, view.version, href])} {...props} />;
}

function PreviewScreen({ view, href, readOnly = false, children }: SavedViewPreviewProps) {
  const app = useContext(AppContext);
  const main = useMainBound();
  const inPane = usePanePresent();
  const preferences = useContext(PreferenceContext);
  if (!app || !main) throw new Error('SavedViewPreview requires PlatformProvider');
  const [url, setUrl] = useState(href);
  const entry = useControlledEntry(app.pub.isCurrentGeneration, app.pub.registry, null, url);
  const committedEntry = useRef<AddressEntry | null>(null);
  const onCommit = useCallback(() => { committedEntry.current = entry; }, [entry]);
  useInsertionEffect(() => () => { committedEntry.current = null; }, []);
  const [slots] = useState(createViewSlotStore);
  const [interactions] = useState(() => ({
    gestures: new WeakMap<Element, PreviewGestureHandler>(),
    disclosureDismissals: new Set<PreviewDisclosureDismissal>(),
  }));
  const { gestures, disclosureDismissals } = interactions;
  const [guard] = useState(createNavigationGuard);
  const [supports] = useState(createSupportRegistry);
  const { adapter, user, revision } = app.pub;
  const drafts = useMemo(() => createSessionDraftStore(user.id, String(revision)), [user.id, revision]);
  // Reads stay as the adapter has them, `fileDownloadHref` too: a download link reads a file the server judges per request (#3808).
  const previewAdapter = useMemo(() => readOnly ? {
    ...adapter, menuAction: refuseAction, saveNotice: refuseAction, deleteNotice: refuseAction, restoreNotice: refuseAction,
    uploadFile: adapter.uploadFile && refuseAction, saveAnnotation: refuseWrite, deleteAnnotation: refuseWrite,
    patchPreferences: refuseWrite, importPreferences: refuseWrite,
  } : adapter, [adapter, readOnly]);
  const readOnlyPreferences = useMemo(() => preferences && {
    state: preferences.state, subscribe: preferences.subscribe, get: preferences.get, confirmed: preferences.confirmed, tableKey: preferences.tableKey,
    set: ignore, remove: ignore, setTable: ignore, updateTable: ignore, start: ignore, stop: ignore, retry: ignore,
  }, [preferences]);
  const previewBase = useMemo(() => ({
    pub: { ...app.pub, adapter: previewAdapter, savedViewStore: undefined, queryHistoryStore: undefined,
      ...(readOnly ? { toggleFavorite: ignore, setPaletteOpen: ignore, setSwitcherOpen: ignore } : {}) },
    internal: { ...app.internal, guard, sessionDrafts: drafts, savedViewSupports: supports, savedViewSlots: slots },
  }), [app, previewAdapter, readOnly, guard, drafts, supports, slots]);
  const navigation = useMemo(() => createPageNavigation(href), [href]);
  const readAddress = useCallback(() => committedEntry.current?.instance === entry.instance ? committedEntry.current : null, [entry.instance]);
  const readVisitKey = useCallback(() => committedEntry.current?.instance === entry.instance ? committedEntry.current.visitKey : null, [entry.instance]);
  const readAccepted = useCallback(() => committedEntry.current?.instance === entry.instance ? { url: committedEntry.current.accepted } : null, [entry.instance]);
  const commit = useCallback<ScreenSource['commit']>((next, _how, options) => {
    const current = readAddress();
    if (options?.kind !== 'materialize' || !current || next === current.url) return false;
    current.url = next;
    setUrl(next);
    return true;
  }, [readAddress]);
  const source = useMemo<ScreenSource>(() => ({ url, navigation, mode: 'main', paneId: null, visitKey: entry.visitKey, readVisitKey, countsUsage: false, go: refuse, readAddress, readAccepted, commit }),
    [url, navigation, entry.visitKey, readVisitKey, readAddress, readAccepted, commit]);
  const { screen, subscription } = useControlledScreen(previewBase, source, main, onCommit);
  const scopeId = screen.global.scopeId;
  const sessionGen = app.internal.screenSessionGeneration;
  const previewRecords = useMemo(() => {
    const rec = createOpenRecords();
    const place = mainSelectionKey(user.id, view.menuId, '');
    const opening = rec.openings.open(place, { viewId: view.id, scopeId, revision: sessionGen, sourceVersion: view.version, source: view.tables });
    const readOnlyOpenings: typeof rec.openings = {
      ...rec.openings,
      open: () => opening,
      reenter: () => opening,
      updateSource: () => opening,
      carryOver: () => opening,
      dropOtherView: ignore,
      endView: ignore,
      drop: ignore,
      dropTabs: ignore,
      edit: () => opening,
      seed: () => opening,
    };
    return { ...rec, openings: readOnlyOpenings };
  }, [user.id, view, scopeId, sessionGen]);
  const preview = useMemo(() => ({
    ...previewBase,
    internal: { ...previewBase.internal, openRecords: previewRecords },
  }), [previewBase, previewRecords]);
  useLayoutEffect(() => {
    // A preview stands outside the live tabs (`MainTabContext` below), so its slots name none.
    slots.screen(slotScreenKey(view.menuId, scopeId, '', PANELS_SLOT)).apply(view.id, { [PANELS_SLOT]: savedPanelsSlot(view, scopeId) });
  }, [slots, scopeId, view]);
  const content = readOnly ? <PreferenceContext.Provider value={readOnlyPreferences}><PreviewInteractions.Provider value={interactions}>
    <fieldset disabled style={{ height: '100%', minWidth: 0, margin: 0, padding: 0, border: 0 }}
      onClickCapture={event => { block(event); if (event.button === 0) dispatchPreviewGesture(gestures, event); }}
      onAuxClickCapture={block} onContextMenuCapture={block} onSubmitCapture={block}
      onPointerDownCapture={event => {
        stop(event);
        const target = event.target;
        // Portaled children also reach this fieldset through React's event tree.
        if (target instanceof Node && event.currentTarget.contains(target)) {
          for (const dismiss of disclosureDismissals) dismiss(target);
        }
      }} onPointerUpCapture={stop} onDragStartCapture={block} onBeforeInputCapture={block}
      onWheelCapture={stop} onKeyDownCapture={event => {
        if (event.key === 'Tab') return;
        stop(event);
        if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && dispatchPreviewGesture(gestures, event, event.key)) event.preventDefault();
      }} onKeyUpCapture={stop}>
      {children}
    </fieldset>
  </PreviewInteractions.Provider></PreferenceContext.Provider> : children;
  // A preview has no first screen of its own to open another beside.
  return <AppContext.Provider value={preview}><MainTabContext.Provider value={null}>
    <PlatformSubscriptionSource mode={inPane ? 'pane' : 'main'} source={subscription} repeatedKeys={inPane ? screen.route?.menu.repeatedPageKeys : undefined}>{content}</PlatformSubscriptionSource>
  </MainTabContext.Provider></AppContext.Provider>;
}
