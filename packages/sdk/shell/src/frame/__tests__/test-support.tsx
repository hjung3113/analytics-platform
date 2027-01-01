import { Profiler, useContext, type ContextType } from 'react';
import { testSavedView } from '@ap/kernel/testing';
import { act, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import type { LayoutNode, Sheet } from '../../tabs/layout/model';
import { OpenApprovalReview } from '../../saved-view/approvalReview';
import { REVIEW_PARTS } from '../../saved-view/reviewParts';
import * as shell from '../../tabs/__tests__/test-support';
import type { PanePlaces } from '../../tabs/menuPick';
import { tabDockModule } from '../usePanes';

const probe = vi.hoisted(() => ({ shellCommits: 0, reports: [] as PanePlaces[], holdList: false, breakList: false, breakDock: false, breakForPane: null as string | null, releaseList: undefined as (() => void) | undefined, strip: null as { stacked: boolean; inFront: readonly string[] } | null }));
export { probe };
vi.mock('../usePanes', async importOriginal => {
  const actual = await importOriginal<typeof import('../usePanes')>();
  const { useLayoutEffect } = await import('react');
  return { ...actual, usePanes: (...args: Parameters<typeof actual.usePanes>) => {
    const panes = actual.usePanes(...args);
    useLayoutEffect(() => { probe.shellCommits += 1; });
    return panes;
  } };
});
vi.mock('../../tabs/WindowTabs', async importOriginal => {
  const actual = await importOriginal<typeof import('../../tabs/WindowTabs')>();
  const React = await import('react');
  return { ...actual, LiveTabs: function HeldList(props: Parameters<typeof actual.LiveTabs>[0]) {
    const tell = props.onArranged;
    const onArranged = React.useCallback((next: Parameters<typeof tell>[0]) => {
      if (probe.holdList) probe.releaseList = () => { tell(next); };
      else tell(next);
    }, [tell]);
    React.useLayoutEffect(() => {
      probe.strip = { stacked: props.stacked, inFront: props.inFront };
      return () => { probe.strip = null; };
    });
    if (probe.breakList) throw new Error('fixture tab list render failed');
    return <actual.LiveTabs {...props} onArranged={onArranged} />;
  } };
});
vi.mock('../TabDock', async importOriginal => {
  const actual = await importOriginal<typeof import('../TabDock')>();
  const React = await import('react');
  return { ...actual, TabDock: function ObservedDock(props: Parameters<typeof actual.TabDock>[0]) {
    React.useLayoutEffect(() => {
      if (!props.hidden) probe.reports.push(props.drawing.layout.places);
    }, [props.drawing, props.hidden]);
    if (probe.breakDock || (probe.breakForPane !== null && props.drawing.ids.includes(probe.breakForPane))) {
      throw new Error('fixture dock render failed');
    }
    return <actual.TabDock {...props} />;
  } };
});

export const group = (panes: string[], active = panes[0]): LayoutNode => ({ type: 'group', panes, active });
export const split = (...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir: 'row', sizes: children.map(() => 100 / children.length), children });
export const address = (menuId: string) => ({ menuId, params: {}, query: '?v=1' });
// Some tests intentionally probe a removed card and assert the runtime null.
export const first = () => document.getElementById('platform-main') as HTMLElement;
export const side = (id: string) => document.getElementById(`platform-side-${id}`) as HTMLElement;
export const dock = () => document.querySelector<HTMLElement>('[data-pane-dock]');
export const pushSides = (sides: readonly { id: string; screen: ReturnType<typeof address> }[]) => {
  const from = history.state;
  const to = { ...from, apIdx: from.apIdx + 1, apTab: { ...from.apTab, side: sides.map(({ id, screen }) => ({ id, ...screen })) } };
  history.pushState(to, '', location.href);
  window.dispatchEvent(new PopStateEvent('popstate', { state: to }));
};
export const addThird = () => pushSides([
  ...shell.main.sides,
  { id: 's2', screen: address('c') },
]);
export const shown = (places: PanePlaces) => Object.keys(places).filter(pane => places[pane].visible);
export const geometry = { width: 1208, deferObserver: false };
let observers: Map<ResizeObserverCallback, Set<Element>>;
let tidy: () => void;

export function resize(next: number) {
  geometry.width = next;
  act(() => {
    for (const [callback, elements] of observers) {
      callback([...elements].map(target => ({ target, contentRect: new DOMRect(0, 0, next, 700) }) as ResizeObserverEntry), {} as ResizeObserver);
    }
  });
}
beforeEach(async () => {
  tidy = shell.setUpTabsApp();
  geometry.width = 1208;
  geometry.deferObserver = false;
  observers = new Map();
  probe.reports.length = 0;
  probe.holdList = false;
  probe.breakList = false;
  probe.breakDock = false;
  probe.breakForPane = null;
  probe.releaseList = undefined;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, geometry.width, 700));
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      const targets = observers.get(this.callback) ?? new Set<Element>();
      targets.add(target);
      observers.set(this.callback, targets);
      if (!geometry.deferObserver) this.callback([{ target, contentRect: new DOMRect(0, 0, geometry.width, 700) } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve(target: Element) { observers.get(this.callback)?.delete(target); }
    disconnect() { observers.delete(this.callback); }
  });
  await tabDockModule.load();
});
afterEach(() => { tidy(); vi.restoreAllMocks(); });

