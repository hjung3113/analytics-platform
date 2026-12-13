// @vitest-environment jsdom
import { Suspense } from 'react';
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { encodeFilterParams, menuPermission, type Permission, type SavedViewStore } from '@ap/contracts';
import { I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { AppShell } from '@ap/shell';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { resetCatalog } from '@ap/menu-log-knowledge/mock';
import { PROJECT_ID, ROUND_ID, resetLifecycle } from '@ap/menu-log-models/mock';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { createAssembly, MOCK_ACTIONS, MOCK_ENDPOINTS } from '../mock-assembly';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { stubCompactTableGeometry } from '../../__tests__/dev/test-support';

function Route({ shell = false }: { shell?: boolean }) {
  const { route } = usePlatform();
  const Page = route?.menu.component;
  const { ref } = useDetailPanelSlotHost();
  return <><Suspense fallback={null}>{Page && route && <Page params={route.params} />}</Suspense>{!shell && <aside ref={ref} />}</>;
}

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 12000 });

const adapter = createMockAdapter({ registry, permissions: registry.permissions, equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, actions: MOCK_ACTIONS, latency: 0 });
const catalogRoute = '/log-dev/log-knowledge-catalog';
const linkedCreate = `${catalogRoute}?v=1&tab=model&focus=new-project-model`;
const modelName = 'Synthetic continuation model';
const query = (endpoint: string, params: Record<string, unknown>) => adapter.menuQuery({ endpoint, params, context: {} });
let previousRole: ReturnType<typeof getRole>;
let savedViews: SavedViewStore;
let restoreGeometry: () => void;

beforeAll(async () => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  const assembly = await createAssembly({ registry });
  if (!('adapter' in assembly) || !assembly.savedViews) throw new Error('Mock people directory is unavailable');
  savedViews = assembly.savedViews;
});

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  restoreGeometry = stubCompactTableGeometry(1200);
  previousRole = getRole();
  setRole('admin');
});
afterEach(() => {
  cleanup();
  restoreGeometry();
  vi.unstubAllGlobals();
  localStorage.clear();
  resetLifecycle();
  resetCatalog();
  setRole(previousRole);
  window.history.replaceState(null, '', '/');
});

function open(path: string, permissions?: Permission[], { shell = false } = {}) {
  window.history.replaceState(null, '', path);
  const session = adapter.session();
  const overridden = { ...session, user: { ...session.user, permissions: ['platform:view' as const, ...(permissions ?? [])] } };
  render(<I18nProvider><PlatformProvider adapter={permissions ? { ...adapter, session: () => overridden } : adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES} savedViews={savedViews}>
    {shell ? <AppShell><Route shell /></AppShell> : <DetailPanelSlotProvider><Route /></DetailPanelSlotProvider>}
  </PlatformProvider></I18nProvider>);
}

async function saveModel() {
  fireEvent.click(await screen.findByRole('combobox', { name: /설비사/ }));
  fireEvent.click(await screen.findByRole('option', { name: 'Alpha Semicap' }));
  fireEvent.change(screen.getByLabelText(/^코드/), { target: { value: 'SYNTH-CONTINUE' } });
  fireEvent.change(screen.getByLabelText(/^이름/), { target: { value: modelName } });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
}

it('opens the project wizard for the model just saved by the catalog drawer', async () => {
  open(linkedCreate);
  expect(await screen.findByRole('heading', { name: '모델 등록' })).toBeVisible();
  await saveModel();
  expect(await screen.findByRole('heading', { name: '개발 건 등록' })).toBeVisible();
  expect(await screen.findByText(/SYNTH-CONTINUE/)).toBeVisible();
  expect(window.location.pathname).toBe('/log-dev/log-models');
  const modelId = new URLSearchParams(window.location.search).get('register');
  fireEvent.click(screen.getByRole('button', { name: '다음' }));
  fireEvent.click(await screen.findByRole('button', { name: '로그 없이 등록' }));
  fireEvent.click(await screen.findByRole('button', { name: '등록' }));
  await waitFor(() => expect(window.location.pathname).toMatch(/^[/]log-dev[/]log-model-project[/]/));
  const projectId = window.location.pathname.split('/').at(-1);
  const read = await query('logLifecycle.models', { filters: [{ id: 'id', op: 'in', value: [modelId] }] });
  expect(read.data).toMatchObject({ rows: [{ id: modelId, project: { projectId } }] });
});

