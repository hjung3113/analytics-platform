// @vitest-environment jsdom
import { Suspense, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { defineAction, defineEndpoint, type RoundWorkspace } from '@ap/contracts';
import { KernelFormSurfaceHost } from '@ap/components';
import { createBasePathLocation, I18nProvider, PlatformProvider, useMenuAction, usePlatform } from '@ap/kernel';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { stubCompactTableGeometry } from '../../__tests__/dev/test-support';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { MOCK_ENDPOINTS } from '../mock-assembly';

vi.mock('@ap/app-host', async importOriginal => ({
  ...await importOriginal<typeof import('@ap/app-host')>(),
  startAppHost: async (options: { onAssembly(assembly: object): void }) => options.onAssembly({}),
}));

function RouteHost() {
  const { pathname } = usePlatform();
  const matched = registry.matchRoute(pathname);
  if (!matched) return null;
  const Screen = matched.menu.component!;
  return <Suspense fallback={null}><Screen params={matched.params} /></Suspense>;
}

function DetailHost() {
  const { ref } = useDetailPanelSlotHost();
  return <aside ref={ref} />;
}

const previousRole = getRole();
let restoreGeometry: () => void;

beforeAll(async () => {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  try {
    await import('../../main');
  } finally {
    root.remove();
  }
});

beforeEach(() => {
  setRole('engineer');
  restoreGeometry = stubCompactTableGeometry(1200);
  localStorage.setItem('platform:lang', 'en');
});

afterEach(() => {
  cleanup();
  restoreGeometry();
  setRole(previousRole);
  localStorage.removeItem('platform:lang');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const REVIEW = 'logLifecycle.vfReviewItems';
const QUEUE = 'logLifecycle.vfMyQueue';
const DEFECTS = 'logLifecycle.vfDefects';
const WORKSPACE = 'logLifecycle.roundWorkspace';
const PROJECT = '14470000-0000-4000-8000-000000000101';
const ROUND = '14470000-0000-4000-8000-000000000201';
const REQUEST = '14470000-0000-4000-8000-000000000301';
const ATTEMPT = '14470000-0000-4000-8000-000000000401';
const RULE = '14470000-0000-4000-8000-000000000501';
const ISSUE = '14470000-0000-4000-8000-000001808501';
const QUEUE_URL = '/log/my-queue?v=1';
const reason = 'Queue decision draft';
const itemParam = (params: unknown) => (params as { itemId?: unknown } | undefined)?.itemId;

function mockAdapter() {
  return createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, latency: 0 });
}

function mount(url: string, adapter = mockAdapter(), basePath?: string, controls?: ReactNode) {
  window.history.replaceState(null, '', basePath ? basePath.slice(0, -1) + url : url);
  const location = basePath ? createBasePathLocation(basePath) : undefined;
  const tree = (current: typeof adapter) => <I18nProvider><PlatformProvider adapter={current} registry={registry} equipmentAxes={EQUIPMENT_AXES} location={location}>
    <DetailPanelSlotProvider><KernelFormSurfaceHost>{controls}<RouteHost /><DetailHost /></KernelFormSurfaceHost></DetailPanelSlotProvider>
  </PlatformProvider></I18nProvider>;
  const view = render(tree(adapter));
  return { ...view, replaceAdapter: (current: typeof adapter) => view.rerender(tree(current)) };
}

async function open(item = 'VF-002') {
  const link = await screen.findByRole<HTMLAnchorElement>('link', { name: new RegExp(item) });
  const href = link.href;
  fireEvent.click(link);
  return { href, drawer: await screen.findByRole('dialog', { name: item }) };
}

function close(drawer: HTMLElement) {
  fireEvent.click(within(drawer).getByRole('button', { name: 'Close details' }));
}

function writeDraft(drawer: HTMLElement) {
  fireEvent.click(within(drawer).getByRole('radio', { name: 'Confirm' }));
  fireEvent.change(within(drawer).getByLabelText(/Reason \(one line\)/), { target: { value: reason } });
}

const question = () => screen.queryByRole('alertdialog', { name: 'Discard what you were writing?' });

/** Unsent or still being sent text is asked about before it is dropped (#4801). */
function discardAsked() {
  const asked = question();
  expect(asked).toBeVisible();
  fireEvent.click(within(asked!).getByRole('button', { name: 'Discard' }));
  expect(question()).toBeNull();
}

/** Presses another item's row while the open item holds unsent text: the row waits for the answer. */
function pressHeldRow(item: string) {
  fireEvent.click(screen.getByRole('link', { name: new RegExp(item) }));
  expect(screen.queryByRole('dialog', { name: item })).toBeNull();
}

async function openDiscarding(item: string) {
  pressHeldRow(item);
  discardAsked();
  return screen.findByRole('dialog', { name: item });
}

function save(drawer: HTMLElement) {
  fireEvent.click(within(drawer).getByRole('button', { name: 'Record decision' }));
}

const refreshVf = defineAction({
  id: 'fixture.refreshVf', menuId: 'log-model-round', permission: 'platform:view',
  requiresScope: false, concurrency: 'none', inputKeys: {},
  invalidates: [defineEndpoint({ id: REVIEW, menuId: 'log-model-round', permission: 'platform:view',
    requiresScope: false, paramKeys: {}, context: {}, kinds: [], mergeTimeDomain: false })],
});

function RefreshVf() {
  const { run } = useMenuAction(refreshVf);
  return <button onClick={() => void run({})}>Refresh VF fixture</button>;
}

const standaloneOwners = [
  { url: '/log/start-board?v=1', item: 'VF-002' },
  { url: QUEUE_URL, item: 'VF-002' },
  { url: '/log/defects?v=1', item: 'VF-001' },
];

const retirements = ['scope', 'adapter'] as const;
it.each(standaloneOwners.flatMap(owner => retirements.map(retirement => ({ ...owner, retirement }))))(
  'standalone vf host renews proof and retires the old selection ($url, $retirement)', async ({ url, item, retirement }) => {
  const adapter = mockAdapter();
  const read = adapter.menuQuery.bind(adapter);
  let release!: () => void;
  let held: Promise<void> | undefined;
  const query = vi.spyOn(adapter, 'menuQuery').mockImplementation(async (request, signal) => {
    const answer = await read(request, signal);
    if (request.endpoint === REVIEW && itemParam(request.params) === item) await held;
    return answer;
  });
  vi.spyOn(adapter, 'menuAction').mockResolvedValue({
    outcome: 'ok', data: {}, version: null, fieldErrors: [], replayed: false, correlationId: 'fixture',
  });
  const view = mount(url, adapter, undefined, <RefreshVf />);
  const { drawer } = await open(item);
  const editable = !!within(drawer).queryByRole('radio', { name: 'Confirm' });
  if (editable) writeDraft(drawer);
  const refreshButton = screen.getByRole('button', { name: 'Refresh VF fixture' });
  held = new Promise<void>(resolve => { release = resolve; });
  fireEvent.click(refreshButton);
  await waitFor(() => expect(query.mock.calls.filter(([request]) => request.endpoint === REVIEW && itemParam(request.params) === item)).toHaveLength(2));
  expect(screen.queryByRole('dialog', { name: item })).toBeNull();
  const heldDrawer = screen.getByRole('dialog');
  expect(within(heldDrawer).queryByRole('button', { name: 'Record decision' })).toBeNull();
  await act(async () => release());
  const restored = await screen.findByRole('dialog', { name: item });
  if (editable) expect(within(restored).getByLabelText(/Reason \(one line\)/)).toHaveValue(reason);

  held = new Promise<void>(resolve => { release = resolve; });
  fireEvent.click(refreshButton);
  await waitFor(() => expect(query.mock.calls.filter(([request]) => request.endpoint === REVIEW && itemParam(request.params) === item)).toHaveLength(3));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: item })).toBeNull());
  if (retirement === 'scope') {
    act(() => {
      window.history.replaceState(null, '', url + '&scopeId=MEM');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  } else {
    view.replaceAdapter(mockAdapter());
  }
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await act(async () => release());
  held = undefined;
  expect(screen.queryByRole('dialog')).toBeNull();
  const current = within((await open(item)).drawer);
  expect(current.getByRole('region', { name: 'Log validation evidence' })).toBeVisible();
  if (editable) expect(current.getByLabelText(/Reason \(one line\)/)).toHaveValue('');
}, 30_000);

