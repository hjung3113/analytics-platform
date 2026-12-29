import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { lazy } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, type PanelInstance, type SavedViewEntry, type ScopeCheck } from '@ap/contracts';
import { panelSlots, PlatformPage, useWorkspacePanels, ViewSelector, type WorkspacePanels } from '@ap/components';
import { bootstrapHttpAdapter } from '@ap/http-adapter';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { useSavedViews, type SavedViews } from '@ap/kernel/host';
import { testMenu, testSavedView, testSession, testSpace, testViewCapabilities } from '@ap/kernel/testing';
import { useMainTabOptional } from '@ap/kernel/host';
import { GlobalContextBar, RouteOutlet } from '@ap/shell';

const range = { from: '2026-11-01T00:00:00', to: '2026-11-02T00:00:00' };
const chart = (id: string): PanelInstance => ({
  id, source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'storeId', type: 'category' }, measures: [{ field: 'quantity' }] } },
  inputs: [], outputs: [],
});
const rules = panelSlots({ source: { role: 'summary', saved: 'always' }, keep: { query: 'all' }, panels: {} });
const site = { id: 'TEST', label: 'Test Site', grantedRooms: 1, totalRooms: 1 };

function reset() {
  cleanup();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
}

afterEach(() => {
  reset();
  vi.unstubAllGlobals();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

type DeleteReply = 'success' | 'refusal' | 'loss';

async function setup({ selected = true, edit = true, outside = false, walk = false, controls = false } = {}) {
  let views!: SavedViews;
  let panels!: WorkspacePanels<undefined>;
  let tabs: ReturnType<typeof useMainTabOptional>;
  let barViews!: SavedViews;
  function OutsideReader() {
    barViews = useSavedViews();
    return walk ? <ViewSelector views={barViews.menuViews} currentId={barViews.selected?.view.id ?? null}
      current={barViews.selected} defaultId={barViews.defaultId} state="clean"
      discardsChanges={barViews.unsavedPanels !== null} query="" onQuery={() => {}} filter="all"
      onFilter={() => {}} userId="u1" onSelect={id => { void barViews.select(id); }} /> : null;
  }
  function TabProbe() {
    tabs = useMainTabOptional();
    return null;
  }
  function Workspace() {
    views = useSavedViews();
    panels = useWorkspacePanels(rules);
    return <section aria-label="Test workspace">
      {panels.open.map(panel => <div data-testid="workspace-panel" key={panel.slot}>{panel.instance.id}</div>)}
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
    context: range, savedScopeId: site.id, page: [], chartOptions: {}, layout: null, panels: edit ? null : { version: 1, instances: [chart('test-chart')] },
  });
  const rows = new Map<string, SavedViewEntry>([['v', { view, capabilities: testViewCapabilities }]]);
  const alternate = { ...view, id: 'w', name: 'Test View W', panels: { version: 1 as const, instances: [chart('alternate-chart')] } };
  if (walk) rows.set('w', { view: alternate, capabilities: testViewCapabilities });
  let deleted: SavedViewEntry | undefined;
  let deleteReply: ReturnType<typeof deferred<DeleteReply>> | undefined;
  let listReply: ReturnType<typeof deferred<'read' | 'fail'>> | undefined;
  const commitDelete = () => {
    deleted = rows.get('v') ?? deleted;
    rows.delete('v');
  };
  let revision = 1;
  let viewReadable = true;
  let denied: 'menu' | 'scope' | undefined;
  const lists: { revision: number; ids: string[] }[] = [];
  const versions: number[] = [];
  const listedVersions: number[] = [];
  const respondToList = (entries: SavedViewEntry[]) => {
    const v = entries.find(entry => entry.view.id === 'v');
    if (v) listedVersions.push(v.view.version);
    return Response.json(entries);
  };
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
        case 'get': return Response.json(denied || (walk && id === 'v' && !viewReadable) ? null : rows.get(id) ?? null);
        case 'list': {
          const readableRows = () => denied || key.menuId !== 'home'
            ? [] : [...rows.values()].filter(({ view: row }) => viewReadable || (walk && row.id !== 'v'));
          const entries = readableRows();
          if (key.menuId === 'home') {
            lists.push({ revision, ids: entries.map(({ view: row }) => row.id) });
            const reply = listReply;
            if (reply) {
              if (await reply.promise === 'fail') return new Response(null, { status: 503 });
              return respondToList(readableRows());
            }
            await heldList;
          }
          return respondToList(entries);
        }
        case 'remove': {
          if (deleteReply) {
            const reply = await deleteReply.promise;
            if (reply === 'refusal') return Response.json({ ok: false, reason: 'forbidden' });
            if (reply === 'success') commitDelete();
            if (reply === 'loss') return new Response(null, { status: 503 });
            return Response.json({ ok: true, value: { id, version: deleted!.view.version + 1 } });
          }
          const entry = rows.get(id)!;
          rows.delete(id);
          await held;
          return Response.json({ ok: true, value: { id, version: entry.view.version } });
        }
        case 'restore': {
          const restored = { ...deleted!, view: { ...deleted!.view, version: deleted!.view.version + 2 } };
          rows.set(id, restored);
          viewReadable = true;
          return Response.json({ ok: true, value: { id, version: restored.view.version, notRestored: 0 } });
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
          const saved = draft.kind === 'condition-set'
            ? testSavedView({ ...draft, id: 'conditions', ownerId: view.ownerId })
            : { ...view, ...draft, id: 'new' };
          const next = { view: saved, capabilities: testViewCapabilities };
          rows.set(saved.id, next);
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
      <TabProbe />
      {outside && <OutsideReader />}
      {controls && <GlobalContextBar />}
      <RouteOutlet />
    </PlatformProvider>
  </I18nProvider>);
  await waitFor(() => expect(views?.status).toBe('ready'));
  if (selected) await act(async () => { expect(await views.select('v')).toMatchObject({ ok: true }); });
  if (edit) act(() => { panels.addChart(chart('test-chart')); });
  expect(await screen.findByText('test-chart')).toBeVisible();
  if (!walk) expect(views.unsavedPanels).toBe(edit ? 'costly' : null);

  return {
    current: () => views, bar: () => barViews, hideView: () => { viewReadable = false; }, versions, lists, listedVersions, releaseWrite, rows, tabs: () => tabs,
    commitDelete,
    renameElsewhere() {
      const entry = rows.get('v')!;
      rows.set('v', { ...entry, view: { ...entry.view, name: 'Renamed elsewhere', version: entry.view.version + 1 } });
    },
    holdDelete() {
      const reply = deferred<DeleteReply>();
      deleteReply = reply;
      return (outcome: DeleteReply) => {
        if (deleteReply === reply) deleteReply = undefined;
        reply.resolve(outcome);
      };
    },
    controlList() {
      const reply = deferred<'read' | 'fail'>();
      listReply = reply;
      return async (answer: 'with V' | 'without V' | 'fail') => act(async () => {
        listReply = undefined;
        if (answer !== 'fail') viewReadable = answer === 'with V';
        reply.resolve(answer === 'fail' ? 'fail' : 'read');
      });
    },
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

it('rows 21–22: a committed HTTP delete with its reply held keeps hidden panels through renewals', async () => {
  const env = await setup({ edit: false });
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const original = env.tabs()!.tab;
  const address = window.location.pathname + window.location.search;
  act(() => { env.tabs()!.setSeveral(true); });
  await act(async () => { env.tabs()!.open('other', address); });
  await waitFor(() => expect(env.current().status).toBe('ready'));
  expect(reloadAsks()).toBe(false);
  let pending!: ReturnType<SavedViews['remove']>;
  await act(async () => { pending = env.current().remove('v'); });
  expect(env.rows.has('v')).toBe(false);
  const list = env.holdList();
  await env.renew();
  expect(reloadAsks(), 'reload warning after the HTTP delete committed and its reply is still held').toBe(true);
  await act(async () => {
    env.releaseWrite();
    expect(await pending).toMatchObject({ ok: false, reason: 'unavailable' });
  });
  await env.renew();
  await act(async () => { env.tabs()!.activate(original, address); });
  expect(await screen.findByText('test-chart')).toBeVisible();
  expect(reloadAsks()).toBe(true);
  await list();
  expect(screen.getByText('test-chart')).toBeVisible();
  expect(env.current().unsavedPanels).toBe('costly');
});

it.each(['second delete', 'rename elsewhere'] as const)('keeps the chart and reload warning after a pending delete and %s', async race => {
  const env = await setup({ edit: false, outside: true });
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const original = env.tabs()!.tab;
  const address = window.location.pathname + window.location.search;
  act(() => env.tabs()!.setSeveral(true));
  await act(async () => env.tabs()!.open('other', address));
  await waitFor(() => expect(env.bar().status).toBe('ready'));
  expect(reloadAsks()).toBe(false);

  if (race === 'rename elsewhere') env.renameElsewhere();
  const first = env.holdDelete();
  let pending!: ReturnType<SavedViews['remove']>;
  await act(async () => { pending = env.bar().remove('v'); });

  await env.renew();
  await waitFor(() => expect(env.bar().menuViews).toEqual([
    expect.objectContaining({ view: expect.objectContaining({ id: 'v', version: race === 'rename elsewhere' ? 2 : 1 }) }),
  ]));
  let second: ReturnType<typeof env.holdDelete> | undefined;
  let retry: ReturnType<SavedViews['remove']> | undefined;
  if (race === 'second delete') {
    second = env.holdDelete();
    await act(async () => { retry = env.bar().remove('v'); });
  }
  env.commitDelete();
  expect(env.rows.has('v')).toBe(false);
  await act(async () => env.tabs()!.open('third', address));
  expect.soft(reloadAsks(), 'the committed delete still has no answer').toBe(true);

  await act(async () => {
    first('loss');
    expect(await pending).toMatchObject({ ok: false, reason: 'unavailable' });
  });
  if (second) await act(async () => {
    second('refusal');
    expect(await retry).toMatchObject({ ok: false, reason: 'forbidden' });
  });
  expect.soft(reloadAsks()).toBe(true);
  await env.renew();
  await act(async () => env.tabs()!.activate(original, address));
  expect(await screen.findByText('test-chart')).toBeVisible();
  expect(reloadAsks()).toBe(true);
  expect(env.rows.has('v')).toBe(false);
});

it.each([false, true])('Save as New explains the absent workspace and saves its chart after admission (selected: %s)', async selected => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const env = await setup({ selected, outside: true, controls: true });
  const user = userEvent.setup();
  const reloadAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const gate = env.holdScope();
  env.releaseWrite();
  await env.renew();
  await waitFor(() => expect(env.bar().status).toBe('ready'));
  expect(screen.queryByText('test-chart')).toBeNull();
  expect(reloadAsks()).toBe(true);

  const openNew = async () => {
    const disclosure = screen.queryByRole('button', { name: '조회 조건 펼치기' });
    if (disclosure) await user.click(disclosure);
    await user.click(await screen.findByRole('button', { name: '저장' }));
    return screen.findByRole('menuitem', { name: '새 뷰로 저장' });
  };
  const writeMenuView = async (dialog: HTMLElement, name: string) => {
    await user.type(within(dialog).getByRole('textbox', { name: '뷰 이름' }), name);
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
  };
  const unavailable = await openNew();
  await user.click(unavailable);
  const earlyDialog = await screen.findByRole('dialog', { name: '뷰 저장' });
  expect(within(earlyDialog).getByRole('radio', { name: /메뉴 뷰/ })).toBeChecked();
  expect(within(earlyDialog).getByText('지금은 저장할 수 없습니다. 입력은 그대로이니 다시 시도하세요.')).toBeVisible();
  expect(within(earlyDialog).getByRole('button', { name: '저장' })).toHaveAttribute('aria-disabled', 'true');
  expect(within(earlyDialog).getByRole('button', { name: '저장' })).toHaveAccessibleDescription('지금은 저장할 수 없습니다. 입력은 그대로이니 다시 시도하세요.');
  await writeMenuView(earlyDialog, 'Premature menu view');
  expect(env.rows.size).toBe(1);
  expect(screen.getByRole('dialog', { name: '뷰 저장' })).toBeVisible();

  await user.click(within(earlyDialog).getByRole('radio', { name: /조건 세트/ }));
  expect(within(earlyDialog).queryByText('지금은 저장할 수 없습니다. 입력은 그대로이니 다시 시도하세요.')).toBeNull();
  const nameInput = within(earlyDialog).getByRole('textbox', { name: '뷰 이름' });
  await user.clear(nameInput);
  await user.type(nameInput, 'Picker conditions');
  await user.click(within(earlyDialog).getByRole('button', { name: '저장' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull());
  expect(env.rows.get('conditions')?.view).toMatchObject({ kind: 'condition-set', name: 'Picker conditions' });
  expect(env.rows.get('conditions')?.view).not.toHaveProperty('panels');

  await act(async () => {
    expect(await env.bar().saveAs({ kind: 'menu-view', name: 'Direct premature menu view' })).toMatchObject({ ok: false, code: 'blocked' });
    expect(await env.bar().saveAs({ kind: 'condition-set', name: 'Test conditions' })).toMatchObject({ ok: true });
  });
  expect(env.rows.get('conditions')?.view).toMatchObject({ kind: 'condition-set', name: 'Test conditions' });
  expect(env.rows.get('conditions')?.view).not.toHaveProperty('panels');

  await user.click(await openNew());
  const openAcrossReturn = await screen.findByRole('dialog', { name: '뷰 저장' });
  await gate();
  expect(await screen.findByText('test-chart')).toBeVisible();
  expect(within(openAcrossReturn).getByText('지금은 저장할 수 없습니다. 입력은 그대로이니 다시 시도하세요.')).toBeVisible();
  expect(within(openAcrossReturn).getByRole('button', { name: '저장' })).toHaveAttribute('aria-disabled', 'true');
  await writeMenuView(openAcrossReturn, 'Stale start menu view');
  expect(env.rows.has('new')).toBe(false);
  await user.click(within(openAcrossReturn).getByRole('button', { name: '취소' }));
  const discardButton = screen.queryByRole('button', { name: '버리기' });
  if (discardButton) await user.click(discardButton);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '뷰 저장' })).toBeNull());

  await user.click(await openNew());
  await writeMenuView(await screen.findByRole('dialog', { name: '뷰 저장' }), 'Complete menu view');
  await waitFor(() => expect(env.rows.get('new')?.view).toMatchObject({
    kind: 'menu-view', name: 'Complete menu view', panels: { instances: expect.arrayContaining([expect.objectContaining({ id: 'test-chart' })]) },
  }));
  expect(screen.getByText('test-chart')).toBeVisible();
  expect(reloadAsks()).toBe(false);
});

