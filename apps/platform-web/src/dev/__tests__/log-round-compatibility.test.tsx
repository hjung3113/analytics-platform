// @vitest-environment jsdom
import { StrictMode } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { addressStateId, type AddressStateStore } from '@ap/contracts';
import { createBasePathLocation, createBrowserLocation, I18nProvider, PlatformLink, PlatformProvider, usePlatform } from '@ap/kernel';
import { createMockAdapter, getRole, setEndpointOutcome, setRole } from '@ap/mock-server';
import { AppShell, RouteOutlet } from '@ap/shell';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { stubCompactTableGeometry } from '../../__tests__/dev/test-support';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { MOCK_ENDPOINTS } from '../mock-assembly';

const PROJECT = '14470000-0000-4000-8000-000000000101';
const ROUND = '14470000-0000-4000-8000-000000000201';
const EARLIER = { request: '14470000-0000-4000-8000-000000000301', attempt: '14470000-0000-4000-8000-000000000401' };
const DECIDING = { request: '14470000-0000-4000-8000-000001778301', attempt: '14470000-0000-4000-8000-000001778401' };
const ISSUE = '14470000-0000-4000-8000-000001808501';
const FILE = 'synthetic-sample-01.log';
const WINDOW = 'logExplorer.window';
const PREVIEW = 'logLifecycle.issueAttachmentPreview';
const LOCATION = 's3://synthetic/sample-01.log:184';
const wait = { timeout: 8000 };
const previousRole = getRole();
let restoreGeometry: () => void;
const scrollIntoView = vi.fn();
const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');

vi.mock('@ap/app-host', async importOriginal => ({
  ...await importOriginal<typeof import('@ap/app-host')>(),
  startAppHost: async (options: { onAssembly(assembly: object): void }) => options.onAssembly({}),
}));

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
  setRole('admin');
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  restoreGeometry = stubCompactTableGeometry(1200);
  scrollIntoView.mockClear();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
});
afterEach(() => {
  cleanup();
  restoreGeometry();
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  setEndpointOutcome(WINDOW, null);
  setEndpointOutcome(PREVIEW, null);
  setRole(previousRole);
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function mount(surface: 'legacy' | 'project', selection: typeof EARLIER, page: Record<string, string> = {}) {
  const query = new URLSearchParams({ v: '1', ...selection, view: 'verify', ...page });
  const path = surface === 'legacy' ? `/log-dev/log-model-round/${PROJECT}/${ROUND}` : `/log-dev/log-model-project/${PROJECT}`;
  if (surface === 'project') {
    query.set('round', ROUND);
    query.set('stage', page.stage ?? 'validate');
  }
  window.history.replaceState(null, '', `${path}?${query}`);
  const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, latency: 0 });
  const reads = vi.spyOn(adapter, 'menuQuery');
  render(<StrictMode><I18nProvider><PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES} addressMode="v1">
    <AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider></StrictMode>);
  Object.defineProperty(screen.getByRole('main'), 'scrollTo', { value: vi.fn() });
  return reads;
}

async function openRule(user: ReturnType<typeof userEvent.setup>, rule: string) {
  const table = await screen.findByRole('table', { name: '규칙 결과' }, wait);
  await user.click(await within(table).findByRole('button', { name: new RegExp(`^${rule} · .+ 상세 열기$`) }, wait));
  return within(await screen.findByRole('dialog', { name: '규칙 상세' }, wait));
}

const query = () => new URLSearchParams(window.location.search);
const recordDrawer = async () => within(await screen.findByRole('dialog', { name: '레코드 상세' }, wait));
const openSource = { name: /s3:\/\/synthetic\/sample-01\.log:184 원본에서 보기$/ };
const sourceLine = '184 Module 1 End Job-2';
const windowParams = { roundId: ROUND, sourceOwner: 'synthetic-team', fileRef: 's3://synthetic/sample-01.log', line: 184, before: 3, after: 3 };