it('clears the continuation on tab change and leaves an ordinary save in the catalog', async () => {
  open(linkedCreate);
  expect(await screen.findByRole('heading', { name: '모델 등록' })).toBeVisible();
  for (const name of [/설비사/, /모델/]) {
    const tab = screen.getByRole('tab', { name });
    fireEvent.mouseDown(tab, { button: 0 });
    await waitFor(() => expect(tab).toHaveAttribute('aria-selected', 'true'));
    expect(new URLSearchParams(window.location.search).has('focus')).toBe(false);
  }
  fireEvent.click(screen.getByRole('button', { name: '모델 등록' }));
  await saveModel();
  expect(await screen.findByRole('heading', { name: modelName })).toBeVisible();
  expect(window.location.pathname).toBe(catalogRoute);
});

it('reads a catalog-created model in hierarchy and starts its project through lifecycle', async () => {
  const write = (action: string, input: Record<string, unknown>) => adapter.menuAction({ action, input, context: {}, idempotencyKey: crypto.randomUUID() });
  const saved = await write('logKnowledge.modelCreate', {
    code: 'SYNTH-IDENTITY', name: modelName, vendorId: '00000001-0000-4000-8000-000000000001', processIds: [],
  });
  expect(saved.outcome).toBe('ok');
  const { id } = saved.data as { id: string };
  const started = await write('logLifecycle.projectCreate', { modelId: id, kind: 'new', ownerActorId: 'admin' });
  expect(started.outcome).toBe('ok');
  const { projectId } = started.data as { projectId: string };
  const read = await query('logLifecycle.models', { filters: [{ id: 'id', op: 'in', value: [id] }] });
  expect(read.data).toMatchObject({ rows: [{ id, project: { projectId, stage: 'registered' } }] });
  const hierarchy = await query('logLifecycle.hierarchy', { op: 'search', query: modelName });
  expect(hierarchy.data).toMatchObject({ nodes: [expect.objectContaining({ target: { menuId: 'log-model-project', params: { projectId }, page: expect.any(Object) } })] });
});

it.each([false, true])('filters the selected project with includeClosedProjects=%s', async includeClosedProjects => {
  const filters = async (op: string, value?: string[]) => {
    const read = await query('logLifecycle.models', { ...(includeClosedProjects && { includeClosedProjects }), filters: [{ id: 'stage', op, value }] });
    expect(read.outcome).toBe('ok');
    return (read.data as { rows: { code: string; project: { stage: string; projectId: string } | null }[] }).rows;
  };
  const closed = { code: 'CMP-120', project: expect.objectContaining({ stage: 'cancelled' }) };
  const present = await filters('isNotEmpty');
  expect(present).toContainEqual(expect.objectContaining({ code: 'ETCH-300', project: expect.objectContaining({ projectId: PROJECT_ID }) }));
  expect(present.some(row => row.code === closed.code)).toBe(includeClosedProjects);
  const absent = await filters('isEmpty');
  expect(absent).toContainEqual(expect.objectContaining({ code: 'CLEAN-90', project: null }));
  expect(absent.some(row => row.code === closed.code)).toBe(!includeClosedProjects);
  expect(await filters('in', ['cancelled'])).toEqual(includeClosedProjects ? [expect.objectContaining(closed)] : []);
  expect(await filters('notIn', ['registered', 'kickoff', 'alpha', 'beta', 'completed'])).toEqual(includeClosedProjects ? [expect.objectContaining(closed)] : []);
});