it.each(standaloneOwners)('protected A entry rejects mismatched VF proof without legacy fallback ($url)', async ({ url, item }) => {
  const adapter = mockAdapter();
  const read = adapter.menuQuery.bind(adapter);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let mismatched = false;
  vi.spyOn(adapter, 'menuQuery').mockImplementation(async (request, signal) => {
    const answer = await read(request, signal);
    if (request.endpoint !== REVIEW || itemParam(request.params) !== item) return answer;
    const data = answer.data as { selected?: { itemId?: string; projectId?: string } } | null;
    if (data?.selected?.itemId !== item) return answer;
    await held;
    mismatched = true;
    return { ...answer, data: { ...data, selected: { ...data.selected, projectId: REQUEST } } };
  });
  mount(url, adapter);
  fireEvent.click(await screen.findByRole('link', { name: new RegExp(item) }));
  const drawer = await screen.findByRole('dialog');
  expect(drawer).not.toHaveAccessibleName(item);
  await act(async () => release());
  await waitFor(() => {
    expect(mismatched).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  expect(screen.queryByRole('region', { name: 'Log validation evidence' })).toBeNull();
}, 30_000);

it.each([
  { url: '/log/defects?v=1', item: 'VF-001' },
  { url: QUEUE_URL, item: 'VF-002' },
])('opens the same VF evidence and properties in place from $url', async ({ url, item }) => {
  const queue = mount(url);
  const { href, drawer } = await open(item);
  const evidence = (element: HTMLElement) => within(element).getByRole('region', { name: 'Log validation evidence' });
  expect(registry.matchRoute(window.location.pathname)?.menu.id).toBe(registry.matchRoute(new URL(url, window.location.origin).pathname)?.menu.id);
  const evidenceLocator = (element: HTMLElement) => within(evidence(element)).getByText(/artifact:/).textContent;
  const properties = (element: HTMLElement) => within(element).getByRole('heading', { name: 'Properties' }).closest('section')?.textContent;
  const locator = evidenceLocator(drawer);
  const queueProperties = properties(drawer);
  queue.unmount();

  mount(href);
  const roundDrawer = await screen.findByRole('dialog', { name: item });
  // The queue has the rule-result id and the Round can also name it from its loaded results.
  expect(evidenceLocator(roundDrawer)).toBe(locator);
  expect(properties(roundDrawer)?.replace(/ · attempt #\d+/, '')).toBe(queueProperties);
}, 30_000);

it.each([
  { url: '/log/defects?v=1', item: 'VF-001' },
  { url: QUEUE_URL, item: 'VF-002' },
])('uses a Korean rule result label without an identifier in $url', async ({ url, item }) => {
  localStorage.setItem('platform:lang', 'ko');
  mount(url);
  const { drawer } = await open(item);
  expect(drawer).not.toHaveTextContent(RULE);
  expect(within(drawer).getByRole('button', { name: '규칙 결과 열기' })).toHaveAttribute('title', RULE);
}, 30_000);

it('uses the English fallback rule result label in the queue', async () => {
  mount(QUEUE_URL);
  const { drawer } = await open();
  expect(within(drawer).getByRole('button', { name: 'Open rule result' })).toBeVisible();
}, 30_000);

it.each([
  { lang: 'ko', first: '규칙 결과 1 열기', second: '규칙 결과 2 열기' },
  { lang: 'en', first: 'Open rule result 1', second: 'Open rule result 2' },
])('distinguishes multiple fallback rule result links in $lang', async ({ lang, first, second }) => {
  localStorage.setItem('platform:lang', lang);
  const secondRule = '14470000-0000-4000-8000-000000000502';
  const adapter = mockAdapter();
  const read = adapter.menuQuery.bind(adapter);
  const query = vi.spyOn(adapter, 'menuQuery').mockImplementation(async (request, signal) => {
    const answer = await read(request, signal);
    if (request.endpoint !== REVIEW || itemParam(request.params) !== 'VF-002') return answer;
    const data = answer.data as { selected: object };
    return { ...answer, data: { ...data, selected: { ...data.selected, ruleResultIds: [RULE, secondRule] } } };
  });
  mount(QUEUE_URL, adapter);
  const { drawer } = await open();
  const controls = within(drawer);
  expect(controls.getByRole('button', { name: first })).toHaveAttribute('title', RULE);
  expect(controls.getByRole('button', { name: second })).toHaveAttribute('title', secondRule);
  expect(new Set(query.mock.calls.map(([request]) => request.endpoint))).toEqual(new Set([QUEUE, REVIEW]));
}, 30_000);

it('keeps a decision draft when the same queue item is reopened', async () => {
  mount(QUEUE_URL);
  const { drawer } = await open();
  writeDraft(drawer);
  close(drawer);
  const reopened = within((await open()).drawer);
  expect(reopened.getByRole('radio', { name: 'Confirm' })).toBeChecked();
  expect(reopened.getByLabelText(/Reason \(one line\)/)).toHaveValue(reason);
}, 30_000);

it('ends the draft generation when another item of the same attempt opens', async () => {
  mount(QUEUE_URL);
  const { drawer } = await open();
  writeDraft(drawer);
  close(drawer);
  close(await openDiscarding('VF-005'));
  expect(within((await open()).drawer).getByLabelText(/Reason \(one line\)/)).toHaveValue('');
}, 30_000);

it('keeps an unconfirmed decision across reopen and rechecks the same request', async () => {
  const adapter = mockAdapter();
  const unknown = { outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as const;
  const action = vi.spyOn(adapter, 'menuAction').mockImplementation(async () => ({ ...unknown, fieldErrors: [] }));
  mount(QUEUE_URL, adapter);
  const { drawer } = await open();
  writeDraft(drawer);
  save(drawer);
  await within(drawer).findByRole('button', { name: 'Re-check same request' });
  close(drawer);

  const reopened = within((await open()).drawer);
  const recheck = await reopened.findByRole('button', { name: 'Re-check same request' });
  expect(reopened.getByRole('button', { name: 'Record decision' })).toBeDisabled();
  expect(action).toHaveBeenCalledTimes(1);
  fireEvent.click(recheck);
  await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
  expect(action.mock.calls[1]?.[0]).toEqual(action.mock.calls[0]?.[0]);
}, 30_000);

it.each(['forbidden', 'ok'] as const)('ends the draft generation on a %s VF detail response with no body', async outcome => {
  const adapter = mockAdapter();
  const read = adapter.menuQuery.bind(adapter);
  let blocked = false;
  const query = vi.spyOn(adapter, 'menuQuery').mockImplementation(async (request, signal) => {
    const answer = await read(request, signal);
    return blocked && request.endpoint === REVIEW ? { ...answer, outcome, data: null } : answer;
  });
  mount(QUEUE_URL, adapter);
  const { drawer } = await open();
  writeDraft(drawer);
  close(drawer);
  blocked = true;
  fireEvent.click(screen.getByRole('link', { name: /VF-002/ }));
  await waitFor(() => expect(query.mock.calls.filter(([request]) => request.endpoint === REVIEW)).toHaveLength(2));
  await waitFor(() => expect(screen.getByRole('link', { name: /VF-002/ })).toHaveFocus());
  expect(screen.queryByRole('dialog', { name: 'VF-002' })).toBeNull();

  blocked = false;
  const reopened = within((await open()).drawer);
  expect(reopened.getByLabelText(/Reason \(one line\)/)).toHaveValue('');
}, 30_000);

it('re-reads the queue after saving without scanning for the next VF item', async () => {
  const adapter = mockAdapter();
  const query = vi.spyOn(adapter, 'menuQuery');
  vi.spyOn(adapter, 'menuAction').mockResolvedValue({
    outcome: 'ok', data: {}, version: null, fieldErrors: [], replayed: false, correlationId: 'test',
  });
  mount(QUEUE_URL, adapter);
  const { drawer } = await open();
  const queueReadCount = () => query.mock.calls.filter(([request]) => request.endpoint === QUEUE).length;
  const before = queueReadCount();
  writeDraft(drawer);
  save(drawer);

  await waitFor(() => expect(queueReadCount()).toBeGreaterThan(before));
  const itemReads = query.mock.calls.filter(([request]) => request.endpoint === REVIEW).map(([request]) => itemParam(request.params));
  expect(itemReads.length).toBeGreaterThan(1);
  expect(new Set(itemReads)).toEqual(new Set(['VF-002']));
  expect(drawer).not.toHaveTextContent(/next pending|checking for/i);
}, 30_000);

it('copies the Round item link and opens a rule in the Round by its rule key', async () => {
  const clipboard = vi.fn(async (_text: string) => undefined);
  vi.stubGlobal('isSecureContext', true);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } });
  mount(QUEUE_URL);
  try {
    const { drawer } = await open();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(clipboard).toHaveBeenCalledOnce());
    const copied = new URL(String(clipboard.mock.calls[0]?.[0]));
    expect(registry.matchRoute(copied.pathname)?.menu.id).toBe('log-model-project');
    expect(Object.fromEntries(copied.searchParams)).toMatchObject({ round: ROUND, stage: 'review', view: 'vf-review', request: REQUEST, attempt: ATTEMPT, vfItem: 'VF-002' });

    fireEvent.click(within(drawer).getByRole('button', { name: 'Open rule result' }));
    await waitFor(() => expect(registry.matchRoute(window.location.pathname)?.menu.id).toBe('log-model-project'));
    expect(Object.fromEntries(new URLSearchParams(window.location.search))).toMatchObject({ round: ROUND, stage: 'validate', view: 'verify', request: REQUEST, attempt: ATTEMPT, rule: RULE });
    expect(new URLSearchParams(window.location.search).has('vfItem')).toBe(false);
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
}, 30_000);

it('uses English for the full queue detail including frozen host badges', async () => {
  mount('/log/defects?v=1');
  const { drawer } = await open('VF-001');
  expect(within(drawer).getAllByText('Confirm').length).toBeGreaterThan(0);
  // The fixture's actor name and written reason remain in their original language.
  expect(drawer.textContent?.replaceAll('검토자 A', '').replace('두 이벤트의 순서가 명세와 다릅니다.', '')).not.toMatch(/[가-힣]/);
}, 30_000);

it.each([
  { actionName: 'itemDecide', list: QUEUE, url: '/log/start-board?v=1', first: 'VF-002', second: 'VF-005' },
  { actionName: 'itemDecide', list: QUEUE, url: QUEUE_URL, first: 'VF-002', second: 'VF-005' },
  { actionName: 'vfItemCreateIssue', list: QUEUE, url: QUEUE_URL, first: 'VF-002', second: 'VF-005' },
  { actionName: 'vfItemLinkIssue', list: QUEUE, url: QUEUE_URL, first: 'VF-002', second: 'VF-005' },
  { actionName: 'vfItemLinkIssue', list: DEFECTS, url: '/log/defects?v=1', first: 'VF-001', second: 'VF-007' },
])(
  'refreshes $list when $actionName answers after another item opens ($url)',
  async ({ actionName, list, url, first, second }) => {
    const adapter = mockAdapter();
    const query = vi.spyOn(adapter, 'menuQuery');
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const action = vi.spyOn(adapter, 'menuAction').mockImplementation(async () => {
      await pending;
      return { outcome: 'ok', data: {}, version: null, fieldErrors: [], replayed: false, correlationId: 'test' };
    });
    mount(url, adapter);
    const { drawer } = await open(first);
    if (actionName === 'itemDecide') {
      writeDraft(drawer);
      save(drawer);
    } else {
      const controls = within(drawer);
      fireEvent.click(controls.getByRole('button', { name: 'Discuss as a human-reported item' }));
      const create = actionName === 'vfItemCreateIssue';
      fireEvent.change(controls.getByLabelText(create ? /New item title/ : /Existing item number/), {
        target: { value: create ? 'A human-reported item' : ISSUE },
      });
      fireEvent.click(controls.getByRole('button', { name: create ? 'Create and link' : 'Link' }));
    }
    expect(action).toHaveBeenCalledWith(expect.objectContaining({ action: `logLifecycle.${actionName}` }));
    close(drawer);
    const next = actionName === 'itemDecide' ? await openDiscarding(second) : (await open(second)).drawer;
    const listReads = () => query.mock.calls.filter(([request]) => request.endpoint === list).length;
    const before = listReads();

    await act(async () => release());
    await waitFor(() => expect(listReads()).toBe(before + 1));
    expect(next).toBeVisible();
    close(next);
    const reopened = within((await open(first)).drawer);
    if (actionName === 'itemDecide') {
      expect(reopened.getByLabelText(/Reason \(one line\)/)).toHaveValue('');
    } else {
      expect(reopened.getByRole('button', { name: 'Discuss as a human-reported item' })).toHaveAttribute('aria-expanded', 'false');
    }
  }, 30_000,
);

it.each([
  { url: '/log/start-board?v=1', list: QUEUE, first: 'VF-002', originTable: 'vf-my-queue', second: 'VF-005' },
  { url: QUEUE_URL, list: QUEUE, first: 'VF-002', originTable: 'vf-my-queue', second: 'VF-005' },
  { url: '/log/defects?v=1', list: DEFECTS, first: 'VF-004', originTable: 'vf-defects-reconfirm', second: 'VF-007' },
])('opens the chosen row and refreshes $list when the decision is saved while the question is unanswered ($url)', async ({ url, list, first, originTable, second }) => {
  const adapter = mockAdapter();
  const query = vi.spyOn(adapter, 'menuQuery');
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const action = vi.spyOn(adapter, 'menuAction').mockImplementation(async () => {
    await pending;
    return { outcome: 'ok', data: {}, version: null, fieldErrors: [], replayed: false, correlationId: 'test' };
  });
  mount(url, adapter);
  await screen.findAllByRole('link', { name: new RegExp(first) });
  const origin = screen.queryByTestId(originTable);
  fireEvent.click((origin ? within(origin) : screen).getByRole('link', { name: new RegExp(first) }));
  const drawer = await screen.findByRole('dialog', { name: first });
  const change = within(drawer).queryByRole('button', { name: 'Change decision' });
  if (change) fireEvent.click(change);
  writeDraft(drawer);
  save(drawer);
  expect(action).toHaveBeenCalledWith(expect.objectContaining({ action: 'logLifecycle.itemDecide' }));
  pressHeldRow(second);
  expect(question()).toBeVisible();
  const listReads = () => query.mock.calls.filter(([request]) => request.endpoint === list).length;
  const before = listReads();

  await act(async () => release());
  expect(await screen.findByRole('dialog', { name: second })).toBeVisible();
  expect(question()).toBeNull();
  expect(screen.queryByRole('dialog', { name: first })).toBeNull();
  await waitFor(() => expect(listReads()).toBe(before + 1));
}, 30_000);

it.each([
  { url: QUEUE_URL, list: QUEUE, first: 'VF-002', originTable: 'vf-my-queue', second: 'VF-005', table: 'vf-my-queue', denial: /You do not have permission to decide log validation items/ },
  { url: '/log/defects?v=1', list: DEFECTS, first: 'VF-004', originTable: 'vf-defects-reconfirm', second: 'VF-007', table: 'vf-defects-table', denial: /You do not have access to this scope/ },
])('withdraws $list after an older drawer’s decision is refused', async ({ url, list, first, originTable, second, table, denial }) => {
  const adapter = mockAdapter();
  const read = adapter.menuQuery.bind(adapter);
  let refused = false;
  vi.spyOn(adapter, 'menuQuery').mockImplementation(async (request, signal) => {
    if (refused && request.endpoint === list) {
      return { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'denied' };
    }
    return read(request, signal);
  });
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const action = vi.spyOn(adapter, 'menuAction').mockImplementation(async () => {
    await pending;
    return { outcome: 'forbidden', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' };
  });
  mount(url, adapter);
  const origin = within(await screen.findByTestId(originTable));
  fireEvent.click(await origin.findByRole('link', { name: `Open log validation item ${first}` }));
  const drawer = await screen.findByRole('dialog', { name: first });
  const change = within(drawer).queryByRole('button', { name: 'Change decision' });
  if (change) fireEvent.click(change);
  writeDraft(drawer);
  save(drawer);
  expect(action).toHaveBeenCalledWith(expect.objectContaining({ action: 'logLifecycle.itemDecide' }));
  await openDiscarding(second);
  expect(screen.getByTestId(table)).toBeVisible();

  await act(async () => { refused = true; release(); });
  expect((await screen.findAllByText(denial))[0]).toBeVisible();
  expect(screen.queryByTestId(table)).toBeNull();
  expect(screen.queryByTestId('vf-defects-reconfirm')).toBeNull();
  expect(screen.queryByRole('link', { name: new RegExp(`Open log validation item (${first}|${second})`) })).toBeNull();
  expect(await screen.findByRole('dialog', { name: second })).toBeVisible();
}, 30_000);

async function startProjectRecheck(outcome: 'ok' | 'forbidden', projectFixture?: (workspace: RoundWorkspace) => RoundWorkspace) {
  const adapter = mockAdapter();
  const read = adapter.menuQuery.bind(adapter);
  let releaseDecision!: () => void;
  const decisionReply = new Promise<void>(resolve => { releaseDecision = resolve; });
  let releaseWorkspace!: () => void;
  const workspaceReply = new Promise<void>(resolve => { releaseWorkspace = resolve; });
  const rechecking = vi.fn();
  let refused = false;
  vi.spyOn(adapter, 'menuQuery').mockImplementation(async (request, signal) => {
    if (refused && request.endpoint === WORKSPACE) {
      rechecking();
      await workspaceReply;
      if (outcome === 'forbidden') return { outcome, data: null, assessments: [], trust: null, correlationId: 'denied' };
    }
    const answer = await read(request, signal);
    return projectFixture && request.endpoint === WORKSPACE && answer.outcome === 'ok' && answer.data
      ? { ...answer, data: projectFixture(answer.data as RoundWorkspace) }
      : answer;
  });
  const action = vi.spyOn(adapter, 'menuAction').mockImplementation(async () => {
    await decisionReply;
    refused = true;
    return { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['verdictRevision'], code: 'binding_stale' }], replayed: false, correlationId: 'test' };
  });
  mount(`/log/models/${PROJECT}?v=1&round=${ROUND}&stage=review&view=vf-review&request=${REQUEST}&attempt=${ATTEMPT}&vfItem=VF-002`, adapter);
  const item = await screen.findByRole('dialog', { name: 'VF-002' });
  writeDraft(item);
  save(item);
  expect(action).toHaveBeenCalledWith(expect.objectContaining({ action: 'logLifecycle.itemDecide' }));
  close(item);
  return {
    action,
    async start() {
      expect(rechecking).not.toHaveBeenCalled();
      await act(async () => { releaseDecision(); });
      await waitFor(() => expect(rechecking).toHaveBeenCalled());
    },
    async answer() { await act(async () => { releaseWorkspace(); }); },
  };
}

it.each([
  { outcome: 'ok', behavior: 'keeps the management draft across' },
  { outcome: 'forbidden', behavior: 'discards the management draft after' },
] as const)('$behavior a $outcome project recheck after a refused decision', async ({ outcome }) => {
  const recheck = await startProjectRecheck(outcome);
  fireEvent.click(await screen.findByRole('button', { name: 'Manage project' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Update project' }));
  const date = () => within(screen.getByRole('dialog', { name: 'Update project' })).getByLabelText<HTMLInputElement>('Target date');
  const edited = '2027-03-20';
  fireEvent.change(date(), { target: { value: edited } });
  expect(date()).toHaveValue(edited);

  await recheck.start();
  expect(date()).toHaveValue(edited);
  expect(date()).toBeDisabled();
  fireEvent.submit(date().form!);
  expect(recheck.action).toHaveBeenCalledTimes(1);

  await recheck.answer();
  if (outcome === 'ok') {
    await waitFor(() => expect(date()).toBeEnabled());
    expect(date()).toHaveValue(edited);
  } else {
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(/You do not have access to this scope/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Manage project' })).toBeNull();
  }
}, 30_000);

it('sends the draft read version after a concurrent project update so the other manager’s owner survives', async () => {
  const adapter = mockAdapter();
  const read = adapter.menuQuery.bind(adapter);
  const PROJECT_DETAIL = 'logLifecycle.projectDetail';
  const initialOwner = { id: 'owner-1', displayName: 'Initial Owner' };
  const otherOwner = { id: 'owner-2', displayName: 'Other Manager' };
  const serverProject = {
    stage: 'registered',
    openRound: null,
    nextStages: ['kickoff', 'cancelled'],
    owner: { ...initialOwner },
    targetDate: '2026-11-20',
    version: '1',
  };
  let releaseKickoff!: () => void;
  const kickoffReply = new Promise<void>(resolve => { releaseKickoff = resolve; });
  let releaseWorkspace!: () => void;
  const workspaceReply = new Promise<void>(resolve => { releaseWorkspace = resolve; });
  let releaseDetail!: () => void;
  const detailReply = new Promise<void>(resolve => { releaseDetail = resolve; });
  let holdReads = false;
  const workspaceRechecking = vi.fn();
  const detailRechecking = vi.fn();

  vi.spyOn(adapter, 'menuQuery').mockImplementation(async (request, signal) => {
    if (holdReads && request.endpoint === WORKSPACE) {
      workspaceRechecking();
      await workspaceReply;
    }
    if (holdReads && request.endpoint === PROJECT_DETAIL) {
      detailRechecking();
      await detailReply;
    }
    const answer = await read(request, signal);
    if (answer.outcome !== 'ok' || !answer.data) return answer;
    if (request.endpoint === WORKSPACE) {
      const workspace = answer.data as RoundWorkspace;
      return {
        ...answer,
        data: {
          ...workspace,
          project: {
            ...workspace.project,
            stage: serverProject.stage,
            openRound: serverProject.openRound,
            owner: { ...serverProject.owner },
            targetDate: serverProject.targetDate,
            version: serverProject.version,
          },
          rounds: [],
        },
      };
    }
    if (request.endpoint === PROJECT_DETAIL) {
      const detail = answer.data as Record<string, unknown>;
      return {
        ...answer,
        data: {
          ...detail,
          stage: serverProject.stage,
          openRound: serverProject.openRound,
          nextStages: serverProject.nextStages,
          owner: { ...serverProject.owner },
          targetDate: serverProject.targetDate,
          version: serverProject.version,
        },
      };
    }
    return answer;
  });

  const action = vi.spyOn(adapter, 'menuAction').mockImplementation(async request => {
    if (request.action === 'logLifecycle.projectSetStage') {
      await kickoffReply;
      holdReads = true;
      return { outcome: 'conflict', data: null, version: serverProject.version, fieldErrors: [], replayed: false, correlationId: 'kickoff-conflict' };
    }
    if (request.action === 'logLifecycle.projectUpdate') {
      if (request.expectedVersion !== serverProject.version) {
        return { outcome: 'conflict', data: null, version: serverProject.version, fieldErrors: [], replayed: false, correlationId: 'update-conflict' };
      }
      const input = request.input as { ownerActorId?: string; targetDate?: string | null };
      if (input.ownerActorId) serverProject.owner = { id: input.ownerActorId, displayName: input.ownerActorId };
      if ('targetDate' in input) serverProject.targetDate = input.targetDate ?? '';
      serverProject.version = String(Number(serverProject.version) + 1);
      return { outcome: 'ok', data: { projectId: PROJECT, version: serverProject.version }, version: serverProject.version, fieldErrors: [], replayed: false, correlationId: 'update-ok' };
    }
    throw new Error(`Unexpected action ${request.action}`);
  });

  mount(`/log/models/${PROJECT}?v=1`, adapter);
  fireEvent.click(await screen.findByRole('button', { name: 'Start kickoff' }));
  expect(action).toHaveBeenCalledWith(expect.objectContaining({ action: 'logLifecycle.projectSetStage', expectedVersion: '1' }));

  fireEvent.click(screen.getByRole('button', { name: 'Manage project' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Update project' }));
  const dialog = () => screen.getByRole('dialog', { name: 'Update project' });
  const date = () => within(dialog()).getByLabelText<HTMLInputElement>('Target date');
  const owner = () => within(dialog()).getByLabelText<HTMLInputElement>(/Owner Actor ID/);
  const edited = '2027-03-20';
  expect(owner()).toHaveValue(initialOwner.id);
  fireEvent.change(date(), { target: { value: edited } });
  expect(date()).toHaveValue(edited);

  serverProject.owner = { ...otherOwner };
  serverProject.version = '2';

  await act(async () => { releaseKickoff(); });
  await waitFor(() => {
    expect(workspaceRechecking).toHaveBeenCalled();
    expect(detailRechecking).toHaveBeenCalled();
  });
  expect(date()).toBeDisabled();
  expect(date()).toHaveValue(edited);

  holdReads = false;
  await act(async () => {
    releaseWorkspace();
    releaseDetail();
  });
  await waitFor(() => expect(date()).toBeEnabled());
  expect(date()).toHaveValue(edited);
  expect(owner()).toHaveValue(initialOwner.id);

  fireEvent.submit(date().form!);
  await waitFor(() => expect(action).toHaveBeenCalledWith(expect.objectContaining({ action: 'logLifecycle.projectUpdate' })));
  const updateCalls = () => action.mock.calls.filter(([request]) => request.action === 'logLifecycle.projectUpdate');
  expect(updateCalls()[0]?.[0]).toMatchObject({ action: 'logLifecycle.projectUpdate', expectedVersion: '1' });
  expect(await within(dialog()).findByText(/Another change was saved first/)).toBeVisible();
  expect(date()).toHaveValue(edited);
  expect(serverProject.owner.id).toBe(otherOwner.id);

  await waitFor(() => expect(within(dialog()).getByRole('button', { name: 'Close' })).toBeEnabled());
  fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }));
  discardAsked();
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Update project' })).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Manage project' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Update project' }));
  expect(owner()).toHaveValue(otherOwner.id);
  fireEvent.change(date(), { target: { value: edited } });
  fireEvent.submit(date().form!);
  await waitFor(() => expect(updateCalls()).toHaveLength(2));
  expect(updateCalls()[1]?.[0]).toMatchObject({ action: 'logLifecycle.projectUpdate', expectedVersion: '2' });
  expect(serverProject.owner.id).toBe(otherOwner.id);
}, 30_000);

it('keeps the material deletion reason across an authorized project recheck', async () => {
  setRole('admin');
  const name = 'test-material.txt';
  const recheck = await startProjectRecheck('ok', workspace => ({ ...workspace, materials: { rows: [{
    id: ISSUE, name, sizeBytes: 12, mimeType: 'text/plain', uploadedByActorId: 'admin', linkedAt: '2026-12-01T00:00:00Z',
  }] } }));
  fireEvent.click(await screen.findByRole('button', { name: 'Equipment materials (1)' }));
  const title = `Delete ${name}`;
  fireEvent.click(screen.getByRole('button', { name: title }));
  const dialog = await screen.findByRole('dialog', { name: title });
  fireEvent.change(within(dialog).getByRole('textbox', { name: /Reason/ }), { target: { value: 'Superseded material' } });

  await recheck.start();
  expect(screen.queryByRole('dialog', { name: title })).toBeNull();
  await recheck.answer();
  const restored = await screen.findByRole('dialog', { name: title });
  expect(within(restored).getByRole('textbox', { name: /Reason/ })).toHaveValue('Superseded material');
}, 30_000);

it('restores selected log evidence after an authorized project recheck', async () => {
  const name = 'test-archive.log';
  const recheck = await startProjectRecheck('ok', workspace => ({ ...workspace, rounds: workspace.rounds.map(round => ({
    ...round, roundLogFiles: { ...round.roundLogFiles, rows: [{
      seq: 1, fileRef: `${ISSUE}#${name}`, entryName: name, attachmentId: ISSUE, contentSha256: 'a'.repeat(64),
      lineCount: 2, byteCount: 12, result: 'fail', deleted: false, change: null, firstFailure: { line: 2, ruleId: RULE },
    }] },
  })) }));
  fireEvent.click(await screen.findByRole('button', { name: 'Logs' }));
  fireEvent.click(await screen.findByRole('button', { name }));
  const evidence = { name: 'Failure evidence' };
  expect(await screen.findByRole('dialog', evidence)).toBeVisible();

  await recheck.start();
  expect(screen.queryByRole('dialog', evidence)).toBeNull();
  await recheck.answer();
  expect(await screen.findByRole('dialog', evidence)).toBeVisible();
}, 30_000);

it('keeps the conflict draft when the refreshed queue detail no longer contains the item', async () => {
  const adapter = mockAdapter();
  const read = adapter.menuQuery.bind(adapter);
  let refused = false;
  vi.spyOn(adapter, 'menuQuery').mockImplementation(async (request, signal) => {
    const answer = await read(request, signal);
    if (!refused || request.endpoint !== REVIEW) return answer;
    return { ...answer, data: { ...(answer.data as Record<string, unknown>), rows: [], selected: null } };
  });
  vi.spyOn(adapter, 'menuAction').mockImplementation(async () => {
    refused = true;
    return { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['verdictRevision'], code: 'binding_stale' }], replayed: false, correlationId: 'test' };
  });
  mount(QUEUE_URL, adapter);
  const { drawer } = await open();
  writeDraft(drawer);
  save(drawer);

  const detail = within(drawer);
  expect(await detail.findByText(/Item evidence changed/)).toBeVisible();
  expect(detail.getByText(new RegExp(reason))).toBeVisible();
  expect(detail.queryByRole('region', { name: 'Log validation evidence' })).toBeNull();
}, 30_000);

it('copies the Round item link with the deployment base path', async () => {
  const clipboard = vi.fn(async (_text: string) => undefined);
  vi.stubGlobal('isSecureContext', true);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } });
  mount(QUEUE_URL, mockAdapter(), '/preview/');
  try {
    const { href, drawer } = await open();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(clipboard).toHaveBeenCalledOnce());
    const copied = new URL(String(clipboard.mock.calls[0]?.[0]));
    expect(copied.pathname).toBe(new URL(href).pathname);
    expect(copied.pathname).toMatch(/^\/preview\//);
    expect(Object.fromEntries(copied.searchParams)).toMatchObject({ round: ROUND, stage: 'review', view: 'vf-review', request: REQUEST, attempt: ATTEMPT, vfItem: 'VF-002' });
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
}, 30_000);

it('constrains the fallback rule link and exposes the complete identifier', async () => {
  const queue = mount(QUEUE_URL);
  const { href, drawer } = await open();
  const rule = within(drawer).getByRole('button', { name: 'Open rule result' });
  // jsdom cannot measure overflow. Pin the button's width constraint and intrinsic text wrapping.
  expect(rule).toHaveClass('max-w-full', '[overflow-wrap:anywhere]');
  expect(rule).toHaveAttribute('title', RULE);

  queue.unmount();
  mount(href);
  const round = await screen.findByRole('dialog', { name: 'VF-002' });
  expect(await within(round).findByRole('button', { name: 'TIME-001 · 이벤트 순서와 해석 형식 일치' })).toBeVisible();
}, 30_000);

it('opens the linked human-reported item in the Round with the queue as its return target', async () => {
  const adapter = mockAdapter();
  const read = adapter.menuQuery.bind(adapter);
  vi.spyOn(adapter, 'menuQuery').mockImplementation(async (request, signal) => {
    const answer = await read(request, signal);
    if (request.endpoint !== REVIEW || itemParam(request.params) !== 'VF-002') return answer;
    const data = answer.data as { selected: object };
    return { ...answer, data: { ...data, selected: { ...data.selected, issueLink: 'visible', validationIssueId: ISSUE } } };
  });
  const queue = mount(QUEUE_URL, adapter);
  const { drawer } = await open();
  fireEvent.click(within(drawer).getByRole('button', { name: 'Open linked item' }));

  const issueDrawer = await screen.findByRole('dialog', { name: /종료 이벤트 순서 확인 필요/ });
  expect(issueDrawer).toBeVisible();
  expect(registry.matchRoute(window.location.pathname)?.menu.id).toBe('log-model-project');
  const params = new URLSearchParams(window.location.search);
  expect(Object.fromEntries(params)).toMatchObject({ round: ROUND, stage: 'validate', view: 'verify', request: REQUEST, attempt: ATTEMPT, issue: ISSUE });
  expect(params.has('vfItem')).toBe(false);
  const back = screen.getByRole<HTMLAnchorElement>('link', { name: /Back to Review queue/i });
  expect(back.href).toBe(new URL(params.get('returnTo')!, window.location.origin).href);
  expect(registry.matchRoute(new URL(back.href).pathname)?.menu.id).toBe('log-my-queue');

  const clipboard = vi.fn(async (_text: string) => undefined);
  vi.stubGlobal('isSecureContext', true);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } });
  try {
    fireEvent.click(within(issueDrawer).getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(clipboard).toHaveBeenCalledOnce());
    const copied = new URL(clipboard.mock.calls[0]![0]);
    expect(copied.pathname).toBe(window.location.pathname);
    expect(Object.fromEntries(copied.searchParams)).toMatchObject({ round: ROUND, stage: 'validate', view: 'verify', request: REQUEST, attempt: ATTEMPT, issue: ISSUE });
    expect(copied.searchParams.has('returnTo')).toBe(false);

    fireEvent.click(back);
    await waitFor(() => expect(registry.matchRoute(window.location.pathname)?.menu.id).toBe('log-my-queue'));
    queue.unmount();
    mount(copied.href);
    expect(await screen.findByRole('dialog', { name: /종료 이벤트 순서 확인 필요/ })).toBeVisible();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
}, 30_000);