it('row 32: the outer reader keeps the running overwrite when the answer comes before admission', async () => {
  const env = await setup({ outside: true });
  const gate = env.holdScope();
  let pending!: ReturnType<SavedViews['saveToSelected']>;
  act(() => { pending = env.current().saveToSelected(); });
  await env.renew();
  await waitFor(() => expect(env.bar().status).toBe('ready'));
  expect(screen.queryByRole('region', { name: 'Test workspace' })).toBeNull();
  expect(env.bar().unsavedPanels).toBe('costly');
  await act(async () => {
    env.releaseWrite();
    expect(await pending).toMatchObject({ ok: true });
  });
  await gate();
  expect(await screen.findByText('test-chart')).toBeVisible();
  expect(env.current().unsavedPanels).toBeNull();
  const next = env.current().startSave().overwrite();
  expect([next.refused, next.loss]).toEqual([null, null]);
  await act(async () => { expect(await next.save()).toMatchObject({ ok: true }); });
  expect(env.versions).toEqual([1, 2]);
});

type StoredCopy = { version: number; charts: readonly string[] };
type ListAnswer = 'with V' | 'without V' | 'fail';
const walkSteps = 55;

function walkRandom(seed: number) {
  let state = Math.imul(seed, 0x9e3779b1);
  return (count: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 2 ** 32 * count);
  };
}