it('keeps a linked draft on Stay and starts a clean ordinary Add on Discard', async () => {
  open(linkedCreate, undefined, { shell: true });
  const code = await screen.findByLabelText(/^코드/);
  fireEvent.change(code, { target: { value: 'ABANDONED' } });
  const add = screen.getByRole('button', { name: '모델 등록' });
  const prompt = async () => {
    fireEvent.click(add);
    return within(await screen.findByRole('alertdialog', { name: '저장하지 않은 변경이 있습니다' }));
  };
  fireEvent.click((await prompt()).getByRole('button', { name: '머무르기' }));
  expect(code).toHaveValue('ABANDONED');
  expect(window.location.search).toContain('focus=new-project-model');
  fireEvent.click((await prompt()).getByRole('button', { name: '변경 버리고 이동' }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('focus')).toBe('new'));
  expect(screen.getByLabelText(/^코드/)).toHaveValue('');
});

it.each(['exit', 'reload'])('consumes linked creation when choosing Import and then %s', async next => {
  open(linkedCreate, undefined, { shell: true });
  fireEvent.change(await screen.findByLabelText(/^코드/), { target: { value: 'ABANDONED' } });
  fireEvent.click(screen.getByRole('button', { name: '가져오기' }));
  fireEvent.click(await screen.findByRole('button', { name: '가져오기로 이동' }));
  await screen.findByRole('list', { name: '가져오기 단계' });
  if (next === 'exit') fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
  else { const address = window.location.href; cleanup(); open(address); }
  await screen.findByRole('button', { name: '모델 등록' });
  expect(screen.queryByRole('heading', { name: '모델 등록' })).toBeNull();
  expect(new URLSearchParams(window.location.search).has('focus')).toBe(false);
});

it('announces a denied continuation, reloads the saved model and returns Back to the prior page', async () => {
  window.history.replaceState(null, '', `${catalogRoute}?v=1&tab=vendor`);
  window.history.pushState(null, '', linkedCreate);
  const rights = [menuPermission('knowledge:catalog-manage')];
  open(linkedCreate, rights, { shell: true });
  await saveModel();
  await screen.findByRole('heading', { name: modelName });
  expect(await screen.findByText('개발 건 등록 권한이 없습니다.')).toBeVisible();
  cleanup();
  open(window.location.href, rights);
  await screen.findByRole('heading', { name: modelName });
  window.history.back();
  await waitFor(() => expect(screen.getByRole('tab', { name: /설비사/ })).toHaveAttribute('aria-selected', 'true'));
  expect(new URLSearchParams(window.location.search).has('focus')).toBe(false);
});

const searchLabel = '모델 코드 또는 이름';

it.each([false, true])('opens the Round view the viewer can use (can decide Gate: %s)', async canGate => {
  const gateRight = menuPermission('lifecycle:gate-decide');
  open('/log-dev/log-start-board?v=1', canGate ? [gateRight] : []);
  const row = within(await screen.findByRole('row', { name: /ETCH-300/ }));
  if (!canGate) {
    expect(row.queryByRole('link', { name: 'Gate 근거' })).toBeNull();
    expect(row.getByText(/Gate 결정 권한이 없습니다/)).toBeVisible();
  }
  fireEvent.click(row.getByRole('link', { name: canGate ? 'Gate 근거' : '차수 결과' }));
  expect(await screen.findByRole('heading', { name: 'ETCH-300 · Round 3' })).toBeVisible();
  expect(location.pathname).toBe(`/log-dev/log-model-round/${PROJECT_ID}/${ROUND_ID}`);
  if (canGate) {
    expect(await screen.findByRole('dialog', { name: 'Gate 결정' })).toBeVisible();
  } else {
    expect(await screen.findByRole('table', { name: /^규칙 결과$/ })).toBeVisible();
    expect(screen.queryByRole('dialog', { name: 'Gate 결정' })).toBeNull();
  }
});

