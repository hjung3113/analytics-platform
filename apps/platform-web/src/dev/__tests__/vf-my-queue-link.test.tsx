// @vitest-environment jsdom
import { Suspense } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { emptyGlobal, projectContext } from '@ap/contracts';
import { I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { stubCompactTableGeometry } from '../../__tests__/dev/test-support';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';
import { MOCK_ENDPOINTS } from '../mock-assembly';

function DetailHost() {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} />;
}

/** One host for the whole walk: as in the app's outlet, the address decides which menu component mounts. */
function RouteHost() {
  const { pathname } = usePlatform();
  const matched = registry.matchRoute(pathname);
  if (!matched) return null;
  const Screen = matched.menu.component!;
  return <Suspense fallback={null}><Screen params={matched.params} /></Suspense>;
}

const previousRole = getRole();
let restoreGeometry: () => void;

beforeEach(() => {
  setRole('engineer');
  restoreGeometry = stubCompactTableGeometry(1200);
});

afterEach(() => {
  cleanup();
  restoreGeometry();
  setRole(previousRole);
  window.history.replaceState(null, '', '/');
});

it('opens the log-models mock Round and VF-002 detail drawer from the log-my-queue item link with returnTo', async () => {
  const adapter = createMockAdapter({
    equipmentAxes: EQUIPMENT_AXES,
    endpoints: MOCK_ENDPOINTS,
    registry,
    permissions: registry.permissions,
    latency: 0,
  });

  window.history.replaceState(null, '', '/log/my-queue?v=1');
  render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
        <DetailPanelSlotProvider>
          <RouteHost />
          <DetailHost />
        </DetailPanelSlotProvider>
      </PlatformProvider>
    </I18nProvider>,
  );

  const itemLink = await screen.findByRole<HTMLAnchorElement>('link', { name: '로그 검증 항목 VF-002 열기' });
  const href = itemLink.getAttribute('href')!;
  const targetUrl = new URL(href, 'http://localhost');
  const matched = registry.matchRoute(targetUrl.pathname);
  expect(matched).toMatchObject({
    menu: { id: 'log-model-project' },
    params: {
      projectId: '14470000-0000-4000-8000-000000000101',
    },
  });
  expect(targetUrl.searchParams.get('round')).toBe('14470000-0000-4000-8000-000000000201');
  expect(targetUrl.searchParams.get('stage')).toBe('review');
  expect(targetUrl.searchParams.get('view')).toBe('vf-review');
  expect(targetUrl.searchParams.get('request')).toBe('14470000-0000-4000-8000-000000000301');
  expect(targetUrl.searchParams.get('attempt')).toBe('14470000-0000-4000-8000-000000000401');
  expect(targetUrl.searchParams.get('vfItem')).toBe('VF-002');
  expect(targetUrl.searchParams.get('returnTo')).toContain('/log-dev/log-my-queue');

  // The arrival screen is reached through the link itself, in the same host.
  fireEvent.click(itemLink);
  const drawer = await screen.findByRole('dialog', { name: 'VF-002' });
  expect(drawer.textContent).toContain('VF-002');

  // The shell's return row is the only way back to the queue on the arrival screen, and it goes to the queue.
  const menuOf = (node: HTMLAnchorElement) => registry.matchRoute(new URL(node.getAttribute('href') ?? '', 'http://localhost').pathname)?.menu.id;
  const queueLinks = () => [...document.querySelectorAll<HTMLAnchorElement>('a')].filter(node => menuOf(node) === 'log-my-queue');
  expect(queueLinks()).toHaveLength(1);
  const returnLink = queueLinks()[0];
  expect(returnLink.closest('[data-return-row]')).not.toBeNull();
  expect(new URL(returnLink.href).pathname).toBe('/log-dev/log-my-queue');
  fireEvent.click(returnLink);
  await screen.findByTestId('vf-my-queue');
}, 30_000);

it('every log-my-queue mock row targets a seeded log-models mock Round and VF item', async () => {
  const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, latency: 0 });
  const read = (endpoint: string, params: Record<string, unknown>) => {
    const { spec } = MOCK_ENDPOINTS.find(entry => entry.spec.id === endpoint)!;
    return adapter.menuQuery({ endpoint, context: projectContext(spec, emptyGlobal), params });
  };
  const queue = await read('logLifecycle.vfMyQueue', { limit: 100 });
  const rows = (queue.data as { rows: { roundId: string; requestId: string; attemptId: string; itemId: string }[] }).rows;
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    const round = await read('logLifecycle.roundDetail', { roundId: row.roundId });
    expect(round.data, `Round ${row.roundId} for ${row.itemId}`).not.toBeNull();
    const item = await read('logLifecycle.vfReviewItems', { roundId: row.roundId, requestId: row.requestId, attemptId: row.attemptId, itemId: row.itemId });
    expect(JSON.stringify(item.data), `VF item ${row.itemId}`).toContain(row.itemId);
  }
}, 30_000);

it('renders the denied panel instead of empty state on log-my-queue for viewer without lifecycle:item-decide', async () => {
  setRole('viewer');
  const adapter = createMockAdapter({
    equipmentAxes: EQUIPMENT_AXES,
    endpoints: MOCK_ENDPOINTS,
    registry,
    permissions: registry.permissions,
    latency: 0,
  });

  window.history.replaceState(null, '', '/log/my-queue?v=1');
  const MyQueueScreen = registry.matchRoute('/log/my-queue')!.menu.component!;
  render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
        <Suspense fallback={null}>
          <MyQueueScreen params={{}} />
        </Suspense>
      </PlatformProvider>
    </I18nProvider>,
  );

  // #3728: the denial is a neutral notice (`status`), not an error.
  // L-03: the card names the denial in its heading and announces the explanation, as the shell's menu denial does.
  expect(await screen.findByRole('heading', { level: 2, name: '로그 검증 항목 결정 권한이 없습니다.' })).toBeVisible();
  const notice = screen.getByText(/‘로그 검증 항목 결정’ 권한을 요청해 주세요/).closest('[role="status"]');
  expect(notice).not.toBeNull();
  expect(notice?.textContent).toContain('로그 검증 항목 결정');
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.textContent).not.toContain('결정할 로그 검증 항목이 없습니다.');
  expect(document.body.textContent).not.toContain('VF-002');
}, 30_000);