async function walk(seed: number, seen: Set<string>) {
  const random = walkRandom(seed);
  const env = await setup({ edit: false, outside: true, walk: true });
  const trace: string[] = [];
  // Expected membership and versions come from the actions in the trace.
  const stored = new Map<string, StoredCopy>([
    ['v', { version: 1, charts: ['test-chart'] }],
    ['w', { version: 1, charts: ['alternate-chart'] }],
  ]);
  let onOtherTab = false;
  let releaseScope: (() => Promise<void>) | undefined;
  let read: ReturnType<typeof env.controlList> | undefined;
  let readAfterDelete = false;
  let readVersion: number | undefined = 1;
  let listReady = true;
  let readable = true;
  let charts = ['test-chart'];
  let holder: string | null = 'v';
  let altered = false;
  let renewals = 0;
  type Deletion = { answer: ReturnType<typeof env.holdDelete>; result: ReturnType<SavedViews['remove']>; renewed: boolean };
  let deleteRequest: Deletion | undefined;
  let retryDelete: Deletion | undefined;
  const deleteInFlight = () => deleteRequest || retryDelete;
  let renamed = false;
  let deleted: StoredCopy | undefined;
  let deleteResult: DeleteReply | undefined;
  let deletedBeforeRenewal = false;
  let deleteUncertain = false;
  let undone = false;
  let undoAwaitingRead = false;
  let overwrite: { result: ReturnType<SavedViews['saveToSelected']>; charts: string[]; version: number } | undefined;
  let overwriteDone = false;
  let lastWriteVersion = 0;
  let earlierListWhileGated = false;
  let gatedOverwrite = false;
  let answeredWhileGated = false;
  let answeredAfterAdmission = false;
  let openedBeforeAnswer = false;
  let probeDone = false;
  let missingAfterAnswer = false;
  let picking = false;
  const address = window.location.pathname + window.location.search;
  const original = env.tabs()!.tab;
  act(() => env.tabs()!.setSeveral(true));

  const shown = () => !onOtherTab && !releaseScope;
  const hasCharts = () => !onOtherTab && screen.queryAllByTestId('workspace-panel').length === charts.length;
  let cleanNeedsList = false;
  const copyOf = (id: string) => stored.get(id);
  const pickedW = () => holder === 'w';
  const warn = () => charts.some(chartId => ![...stored].some(([id, copy]) =>
    (id !== 'v' || readable) && copy.charts.includes(chartId)));
  function check() {
    const actual = [...env.rows].map(([id, row]): [string, StoredCopy] => [
      id, { version: row.view.version, charts: row.view.kind === 'menu-view' ? row.view.panels?.instances.filter(panel => panel.source.kind === 'chart').map(panel => panel.id) ?? [] : [] },
    ]);
    expect(new Map(actual)).toEqual(stored);
    const drawn = screen.queryAllByTestId('workspace-panel').map(panel => panel.textContent);
    const waitingToReopen = !altered && !warn() && holder !== null && (read || !listReady || cleanNeedsList);
    if (shown() && drawn.length) expect(drawn).toEqual(charts);
    if (shown() && !waitingToReopen) expect(drawn).toEqual(charts);
    if (releaseScope) expect(screen.queryByRole('region', { name: 'Test workspace' })).toBeNull();
    if (onOtherTab) expect(drawn.filter(id => charts.includes(id ?? ''))).toEqual([]);

    const asks = !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    if (warn()) expect(asks, 'memory-only chart needs a reload warning').toBe(true);
    else if (onOtherTab && retryDelete) expect(asks, 'a retry cannot clear the unanswered delete warning').toBe(true);
    else if (!deleteUncertain && !undoAwaitingRead && !(undone && holder === null && !altered)) {
      expect(asks, 'every chart already has a readable stored copy').toBe(false);
    }
  }

  const holdList = async () => {
    read = env.controlList();
    readAfterDelete = !deleteInFlight();
    await act(async () => env.bar().refresh());
  };
  const finishList = async (answer: ListAnswer) => {
    const finish = read!;
    read = undefined;
    if (answer !== 'fail') {
      if (shown()) cleanNeedsList = false;
      readable = answer === 'with V';
      readVersion = readable ? copyOf('v')?.version : undefined;
    }
    await finish(answer);
    listReady = answer !== 'fail';
    if (answer === 'with V' && onOtherTab && renamed && deleteRequest?.renewed && readVersion === copyOf('v')?.version) {
      expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
        'the renamed row cannot clear the unanswered delete warning').toBe(false);
      seen.add('read rename while deleting');
    }
    if (answer !== 'fail' && !onOtherTab && !releaseScope) {
      if (!readVersion && holder === 'v' && altered) holder = null;
      if (readVersion && readAfterDelete && !deleteInFlight()) deleteUncertain = false;
      if (readVersion && !altered && holder === 'v') undoAwaitingRead = false;
    }
    if (answer === 'with V' && readVersion === 1 && overwrite && releaseScope && !onOtherTab) earlierListWhileGated = true;
    if (answer === 'without V' && answeredWhileGated) {
      if (releaseScope && !onOtherTab && holder === 'v') missingAfterAnswer = true;
      holder = null;
      altered = true;
    }
    if (answer !== 'fail' && readVersion === undefined && deleteUncertain && !onOtherTab && !releaseScope) holder = null;
  };

  const sendDelete = async (): Promise<Deletion> => {
    const answer = env.holdDelete();
    let result!: ReturnType<SavedViews['remove']>;
    await act(async () => { result = env.bar().remove('v'); });
    return { answer, result, renewed: false };
  };
  const steps: [string, () => Promise<void>, number][] = [];
  const offer = (possible: unknown, name: string, run: () => Promise<void>, weight = 1) => {
    if (possible) steps.push([name, run, weight]);
  };
  try {
    check();
    for (let step = 0; step < walkSteps; step += 1) {
      steps.length = 0;
      offer(!onOtherTab && !picking, 'hide', async () => {
        await act(async () => { env.tabs()!.open('other', address); });
        onOtherTab = true;
      });
      offer(onOtherTab, 'return', async () => {
        await act(async () => { env.tabs()!.activate(original, address); });
        onOtherTab = false;
        if (hasCharts()) cleanNeedsList = false;

        if (deletedBeforeRenewal && holder === null && !altered && read && shown() && !undone) seen.add('row 13');
      });
      const renew = async (commit = false) => {
        earlierListWhileGated = false;
        // Revoking V after another renewal has discarded the clean receipt loses
        // the chart. Keep the unavailable-list order in the receipt's admission.
        answeredWhileGated = false;
        if (commit && deleteRequest) {
          // The fake server commits as bootstrap advances, with the command reply still blocked.
          deleted = copyOf('v');
          stored.delete('v');
          env.commitDelete();
          deleteRequest.renewed = true;
          if (onOtherTab) seen.add('row 21');
        }
        if (deleteRequest) deleteRequest.renewed = true;
        if (retryDelete) retryDelete.renewed = true;
        if (deleteInFlight() || deleteResult === 'loss') deleteUncertain = true;
        if (!altered && holder !== null && !deleteUncertain && deleteResult !== 'success') cleanNeedsList = true;
        if (deleteResult === 'success' && holder === 'v' && !undone) {
          deletedBeforeRenewal = onOtherTab;
          holder = null;
        }
        if (!read) {
          read = env.controlList();
          readAfterDelete = !deleteInFlight();
        }
        readVersion = undefined;
        listReady = false;
        renewals += 1;
        await env.renew();
      };
      offer(true, renewals === 0 ? 'renew' : 'renew again', () => renew());
      offer(onOtherTab && deleteRequest && !deleteRequest.renewed && !cleanNeedsList, 'renew with committed delete', () => renew(true));
      offer(!onOtherTab && !releaseScope && !picking, 'hold Scope', async () => {
        releaseScope = env.holdScope();
        gatedOverwrite = Boolean(overwrite);
        answeredWhileGated = false;
        await renew();
      }, overwrite ? 5 : 1);
      offer(releaseScope && !picking, 'admit Scope', async () => {
        const release = releaseScope!;
        releaseScope = undefined;
        await release();
        if (hasCharts()) cleanNeedsList = false;
        if (earlierListWhileGated && overwrite && !onOtherTab) openedBeforeAnswer = true;
        if (missingAfterAnswer && !onOtherTab && !readable) { seen.add('row 35'); missingAfterAnswer = false; }
      }, earlierListWhileGated ? 5 : 1);
      offer(!picking && !read, 'hold list', holdList);
      offer(read && !picking && copyOf('v') && readable, `list V at ${copyOf('v')?.version === 1 ? '1' : 'later version'}`, () => finishList('with V'), (overwrite && releaseScope) || openedBeforeAnswer ? 5 : 1);
      offer(read && !picking && (!copyOf('v') || (answeredWhileGated && !onOtherTab && Boolean(releaseScope))), 'list without V', () => finishList('without V'));
      offer(read && !picking, 'list fails', () => finishList('fail'));

      offer(onOtherTab && !releaseScope && !altered && holder === 'v' && !overwrite && !overwriteDone && !deleteInFlight() && !deleteResult && !cleanNeedsList && copyOf('v'), 'send delete', async () => {
        deleteRequest = await sendDelete();
      });
      offer(onOtherTab && !releaseScope && deleteRequest?.renewed && !retryDelete && !read && listReady && readable
        && copyOf('v') && readVersion === copyOf('v')?.version, 'send overlapping delete', async () => {
        retryDelete = await sendDelete();
      }, 5);
      offer(onOtherTab && !renamed && deleteRequest && copyOf('v'), 'rename in another window', async () => {
        const copy = copyOf('v')!;
        env.renameElsewhere();
        stored.set('v', { ...copy, version: copy.version + 1 });
        renamed = true;
      }, 3);
      for (const outcome of ['refusal', 'loss'] as const) {
        offer(retryDelete, `overlapping delete ${outcome}`, async () => {
          const { answer, result } = retryDelete!;
          retryDelete = undefined;
          await act(async () => {
            answer(outcome);
            expect(await result).toMatchObject({ ok: false });
          });
        });
      }
      for (const outcome of ['success', 'refusal', 'loss'] as const) {
        offer(deleteRequest && (outcome !== 'refusal' || copyOf('v')), `delete ${outcome}`, async () => {
          const { answer, result, renewed } = deleteRequest!;
          deleteRequest = undefined;
          deleteResult = outcome;
          if (outcome === 'success') {
            deleted ??= copyOf('v');
            stored.delete('v');
          }
          await act(async () => {
            answer(outcome);
            expect(await result).toMatchObject({ ok: outcome === 'success' && !renewed });
          });
          if (renewed) deleteUncertain = true;
        });
      }
      offer(onOtherTab && !releaseScope && !deleteInFlight() && deleted && !undone, 'undo', async () => {
        await act(async () => { expect(await env.bar().restore('v', { expectedVersion: deleted!.version + 1, idempotencyKey: '00000000-0000-4000-8000-000000004746' })).toMatchObject({ ok: true }); });
        stored.set('v', { ...deleted!, version: deleted!.version + 2 });
        undone = true;
        undoAwaitingRead = holder === null || deleteUncertain;
        readable = true;
      });

      offer(shown() && hasCharts() && !picking && !deleteInFlight() && charts.length < 3, 'edit', async () => {
        const id = `edit-${step}`;
        env.addChart(id);
        charts = [...charts, id];
        altered = true;
      });
      if (shown() && listReady && !read && altered && holder === 'v' && !deleteInFlight() && !deleteResult && !overwrite && !overwriteDone && readVersion === copyOf('v')?.version) {
        const next = env.bar().startSave().overwrite();
        offer(!next.refused && !next.waiting, 'send overwrite', async () => {
          expect(next.loss).toBeNull();
          const version = copyOf('v')!.version;
          let result!: ReturnType<SavedViews['saveToSelected']>;
          await act(async () => { result = next.save(); });
          expect(env.versions).toEqual([version]);
          overwrite = { result, charts: [...charts], version };
        });
      }
      offer(overwrite, 'overwrite answers', async () => {
        const pending = overwrite!;
        overwrite = undefined;
        overwriteDone = true;
        answeredWhileGated = gatedOverwrite && Boolean(releaseScope) && !onOtherTab;
        answeredAfterAdmission = openedBeforeAnswer && shown();
        lastWriteVersion = pending.version + 1;
        stored.set('v', { version: lastWriteVersion, charts: pending.charts });
        await act(async () => { env.releaseWrite(); expect(await pending.result).toMatchObject({ ok: true }); });
        altered = charts.length !== pending.charts.length;
        if (!read && readable) readVersion = lastWriteVersion;
      }, openedBeforeAnswer || releaseScope ? 4 : 1);
      offer(shown() && !read && listReady && overwriteDone && !probeDone && holder === 'v' && readable && readVersion === lastWriteVersion, 'overwrite again', async () => {
        const next = env.bar().startSave().overwrite();
        expect([next.refused, next.waiting, next.loss]).toEqual([null, null, null]);
        await act(async () => { expect(await next.save()).toMatchObject({ ok: true }); });
        expect(env.versions.at(-1)).toBe(lastWriteVersion);
        lastWriteVersion += 1;
        stored.set('v', { version: lastWriteVersion, charts: [...charts] });
        probeDone = true;
        if (answeredAfterAdmission) {
          expect(env.listedVersions).toContain(lastWriteVersion - 1);
          seen.add('row 31');
        }
        altered = false;
      });

      const click = (button: HTMLElement) => act(async () => { fireEvent.click(button); });
      const question = () => screen.getByRole('dialog', { name: '변경한 내용을 어떻게 할까요?' });
      offer(releaseScope && !onOtherTab && !picking && !overwrite && !deleteInFlight() && !pickedW() && warn() && !read && listReady, 'pick while down', async () => {
        await click(screen.getByRole('button', { name: /^저장된 뷰:/ }));
        await click(screen.getByRole('button', { name: 'Test View W 메뉴 뷰 나만' }));
        expect(question()).toBeVisible();
        picking = true;
      });
      offer(picking, 'cancel pick', async () => {
        await click(within(question()).getByRole('button', { name: '취소' }));
        picking = false;
      });
      offer(picking, 'discard and pick', async () => {
        await click(within(question()).getByRole('button', { name: '버리고 이동' }));
        // The selected view supplies its panels when the admitted body can take the pick.
        expect(screen.getByRole('button', { name: '저장된 뷰: Test View W' })).toBeVisible();
        // The pick is handed to the body at admission. A separate pause after accepting
        // the pick currently leaves the old reload guard active (see the worker report).
        const admit = releaseScope!;
        releaseScope = undefined;
        await admit();
        charts = ['alternate-chart'];
        holder = 'w';
        altered = false;
        picking = false;
        seen.add('picked W drawn');
      });
      offer(releaseScope && !onOtherTab && !picking && !overwrite && holder === 'v' && altered && warn(), 'clear while down', async () => {
        await act(async () => env.bar().clearSelection());
        expect(screen.queryByRole('button', { name: '저장된 뷰: Test View V' })).toBeNull();
        holder = null;
      });

      // Weight the short races so the pinned seeds exercise them without long walks.
      const candidates = steps.flatMap(event => Array<typeof event>(event[2]).fill(event));
      const [name, run] = candidates[random(candidates.length)];
      trace.push(name);
      await run();
      check();
      seen.add(name);
    }
  } catch (error) {
    throw new Error(`Seed ${seed}, step ${trace.length}: ${trace.join(' → ')}\n${String(error)}`, { cause: error });
  } finally {
    reset();
  }
}