it('opens the exact development project at the Logs step from its list action', async () => {
  const closed = await adapter.menuAction({
    action: 'logLifecycle.roundClose', input: { id: ROUND_ID }, context: {}, expectedVersion: '1', idempotencyKey: crypto.randomUUID(),
  });
  expect(closed.outcome).toBe('ok');
  open('/log-dev/log-start-board?v=1');
  const row = within(await screen.findByRole('row', { name: /ETCH-300/ }));
  fireEvent.click(row.getByRole('link', { name: '다음 로그 올리기' }));
  expect(await screen.findByRole('button', { name: /차 로그/, pressed: true })).toBeVisible();
  expect(location.pathname).toBe(`/log-dev/log-model-project/${PROJECT_ID}`);
  expect(new URLSearchParams(location.search).get('stage')).toBe('logs');
});

it('opens the existing-model picker and the new-model drawer from the two header actions', async () => {
  open('/log-dev/log-start-board?v=1');
  fireEvent.click(await screen.findByRole('link', { name: '기존 모델로 시작' }));
  await screen.findByRole('heading', { name: '개발 건 등록' });
  expect(await screen.findByText(searchLabel, { selector: 'label' })).toBeVisible();
  expect(screen.getByRole('searchbox', { name: searchLabel })).toBeVisible();
  cleanup();
  open('/log-dev/log-start-board?v=1');
  fireEvent.click(await screen.findByRole('link', { name: '새 모델 등록' }));
  expect(await screen.findByRole('heading', { name: '모델 등록' })).toBeVisible();
  expect(new URLSearchParams(location.search).get('focus')).toBe('new-project-model');
});

it('distinguishes a matching open project from a search with no models', async () => {
  open('/log-dev/log-models?v=1&register=new');
  const search = await screen.findByRole('searchbox');
  fireEvent.change(search, { target: { value: '  ETCH-300  ' } });
  fireEvent.click(screen.getByRole('button', { name: '검색' }));
  const model = await screen.findByRole('link', { name: /ETCH-300/ });
  expect(search).toHaveValue('  ETCH-300  ');
  expect(model).toHaveAttribute('href', expect.stringContaining(`/log-model-project/${PROJECT_ID}`));
  expect(model).toHaveAttribute('href', expect.not.stringContaining('register='));
  expect(model.closest('li')).toHaveTextContent('진행 중');
  fireEvent.change(search, { target: { value: 'SYNTHETIC-NO-MATCH' } });
  fireEvent.click(screen.getByRole('button', { name: '검색' }));
  expect(await screen.findByText('검색 조건에 맞는 모델이 없습니다.')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: '새 모델 추가' }));
  await saveModel();
  expect(await screen.findByText(/SYNTH-CONTINUE/)).toBeVisible();
});

it('keeps old route aliases and canonical destinations distinct from the board', () => {
  for (const slug of ['my-queue', 'recent-models', 'models', 'validation-requests', 'defects', 'partner-reviews']) {
    const id = `log-${slug}`;
    expect(registry.matchRoute(`/log/${slug}`)).toMatchObject({ menu: { id }, viaAlias: true });
    expect(registry.matchRoute(`/log-dev/${id}`)).toMatchObject({ menu: { id }, viaAlias: false });
  }
});

