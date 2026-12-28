// The mounted side of the row-height sequences in `state/__tests__/rowHeights.sequences` (#3660): which area the component hands the engine in which
// render. The heights are read from the row separators and from what the browser stored.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace } from '../PanelWorkspace';
import { group } from '../state/__tests__/rowHeightSession';
import { workspaceStorageKeys } from '../state/storage';
import type { WorkspaceState } from '../state/types';
import { ScopeProviders } from './scope-concurrent/test-support';

const text = (value: string) => ({ ko: value, en: value });
const HEAD = 40;
const WIDE = 1200, NARROW = 700;
/** What a row must hold for its panel, the tab strip included. */
const ASKED: Partial<Record<string, number>> = { detail: 500, peer: 900 };
type View = { ids: string[]; scope?: string; revision?: string; asked?: typeof ASKED; reveal?: number; sizes?: number[] };
const storeKey = `${workspaceStorageKeys('u1', 'home', 'heights').current}:scopes`;
const main = { node: group('main', 'tab'), px: 400 };
const remembered = { sharedRows: { details: { height: 500 } }, preferredSeen: { detail: 500 } };
const shownDetail = { version: 2, preset: 'base', layout: { mode: 'stack', rows: [main, { node: group('detail'), px: 500 }] }, ...remembered };
const hiddenDetail = { version: 2, preset: 'base', layout: { mode: 'stack', rows: [main] }, ...remembered, panels: { detail: { place: { at: 'hidden' } } } };
const three = ['main', 'tab', 'detail'], four = [...three, 'peer'];

let observer: ReturnType<typeof installResizeObserver>;
beforeEach(() => { localStorage.clear(); observer = installResizeObserver(); });
afterEach(() => { cleanup(); observer.restore(); vi.unstubAllGlobals(); });

async function mount(steps: boolean, first: View, width: number, height: number, record?: object) {
  if (record) localStorage.setItem(storeKey, JSON.stringify(['A', 'B'].map(scope => [scope, JSON.stringify(record)])));
  const view = ({ ids, scope = 'A', revision, asked = ASKED, reveal, sizes = [1, 1] }: View) => <ScopeProviders><PanelWorkspace
    label={text('W')} persistKey="heights" persistenceScope={scope} initialPreset="base" initialMode="stack"
    {...(steps ? { awayPanels: [] } : {})} {...(revision === undefined ? {} : { defaultLayoutRevision: revision })}
    {...(reveal === undefined ? {} : { revealRequest: { panelId: 'tab', seq: reveal } })}
    presets={[{ id: 'base', label: text('Base'), layout: { type: 'branch', dir: 'column', sizes, children: [group('main', 'tab'), group('detail')] } }]}
    panels={ids.map(id => ({ id, primary: id === 'main', title: text(id), render: () => null,
      ...(id === 'detail' || id === 'peer' ? { placement: { row: 'details' } } : id === 'low' ? { placement: 'below' as const } : {}),
      ...(asked[id] === undefined ? {} : { preferredHeight: asked[id] - HEAD }) }))} /></ScopeProviders>;
  /** `box` is the height of the workspace itself, which a page with other content above gives it. */
  const size = (nextWidth: number, nextHeight: number, box = nextHeight) => {
    vi.stubGlobal('innerHeight', nextHeight);
    // In the order of a browser frame.
    act(() => { window.dispatchEvent(new Event('resize')); });
    observer.resize(nextWidth, box);
  };
  vi.stubGlobal('innerHeight', height);
  observer.resize(width, height);
  const app = render(view(first));
  await screen.findByRole('tab', { name: 'main' });
  return {
    size,
    show: (next: View) => { app.rerender(view(next)); },
    /** The area and the declaration change in one render. */
    together: (nextWidth: number, nextHeight: number, next: View) => { act(() => { size(nextWidth, nextHeight); app.rerender(view(next)); }); },
    drawn: () => Array.from(document.querySelectorAll('[data-dock-row-separator]'), row => Number(row.getAttribute('aria-valuenow'))),
    /** An edit that changes no height, then the page goes away. */
    stored: (last: View) => {
      app.rerender(view({ ...last, reveal: 1 }));
      fireEvent(window, new Event('pagehide'));
      const records = JSON.parse(localStorage.getItem(storeKey) ?? '[]') as [string, string][];
      const saved = JSON.parse(records.find(([scope]) => scope === (last.scope ?? 'A'))?.[1] ?? 'null') as WorkspaceState | null;
      return saved?.layout.mode === 'stack' ? { rows: saved.layout.rows.map(({ px }) => px), memory: saved.sharedRows?.details?.height } : undefined;
    },
  };
}