it.each([
  `/log-dev/log-model-round/${PROJECT}/${ROUND}`,
  `/log/models/${PROJECT}/rounds/${ROUND}`,
])('opens legacy Round links in the project and preserves address state (%s)', async path => {
  const origin = '/log-dev/log-my-queue?v=1';
  const page = new URLSearchParams({ v: '1', ...EARLIER, view: 'vf-review', vfItem: 'VF-002', returnTo: origin });
  window.history.replaceState(null, '', origin);
  window.history.pushState(null, '', `${path}?${page}#detail`);
  const historyLength = window.history.length;
  const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, latency: 0 });
  render(<StrictMode><I18nProvider><PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES} addressMode="v1">
    <AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider></StrictMode>);
  Object.defineProperty(screen.getByRole('main'), 'scrollTo', { value: vi.fn() });
  await waitFor(() => expect(window.location.pathname).toBe(`/log-dev/log-model-project/${PROJECT}`), wait);
  expect(await screen.findByRole('dialog', { name: 'VF-002' }, wait)).toBeVisible();
  expect(Object.fromEntries(query())).toMatchObject({ ...Object.fromEntries(page), round: ROUND, stage: 'review' });
  expect(window.location.hash).toBe('#detail');
  expect(window.history.length).toBe(historyLength);
  window.history.back();
  await waitFor(() => expect(window.location.pathname).toBe('/log-dev/log-my-queue'), wait);
}, 30_000);

it.each([
  { name: 'preserves the fragment through legacy Round state replacement', base: '' },
  { name: 'preserves the legacy Round fragment under the deployment base', base: '/preview' },
])('$name', async ({ base }) => {
  const origin = '/log-dev/log-models?v=1';
  const legacy = `/log-dev/log-model-round/${PROJECT}/${ROUND}`;
  const selected = new URLSearchParams({ v: '1', ...EARLIER, view: 'vf-review', vfItem: 'VF-002' });
  const stored = `${legacy}?${selected}`;
  const id = addressStateId(stored);
  const open = vi.fn<AddressStateStore['open']>(async requested =>
    requested === id ? { ok: true, value: { href: stored } } : { ok: false, reason: 'unavailable' });
  const addressStates: AddressStateStore = {
    open,
    put: async href => ({ ok: true, value: { id: addressStateId(href) } }),
  };
  window.history.replaceState(null, '', base + origin);
  window.history.pushState(null, '', `${base}${legacy}?s=${id}#detail`);
  const historyLength = window.history.length;
  const location = base ? createBasePathLocation(base) : createBrowserLocation();
  const replace = vi.spyOn(location, 'replace');
  const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, latency: 0 });
  function OrdinaryNavigation() {
    const { navigate } = usePlatform();
    return <button type="button" onClick={() => navigate('/log-dev/log-my-queue?v=1', { replace: true })}>Open work queue</button>;
  }
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}
    addressMode="state" addressStates={addressStates} location={location}>
    <OrdinaryNavigation /><AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider>);
  Object.defineProperty(screen.getByRole('main'), 'scrollTo', { value: vi.fn() });
  const projectPath = `${base}/log-dev/log-model-project/${PROJECT}`;
  await waitFor(() => expect(window.location.pathname).toBe(projectPath), wait);
  expect(await screen.findByRole('dialog', { name: 'VF-002' }, wait)).toBeVisible();
  expect(open).toHaveBeenCalledWith(id, expect.any(AbortSignal));
  expect(query().get('s')).toBeTruthy();
  expect(window.history.state.apAddr.href).toContain(`request=${EARLIER.request}&attempt=${EARLIER.attempt}`);
  expect(window.location.hash).toBe('#detail');
  expect(replace).toHaveBeenCalledWith(expect.stringContaining('/log-dev/log-model-project/'), expect.objectContaining({ keepFragment: true }));
  expect(window.history.length).toBe(historyLength);
  window.history.back();
  await waitFor(() => expect(window.location.pathname).toBe(base + '/log-dev/log-models'), wait);
  window.history.forward();
  await waitFor(() => expect(window.location.pathname).toBe(projectPath), wait);
  expect(window.location.hash).toBe('#detail');
  await userEvent.click(screen.getByRole('button', { name: 'Open work queue' }));
  await waitFor(() => expect(window.location.pathname).toBe(base + '/log-dev/log-my-queue'), wait);
  expect(window.location.hash).toBe('');
  expect(window.history.length).toBe(historyLength);
}, 30_000);