it.each([
  { shape: 'full rights', permissions: ['lifecycle:project-manage', 'lifecycle:round-manage', 'lifecycle:item-decide', 'knowledge:catalog-manage'].map(menuPermission), existing: true, create: true },
  { shape: 'registrant only', permissions: ['lifecycle:project-manage'].map(menuPermission), existing: true, create: false },
  { shape: 'no action rights', permissions: [], existing: false, create: false },
])('offers the available header paths for $shape', async ({ permissions, existing, create }) => {
  open('/log-dev/log-start-board?v=1', permissions);
  await screen.findByRole('heading', { name: '개발 작업' });
  expect(screen.getByRole('link', { name: existing ? '기존 모델로 시작' : '모델 목록 보기' })).toBeVisible();
  if (create) expect(screen.getByRole('link', { name: '새 모델 등록' })).toBeVisible();
  else {
    expect(screen.queryByRole('link', { name: '새 모델 등록' })).toBeNull();
    expect(screen.getByText(existing ? '카탈로그 모델 추가, 차수 관리, 로그 검증 항목 결정 권한이 없습니다.'
      : /개발 건 등록·로그 업로드·검수 권한이 없습니다/)).toBeVisible();
  }
});

it('opens the board and the first queue from the rail while keeping personal review discoverable', async () => {
  localStorage.setItem('platform:favorites:' + adapter.session().user.id, JSON.stringify(['log-my-queue']));
  open('/log-dev/log-rules?v=1', undefined, { shell: true });
  const sections = within(await screen.findByRole('group', { name: '시스템 섹션' }));
  const primary = () => within(screen.getByRole('navigation', { name: '주 메뉴' }));
  const personal = '검수 대기';
  expect(sections.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual([
    '로그 개발 프로세스', '대기열', '기준', '지식 허브', '로그 분석',
  ]);
  fireEvent.click(sections.getByRole('button', { name: '로그 개발 프로세스' }));
  expect(await screen.findByRole('link', { name: '기존 모델로 시작' })).toBeVisible();
  expect(location.pathname).toBe('/log-dev/log-start-board');
  expect(primary().queryByRole('link', { name: personal })).toBeNull();
  expect(within(screen.getByRole('region', { name: '즐겨찾기' })).getByRole('link', { name: personal })).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: '메뉴 검색…' }));
  const search = await within(await screen.findByRole('dialog')).findByRole('combobox');
  fireEvent.change(search, { target: { value: personal } });
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(personal) }));
  await waitFor(() => expect(location.pathname).toBe('/log-dev/log-my-queue'));
  expect(primary().getByRole('link', { name: personal })).toBeVisible();

  fireEvent.click(sections.getByRole('button', { name: '기준' }));
  await waitFor(() => expect(location.pathname).toBe('/log-dev/log-rules'));
  fireEvent.click(sections.getByRole('button', { name: '대기열' }));
  await waitFor(() => expect(location.pathname).toBe('/log-dev/log-my-queue'));
  expect(await primary().findByRole('link', { name: '검증 요청' })).toBeVisible();
  expect(primary().getByRole('link', { name: '결함 목록' })).toBeVisible();
  const recent = within(await screen.findByRole('region', { name: '최근 방문' }));
  expect(await recent.findByRole('link', { name: '최근 방문: ' + personal })).toBeVisible();
});

it.each([
  { role: 'reviewer', permissions: [menuPermission('lifecycle:item-decide')], menu: 'log-my-queue', links: ['검수 대기', '검증 요청', '결함 목록'] },
  { role: 'viewer', permissions: [], menu: 'log-validation-requests', links: ['검증 요청', '결함 목록'] },
])('opens the first available queue and lists its links in order for a $role', async ({ permissions, menu, links }) => {
  open('/log-dev/log-rules?v=1', permissions, { shell: true });
  fireEvent.click(await screen.findByRole('button', { name: '대기열' }));

  const primary = within(await screen.findByRole('navigation', { name: '주 메뉴' }));
  expect.soft(primary.getAllByRole('link').map(link => link.textContent?.trim())).toEqual(links);
  expect(location.pathname).toBe(`/log-dev/${menu}`);
});

const missingRegistration = '찾는 모델이 없으면 새로 등록';