describe.each([['without steps', false], ['with steps', true]] as const)('the row heights of a mounted workspace, %s', (_, steps) => {
  it('K: a preference declared while narrow is stored whole and drawn up to the first area', async () => {
    const app = await mount(steps, { ids: three }, NARROW, 600, shownDetail);
    app.show({ ids: four });
    app.size(WIDE, 600);
    expect(app.drawn()).toEqual([400, 600]);
    expect(app.stored({ ids: four })).toEqual({ rows: [400, 900], memory: 900 });
    expect(app.drawn()).toEqual([400, 600]);
  });

  it('R: a new default layout is drawn up to the area it came at', async () => {
    const view = { ids: [...three, 'low'], asked: { detail: 900 } };
    const app = await mount(steps, { ...view, revision: '1' }, WIDE, 600);
    app.show({ ...view, revision: '2' });
    expect(app.drawn()).toEqual([360, 600, 360]);
    expect(app.stored({ ...view, revision: '2' })).toMatchObject({ rows: [360, 900, 360] });
    expect(app.drawn()).toEqual([360, 600, 360]);
  });

  it.each<[string, View, (app: Awaited<ReturnType<typeof mount>>) => void]>([
    ['F5 v1: declared while narrow, then widened', { ids: four }, app => { app.size(NARROW, 600); app.show({ ids: four }); app.size(WIDE, 900); }],
    ['F5 v2: widened and declared in one render', { ids: four }, app => { app.size(NARROW, 600); app.together(WIDE, 900, { ids: four }); }],
    ['F5 v3: another scope with the member while narrow, then widened', { ids: four, scope: 'B' }, app => { app.size(NARROW, 600); app.show({ ids: four, scope: 'B' }); app.size(WIDE, 900); }],
    ['F5 v3b: widened, another scope and the member in one render', { ids: four, scope: 'B' }, app => { app.size(NARROW, 600); app.together(WIDE, 900, { ids: four, scope: 'B' }); }],
    ['N3: grown and declared in one render', { ids: four }, app => { app.together(WIDE, 900, { ids: four }); }],
  ])('%s', async (_name, last, events) => {
    const app = await mount(steps, { ids: three }, WIDE, 600, hiddenDetail);
    events(app);
    expect(app.drawn()).toEqual([400, 900]);
    expect(app.stored(last)).toEqual({ rows: [400, 900], memory: 900 });
  });

  it('a reset before the first measurement is drawn up to that measurement', async () => {
    const view = { ids: [...three, 'low'], asked: { detail: 900 } };
    const app = await mount(steps, view, WIDE, 0, shownDetail);
    fireEvent.click(screen.getByRole('button', { name: '기본 배치' }));
    app.size(WIDE, 300);
    expect(app.drawn()).toEqual([300, 300, 300]);
    expect(app.stored(view)?.rows).toEqual([360, 900, 360]);
  });

  const reset = () => { fireEvent.click(screen.getByRole('button', { name: '기본 배치' })); };
  const leave = () => { fireEvent(window, new Event('pagehide')); return localStorage.getItem(storeKey); };
  it('a reset of an untouched workspace while narrow stores nothing, and a later default layout arrives', async () => {
    const view = { ids: three, asked: { main: 400 } };
    const app = await mount(steps, { ...view, revision: '1' }, WIDE, 900);
    const [, before = 0] = app.drawn();
    app.size(NARROW, 900);
    reset();
    expect(leave()).toBeNull();
    app.show({ ...view, revision: '2', sizes: [1, 3] });
    app.size(WIDE, 900);
    expect(app.drawn()).toEqual([400, expect.any(Number)]);
    expect(app.drawn()[1]).toBeGreaterThan(before);
    expect(leave()).toBeNull();
  });

  it.each([['a dragged height', shownDetail], ['a hidden panel', hiddenDetail]])('a reset while narrow that takes back %s is stored', async (_name, record) => {
    const app = await mount(steps, { ids: three, asked: {} }, WIDE, 900, record);
    app.size(NARROW, 900);
    const stored = leave();
    reset();
    const now = JSON.parse(leave() ?? '[]') as [string, string][];
    expect(JSON.stringify(now)).not.toBe(stored);
    const saved = JSON.parse(now.find(([scope]) => scope === 'A')?.[1] ?? 'null') as WorkspaceState;
    expect(saved.panels).toBeUndefined();
    if (steps) expect(saved.layout).toEqual({ mode: 'stack' });
    else expect(saved.layout.mode === 'stack' && saved.layout.rows.map(({ node, px }) => [node.type === 'group' && node.panels[0], px])).toEqual([['main', undefined], ['detail', undefined]]);
  });

  it('widening again takes a new measurement, also when the visible height is the one of before', async () => {
    const view = { ids: three, asked: { main: 400 } };
    const app = await mount(steps, { ...view, revision: '1' }, WIDE, 900, undefined);
    // The fit height that the narrow view shows is the one the proportions of the new default are worked out from.
    app.size(NARROW, 900, 1400);
    app.show({ ...view, revision: '2' });
    app.size(WIDE, 900, 1400);
    expect(app.stored({ ...view, revision: '2' })?.rows).toEqual([400, 700]);
  });
});