it('preserves the recorded origin when an in-app legacy link changes menu identity', async () => {
  const origin = '/log-dev/log-validation-requests?v=1';
  window.history.replaceState(null, '', origin);
  const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, latency: 0 });
  function Producer() {
    const { linkTo, route } = usePlatform();
    return route?.menu.id === 'log-validation-requests' ? <PlatformLink href={linkTo('log-model-round', {
      params: { projectId: PROJECT, roundId: ROUND }, page: { ...EARLIER, view: 'history' }, returnTo: true,
    })}>Open legacy Round</PlatformLink> : null;
  }
  render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES} addressMode="v1">
    <Producer /><AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider>);
  Object.defineProperty(screen.getByRole('main'), 'scrollTo', { value: vi.fn() });
  await userEvent.click(screen.getByRole('link', { name: 'Open legacy Round' }));
  expect(await screen.findByRole('table', { name: '차수 검증 실행 요청' }, wait)).toBeVisible();
  const back = screen.getByRole('link', { name: '← 검증 요청으로 돌아가기' });
  expect(back).toHaveAttribute('href', origin);
  expect(window.location.pathname).toBe(`/log-dev/log-model-project/${PROJECT}`);
  await userEvent.click(back);
  expect(await screen.findByRole('link', { name: 'Open legacy Round' }, wait)).toBeVisible();
}, 30_000);

it('returns from a direct legacy Round link to the exact validation request', async () => {
  const origin = '/log-dev/log-validation-requests?v=1&request=' + EARLIER.request;
  mount('legacy', EARLIER, { view: 'vf-review', vfItem: 'VF-002', returnTo: origin });
  const drawer = await screen.findByRole('dialog', { name: 'VF-002' }, wait);
  await userEvent.click(within(drawer).getByRole('button', { name: '상세 닫기' }));
  const back = screen.getByRole('link', { name: '← 이전 화면으로 돌아가기' });
  expect(back).toHaveAttribute('href', origin);
  await userEvent.click(back);
  expect(await screen.findByRole('heading', { name: '검증 실행 요청 상세' }, wait)).toBeVisible();
  expect(query().get('request')).toBe(EARLIER.request);
}, 30_000);

it.each([
  ['another Scope', '/log-dev/log-validation-requests?v=1&scopeId=MEM'],
  ['a stale short address', '/log-dev/log-validation-requests?s=0000000000000000'],
])('keeps the direct Project selection and declines return to %s', async (_case, returnTo) => {
  mount('project', EARLIER, { stage: 'review', view: 'vf-review', vfItem: 'VF-002', returnTo });
  expect(await screen.findByRole('dialog', { name: 'VF-002' }, wait)).toBeVisible();
  expect(Object.fromEntries(query())).toMatchObject({ ...EARLIER, round: ROUND, vfItem: 'VF-002' });
  expect(query().has('returnTo')).toBe(false);
  expect(screen.queryByRole('link', { name: '← 이전 화면으로 돌아가기' })).toBeNull();
}, 30_000);