it.each([
  ['catalog', catalogRoute, true],
  ['catalog', catalogRoute, false],
  ['browser', '/log-dev/log-knowledge-models', true],
  ['browser', '/log-dev/log-knowledge-models', false],
] as const)('keeps clear conditions alongside registration in %s (%s, allowed %s)', async (_, path, allowed) => {
  const url = new URLSearchParams({ v: '1', tab: 'model', q: 'SYNTHETIC-NO-MATCH' });
  for (const filter of encodeFilterParams([{ id: 'active', op: 'in', value: ['true'] }])) url.append('filter', filter);
  open(`${path}?${url}`, allowed ? undefined : []);
  const clear = await screen.findByRole('button', { name: '조건 초기화' });
  if (allowed) {
    expect(await screen.findByRole('link', { name: missingRegistration })).toHaveAttribute('href', expect.stringContaining('register=new'));
  } else {
    const refused = await screen.findByRole('button', { name: missingRegistration });
    expect(refused).toBeDisabled();
    expect(refused).toHaveAccessibleDescription(/개발 건 관리 권한/);
  }
  fireEvent.click(clear);
  await waitFor(() => expect(new URLSearchParams(location.search).has('filter')).toBe(false));
  expect(new URLSearchParams(location.search).get('q')).toBe('SYNTHETIC-NO-MATCH');
});

it('spaces the live empty Model list status from its registration link', async () => {
  open('/log-dev/log-models?v=1');
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: '  SYNTHETIC-NO-MATCH  ' } });
  const action = await screen.findByRole('link', { name: missingRegistration });
  expect(action.parentElement).toHaveClass('gap-2');
  expect(action.parentElement?.querySelector('[role=status]')).toHaveTextContent(/조건에 맞는 모델이 없습니다/);
});

it('offers registration after searching the model hierarchy', async () => {
  open('/log-dev/log-models?v=1', undefined, { shell: true });
  const rail = await screen.findByRole('button', { name: '로그 개발 프로세스' });
  if (rail.getAttribute('aria-expanded') === 'false') fireEvent.click(rail);
  fireEvent.change(await screen.findByPlaceholderText('항목 검색…'), { target: { value: 'SYNTHETIC-NO-MATCH' } });
  expect(await screen.findByRole('link', { name: missingRegistration })).toHaveAttribute('href', expect.stringContaining('register=new'));
});

it('offers registration after searching the development list', async () => {
  open('/log-dev/log-start-board?v=1');
  const search = await screen.findByRole('searchbox', { name: '모델명 또는 코드 검색' });
  fireEvent.change(search, { target: { value: 'SYNTHETIC-NO-MATCH' } });
  fireEvent.submit(search.closest('form')!);
  expect(await screen.findByText('찾는 모델이 없으면 새로 등록하세요.')).toBeVisible();
  expect(screen.getByRole('link', { name: '새 모델 등록' })).toHaveAttribute('href', expect.stringContaining('focus=new-project-model'));
});

async function activateEmptyRegistration(search: HTMLElement) {
  const user = userEvent.setup();
  const link = await screen.findByRole('link', { name: missingRegistration });
  expect(link).toHaveAttribute('href', expect.stringContaining('register=new'));
  search.focus();
  await user.tab();
  expect(link).toHaveFocus();
  await user.keyboard('{Enter}');
}

it.each([
  ['SW owner', `${catalogRoute}?v=1&tab=software&focus=new`],
  ['Item owner', '/log-dev/log-knowledge-items?v=1&focus=new'],
])('offers registration from an empty %s model search', async (_, path) => {
  open(path);
  fireEvent.click(await screen.findByRole('combobox', { name: /^(모델|소유 대상)/ }));
  const search = await screen.findByPlaceholderText(/^모델 (검색|코드·이름 검색)$/);
  fireEvent.change(search, { target: { value: 'SYNTHETIC-NO-MATCH' } });
  await activateEmptyRegistration(search);
  const exit = screen.queryByRole('alertdialog', { name: '저장하지 않은 변경이 있습니다' });
  if (exit) fireEvent.click(within(exit).getByRole('button', { name: '변경 버리고 이동' }));
  expect(await screen.findByRole('heading', { name: '개발 건 등록' })).toBeVisible();
});

