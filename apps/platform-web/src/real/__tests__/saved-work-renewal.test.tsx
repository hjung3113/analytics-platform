import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { lazy } from 'react';
import { afterEach, expect, it } from 'vitest';
import { contextCapabilities, groupId, type PanelInstance, type SavedViewEntry, type ScopeCheck } from '@ap/contracts';
import { panelSlots, PlatformPage, useWorkspacePanels, type WorkspacePanels } from '@ap/components';
import { bootstrapHttpAdapter } from '@ap/http-adapter';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { useSavedViews, type SavedViews } from '@ap/kernel/host';
import { testMenu, testSavedView, testSession, testSpace, testViewCapabilities } from '@ap/kernel/testing';
import { RouteOutlet } from '@ap/shell';

const range = { from: '2026-11-01T00:00:00', to: '2026-11-02T00:00:00' };
const chart = (id: string): PanelInstance => ({
  id, source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'storeId', type: 'category' }, measures: [{ field: 'quantity' }] } },
  inputs: [], outputs: [],
});
const rules = panelSlots({ source: { role: 'summary', saved: 'always' }, keep: { query: 'all' }, panels: {} });
const site = { id: 'TEST', label: 'Test Site', grantedRooms: 1, totalRooms: 1 };

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

async function setup({ selected = true } = {}) {
  let views!: SavedViews;
  let panels!: WorkspacePanels<undefined>;
  function Workspace() {
    views = useSavedViews();
    panels = useWorkspacePanels(rules);
    return <section aria-label="Test workspace">
      {panels.open.map(panel => <div key={panel.slot}>{panel.instance.id}</div>)}
      {views.menuViews.map(item => 'view' in item ? <div key={item.view.id}>{item.view.name}</div> : null)}
    </section>;
  }
  const space = testSpace();
  const menu = testMenu({
    component: lazy(async () => ({ default: () => <PlatformPage><Workspace /></PlatformPage> })),
    pageType: 'analysis', requiresScope: true,
    context: contextCapabilities({ time: 'apply' }), query: { mode: 'apply', autoApplyDefault: true },
    features: { savedView: true },
    savedViewSupport: { menuId: 'home', menuSchemaVersion: 1, contextKeys: ['time'], pageKeys: [] },
  });
  const registry = createRegistry({
    spaces: [space], groups: [{ id: groupId('overview'), space: space.id, label: menu.label, icon: menu.icon }], menus: [menu],
  });
  const view = testSavedView({
    id: 'v', ownerId: 'u1', kind: 'menu-view', name: 'Test View V', menuId: 'home', menuSchemaVersion: 1,
    context: range, savedScopeId: site.id, page: [], chartOptions: {}, layout: null, panels: null,
  });
  const rows = new Map<string, SavedViewEntry>([['v', { view, capabilities: testViewCapabilities }]]);
  let revision = 1;
  let denied: 'menu' | 'scope' | undefined;
  const lists: { revision: number; ids: string[] }[] = [];
  const versions: number[] = [];
  let releaseWrite!: () => void;
  const held = new Promise<void>(resolve => { releaseWrite = resolve; });
  let writes = 0;
  let heldList: Promise<void> | undefined;
  let heldScope: Promise<void> | undefined;
  const boot = await bootstrapHttpAdapter({
    async fetch(input, init) {
      const path = String(input).split('?')[0];
      if (path === '/api/v1/platform/bootstrap') return Response.json({
        session: {
          ...testSession(denied === 'menu' ? [] : ['platform:view'], { scopes: [site] }),
          grantablePermissions: [],
        },
        sessionVersion: String(revision), csrfToken: String(revision), defaultRangeTo: range.to, publishedMetrics: [],
      });
      if (path === '/api/v1/platform/scopes/TEST/check') {
        await heldScope;
        const response: ScopeCheck = denied === 'scope'
          ? { status: 'forbidden', grantedRooms: [] }
          : { status: 'valid', grantedRooms: ['R1'] };
        return Response.json(response);
      }
      if (path !== '/api/v1/platform/saved-views/commands') return new Response(null, { status: 404 });
      const { op, key, id, expectedVersion, patch, draft } = JSON.parse(String(init?.body));
      switch (op) {
        case 'getDefaultId': return Response.json(null);
        case 'get': return Response.json(denied ? null : rows.get(id) ?? null);
        case 'list': {
          const entries = denied || key.menuId !== 'home' ? [] : [...rows.values()];
          if (key.menuId === 'home') {
            lists.push({ revision, ids: entries.map(({ view: row }) => row.id) });
            await heldList;
          }
          return Response.json(entries);
        }
        case 'update': {
          versions.push(expectedVersion);
          if (++writes === 1) await held;
          const entry = rows.get(id)!;
          if (expectedVersion !== entry.view.version) return Response.json({ ok: false, reason: 'conflict' });
          const next = { ...entry, view: { ...entry.view, ...patch, version: expectedVersion + 1 } };
          rows.set(id, next);
          return Response.json({ ok: true, value: next });
        }
        case 'save': {
          if (++writes === 1) await held;
          const next = { view: { ...view, ...draft, id: 'new' }, capabilities: testViewCapabilities };
          rows.set('new', next);
          return Response.json({ ok: true, value: next });
        }
        default: return new Response(null, { status: 404 });
      }
    },
  });
  if (boot.kind !== 'ready') throw new Error('HTTP bootstrap failed');
  sessionStorage.setItem('platform:tab:u1', 'a');
  window.history.replaceState(null, '', `/?scopeId=TEST&from=${range.from}&to=${range.to}`);
  render(<I18nProvider>
    <PlatformProvider registry={registry} adapter={boot.adapter} savedViews={boot.store} mainTabs>
      <RouteOutlet />
    </PlatformProvider>
  </I18nProvider>);
  await waitFor(() => expect(views?.status).toBe('ready'));
  if (selected) await act(async () => { expect(await views.select('v')).toMatchObject({ ok: true }); });
  act(() => { panels.addChart(chart('test-chart')); });
  expect(await screen.findByText('test-chart')).toBeVisible();
  expect(views.unsavedPanels).toBe('costly');

  return {
    current: () => views, versions, lists, releaseWrite,
    addChart(id: string) { act(() => { panels.addChart(chart(id)); }); },
    holdScope() {
      let release!: () => void;
      heldScope = new Promise<void>(resolve => { release = resolve; });
      return async () => {
        await act(async () => { heldScope = undefined; release(); });
      };
    },
    holdList() {
      let release!: () => void;
      heldList = new Promise<void>(resolve => { release = resolve; });
      return async () => {
        await act(async () => { heldList = undefined; release(); });
      };
    },
    async renew(loss?: typeof denied) {
      ++revision;
      denied = loss;
      const changed = new Promise<void>(resolve => {
        const unsubscribe = boot.adapter.subscribe(() => { unsubscribe(); resolve(); });
      });
      await act(async () => { boot.confirmSessionLoss?.(); await changed; });
    },
  };
}