// Give each independent direct entry its own timeout budget.
it.each(['legacy', 'project'] as const)('keeps Source evidence tied to the earlier exact attempt on the %s address', async surface => {
  const user = userEvent.setup();
  const earlierReads = mount(surface, EARLIER);
  const mismatch = await openRule(user, 'SEQ-002');
  expect(await mismatch.findByText('원본 해시 불일치', {}, wait)).toBeVisible();
  expect(mismatch.queryByRole('button', { name: /원본에서 보기$/ })).toBeNull();
  expect(query().get('request')).toBe(EARLIER.request);
  expect(query().get('attempt')).toBe(EARLIER.attempt);
  expect(query().has('sourceFocus')).toBe(false);
  expect(earlierReads.mock.calls.some(([request]) => request.endpoint === WINDOW)).toBe(false);

  const matching = await openRule(user, 'TIME-001');
  await user.click((await matching.findAllByRole('button', openSource, wait))[0]!);
  expect(await (await recordDrawer()).findByText(sourceLine, { selector: 'section pre' }, wait)).toBeVisible();
  expect(earlierReads.mock.calls.find(([request]) => request.endpoint === WINDOW)?.[0].params).toEqual(windowParams);
  expect(query().get('attempt')).toBe(EARLIER.attempt);
}, 30_000);

it.each(['legacy', 'project'] as const)('keeps Source evidence tied to the deciding exact attempt on the %s address', async surface => {
  const user = userEvent.setup();
  const decidingReads = mount(surface, DECIDING);
  const decisive = await openRule(user, 'RULE-001');
  await user.click((await decisive.findAllByRole('button', openSource, wait))[0]!);
  expect(await (await recordDrawer()).findByText(sourceLine, { selector: 'section pre' }, wait)).toBeVisible();
  expect(query().get('request')).toBe(DECIDING.request);
  expect(query().get('attempt')).toBe(DECIDING.attempt);
  expect(query().get('sourceFocus')).toBe('1:184');
  expect(decidingReads.mock.calls.find(([request]) => request.endpoint === WINDOW)?.[0].params).toEqual(windowParams);
}, 30_000);

it.each(['legacy', 'project'] as const)('drills from the exact non-default diagnostic to Source and back on the %s address', async surface => {
  const diagnostic = 'synthetic-validator:synthetic-long';
  const reads = mount(surface, EARLIER, { view: 'diagnostics', diagnostic });
  const user = userEvent.setup();
  const detail = async () => within(await screen.findByTestId('diagnostic-detail-frame', {}, wait));
  const assertDiagnostic = async () => {
    expect(await (await detail()).findByRole('heading', { name: '시도 전체 분석 · 긴 설명' }, wait)).toBeVisible();
    expect(query().get('diagnostic')).toBe(diagnostic);
    expect(query().get('attempt')).toBe(EARLIER.attempt);
    if (surface === 'project') {
      const diagnosis = screen.getByRole('region', { name: '진단' });
      await waitFor(() => expect(diagnosis).toHaveFocus(), wait);
      expect(scrollIntoView.mock.contexts).toContain(diagnosis);
    }
  };
  await assertDiagnostic();
  expect(reads.mock.calls.find(([request]) => request.endpoint === 'logLifecycle.diagnosticItem')?.[0].params)
    .toEqual({ attemptId: EARLIER.attempt, producer: 'synthetic-validator', itemKey: 'synthetic-long' });
  await user.click((await detail()).getByRole('button', { name: '원본에서 보기' }));
  expect(await (await recordDrawer()).findByText(sourceLine, { selector: 'section pre' }, wait)).toBeVisible();
  expect(reads.mock.calls.find(([request]) => request.endpoint === WINDOW)?.[0].params).toEqual(windowParams);
  window.history.back();
  await assertDiagnostic();
  expect(screen.queryByRole('dialog')).toBeNull();
}, 30_000);