async function confirmRegistrationExit(assertDraft: () => void, activate = async () => {
  fireEvent.click(await screen.findByRole('link', { name: missingRegistration }));
}) {
  const source = window.location.pathname;
  const follow = async () => {
    await activate();
    return within(await screen.findByRole('alertdialog', { name: '저장하지 않은 변경이 있습니다' }));
  };
  fireEvent.click((await follow()).getByRole('button', { name: '머무르기' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(window.location.pathname).toBe(source);
  assertDraft();
  fireEvent.click((await follow()).getByRole('button', { name: '변경 버리고 이동' }));
  expect(await screen.findByRole('heading', { name: '개발 건 등록' })).toBeVisible();
}

it('keeps the Knowledge handoff text on Stay and leaves on Discard after keyboard registration', async () => {
  setRole('engineer');
  open('/log-dev/log-explorer-view/14730000-0000-4000-8000-000000000008?v=1&drawer=basket', undefined, { shell: true });
  fireEvent.keyDown(await screen.findByRole('button', { name: '넘기기' }), { key: 'Enter' });
  fireEvent.keyDown(await screen.findByRole('menuitem', { name: '지식 초안' }), { key: 'Enter' });
  const handoff = within(await screen.findByRole('dialog', { name: '지식 초안으로 넘기기' }));
  const title = handoff.getByRole('textbox', { name: /제목/ });
  const observation = handoff.getByRole('textbox', { name: /관찰 사실/ });
  fireEvent.change(title, { target: { value: 'Synthetic title' } });
  fireEvent.change(observation, { target: { value: 'Synthetic observation' } });
  const picker = handoff.getByRole('combobox', { name: /소유 대상|모델/ });
  await confirmRegistrationExit(() => {
    expect(title).toHaveValue('Synthetic title');
    expect(observation).toHaveValue('Synthetic observation');
  }, async () => {
    if (picker.getAttribute('aria-expanded') === 'false') fireEvent.click(picker);
    const search = await screen.findByPlaceholderText('모델 코드·이름 검색');
    fireEvent.change(search, { target: { value: 'SYNTHETIC-NO-MATCH' } });
    await activateEmptyRegistration(search);
  });
});

it('keeps the validation request draft on Stay and leaves on Discard', async () => {
  open('/log-dev/log-validation-requests?v=1', undefined, { shell: true });
  fireEvent.click(await screen.findByRole('button', { name: '요청 등록' }));
  const immediate = await screen.findByRole('checkbox', { name: '즉시 실행' });
  fireEvent.click(immediate);
  fireEvent.change(screen.getByLabelText('모델 검색'), { target: { value: 'SYNTHETIC-NO-MATCH' } });
  await confirmRegistrationExit(() => expect(immediate).toBeChecked());
});

it('offers registration from an empty Coverage model search', async () => {
  open('/log-dev/log-rules?v=1&tab=coverage');
  const picker = await screen.findByRole('combobox', { name: '모델' });
  fireEvent.click(picker);
  const [option] = await screen.findAllByRole('option');
  if (!option?.textContent) throw new Error('Expected a labeled Coverage model');
  const chosen = option.textContent;
  fireEvent.click(option);
  expect(picker).toHaveTextContent(chosen);
  fireEvent.click(picker);
  const search = await screen.findByPlaceholderText('모델 코드·이름 검색');
  fireEvent.change(search, { target: { value: 'SYNTHETIC-NO-MATCH' } });
  await screen.findByRole('link', { name: missingRegistration });
  expect(picker).toHaveTextContent(chosen);
  expect(screen.queryByRole('option')).toBeNull();
  await activateEmptyRegistration(search);
  expect(await screen.findByRole('heading', { name: '개발 건 등록' })).toBeVisible();
});