it.each([
  { url: '/log/defects?v=1', item: 'VF-001', table: 'vf-defects-table' },
  { url: '/log/defects?v=1', item: 'VF-004', table: 'vf-defects-reconfirm' },
  { url: QUEUE_URL, item: 'VF-002', table: 'vf-my-queue' },
])('highlights $item in $table and clears it on close', async ({ url, item, table }) => {
  mount(url);
  const queueTable = within(await screen.findByTestId(table));
  const link = await queueTable.findByRole('link', { name: new RegExp(item) });
  const row = () => queueTable.getByRole('link', { name: new RegExp(item) }).closest('[role="row"]');
  fireEvent.click(link);
  const drawer = await screen.findByRole('dialog', { name: item });
  expect(row()).toHaveAttribute('aria-current', 'true');
  close(drawer);
  expect(row()).not.toHaveAttribute('aria-current');
}, 30_000);

it.each([
  { url: '/log/defects?v=1', item: 'VF-001' },
  { url: QUEUE_URL, item: 'VF-002' },
])('clears the drawer and active row when only Scope changes on $url', async ({ url, item }) => {
  const { container } = mount(url);
  await open(item);
  const itemLink = () => screen.getByRole('link', { name: `Open log validation item ${item}` });
  const row = itemLink().closest('[role="row"]');
  expect(row).toHaveAttribute('aria-current', 'true');

  act(() => {
    window.history.replaceState(null, '', `${url}&scopeId=MEM`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });

  await waitFor(() => {
    expect(screen.queryByRole('dialog', { name: item })).toBeNull();
    expect(itemLink().closest('[role="row"]')).toBe(row);
    expect(container.querySelector('[role="row"][aria-current]')).toBeNull();
  });
}, 30_000);

it.each(['current', 'previous'] as const)('resolves an unnamed %s Round decision actor in properties and activity', async decisionKind => {
  const adapter = mockAdapter();
  const read = adapter.menuQuery.bind(adapter);
  const actor = { id: 'decision-reviewer', displayName: '' };
  vi.spyOn(adapter, 'lookupPeople').mockResolvedValue([{ userId: actor.id, displayName: 'Directory Reviewer', affiliation: '' }]);
  vi.spyOn(adapter, 'menuQuery').mockImplementation(async (request, signal) => {
    const answer = await read(request, signal);
    if (request.endpoint !== REVIEW || itemParam(request.params) !== 'VF-001') return answer;
    const { selected } = answer.data as { selected: { currentDecision: object; decisions: object[] } };
    const decision = { ...selected.currentDecision, actor };
    return { ...answer, data: { ...(answer.data as Record<string, unknown>), selected: {
      ...selected,
      currentDecision: decisionKind === 'current' ? decision : null,
      previousDecision: decisionKind === 'previous' ? decision : null,
      decisions: selected.decisions.map(decision => ({ ...decision, actor })),
    } } };
  });
  const queue = mount('/log/defects?v=1', adapter);
  const { href } = await screen.findByRole<HTMLAnchorElement>('link', { name: /VF-001/ });
  queue.unmount();
  mount(href, adapter);
  const drawer = await screen.findByRole('dialog', { name: 'VF-001' });
  const regions = within(drawer);
  await waitFor(() => expect(regions.getAllByText('Directory Reviewer')).toHaveLength(2));
}, 30_000);