it.each([
  { item: 'VF-002', returnTo: '/log-dev/log-my-queue' },
  { item: 'VF-001', returnTo: undefined },
])('returns focus to project content after closing the linked $item drawer', async ({ item, returnTo }) => {
  const user = userEvent.setup();
  mount('project', EARLIER, { stage: 'review', view: 'vf-review', vfItem: item, ...(returnTo ? { returnTo } : {}) });
  const drawer = within(await screen.findByRole('dialog', { name: item }, wait));
  await drawer.findByRole('region', { name: '로그 검증 근거' }, wait);
  const close = drawer.getByRole('button', { name: '상세 닫기' });
  expect(document.activeElement).toBe(close);
  await user.click(close);
  const content = document.querySelector('[data-platform-page-content]');
  expect(content).toBeInstanceOf(HTMLElement);
  await waitFor(() => expect(document.activeElement).toBe(content), wait);
  await user.tab();
  expect(document.activeElement).not.toBe(content);
  expect(content?.contains(document.activeElement)).toBe(true);
  expect(query().has('vfItem')).toBe(false);
  expect(query().get('returnTo')).toBe(returnTo ?? null);
  const back = screen.queryByRole('link', { name: '← 이전 화면으로 돌아가기' });
  if (returnTo) {
    expect(back).toHaveAttribute('href', returnTo);
    back?.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(window.location.pathname).toBe(returnTo), wait);
  } else {
    expect(back).toBeNull();
    expect(window.location.pathname).toBe(`/log-dev/log-model-project/${PROJECT}`);
  }
}, 30_000);

it('keeps the exact selected Source location when its window is empty', async () => {
  setEndpointOutcome(WINDOW, 'empty');
  const reads = mount('project', DECIDING);
  const user = userEvent.setup();
  const rule = await openRule(user, 'RULE-001');
  await user.click((await rule.findAllByRole('button', openSource, wait))[0]!);
  const record = await recordDrawer();
  expect(await record.findByText('조건에 맞는 결과가 없습니다', {}, wait)).toBeVisible();
  expect(record.getByText(LOCATION, { selector: 'p' })).toBeVisible();
  expect(record.queryByRole('heading', { name: '원문 줄' })).toBeNull();
  expect(reads.mock.calls.find(([request]) => request.endpoint === WINDOW)?.[0].params).toEqual(windowParams);
  expect(query().get('sourceFocus')).toBe('1:184');
  expect(query().get('attempt')).toBe(DECIDING.attempt);
}, 30_000);

it.each(['Source', 'Issue file'] as const)('keeps the other exact read available when %s is forbidden', async denied => {
  setEndpointOutcome(denied === 'Source' ? WINDOW : PREVIEW, 'forbidden');
  const user = userEvent.setup();
  mount('project', DECIDING, { issue: ISSUE });
  const files = within(await screen.findByRole('region', { name: '첨부' }, wait));
  await user.click(await files.findByRole('button', { name: `${FILE} 미리보기` }, wait));
  const previewName = denied === 'Issue file' ? '파일 미리보기' : FILE;
  const preview = within(await screen.findByRole('dialog', { name: previewName }, wait));
  if (denied === 'Issue file') {
    expect(await preview.findByText('파일을 열 수 없습니다.', {}, wait)).toBeVisible();
    expect(preview.queryByRole('button', { name: '1행' })).toBeNull();
  } else {
    expect(await preview.findByRole('button', { name: '1행' }, wait)).toBeVisible();
  }
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: previewName })).toBeNull(), wait);
  await user.click(screen.getByRole('button', { name: '상세 닫기' }));
  const rule = await openRule(user, 'RULE-001');
  await user.click((await rule.findAllByRole('button', openSource, wait))[0]!);
  const record = await recordDrawer();
  if (denied === 'Source') {
    expect(await record.findByText('권한 철회 · 원문을 열 수 없습니다.', {}, wait)).toBeVisible();
    expect(record.queryByRole('heading', { name: '원문 줄' })).toBeNull();
  } else {
    expect(await record.findByText(sourceLine, { selector: 'section pre' }, wait)).toBeVisible();
  }
  expect(query().get('sourceFocus')).toBe('1:184');
}, 30_000);