it.each([
  ['overwrite', true], ['save-as', true], ['save-as', false],
] as const)('kept work through a late HTTP %s (previous selection: %s)', async (mode, selected) => {
  const env = await setup({ selected });
  const before = env.current();
  let pending!: ReturnType<SavedViews['saveToSelected']>;
  act(() => {
    pending = mode === 'overwrite' ? before.saveToSelected() : before.saveAs({ kind: 'menu-view', name: 'Test New View' });
  });
  await env.renew();
  await waitFor(() => expect(env.current().status).toBe('ready'));
  expect(env.lists).toContainEqual({ revision: 2, ids: ['v'] });
  expect(screen.getByText('test-chart')).toBeVisible();
  const releaseList = env.holdList();
  try {
    await act(async () => {
      env.releaseWrite();
      expect.soft(await pending).toMatchObject({ ok: true });
    });
    expect.soft(env.current().selected?.view.id ?? null).toBe(selected ? 'v' : null);
    expect.soft(env.current().unsavedPanels).toBe(mode === 'overwrite' ? null : 'costly');
    expect.soft(env.current().menuViews.map(item => 'view' in item ? [item.view.id, item.view.version] : item.id)).toEqual([['v', 1]]);
  } finally {
    await releaseList();
  }
  if (mode === 'save-as') {
    expect(await screen.findByText('Test New View')).toBeVisible();
    expect(env.lists).toContainEqual({ revision: 2, ids: ['v', 'new'] });
  }
  expect(env.current().selected?.view.id ?? null).toBe(selected ? 'v' : null);
  expect(env.current().unsavedPanels).toBe(mode === 'overwrite' ? null : 'costly');
  expect(screen.getByText('test-chart')).toBeVisible();
  if (!selected) return;
  await act(async () => {
    const next = env.current().startSave().overwrite();
    expect.soft(next.refused).toBeNull();
    expect.soft(next.waiting).toBeNull();
    expect.soft(next.loss).toBeNull();
    expect.soft(await next.save()).toMatchObject({ ok: true });
  });
  expect(env.versions).toEqual(mode === 'overwrite' ? [1, 2] : [1]);
});

it('an edit after the workspace returns still overtakes renewal reopening', async () => {
  const env = await setup();
  const releaseList = env.holdList();
  try {
    await env.renew();
    expect(await screen.findByText('test-chart')).toBeVisible();
    env.addChart('test-new-chart');
  } finally {
    await releaseList();
  }
  await waitFor(() => expect(env.current().status).toBe('ready'));
  expect(screen.getByText('test-new-chart')).toBeVisible();
  expect(env.current().startSave().overwrite().refused).toMatchObject({ code: 'not-reopened' });
  expect(env.versions).toEqual([]);
});

it.each([
  ['menu', 'answer first'], ['menu', 'loss first'],
  ['scope', 'answer first'], ['scope', 'loss first'],
] as const)('a withdrawn %s stays closed with the %s', async (loss, order) => {
  const env = await setup();
  let pending!: ReturnType<SavedViews['saveToSelected']>;
  act(() => { pending = env.current().saveToSelected(); });
  const answer = async () => act(async () => {
    env.releaseWrite();
    expect(await pending).toMatchObject({ ok: true });
  });
  const absent = () => {
    expect(screen.queryByRole('region', { name: 'Test workspace' })).toBeNull();
    expect(screen.queryByText('test-chart')).toBeNull();
    expect(screen.queryByText('Test View V')).toBeNull();
  };
  if (order === 'answer first' && loss === 'scope') {
    const releaseScope = env.holdScope();
    try {
      await env.renew(loss);
      absent();
      await answer();
      absent();
    } finally {
      await releaseScope();
    }
  } else {
    if (order === 'answer first') await answer();
    await env.renew(loss);
    if (order === 'loss first') {
      await waitFor(absent);
      await answer();
    }
  }
  await waitFor(absent);
});