it('walks kept work in seeded order with the list reader outside Scope', async () => {
  const first = Number(process.env.AP_WALK_FIRST ?? 1);
  const count = Number(process.env.AP_WALK_COUNT ?? 0);
  const seeds = count ? Array.from({ length: count }, (_, i) => first + i) : [2, 27, 38, 57, 64, 99, 109, 129, 139];
  const seen = new Set<string>();
  const failures: string[] = [];
  for (const seed of seeds) {
    const events = new Set<string>();
    try {
      await walk(seed, events);
    } catch (error) {
      if (!count) throw error;
      failures.push(String(error));
    }
    for (const event of events) seen.add(event);
    if (count && !failures.at(-1)?.startsWith(`Error: Seed ${seed},`)) console.info(seed, [...events].join(', '));
  }
  if (count) console.info(`Attempted ${seeds.length} seeds, ${failures.length} failed\n${failures.slice(0, 15).join('\n\n')}`);
  expect(failures).toEqual([]);
  if (count) return;
  expect([...seen]).toEqual(expect.arrayContaining([
    'hide', 'return', 'renew', 'renew again', 'renew with committed delete', 'hold Scope', 'admit Scope', 'hold list',
    'list V at 1', 'list V at later version', 'list without V', 'list fails',
    'send delete', 'delete success', 'delete refusal', 'delete loss', 'undo',
    'send overwrite', 'overwrite answers', 'overwrite again', 'edit',
    'pick while down', 'cancel pick', 'discard and pick', 'picked W drawn', 'clear while down',
    'row 13', 'row 21', 'row 31', 'row 35',
    'send overlapping delete', 'overlapping delete refusal', 'rename in another window', 'read rename while deleting',
  ]));
}, 180_000);
