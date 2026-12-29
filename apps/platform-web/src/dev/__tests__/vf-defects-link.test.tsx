// @vitest-environment jsdom
import { Suspense } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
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

it('opens the log-models mock Round and VF-001 detail drawer from the log-defects item link', async () => {
  const adapter = createMockAdapter({
    equipmentAxes: EQUIPMENT_AXES,
    endpoints: MOCK_ENDPOINTS,
    registry,
    permissions: registry.permissions,
    latency: 0,
  });

  window.history.replaceState(null, '', '/log/defects?v=1');
  const DefectsScreen = registry.matchRoute('/log/defects')!.menu.component!;
  const defectsView = render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
        <Suspense fallback={null}>
          <DefectsScreen params={{}} />
        </Suspense>
      </PlatformProvider>
    </I18nProvider>,
  );

  const itemLink = await screen.findByRole<HTMLAnchorElement>('link', { name: '로그 검증 항목 VF-001 열기' });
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
  expect(targetUrl.searchParams.get('vfItem')).toBe('VF-001');
  expect(targetUrl.searchParams.get('returnTo')).toBeNull();

  defectsView.unmount();

  window.history.replaceState(null, '', href);
  const RoundScreen = matched!.menu.component!;
  render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}>
        <DetailPanelSlotProvider>
          <Suspense fallback={null}>
            <RoundScreen params={matched!.params} />
          </Suspense>
          <DetailHost />
        </DetailPanelSlotProvider>
      </PlatformProvider>
    </I18nProvider>,
  );

  const drawer = await screen.findByRole('dialog', { name: 'VF-001' });
  expect(drawer.textContent).toContain('VF-001');
  expect(drawer.textContent).toContain('두 이벤트의 순서가 명세와 다릅니다.');
}, 30_000);
