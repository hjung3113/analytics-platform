import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { contextCapabilities, defineEndpoint, groupId, spaceId } from '@ap/contracts';
import { PlatformPage, QueryView } from '@ap/components';
import { createRegistry, I18nProvider, PlatformProvider, useMenuQuery } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { GlobalContextBar } from '../GlobalContextBar';

const context = { time: 'apply', roomNames: 'apply' } as const;
const registry = createRegistry({
  spaces: [testSpace()], groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' },
    path: '/', icon: House, permission: 'platform:view', requiresScope: true, context: contextCapabilities(context), pageType: 'analysis',
    query: { mode: 'apply', required: { context: ['time', 'roomNames'] } },
    pageKeys: ['q'], pageConditions: { categories: [{ id: 'search', label: { ko: '검색', en: 'Search' }, kind: { type: 'search', key: 'q' } }] },
    features: { export: false, savedView: false, annotate: false, compare: false },
  }],
});
const endpoint = defineEndpoint<null, unknown>({
  id: 'fixture.query', menuId: 'home', paramKeys: {}, permission: 'platform:view', requiresScope: true,
  context, requiredContext: ['time', 'roomNames'], kinds: ['collection'], mergeTimeDomain: false,
});

function Body() {
  const query = useMenuQuery(endpoint, null);
  return <QueryView query={query}>{() => <span>result</span>}</QueryView>;
}

async function mount(search = '') {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  window.history.replaceState(null, '', `/?scopeId=MEM${search}`);
  const session = testSession(['platform:view']);
  const menuQuery = vi.fn(async () => ({ outcome: 'empty' as const, data: null, assessments: [], trust: null, correlationId: 'test' }));
  const adapter = testAdapter({
    session: () => session, menuQuery,
    defaultRangeTo: () => '2026-01-01T09:31:22',
    listEquipmentFacts: async () => ({ version: '1', items: [{ equipmentId: 'E1', room: 'PHOTO', axes: {} }] }),
  });
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} slots={{ contextBar: <GlobalContextBar /> }}>
    <PlatformPage><Body /></PlatformPage>
  </PlatformProvider></I18nProvider>);
  fireEvent.click(await screen.findByRole('button', { name: '페이지 조건' }));
  return menuQuery;
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const apply = { name: '적용', exact: true };
const hint = '페이지 조건 층의 «적용»으로 함께 적용합니다.';
const missingProcess = '공정을 선택하세요';
const periodStaged = '선택한 기간이 아직 적용되지 않았습니다.';

it('shows the seeded period as staged before and after the page-condition footer becomes enabled', async () => {
  const menuQuery = await mount();
  const layer = screen.getByRole('dialog', { name: '페이지 조건' });
  const footerApply = within(layer).getByRole('button', apply);
  const barApply = within(screen.getByRole('region', { name: '조회 조건' })).getByRole('button', apply);
  const idle = screen.getByText('아직 조회하지 않았습니다').closest('[role="status"]') as HTMLElement;

  expect(footerApply).toBeDisabled();
  expect(menuQuery).not.toHaveBeenCalled();
  expect(barApply).toHaveAttribute('aria-disabled', 'true');
  expect(barApply).not.toBeDisabled();
  barApply.focus();
  expect(barApply).toHaveFocus();
  expect(barApply).toHaveAccessibleDescription(expect.stringContaining(hint));
  expect(idle).not.toHaveTextContent('적용을 누르세요.');
  expect(idle).not.toHaveTextContent(hint);
  expect(within(idle).getByText(periodStaged)).toBeVisible();
  expect(within(idle).getAllByRole('listitem')).toHaveLength(2);
  fireEvent.click(within(idle).getByRole('button', { name: missingProcess }));

  const target = await screen.findByRole('dialog', { name: '대상' });
  fireEvent.click(await within(target).findByRole('button', { name: 'PHOTO만 선택' }));
  fireEvent.click(await within(target).findByRole('button', { name: '조건 적용 · 1대' }));
  expect(within(idle).getByText(periodStaged)).toBeVisible();
  expect(idle).not.toHaveTextContent('적용을 누르세요.');
  expect(idle).not.toHaveTextContent(hint);
  expect(footerApply).toBeEnabled();
  expect(menuQuery).not.toHaveBeenCalled();
  fireEvent.click(footerApply);
  await waitFor(() => expect(menuQuery).toHaveBeenCalledTimes(1));
});

it.each(['', '&roomNames=PHOTO'])('describes the staged period with the layer open (search=%s)', async search => {
  await mount(search);
  expect(screen.getByRole('dialog', { name: '페이지 조건' })).toBeVisible();
  const barApply = within(screen.getByRole('region', { name: '조회 조건' })).getByRole('button', apply);
  expect(barApply).toHaveAccessibleDescription(expect.stringContaining(hint));
  await waitFor(() => {
    const idle = screen.getByText('아직 조회하지 않았습니다').closest('[role="status"]') as HTMLElement;
    expect(within(idle).getByText(periodStaged)).toBeVisible();
    expect(idle).not.toHaveTextContent('적용을 누르세요.');
    expect(idle).not.toHaveTextContent(hint);
  });
});