export function seed(tree: LayoutNode, ids: readonly string[], arrangements?: LayoutNode[], selectedPaneId = 'p0', secondTab = false, addressed = ids) {
  const panes = ['p0', ...ids].map((id, index) => ({ id, screen: address(['a', 'b', 'c', 'b-detail'][index]), previous: null }));
  const sheet: Sheet = { id: 'tab', name: '', panes, selectedPaneId, tree, arrangements };
  const origin = `${window.location.origin}/`;
  sessionStorage.setItem(`platform:tabs:${origin} ${shell.session.user.id}`, JSON.stringify({
    v: 1, board: { v: 2, activeSheetId: sheet.id, sheets: secondTab ? [sheet, { ...sheet, id: 'other' }] : [sheet] }, closed: [],
  }));
  window.history.replaceState({
    apIdx: 0,
    apTab: { v: 1, owner: JSON.stringify([origin, shell.session.user.id]), tab: sheet.id, side: panes.slice(1).filter(pane => addressed.includes(pane.id)).map(pane => ({ id: pane.id, ...pane.screen })) },
  }, '', '/mars/a?v=1');
  return drawingLog.commits ? render(<Profiler id="shell" onRender={recordDrawing}>{shell.app()}</Profiler>) : shell.mount();
}

export function reviewer() {
  let open: ContextType<typeof OpenApprovalReview>;
  function Reviewer() { open = useContext(OpenApprovalReview); return null; }
  shell.inPage.draw = name => name === 'a' && <Reviewer />;
  return async (href?: string) => {
    const view = testSavedView({ id: 'v1', kind: 'menu-view', menuId: 'a', page: [], chartOptions: {}, layout: null, panels: [], context: {} } as never) as never;
    act(() => {
      if (!open) throw new Error('The review source must be mounted');
      open({
        proposal: href ? { view, href } : { view, reason: '검토' }, requester: 'u9', origin: { visit: shell.host.visit, entry: shell.host.appliedUrl },
        parts: REVIEW_PARTS, frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
      });
    });
    return within(await screen.findByRole('region', { name: '승인 검토' })).getByRole('button', { name: /닫기/ });
  };
}

export const MAIN_CARD_ID = 'platform-main';
export const FIRST_TAB_ID = 'p0';
export const SIDE_CARD_ID = 'platform-side-s1';
export const ADDED_TAB_ID = 's3';

export function readDrawing(): Commit {
  const root = dock();
  const groups = [...root?.querySelectorAll<HTMLElement>('[data-dock-group]') ?? []];
  const cards = [...document.querySelectorAll<HTMLElement>('#platform-main, [data-side-screen]')].map(card => ({
    id: card.id,
    hidden: Boolean(card.hidden) || !!card.querySelector(':scope > *[hidden]:not([data-side-scroll])') && card.id === MAIN_CARD_ID,
    place: card.className,
    inert: card.inert || card.hasAttribute('inert'),
    working: card.getAttribute('data-working'),
    label: card.getAttribute('aria-label'),
    corner: !!card.querySelector('[data-pane-maximize]'),
    oneLine: card.querySelector('[data-test-one-line]')?.getAttribute('data-test-one-line'),
    box: ['left', 'top', 'width', 'height'].map(edge => card.style.getPropertyValue(`--pane-${edge}`)),
    mounted: !!card.querySelector('input'),
  }));
  const area = document.querySelector<HTMLElement>('[data-board-window-area]');
  return {
    floor: !!area?.classList.contains('bg-surface-pane-floor'),
    stack: !!area?.classList.contains('flex-col'),
    basis: area?.style.getPropertyValue('--split-basis'),
    splitter: !!area?.querySelector('[role="separator"][aria-controls="platform-main"]'),
    notice: !!document.querySelector('[data-shell-boundary]'),
    visibleNotice: !!document.querySelector('[data-shell-boundary]:not([hidden] *)'),
    retry: !!document.querySelector('[data-shell-boundary]:not([hidden] *) button'),
    review: !!document.querySelector('[aria-label="승인 검토"]'),
    loading: !!area?.querySelector('[data-pane-loading]'),
    strip: probe.strip,
    focus: document.activeElement?.closest('#platform-main, [data-side-screen]')?.id,
    dockHidden: root ? Boolean(root.hidden) : undefined,
    groups: groups.map(element => ({
      element,
      hidden: Boolean(element.hidden),
      tabs: [...element.querySelectorAll<HTMLElement>('[role="tab"]')].map(tab => ({
        id: tab.getAttribute('aria-controls') ?? undefined, pane: tab.dataset.tabPanelId, active: tab.getAttribute('aria-selected') === 'true',
      })),
    })),
    handles: [...root?.querySelectorAll<HTMLElement>('[data-dock-separator]') ?? []].map(handle => handle.getAttribute('aria-controls')),
    cards,
  };
}

export function recordDrawing() { drawingLog.commits?.push(readDrawing()); }
export type Commit = {
  floor: boolean;
  stack: boolean;
  basis: string | undefined;
  splitter: boolean;
  notice: boolean;
  visibleNotice: boolean;
  retry: boolean;
  review: boolean;
  loading: boolean;
  strip: typeof probe.strip;
  focus: string | undefined;
  dockHidden: boolean | undefined;
  groups: { element: HTMLElement; hidden: boolean; tabs: { id?: string; pane?: string; active: boolean }[] }[];
  handles: (string | null)[];
  cards: { id: string; hidden: boolean; place: string; box: string[]; mounted: boolean; inert: boolean; working: string | null; label: string | null; corner: boolean; oneLine: string | null | undefined }[];
};
export const drawingLog: { commits?: Commit[] } = {};
afterEach(() => { drawingLog.commits = undefined; });
